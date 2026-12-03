// The DOM side of the keyboard layer: where leap looks (its scope), what it labels (targets),
// what a pick does (what a click would), which area the scroll keys move, and the facts that
// decide whether a key belongs to a field. The rules themselves are pure (lib/leap.pure.ts,
// lib/keymap.pure.ts).
//
// Marks other components use:
// - `data-leap` on a row or card that is a `div` with a click handler: a target, one per row
//   (what's inside it is not). Its value, when set, is the target's name (else its text).
// - `data-leap-quiet` on a read-out that does little (the top bar's counts, host stats, clock) or a
//   pure collapse toggle: not a target, so the labels stay calm (Tab still reaches it).
// - `data-leap-inner` with `data-leap`: a target whose inside keeps targets of its own (the task's
//   description: its label starts editing, its links stay links).
// - `data-side-pane` on a task or event docked beside a list (DetailPane): leap's "here" when
//   no other pane was chosen. `data-kb-pane="sidebar"` on the sidebar and `data-kb-main` on the
//   content are the other panes Ctrl+w moves between; the one you're in has `data-kb-here`.
// - `data-dismiss` on a popover's click-away backdrop: what's behind it is still labelled, and
//   a leap there or a go-to key presses the backdrop first, as a click away would. Not while
//   the page holds an unsent edit in a popover (`data-unsent`): that popover stays.
// - `data-title-inset` on a bar whose left end holds the window's own controls (the Mac's
//   traffic lights): no label goes there.
// - `data-leap-skip` on what leap must not look into: canvases (the Atlas map, the Oracle
//   canvas, PDF pages).
// - `data-own-keys` on a view with its own single keys (the Oracle canvas): no single key acts
//   while the focus is in it.
// - `data-own-esc` on a field whose Esc is its own (the search box): Esc there does what it did.
// - `data-kb="save" | "timer" | "new-task" | "editor-toggle" | "pane-close"` on the buttons
//   Cmd/Ctrl+Enter, `t`, `n`, `e` and Ctrl+w c press.
// - `data-kb-main` on the main content: the scroll keys' area when nothing else is.

import type { TypingFacts } from '../../lib/keymap.pure';
import type { PaneId, Rect } from '../../lib/leap.pure';
import { mainScroller, revealElement, shownRect } from '../../lib/scrollView';
import { letterBox, revealLetter } from './vim/caret';

export interface Target {
  el: HTMLElement;
  name: string;
  rect: DOMRect;
  /** Where its text or glyph is: a label inside the target keeps clear of it (lib/leap.pure placeLabels). */
  ink: Rect;
  /** 0: the app's controls; 1: the data shown (rows, cards, links), which choose their labels after. */
  tier: number;
}

const TARGETS = [
  'a[href]', 'button', 'input:not([type="hidden"])', 'select', 'textarea', '[contenteditable=""]', '[contenteditable="true"]',
  '[role="button"]', '[role="tab"]', '[role="switch"]', '[role="checkbox"]', '[role="radio"]', '[role="link"]',
  '[role="menuitem"]', '[role="option"]', 'summary', '[data-leap]',
].join(', ');

const shown = (el: Element): boolean => {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth;
};

/** Where leap and the scroll keys look: the topmost dialog, an open menu, the search's pane, else the window. */
export function scopeRoot(): HTMLElement {
  const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[aria-modal="true"]')).filter(shown);
  if (dialogs.length) return dialogs[dialogs.length - 1];
  const menus = Array.from(document.querySelectorAll<HTMLElement>('[role="menu"]')).filter(shown);
  if (menus.length) return menus[menus.length - 1];
  const pane = document.querySelector<HTMLElement>('[data-search-pane]');
  if (pane && shown(pane)) return pane;
  return document.body;
}

/**
 * Where leap looks: "f: here, f f: everywhere". Here is the innermost open thing: a dialog, an
 * open menu, the search's pane; else the pane you're in (herePane: the one Ctrl+w moved to, or
 * a task or event pane docked beside a list); with none, the window. `wide` (the leader pressed
 * twice) leaves a pane or the search's pane for the whole window; a dialog or a menu stays,
 * since nothing behind it can be used. `exclude`: a part of the root that isn't here (the
 * docked pane, when here is the content around it).
 */
