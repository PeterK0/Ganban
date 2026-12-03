import { useEffect, useRef } from 'react';
import { getActiveWorkspaceId, onWorkspaceSwitch, setActiveWorkspace } from '../lib/workspaces';
import { useDetailStack, type DetailStackOptions, type DetailTarget } from './useDetailStack';

/** The workspace an item of a pane belongs to. Every workspace's lists tag their items
 * (lib/workspaceData); an untagged one (a linked item an editor opened) came from the active
 * host, so null: it stays where it is. */
export function targetWorkspace(t: DetailTarget): string | null {
  // A file is read from its own host whatever is active (the viewer binds to `file.ws`).
  if (t.kind === 'day' || t.kind === 'file') return null;
  const item = t.kind === 'task' ? t.task : t.kind === 'event' ? t.event : t.project;
  return item.workspaceId ?? null;
}

/**
 * A detail pane that shows items of several workspaces (Home's). Its editors read and write
 * through the active workspace's host, and ids repeat across hosts, so:
 * - showing another workspace's item (an open, back/forward, an app back/forward) makes that
 *   workspace active first;
 * - when the active workspace changes, the pane's task starts its save while calls still go to
 *   its own host (`flush`, for DetailPane), and a switch made elsewhere closes the pane.
 */
export function useHostBoundPane(opts: DetailStackOptions) {
  const flush = useRef<(() => Promise<void>) | null>(null);
  const following = useRef(false);
  /** The host the pane's item was read from. */
  const paneWs = useRef<string | null>(null);
  const detail = useDetailStack({
    ...opts,
    beforeShow: (t) => {
      const ws = targetWorkspace(t);
      if (ws && ws !== getActiveWorkspaceId()) {
        following.current = true;
        try {
          setActiveWorkspace(ws);
        } finally {
          following.current = false;
        }
      }
      paneWs.current = getActiveWorkspaceId();
    },
  });
  const detailRef = useRef(detail);
  detailRef.current = detail;

  useEffect(
    () =>
      onWorkspaceSwitch((_from, to) => {
        const cur = detailRef.current.current;
        if (!cur || cur.kind === 'day' || cur.kind === 'file' || paneWs.current === to) return;
        if (cur.kind === 'task') flush.current?.().catch((e) => console.warn('Save on workspace switch failed:', e));
        if (!following.current) detailRef.current.close();
      }),
    []
  );

  return { detail, flush };
}
