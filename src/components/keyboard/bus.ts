// What the keyboard layer asks of the app shell: it lives outside App (one per window), so it
// asks by window events, which a window without that part (a task's own window) doesn't hear.

/** `g h`, `g p`…: App shows that view, if this user has it. */
export const GOTO_VIEW = 'ganban:goto-view';
export type GotoTarget = 'home' | 'projects' | 'events' | 'atlas' | 'assistant' | 'contacts' | 'reports' | 'finance' | 'bin';
export const GOTO_TARGETS: readonly GotoTarget[] = ['home', 'projects', 'events', 'atlas', 'assistant', 'contacts', 'reports', 'finance', 'bin'];
export const gotoView = (to: GotoTarget): void => void window.dispatchEvent(new CustomEvent<GotoTarget>(GOTO_VIEW, { detail: to }));

// The views this user has (App says, as its rail modules load): the list of shortcuts shows a
// go-to key only for those. None in a window without the app's views (a task's own window).
let gotoViews: readonly GotoTarget[] = [];
const viewListeners = new Set<() => void>();
export const setGotoViews = (views: readonly GotoTarget[]): void => {
  if (views.length === gotoViews.length && views.every((v, i) => v === gotoViews[i])) return;
  gotoViews = views;
  viewListeners.forEach((l) => l());
};
export const getGotoViews = (): readonly GotoTarget[] => gotoViews;
export const subscribeGotoViews = (l: () => void): (() => void) => {
  viewListeners.add(l);
  return () => void viewListeners.delete(l);
};

/**
 * `s` then a letter: the open task editor (marked `data-task-editor`) hears this event on its
 * own element, changes its status as its Status select would, saves, and sets `done`.
 */
export const SET_STATUS = 'ganban:set-status';
export type StatusName = 'To Do' | 'In Progress' | 'Done' | 'Blocked';
export interface SetStatus {
  status: StatusName;
  /** Set by the editor that took it; still false when it couldn't (a task still opening). */
  done: boolean;
}

/** `/`: the search opens, as Cmd/Ctrl+K opens it. */
export const OPEN_SEARCH = 'ganban:open-search';
export const openSearch = (): void => void window.dispatchEvent(new Event(OPEN_SEARCH));

/** `?`, and a link from anywhere: the list of shortcuts in a dialog. */
export const OPEN_SHORTCUTS = 'ganban:open-shortcuts';
export const openShortcuts = (): void => void window.dispatchEvent(new Event(OPEN_SHORTCUTS));

/**
 * The mark on a task's or an event's row in a list (`J`/`K` step through them, in the order
 * shown), and on the side pane showing one (`data-open-item`). `ws` tells apart the same id on
 * two hosts (Home shows several).
 */
export const itemMark = (kind: 'task' | 'event', id: number, ws?: string | null): { 'data-item': string; 'data-ws': string } => ({
  'data-item': `${kind}:${id}`,
  'data-ws': ws ?? '',
});