export function leapRoot(wide: boolean): { root: HTMLElement; exclude: HTMLElement | null; canWiden: boolean } {
  const root = scopeRoot();
  if (root !== document.body) {
    const pane = root.matches('[data-search-pane]');
    return { root: pane && wide ? document.body : root, exclude: null, canWiden: pane && !wide };
  }
  if (wide) return { root, exclude: null, canWiden: false };
  const here = herePane();
  return here ? { root: here.el, exclude: here.exclude, canWiden: true } : { root, exclude: null, canWiden: false };
}

const clean = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);

function labelledBy(el: Element): string {
  const ids = el.getAttribute('aria-labelledby');
  if (!ids) return '';
  return clean(ids.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' '));
}

const isField = (el: Element): boolean =>
  el instanceof HTMLTextAreaElement ||
  el instanceof HTMLSelectElement ||
  (el instanceof HTMLElement && el.isContentEditable) ||
  (el instanceof HTMLInputElement && !/^(checkbox|radio|button|submit|reset|image|range|color|file)$/.test(el.type));

/** The label shown just before a field that isn't tied to it (a `g-flbl` above a select). */
function labelBefore(el: Element): string {
  let n: Element | null = el;
  for (let depth = 0; n && depth < 3; depth++, n = n.parentElement) {
    const prev = n.previousElementSibling;
    if (prev && prev.matches('label, .g-flbl')) return clean(prev.textContent);
    if (prev) return '';
  }
  return '';
}

/** A target's name: its visible text, else its tooltip or accessible name. A field's is its label. */
export function nameOf(el: HTMLElement): string {
  const mark = el.getAttribute('data-leap');
  if (mark && mark !== 'true') return clean(mark);
  if (isField(el)) {
    const lab = (el as HTMLInputElement).labels?.[0]?.textContent;
    return (
      clean(lab) || labelledBy(el) || clean(el.getAttribute('aria-label')) || labelBefore(el) || clean(el.getAttribute('placeholder')) || clean(el.title)
    );
  }
  const text = clean(el.textContent);
  const tip = clean(el.title) || labelledBy(el) || clean(el.getAttribute('aria-label'));
  // A glyph for text ("B", "✕", "</>"): its tooltip says what it is.
  if (tip && (text.match(/[a-z]/gi)?.length ?? 0) < 3) return tip;
  return text || tip;
}

/** Not shown: transparent or hidden (what only shows on hover), up to a few levels up. */
function faded(el: HTMLElement, root: HTMLElement, cache: Map<Element, boolean>): boolean {
  let n: HTMLElement | null = el;
  for (let depth = 0; n && n !== root && depth < 5; depth++, n = n.parentElement) {
    let v = cache.get(n);
    if (v === undefined) {
      const cs = getComputedStyle(n);
      v = cs.opacity === '0' || cs.visibility === 'hidden';
      cache.set(n, v);
    }
    if (v) return true;
  }
  return false;
}

/** What's on top at a point, looking through a popover's click-away backdrop (`data-dismiss`). */
function topAt(x: number, y: number): Element | null {
  const hit = document.elementFromPoint(x, y);
  if (!hit || !hit.hasAttribute('data-dismiss')) return hit;
  return document.elementsFromPoint(x, y).find((h) => !h.hasAttribute('data-dismiss')) ?? null;
}

/** Whether `el` is what's on top at a point inside it (not covered by something else). */
function onTop(el: HTMLElement, x: number, y: number): boolean {
  const hit = topAt(x, y);
  return !!hit && (hit === el || el.contains(hit) || (hit instanceof HTMLLabelElement && hit.control === el));
}

/**
 * Everything in the scope one could click or type into, in document order: not disabled, not
 * covered, not off screen, not only shown on hover, not in a canvas, and inside a marked row
 * only the row.
 */
