// Multi-workspace registry (Epoch K / K2 — docs/design/CollaborativeProjects.md).
//
// The desktop app can hold MANY workspaces at once: its embedded local daemon
// ('local') plus N attached remote hosts. This is the data model under the
// merged project view. K2 is DESKTOP-ONLY — mobile and web are single-host
// thin clients (their host is the one they enrolled against / their origin) and
// never touch this registry.
//
// STAGE A keystone: the "active workspace" WRITES THROUGH to the legacy
// connection settings (the daemon URL, device token and transport mode that
// lib/daemon.ts keeps). A plain call goes to whichever workspace is active.
// The registry is the durable list; the settings mirror whichever workspace is
// active. Calls that must reach one workspace name it instead: workspaceData's
// call(ws, …) for fan-out, hostApi / onHost for an editor bound to its item's
// workspace, and bindWindowToWorkspace for a window bound to one for its life.

import {
  getDaemonBaseUrl,
  setDaemonBaseUrl,
  getDeviceToken,
  setDeviceToken,
  getTransportMode,
  setTransportMode,
  isTauri,
  isMobilePlatform,
  isWebClient,
  withTransport,
  isPinned,
  bindWindowTransport,
  sharedTransport,
  GONE_MESSAGE,
  type Transport,
} from './daemon';
import { LOCAL_ID, stableRemoteId, planMigration, type Workspace } from './workspaces.pure';

export { LOCAL_ID, planMigration, stableRemoteId };
export type { Workspace };

const REMOTES_KEY = 'ganban-workspaces'; // JSON array of remote Workspace
const ACTIVE_KEY = 'ganban-active-workspace'; // active workspace id
const LOCAL_URL_KEY = 'ganban-local-url'; // remembered loopback URL for 'local'
const MIGRATED_KEY = 'ganban-workspaces-migrated';

/** Multi-workspace only applies to the installed desktop app. */
export function workspacesEnabled(): boolean {
  return isTauri() && !isMobilePlatform() && !isWebClient();
}

