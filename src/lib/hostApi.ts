// The bound API: every call of lib/api and lib/daemon (and the helpers that chain them),
// sent to one workspace's host.
//
// Task, event and project ids repeat across workspaces, so an editor showing an item of
// workspace A must send every call to A, even after the main window makes B active (a
// comment posted, a file uploaded, a field saved, a timer started). The editors take their
// host from the item (its `workspaceId` tag, else the workspace active when it opened),
// provide it with <HostScope>, and everything mounted inside them calls through
// useHostApi(). scripts/test-host-bound.mjs fails a file of those trees that imports a call
// from lib/api or lib/daemon directly.
//
// Each bound call runs inside workspaces.ts onHost: it reaches the workspace's host through
// an in-memory transport (no shared setting changes), or plainly when that workspace is the
// active one, so a one-workspace user's requests are exactly what they were.
import { createContext, createElement, useContext, type ReactNode } from 'react';
import * as api from './api';
import * as daemon from './daemon';
import * as eventSeries from './eventSeries';
import * as eventCopy from './eventCopy';
import * as emoji from './emoji';
import * as giphy from './giphy';
import * as shell from './shell';
import * as fileAccess from './fileAccess';
import { onHost } from './workspaces';

/** Every call of lib/api and lib/daemon, and of the helpers built on them (a series' day
 * edit, an event's copy, the custom emoji map, the GIF search, "Show in folder", opening a
 * stored file), with the
 * same names and types. scripts/test-host-bound.mjs lists the same modules. */
export type HostApi = typeof api & typeof daemon & typeof eventSeries & typeof eventCopy & typeof emoji & typeof giphy & typeof shell & typeof fileAccess;

const modules = [api, daemon, eventSeries, eventCopy, emoji, giphy, shell, fileAccess] as unknown as Record<string, unknown>[];
const lookup = (name: string): unknown => {
  for (const m of modules) if (name in m) return m[name];
  return undefined;
};
// Exports that aren't calls: handed out as they are (a class must stay itself for instanceof).
const NOT_CALLS = new Set<unknown>([daemon.DaemonError, giphy.GifsNotConfigured]);

const plain = new Proxy({}, { get: (_t, name) => (typeof name === 'string' ? lookup(name) : undefined) }) as HostApi;
const bound = new Map<string, HostApi>();

/** The API bound to workspace `ws` (null: whatever is active, as a plain import is). The same
 * object, with the same functions, for the same workspace: safe in effect dependencies. */
export function hostApi(ws: string | null | undefined): HostApi {
  if (!ws) return plain;
  let a = bound.get(ws);
  if (!a) {
    const fns = new Map<string, unknown>();
    a = new Proxy({}, {
      get: (_t, name) => {
        if (typeof name !== 'string') return undefined;
        if (fns.has(name)) return fns.get(name);
        const v = lookup(name);
        const out = typeof v === 'function' && !NOT_CALLS.has(v)
          ? (...args: unknown[]) => onHost(ws, () => (v as (...a: unknown[]) => unknown)(...args))
          : v;
        fns.set(name, out);
        return out;
      },
    }) as HostApi;
    bound.set(ws, a);
  }
  return a;
}

const HostContext = createContext<string | null>(null);

/** Bind everything inside to workspace `ws`: its calls go to that host (useHostApi). */
export function HostScope({ ws, children }: { ws: string | null | undefined; children: ReactNode }) {
  return createElement(HostContext.Provider, { value: ws ?? null }, children);
}

/** The workspace the surrounding <HostScope> names, or null outside one. */
export function useHostWorkspace(): string | null {
  return useContext(HostContext);
}

/** The API bound to the surrounding <HostScope>'s workspace; outside one, the active
 * workspace's, as a plain import. */
export function useHostApi(): HostApi {
  return hostApi(useContext(HostContext));
}