export function collectTargets(root: HTMLElement = scopeRoot(), exclude: HTMLElement | null = null): Target[] {
  const out: Target[] = [];
  const cache = new Map<Element, boolean>();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  for (const el of Array.from(root.querySelectorAll<HTMLElement>(TARGETS))) {
    if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') continue;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4 || r.bottom <= 0 || r.right <= 0 || r.top >= vh || r.left >= vw) continue;
    if (el.hasAttribute('data-leap-quiet') || el.closest('[data-leap-skip], [aria-hidden="true"], [inert]')) continue;
    if (exclude?.contains(el)) continue;
    const row = el.parentElement?.closest('[data-leap]:not([data-leap-inner])');
    if (row && root.contains(row)) continue;
    // Clip to the window, then test the middle of what shows (and a point near its start).
    const x0 = Math.max(r.left, 0), x1 = Math.min(r.right, vw), y0 = Math.max(r.top, 0), y1 = Math.min(r.bottom, vh);
    const cy = (y0 + y1) / 2;
    if (!onTop(el, (x0 + x1) / 2, cy) && !onTop(el, x0 + Math.min(8, (x1 - x0) / 2), cy)) continue;
    if (faded(el, root, cache)) continue;
    out.push({ el, name: nameOf(el), rect: r, ink: inkOf(el, r), tier: el.hasAttribute('data-leap') || el.matches('a[href]') ? 1 : 0 });
  }
  return out;
}

/** Where a target's text or glyph is: its contents' box, or a field's box inside its padding. */
function inkOf(el: HTMLElement, r: DOMRect): Rect {
  const whole = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  if (isField(el) || el instanceof HTMLSelectElement || !el.firstChild) {
    const cs = getComputedStyle(el);
    const px = (v: string) => parseFloat(v) || 0;
    return {
      left: r.left + px(cs.paddingLeft) + px(cs.borderLeftWidth),
      top: r.top + px(cs.paddingTop) + px(cs.borderTopWidth),
      right: r.right - px(cs.paddingRight) - px(cs.borderRightWidth),
      bottom: r.bottom - px(cs.paddingBottom) - px(cs.borderBottomWidth),
    };
  }
  const range = document.createRange();
  range.selectNodeContents(el);
  const c = range.getBoundingClientRect();
  if (c.width <= 0 || c.height <= 0) return whole;
  return { left: Math.max(c.left, r.left), top: Math.max(c.top, r.top), right: Math.min(c.right, r.right), bottom: Math.min(c.bottom, r.bottom) };
}

