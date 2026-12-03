// Multi-window support (desktop only). Every extra window is the same built
// app booted with a `?pane=` query — main.tsx routes it to a standalone shell
// instead of the full App. All windows share the profile's localStorage (the workspace
// registry, theme). A task's or a pinned tab's window names its workspace in the URL and
// is bound to it for its life (main.tsx), and so is a whole second app window: it starts on
// the workspace it was opened in, and its own switcher moves only itself.

import { isTauri, isWebClient } from './daemon';
import { getActiveWorkspaceId } from './workspaces';
import { pinWindowLabel, type Pin } from './pinnedTabs.pure';
import { TAB_MODULES } from '../tabs/modules';
import type { FileRef } from './openFile';

/** macOS: the title bar is overlaid on the app (its own bar moves the window) and
 * the traffic lights centre in that bar: the full app's 60px top bar, or a task or
 * pinned tab's 44px strip. Other platforms ignore these. The title still names
 * the window in the Dock and Mission Control. */
async function overlayTitleBar(barHeight: 60 | 44) {
  const { LogicalPosition } = await import('@tauri-apps/api/dpi');
  return {
    titleBarStyle: 'overlay' as const,
    hiddenTitle: true,
    trafficLightPosition: new LogicalPosition(18, barHeight === 60 ? 23 : 15),
  };
}

/** Open a task in its own window (or focus it if it's already open).
 * Returns false when not running in the desktop app. */
export async function openTaskWindow(taskId: number, projectId: number, title?: string, ws = getActiveWorkspaceId()): Promise<boolean> {
  // The window shows the task of workspace `ws` (ids repeat across hosts): in its URL and label.
  const q = `?pane=task&ws=${encodeURIComponent(ws)}&project=${projectId}&task=${taskId}`;
  const label = `task-${ws.replace(/[^a-zA-Z0-9_-]/g, '_')}-${projectId}-${taskId}`;
  // A browser has windows too — the same ?pane= URL in a real popup.
  if (isWebClient()) {
    window.open(q, label, 'width=820,height=860,noopener');
    return true;
  }
  if (!isTauri()) return false;
  const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
  const existing = await WebviewWindow.getByLabel(label);
  if (existing) {
    await existing.setFocus().catch(() => {});
    return true;
  }
  new WebviewWindow(label, {
    url: `index.html${q}`,
    title: title ? `${title} — Ganban` : `Task #${taskId} — Ganban`,
    width: 820,
    height: 860,
    ...(await overlayTitleBar(44)),
  });
  return true;
}

/** A file in its own window (the viewer's "Open in its own window"), so a video plays on while
 * the main window is used. One window per file; a second click focuses it. The window is
 * bound to the file's workspace (main.tsx). */
export async function openFileWindow(f: FileRef): Promise<boolean> {
  const q = new URLSearchParams({ pane: 'file', ws: f.ws, kind: f.kind, id: String(f.id), name: f.name });
  if (f.type) q.set('type', f.type);
  if (f.size != null) q.set('size', String(f.size));
  const label = `file-${f.ws.replace(/[^a-zA-Z0-9_-]/g, '_')}-${f.kind}-${f.id}`;
  if (isWebClient()) return window.open(`?${q}`, label, 'width=960,height=760') !== null;
  if (!isTauri()) return false;
  const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
  const existing = await WebviewWindow.getByLabel(label);
  if (existing) {
    await existing.setFocus().catch(() => {});
    return true;
  }
  new WebviewWindow(label, { url: `index.html?${q}`, title: `${f.name} \u2014 Ganban`, width: 960, height: 760, minWidth: 420, minHeight: 320, ...(await overlayTitleBar(44)) });
  return true;
}

/** A pinned tab in its own window (the pin's "Open in new window"): the project page,
 * alone, opened at that tab. One window per pin; a second click focuses it. A tab module
 * may open its own window instead (`openPinWindow`, src/tabs/modules.ts). The window is
 * bound to the pin's workspace (main.tsx), whatever is active elsewhere. */
export async function openPinnedTabWindow(pin: Pin, title: string): Promise<boolean> {
  const own = TAB_MODULES.find((m) => m.id === pin.tab)?.openPinWindow?.(pin);
  if (own) return own;
  const q = new URLSearchParams({ pane: 'tab', ws: pin.ws, project: String(pin.project), tab: pin.tab });
  if (pin.sub) q.set('sub', pin.sub);
  const label = pinWindowLabel(pin);
  if (isWebClient()) return window.open(`?${q}`, label, 'width=1280,height=860') !== null;
  if (!isTauri()) return false;
  const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
  const existing = await WebviewWindow.getByLabel(label);
  if (existing) {
    await existing.setFocus().catch(() => {});
    return true;
  }
  new WebviewWindow(label, { url: `index.html?${q}`, title: `${title} \u2014 Ganban`, width: 1280, height: 860, minWidth: 800, minHeight: 560, ...(await overlayTitleBar(44)) });
  return true;
}

/** A whole second Ganban window — put the board in one, quizzes in another.
 * Labels are unique so any number can coexist. */
export async function openAppWindow(): Promise<boolean> {
  if (isWebClient()) {
    window.open(window.location.pathname, `ganban-${Date.now()}`, 'width=1280,height=820,noopener');
    return true;
  }
  if (!isTauri()) return false;
  const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
  new WebviewWindow(`extra-${Date.now()}`, {
    // It names its workspace, so main.tsx binds it: the main window's switches don't move it.
    url: `index.html?ws=${encodeURIComponent(getActiveWorkspaceId())}`,
    title: 'Ganban',
    width: 1280,
    height: 820,
    ...(await overlayTitleBar(60)),
  });
  return true;
}
