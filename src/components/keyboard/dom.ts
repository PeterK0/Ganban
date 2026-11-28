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
// - `data-side-pane` on a task or event docked beside a list (DetailPane): leap's "here".
// - `data-leap-skip` on what leap must not look into: canvases (the Atlas map, the Oracle
//   canvas, PDF pages).
// - `data-own-keys` on a view with its own single keys (the Oracle canvas): no single key acts
//   while the focus is in it.
// - `data-own-esc` on a field whose Esc is its own (the search box): Esc there does what it did.
// - `data-kb="save" | "timer" | "new-task"` on the buttons Cmd/Ctrl+Enter, `t` and `n` press.
// - `data-kb-main` on the main content: the scroll keys' area when nothing else is.

import type { TypingFacts } from '../../lib/keymap.pure';
import type { Rect } from '../../lib/leap.pure';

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
 * open menu, the search's pane, or a task or event pane docked beside a list; with none, the
 * window. `wide` (the leader pressed twice) leaves a docked pane or the search's pane for the
 * whole window; a dialog or a menu stays, since nothing behind it can be used.
 */
export function leapRoot(wide: boolean): { root: HTMLElement; canWiden: boolean } {
  const root = scopeRoot();
  if (root !== document.body) {
    const pane = root.matches('[data-search-pane]');
    return { root: pane && wide ? document.body : root, canWiden: pane && !wide };
  }
  if (wide) return { root, canWiden: false };
  const panes = Array.from(document.querySelectorAll<HTMLElement>('[data-side-pane]')).filter(shown);
  return panes.length ? { root: panes[panes.length - 1], canWiden: true } : { root, canWiden: false };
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

/** Whether `el` is what's on top at a point inside it (not covered by something else). */
function onTop(el: HTMLElement, x: number, y: number): boolean {
  const hit = document.elementFromPoint(x, y);
  return !!hit && (hit === el || el.contains(hit) || (hit instanceof HTMLLabelElement && hit.control === el));
}

/**
 * Everything in the scope one could click or type into, in document order: not disabled, not
 * covered, not off screen, not only shown on hover, not in a canvas, and inside a marked row
 * only the row.
 */
export function collectTargets(root: HTMLElement = scopeRoot()): Target[] {
  const out: Target[] = [];
  const cache = new Map<Element, boolean>();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  for (const el of Array.from(root.querySelectorAll<HTMLElement>(TARGETS))) {
    if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') continue;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4 || r.bottom <= 0 || r.right <= 0 || r.top >= vh || r.left >= vw) continue;
    if (el.hasAttribute('data-leap-quiet') || el.closest('[data-leap-skip], [aria-hidden="true"], [inert]')) continue;
    const row = el.parentElement?.closest('[data-leap]');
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
    const hit = document.elementFromPoint(x, y);
    return !hit || hit.contains(el) || !inked(hit, x, y);
  });
}

/** Do what a click would: a field gets the cursor, anything else is pressed. */
export function activate(el: HTMLElement): void {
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

/** The area the scroll keys move: where the last leap or the focus was, else the main content. */
export function scrollArea(last: HTMLElement | null): HTMLElement | null {
  const root = scopeRoot();
  const from = [last, document.activeElement as HTMLElement | null].filter(
    (el): el is HTMLElement => !!el && el !== document.body && el.isConnected && root.contains(el),
  );
  for (const el of from) {
    const s = scrollable(el, root);
    if (s) return s;
  }
  const main = root === document.body ? document.querySelector<HTMLElement>('[data-kb-main]') ?? root : root;
  const r = main.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 200));
  return (hit && main.contains(hit) && scrollable(hit, main)) || scrollable(main, null) || (document.scrollingElement as HTMLElement | null);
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