/** Whether a point is on text or a picture of `hit` (the topmost element there), not on its empty space. */
function inked(hit: Element, x: number, y: number): boolean {
  if (hit.matches('img, svg, svg *, canvas, video, input, textarea, select, [contenteditable], [role="img"]')) return true;
  for (const n of Array.from(hit.childNodes)) {
    if (n.nodeType !== Node.TEXT_NODE || !n.textContent?.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    for (const r of Array.from(range.getClientRects())) if (x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 1 && y <= r.bottom + 1) return true;
  }
  return false;
}

/**
 * Whether a label's box beside `el` covers nothing of the page's: at its middle and corners
 * there is nothing, something holding `el` (its toolbar, its list), or the empty part of
 * something else (no text, picture or field there).
 */
export function freeBeside(el: HTMLElement, b: Rect): boolean {
  const points: [number, number][] = [
    [(b.left + b.right) / 2, (b.top + b.bottom) / 2],
    [b.left + 2, b.top + 2],
    [b.right - 2, b.top + 2],
    [b.left + 2, b.bottom - 2],
    [b.right - 2, b.bottom - 2],
  ];
  return points.every(([x, y]) => {
    const hit = topAt(x, y);
    return !hit || hit.contains(el) || !inked(hit, x, y);
  });
}

/** The click-away backdrops shown (`data-dismiss`), topmost last. */
const backdrops = (): HTMLElement[] => Array.from(document.querySelectorAll<HTMLElement>('[data-dismiss]')).filter(shown);

/** An unsent edit in a popover (`data-unsent`): a keyboard's press away keeps that popover open. */
const unsent = (): boolean => Array.from(document.querySelectorAll('[data-unsent]')).some(shown);

/**
 * A press away from every open popover and menu, as a mouse's would be: the backdrops are
 * pressed, and a press on the page (`at`, else the body) reaches their outside-press listeners.
 * Popovers holding an unsent edit stay (data-unsent): the press keeps their text.
 */
export function pressAway(at: HTMLElement | null = null): void {
  if (unsent()) return;
  const covered = at ? backdrops().filter((b) => topAtIs(b, at)) : backdrops();
  for (const b of covered.reverse()) b.click();
  if (!at) pressDown(document.body);
}

/** Whether a backdrop is what covers `el` (so `el` lies behind its popover). */
function topAtIs(backdrop: HTMLElement, el: HTMLElement): boolean {
  const r = el.getBoundingClientRect();
  const x = (Math.max(r.left, 0) + Math.min(r.right, window.innerWidth)) / 2;
  const y = (Math.max(r.top, 0) + Math.min(r.bottom, window.innerHeight)) / 2;
  return document.elementFromPoint(x, y) === backdrop;
}

/**
 * The mouse's press and release on `el`, as a click starts: popovers listening on the document
 * for a press outside them close. Mouse events only: a pointer press would start the drags that
 * cards and pinned tabs begin on `pointerdown`.
 */
function pressDown(el: HTMLElement): void {
  const r = el.getBoundingClientRect();
  const init = { bubbles: true, cancelable: true, composed: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0, buttons: 1, view: window };
  el.dispatchEvent(new MouseEvent('mousedown', init));
  el.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }));
}

/**
 * Do what a click would: a field gets the cursor, anything else is pressed. A press comes first,
 * so a popover the target lies outside closes as it would for the mouse (behind a click-away
 * backdrop: the backdrop is pressed first).
 */
export function activate(el: HTMLElement): void {
  pressAway(el);
  if (!el.isConnected) return;
  // A popover holding an unsent edit keeps it: no press reaches its outside listener, unless
  // the target is in that edit.
  if (!unsent() || el.closest('[data-unsent]')) pressDown(el);
  if (!el.isConnected) return;
  if (el instanceof HTMLSelectElement) {
    // A click opens its list.
    el.focus();
    try {
      (el as HTMLSelectElement & { showPicker?: () => void }).showPicker?.();
    } catch {
      /* no picker from script here: arrows and letters still choose */
    }
    return;
  }
  if (isField(el)) {
    el.focus();
    if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && typeof el.selectionStart === 'number') {
      try {
        const end = el.value.length;
        el.setSelectionRange(end, end);
      } catch {
        /* an input type with no caret (email, number) */
      }
    }
    return;
  }
  // Focus first (so Tab and Enter go on from here); a dialog it opens takes the focus after.
  if (el.tabIndex >= 0 || el.matches('a[href], button, input, select, summary')) el.focus({ preventScroll: true });
  el.click();
}

// ----- typing -----

export function typingFacts(e: KeyboardEvent): TypingFacts {
  const a = (document.activeElement as HTMLElement | null) ?? document.body;
  return {
    isComposing: e.isComposing,
    imeKey: e.keyCode === 229,
    repeat: e.repeat,
    metaKey: e.metaKey,
    ctrlKey: e.ctrlKey,
    altKey: e.altKey,
    tag: a.tagName,
    type: a instanceof HTMLInputElement ? a.type : undefined,
    editable: a.isContentEditable,
    inMenu: !!a.closest('[role="menu"], [role="listbox"], [role="combobox"][aria-expanded="true"]'),
    ownKeys: !!a.closest('[data-own-keys]'),
  };
}

/**
 * Esc in a field with the switch on: leave the field and do nothing else (the text stays). Not
 * while an IME composes, a field's own list is open, or the field keeps Esc for itself.
 */