function readRemotes(): Workspace[] {
  try {
    const raw = localStorage.getItem(REMOTES_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((w): w is Workspace => w && typeof w.id === 'string' && w.kind === 'remote');
  } catch {
    return [];
  }
}

function writeRemotes(remotes: Workspace[]): void {
  localStorage.setItem(REMOTES_KEY, JSON.stringify(remotes));
}

/** The synthesized local workspace (its loopback URL is remembered separately
 * so it survives while a remote workspace owns the active globals). The
 * fallback to the live global only counts when it's actually a loopback
 * address — otherwise activating local would leave a REMOTE url in the global
 * (tokenless off-box pulse leak until loopback discovery heals it). */
function localWorkspace(): Workspace {
  // A browser client is SERVED by its host, so that host is its one workspace
  // — the page origin, not a remembered loopback from some other machine.
  if (isWebClient()) {
    const origin = typeof window !== 'undefined' ? window.location.origin : null;
    return { id: LOCAL_ID, label: 'This host', kind: 'local', url: origin, token: null };
  }
  const remembered = localStorage.getItem(LOCAL_URL_KEY);
  // The shared setting itself: a bound window's own transport is built from this function.
  const live = sharedTransport().url;
  const liveLoopback = live && /^https?:\/\/(127\.0\.0\.1|localhost)/i.test(live) ? live : null;
  return { id: LOCAL_ID, label: 'This machine', kind: 'local', url: remembered || liveLoopback, token: null };
}

/** All workspaces, local first. */
export function listWorkspaces(): Workspace[] {
  return [localWorkspace(), ...readRemotes()];
}

export function getWorkspace(id: string): Workspace | null {
  return listWorkspaces().find((w) => w.id === id) ?? null;
}

/** The workspace this window is bound to for its whole life (bindWindowToWorkspace), or
 * null: the main window, which follows the shared active workspace. */
let boundWs: string | null = null;

export function getActiveWorkspaceId(): string {
  return boundWs ?? (localStorage.getItem(ACTIVE_KEY) || LOCAL_ID);
}

export function getActiveWorkspace(): Workspace {
  return getWorkspace(getActiveWorkspaceId()) ?? localWorkspace();
}

/** How calls reach a workspace's host: the same settings applyWorkspaceTransport writes
 * for the active one, kept in memory. */
export function transportOf(ws: Workspace): Transport {
  if (ws.kind === 'remote') return { url: ws.url, token: ws.token, mode: 'online' };
  // A browser's one workspace is its host, reached with this device's token.
  if (isWebClient()) return { url: ws.url, token: sharedTransport().token, mode: 'online' };
  return { url: ws.url, token: null, mode: 'local' };
}

/** A workspace that's no longer connected: calls through it are refused, never sent elsewhere. */
const GONE: Transport = { url: null, token: null, mode: 'online', gone: true };

/** Repoint the live connection globals at a workspace WITHOUT changing which
 * workspace is persistently "active". Used by setActiveWorkspace (and
 * removeWorkspace's fall-back to local). */
function applyWorkspaceTransport(ws: Workspace): void {
  if (ws.kind === 'remote') {
    setDaemonBaseUrl(ws.url ?? '');
    setDeviceToken(ws.token);
    setTransportMode('online');
  } else if (isWebClient()) {
    // A browser's "local" workspace IS its host (the page origin), and this
    // device's token is its only credential — leave it exactly where it is.
    // Clearing it here (the Tauri-loopback logic below) signed the browser
    // out the moment a project was opened: the next /invoke went out without
    // a bearer, 401'd, and the client dropped the token for good.
    setDaemonBaseUrl(ws.url ?? '');
  } else {
    // Local: data flows through Tauri invoke; the loopback URL still serves the
    // daemon-only surfaces (chat/AI/tabs/SSE). No token — loopback is owner.
    setDaemonBaseUrl(ws.url ?? '');
    setDeviceToken(null);
    setTransportMode('local');
  }
}

/** Point the live connection globals at a workspace AND make it the persistent
 * active workspace. Every existing call site reads those globals, so this is
 * what actually reroutes the app (e.g. on project selection). */
export function setActiveWorkspace(id: string): void {
  const ws = getWorkspace(id) ?? localWorkspace();
  const from = getActiveWorkspaceId();
  if (from !== ws.id) for (const fn of [...switchListeners]) fn(from, ws.id);
  if (boundWs) {
    // A bound window moves itself only: the shared setting belongs to the main window.
    boundWs = ws.id;
  } else {
    localStorage.setItem(ACTIVE_KEY, ws.id);
    applyWorkspaceTransport(ws);
  }
  if (from !== ws.id) for (const fn of [...switchedListeners]) fn(from, ws.id);
}

/** Bind this window to workspace `id` for its whole life (a task window, a pinned tab's
 * window, a second app window): every call it makes goes to that host, read from the registry in memory, and
 * nothing another window makes active changes it. Desktop only: a browser has one host. */
export function bindWindowToWorkspace(id: string): void {
  if (!workspacesEnabled()) return;
  boundWs = id;
  bindWindowTransport(() => {
    const ws = getWorkspace(boundWs ?? id);
    return ws ? transportOf(ws) : GONE;
  });
}

/** The workspace a window is bound to as it boots, from its URL: a task's, a pinned tab's or
 * a file's window (`?pane=task|tab|file`) the one it names, else the one active as it opens; a second app
 * window (`?ws=` and no pane) the one it was opened in. The main window: none (null), it
 * follows the shared active workspace and is the only window that changes it. */
export function windowWorkspace(params: URLSearchParams): string | null {
  const pane = params.get('pane');
  const ws = params.get('ws');
  if (pane === 'task' || pane === 'tab' || pane === 'file') return ws || getActiveWorkspaceId();
  return pane ? null : ws || null;
}

const switchedListeners = new Set<(from: string, to: string) => void>();

/** Hear the active workspace changed (after the transport moved): views that show which
 * workspace is active, or read from it, refresh. Returns the unsubscribe. */
export function onWorkspaceSwitched(fn: (from: string, to: string) => void): () => void {
  switchedListeners.add(fn);
  return () => {
    switchedListeners.delete(fn);
  };
}

/** Run `send` with its requests sent to workspace `id`'s host, in memory: the shared
 * setting other windows read is never touched. `send` must create its request at once, as
 * every lib/api and lib/daemon call does (a function that sends more after an await takes
 * its host at entry: daemon.ts hostNow). No `id`, or the active one: just `send`. A
 * workspace that's gone: every request is refused. */
export function onHost<T>(id: string | null | undefined, send: () => T): T {
  // A plain call goes to the active workspace's host (a browser's always to the host that
  // served it), unless it runs inside a call pinned to another one.
  if (!id) return send();
  if (id === (isWebClient() ? LOCAL_ID : getActiveWorkspaceId()) && !isPinned()) return send();
  const ws = getWorkspace(id);
  return withTransport(ws ? transportOf(ws) : GONE, send);
}

export { GONE_MESSAGE };

const switchListeners = new Set<(from: string, to: string) => void>();

/** Hear the active workspace about to change, while calls still go to the old host: an
 * editor showing the old host's item starts its save here (a request starts at once), so
 * the save doesn't land on the new host. Returns the unsubscribe. */
export function onWorkspaceSwitch(fn: (from: string, to: string) => void): () => void {
  switchListeners.add(fn);
  return () => {
    switchListeners.delete(fn);
  };
}

// (runInWorkspace removed in K2 Stage C — all cross-workspace work now uses
// explicit per-host handles via invokeOnHost/workspaceData, so nothing diverts
// the global transport. setActiveWorkspace remains the only intentional repoint,
// driven by selection.)

/** main.tsx feeds the discovered loopback URL here. Kept distinct from the
 * active globals so a remote-active session doesn't forget where local lives. */
export function setLocalUrl(url: string): void {
  localStorage.setItem(LOCAL_URL_KEY, url);
  // The shared setting follows only the shared active workspace (not a bound window's).
  if ((localStorage.getItem(ACTIVE_KEY) || LOCAL_ID) === LOCAL_ID) setDaemonBaseUrl(url);
}

/** Register (or update) a remote workspace. Returns its id. De-dupes by URL. */
export function addRemoteWorkspace(opts: { url: string; token: string; label?: string }): string {
  const url = opts.url.replace(/\/+$/, '');
  const id = stableRemoteId(url);
  const remotes = readRemotes().filter((w) => w.id !== id);
  let label = opts.label?.trim();
  if (!label) {
    try {
      label = new URL(url).hostname;
    } catch {
      label = url;
    }
  }
  remotes.push({ id, label, kind: 'remote', url, token: opts.token });
  writeRemotes(remotes);
  return id;
}

/** Forget a remote workspace. If it was active, fall back to local. */
export function removeWorkspace(id: string): void {
  if (id === LOCAL_ID) return; // local is intrinsic
  writeRemotes(readRemotes().filter((w) => w.id !== id));
  if (getActiveWorkspaceId() === id) setActiveWorkspace(LOCAL_ID);
}

/** Run the one-time migration from the legacy single-connection globals into
 * the registry. Safe to call on every launch (idempotent). Desktop-only. */
export function migrateWorkspaces(): void {
  if (!workspacesEnabled()) return;
  const plan = planMigration({
    migrated: localStorage.getItem(MIGRATED_KEY) === '1',
    transportMode: getTransportMode(),
    daemonUrl: getDaemonBaseUrl(),
    token: getDeviceToken(),
  });
  if (!plan) return;
  if (plan.seedRemote) {
    const id = addRemoteWorkspace(plan.seedRemote);
    localStorage.setItem(ACTIVE_KEY, id);
  } else {
    localStorage.setItem(ACTIVE_KEY, plan.active);
    if (plan.localUrl) localStorage.setItem(LOCAL_URL_KEY, plan.localUrl);
  }
  localStorage.setItem(MIGRATED_KEY, '1');
}
