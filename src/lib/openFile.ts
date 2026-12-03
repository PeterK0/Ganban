// Open a file inside Ganban: the one entry every place that lists a file calls (the Files
// tab, a task's or an event's files, a /files/<id> link in a description or a comment).
//
// A file opens in the side pane, where a task opens (DetailPane's `file` target):
// - inside a pane already (a task's Files in its side pane), in that pane, so its back
//   returns to the task (<FileOpener>, which DetailPane provides);
// - elsewhere, in the app's side pane over the view (App listens: onOpenFile);
// - in a window with neither (a task's own window), in a window of its own.
// It sends nothing itself: the viewer reads the file from its own workspace's host.
import { createContext, createElement, useCallback, useContext, useRef, type ReactNode } from 'react';
import { useHostWorkspace } from './hostApi';
import { getActiveWorkspaceId } from './workspaces';

/** Where a file is stored: a project's own file, a task attachment, an event's file. */
export type FileOrigin = 'project' | 'attachment' | 'event';

/** A file to open: enough to read it from its own host and choose its renderer. */
export interface FileRef {
  /** The workspace it belongs to (its host). */
  ws: string;
  kind: FileOrigin;
  id: number;
  name: string;
  type?: string | null;
  /** Bytes, when the list knows it. */
  size?: number | null;
}

/** The host route of a file's bytes. */
export function filePath(f: Pick<FileRef, 'kind' | 'id'>): string {
  return f.kind === 'project' ? `/projects/files/${f.id}/download` : f.kind === 'event' ? `/event-files/${f.id}` : `/files/${f.id}`;
}

/** The stack key of a file: ids repeat across kinds and hosts. */
export function fileKey(f: FileRef): string {
  return `${f.ws}:${f.kind}:${f.id}`;
}

type Opener = (f: FileRef) => void;
const listeners = new Set<Opener>();

/** The app's side pane takes the files opened outside a pane. Returns the unsubscribe. */
export function onOpenFile(fn: Opener): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** Open `f` in the app's side pane, or (no app here: a task's window) in its own window. */
export function openFile(f: FileRef): void {
  const last = [...listeners].pop();
  if (last) return last(f);
  void import('./windows').then((w) => w.openFileWindow(f));
}

const OpenerContext = createContext<Opener | null>(null);

/** Files opened inside open in `open` (DetailPane: its own stack). */
export function FileOpener({ open, children }: { open: Opener; children: ReactNode }) {
  return createElement(OpenerContext.Provider, { value: open }, children);
}

/** Open a file from here: in the surrounding pane, else the app's side pane. A ref without a
 * workspace takes the surrounding <HostScope>'s, else the active one. The same function for
 * the component's life (safe in a memo's dependencies). */
export function useOpenFile(): (f: Omit<FileRef, 'ws'> & { ws?: string | null }) => void {
  const here = useRef({ inPane: null as Opener | null, scoped: null as string | null });
  here.current = { inPane: useContext(OpenerContext), scoped: useHostWorkspace() };
  return useCallback((f) => {
    const { inPane, scoped } = here.current;
    const ref: FileRef = { ...f, ws: f.ws || scoped || getActiveWorkspaceId() };
    (inPane ?? openFile)(ref);
  }, []);
}