export function escLeavesField(e: KeyboardEvent): boolean {
  if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;
  const a = document.activeElement as HTMLElement | null;
  if (!a || !isField(a)) return false;
  if (a.getAttribute('aria-expanded') === 'true' || a.closest('[data-own-esc], [role="listbox"], [role="menu"]')) return false;
  return true;
}

/** Leave the field: the focus goes to its dialog or pane (so Tab stays there), else the page. */
export function leaveField(): void {
  const a = document.activeElement as HTMLElement | null;
  if (!a) return;
  const holder = a.parentElement?.closest<HTMLElement>('[role="dialog"][tabindex], [data-search-pane]');
  a.blur();
  if (holder) {
    if (!holder.hasAttribute('tabindex')) holder.tabIndex = -1;
    holder.focus({ preventScroll: true });
  }
}

// ----- scrolling -----

function scrollable(el: Element | null, stop: Element | null): HTMLElement | null {
  for (let n = el instanceof HTMLElement ? el : el?.parentElement ?? null; n && n !== stop?.parentElement; n = n.parentElement) {
    if (n.scrollHeight > n.clientHeight + 1) {
      const oy = getComputedStyle(n).overflowY;
      if (oy === 'auto' || oy === 'scroll') return n;
    }
  }
  return null;
}

/**
 * The area the scroll keys move: where the last leap or the focus was, in the pane you're in
 * (herePane) if any; else that pane's (or the main content's) scrolling area.
 */
export function scrollArea(last: HTMLElement | null): HTMLElement | null {
  const scope = scopeRoot();
  const here = scope === document.body ? herePane() : null;
  const root = here?.el ?? scope;
  const from = [last, document.activeElement as HTMLElement | null].filter(
    (el): el is HTMLElement => !!el && el !== document.body && el.isConnected && root.contains(el) && !here?.exclude?.contains(el),
  );
  if (here) {
    for (const el of from) {
      const s = scrollable(el, root);
      if (s) return s;
    }
    // The middle of the pane (of the content left of the docked pane, for the content).
    const r = here.el.getBoundingClientRect();
    const right = here.exclude ? Math.min(r.right, here.exclude.getBoundingClientRect().left) : r.right;
    const hit = document.elementFromPoint((r.left + right) / 2, r.top + Math.min(r.height / 2, 200));
    return (hit && root.contains(hit) && !here.exclude?.contains(hit) && scrollable(hit, root)) || scrollable(root, null);
  }
  for (const el of from) {
    const s = scrollable(el, root);
    if (s) return s;
  }
  // A dialog, a menu or the search's pane: its own main area, never what's behind it.
  if (root !== document.body) return mainScroller(root);
  const main = root === document.body ? document.querySelector<HTMLElement>('[data-kb-main]') ?? root : root;
  const r = main.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 200));
  return (hit && main.contains(hit) && scrollable(hit, main)) || scrollable(main, null) || (document.scrollingElement as HTMLElement | null);
}

/**
 * After a leap or J / K: what it landed on comes fully into view if part of it was out (a row
 * under the pane's edge); a long text field shows its cursor's line (a leap puts the cursor at
 * the end). Once the page has drawn what the press changed.
 */
export function revealLanding(el: HTMLElement): void {
  requestAnimationFrame(() => {
    if (!el.isConnected) return;
    if (el instanceof HTMLTextAreaElement && document.activeElement === el) {
      if (!letterBox(el, el.selectionStart, el.selectionEnd)) revealLetter(el, el.selectionStart, el.selectionEnd);
      return;
    }
    const r = el.getBoundingClientRect();
    const seen = shownRect(el);
    if (!seen || seen.bottom - seen.top < Math.min(r.height, window.innerHeight) - 1) revealElement(el);
  });
}

/** The row of the task or event the docked pane shows, in the list beside it. */
export function openRow(): HTMLElement | null {
  const pane = Array.from(document.querySelectorAll<HTMLElement>('[data-side-pane]')).filter(shown).pop();
  const open = pane?.getAttribute('data-open-item');
  if (!open) return null;
  const ws = pane?.getAttribute('data-open-ws') ?? '';
  const rows = Array.from(document.querySelectorAll<HTMLElement>(`[data-item="${CSS.escape(open)}"]`)).filter(
    (el) => !el.closest('[data-side-pane], [aria-hidden="true"], [inert]') && el.getBoundingClientRect().height > 0,
  );
  return rows.find((el) => (el.getAttribute('data-ws') ?? '') === ws) ?? rows[0] ?? null;
}

// ----- the act keys' buttons -----

export function visibleIn(root: ParentNode, selector: string): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => !(el as HTMLButtonElement).disabled && shown(el),
  );
}

/** The `data-kb` button nearest the focus (its editor), else the only one in view. */
export function nearestMarked(kind: string, from: Element | null): HTMLElement | null {
  const root = scopeRoot();
  for (let n = from instanceof HTMLElement ? from : null; n && root.contains(n); n = n.parentElement) {
    const hit = visibleIn(n, `[data-kb="${kind}"]`);
    if (hit.length) return hit[0];
  }
  const all = visibleIn(root, `[data-kb="${kind}"]`);
  return all.length === 1 ? all[0] : null;
}

// ----- the open task, and the next one in the list -----

/**
 * The task editor `s` acts on: in an open dialog, the one in it; else the one nearest the focus
 * or the last leap, else the one in a side pane, else the only one in view. Null when there is
 * none, or when a menu is open.
 */
export function openEditor(from: Element | null): HTMLElement | null {
  const root = scopeRoot();
  if (root.matches('[role="menu"]')) return null;
  const all = visibleIn(root, '[data-task-editor]');
  if (!all.length) return null;
  const near = from?.closest<HTMLElement>('[data-task-editor]');
  if (near && all.includes(near)) return near;
  // In a side pane, the editor of the task the pane says is open (J has just opened it).
  const docked = all.filter((el) => el.closest('[data-side-pane]')?.getAttribute('data-open-item') === `task:${el.getAttribute('data-task-editor')}`);
  if (docked.length) return docked[docked.length - 1];
  return all.length === 1 ? all[0] : null;
}

/**
 * The row `J` (dir 1) or `K` (dir -1) opens: the next or previous of the open task's (or
 * event's) list, in the order shown, or null at its end; with nothing open (or its row not in
 * the list), the first or last in view. Rows are marked `data-item` (bus.ts itemMark); the side
 * pane says which is open (`data-open-item`). Nothing while a dialog or a menu is open.
 */
export function listStep(dir: 1 | -1): HTMLElement | null {
  if (scopeRoot() !== document.body) return null;
  const panes = Array.from(document.querySelectorAll<HTMLElement>('[data-side-pane]')).filter(shown);
  const pane = panes[panes.length - 1];
  const open = pane?.getAttribute('data-open-item') ?? '';
  const ws = pane?.getAttribute('data-open-ws') ?? '';
  const rowsOf = (kind: string) =>
    Array.from(document.querySelectorAll<HTMLElement>(`[data-item^="${kind}:"]`)).filter((el) => {
      if (el.closest('[data-side-pane], [aria-hidden="true"], [inert]')) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
  let rows = rowsOf(open ? open.split(':')[0] : 'task');
  if (!open && !rows.length) rows = rowsOf('event');
  if (!rows.length) return null;
  const same = rows.filter((el) => el.getAttribute('data-item') === open);
  const at = open ? rows.indexOf(same.find((el) => (el.getAttribute('data-ws') ?? '') === ws) ?? same[0]) : -1;
  if (at < 0) {
    const inView = rows.filter((el) => {
      if (!shown(el)) return false;
      const r = el.getBoundingClientRect();
      return onTop(el, (Math.max(r.left, 0) + Math.min(r.right, window.innerWidth)) / 2, (Math.max(r.top, 0) + Math.min(r.bottom, window.innerHeight)) / 2);
    });
    if (!inView.length) return dir > 0 ? rows[0] : rows[rows.length - 1];
    return dir > 0 ? inView[0] : inView[inView.length - 1];
  }
  return rows[at + dir] ?? null;
}

// ----- the panes (Ctrl+w) -----

export interface Pane {
  id: PaneId;
  el: HTMLElement;
  /** A part of `el` that is another pane (the docked task inside the content). */
  exclude: HTMLElement | null;
}

/** The window's panes shown, left to right: the sidebar, the content, the docked task or event. */
export function panesShown(): Pane[] {
  const out: Pane[] = [];
  const sidebar = Array.from(document.querySelectorAll<HTMLElement>('[data-kb-pane="sidebar"]')).find(shown);
  if (sidebar) out.push({ id: 'sidebar', el: sidebar, exclude: null });
  const main = document.querySelector<HTMLElement>('[data-kb-main]');
  const side = Array.from(document.querySelectorAll<HTMLElement>('[data-side-pane]'))
    .filter((el) => shown(el) && !el.closest('[data-search-pane]'))
    .pop();
  if (main && shown(main)) out.push({ id: 'main', el: main, exclude: side && main.contains(side) ? side : null });
  if (side) out.push({ id: 'side', el: side, exclude: null });
  return out;
}

/** What the docked pane shows: a choice of pane holds until it shows something else. */
const openNow = (panes: Pane[]): string => {
  const side = panes.find((p) => p.id === 'side')?.el;
  return side ? `${side.getAttribute('data-open-item') ?? ''}@${side.getAttribute('data-open-ws') ?? ''}` : '';
};

let chosen: { id: PaneId; open: string } | null = null;

/**
 * The pane you're in: the one Ctrl+w (or a click, or a leap) last went to, while the docked pane
 * shows what it showed then; else the docked task or event; else none (the whole window).
 */
export function herePane(): Pane | null {
  const panes = panesShown();
  if (panes.length < 2) return null;
  if (chosen) {
    const p = panes.find((x) => x.id === chosen!.id);
    if (p && chosen.open === openNow(panes)) return p;
    chosen = null;
  }
  return panes.find((p) => p.id === 'side') ?? null;
}

/** Go into a pane (null: none chosen). */
export function choosePane(id: PaneId | null): void {
  chosen = id ? { id, open: openNow(panesShown()) } : null;
}

/** The pane holding `el`, if any. */
export function paneOf(el: Element | null): PaneId | null {
  if (!el) return null;
  for (const p of panesShown().reverse()) if (p.el.contains(el)) return p.id;
  return null;
}

/** The thin gold edge on the pane you're in (`data-kb-here`), and on no other; none when `on` is false. */
export function markHere(on: boolean): void {
  const here = on ? herePane() : null;
  for (const el of Array.from(document.querySelectorAll('[data-kb-here]'))) if (el !== here?.el) el.removeAttribute('data-kb-here');
  if (here && !here.el.hasAttribute('data-kb-here')) here.el.setAttribute('data-kb-here', '');
}

/** Move the focus into a pane (out of a field there or elsewhere), so the single keys act on it. */
export function focusPane(p: Pane): void {
  const a = document.activeElement as HTMLElement | null;
  if (a && a !== document.body && p.el.contains(a) && !p.exclude?.contains(a) && !isField(a)) return;
  if (!p.el.hasAttribute('tabindex')) p.el.tabIndex = -1;
  p.el.focus({ preventScroll: true });
}

/** Where the window's own controls are (the Mac's traffic lights, `data-title-inset`): no label goes there. */
export function windowControls(): Rect[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-title-inset]')).flatMap((el) => {
    const inset = Number(el.getAttribute('data-title-inset'));
    if (!(inset > 0)) return [];
    const r = el.getBoundingClientRect();
    return [{ left: r.left, top: r.top, right: r.left + inset, bottom: r.bottom }];
  });
}

/** Whether a pane was chosen (Ctrl+w): clicks and leaps then move the choice along. */
export const paneChosen = (): boolean => chosen != null && herePane()?.id === chosen.id;
