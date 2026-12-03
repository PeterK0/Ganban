// Scrolling a thing into view, the DOM side of lib/scrollView.pure.ts: every area that scrolls
// around it (the field itself, a pane, a dialog, the page) moves only as far as needed, with a
// margin, and at once (no smooth animation). Used by vim keys in text fields (the cursor's line),
// leap, and J / K (the open task's row), and by Gilt's Modal (Page Down).

import { clipSpan, revealOffset, shareScroll, type Span } from './scrollView.pure';

const scrollsY = (n: Element): boolean => {
  if (n.scrollHeight <= n.clientHeight + 1) return false;
  if (n === document.scrollingElement) return true;
  const oy = getComputedStyle(n).overflowY;
  return oy === 'auto' || oy === 'scroll';
};

/** The areas that scroll around `el`, innermost first (`el` too, with `self`), the page last. */
export function scrollersOf(el: Element, self = false): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (let n: Element | null = self ? el : el.parentElement; n; n = n.parentElement) {
    if (n instanceof HTMLElement && scrollsY(n)) out.push(n);
  }
  return out;
}

/** The part of the window an area shows (its box inside its borders; the page's is the window). */
function viewOf(n: HTMLElement): Span {
  if (n === document.scrollingElement || n === document.documentElement || n === document.body) return { top: 0, bottom: window.innerHeight };
  const top = n.getBoundingClientRect().top + n.clientTop;
  return { top, bottom: top + n.clientHeight };
}

/**
 * Scroll every area around `from` (it too, with `self`) so the span `where()` gives (in window
 * coordinates, asked again after each area moves) shows with `margin` around it. Nothing moves
 * when it already shows.
 */
export function revealSpan(from: Element, where: () => Span, margin = 0, self = false): void {
  for (const n of scrollersOf(from, self)) {
    const s = where();
    const v = viewOf(n);
    const next = revealOffset(n.scrollTop, v.bottom - v.top, n.scrollHeight - n.clientHeight, s.top - v.top + n.scrollTop, s.bottom - v.top + n.scrollTop, margin);
    if (next !== Math.round(n.scrollTop)) n.scrollTop = next;
  }
}

/** Bring an element into view in every area around it, with `margin` px around it. */
export function revealElement(el: Element, margin = 8): void {
  revealSpan(el, () => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom };
  }, margin);
}

/** Scroll the areas around `from` (it too, with `self`), innermost first, by `delta` px in all. */
export function scrollChain(from: Element, delta: number, self = false): void {
  const areas = scrollersOf(from, self);
  const next = shareScroll(areas.map((n) => ({ offset: n.scrollTop, max: n.scrollHeight - n.clientHeight })), delta);
  areas.forEach((n, i) => {
    if (next[i] !== n.scrollTop) n.scrollTop = next[i];
  });
}

/** What of `el` shows: its box clipped by every area around it that clips, and the window. */
export function shownRect(el: Element): { left: number; top: number; right: number; bottom: number } | null {
  const r = el.getBoundingClientRect();
  let v: Span | null = { top: Math.max(r.top, 0), bottom: Math.min(r.bottom, window.innerHeight) };
  let left = Math.max(r.left, 0);
  let right = Math.min(r.right, window.innerWidth);
  for (let n = el.parentElement; n && v && n !== document.body && n !== document.documentElement; n = n.parentElement) {
    const cs = getComputedStyle(n);
    if (cs.position === 'fixed') break;
    const clipY = cs.overflowY !== 'visible';
    const clipX = cs.overflowX !== 'visible';
    if (!clipY && !clipX) continue;
    const b = n.getBoundingClientRect();
    if (clipY) v = clipSpan(v, { top: b.top + n.clientTop, bottom: b.top + n.clientTop + n.clientHeight });
    if (clipX) {
      left = Math.max(left, b.left + n.clientLeft);
      right = Math.min(right, b.left + n.clientLeft + n.clientWidth);
    }
  }
  if (!v || right <= left) return null;
  return { left, right, top: v.top, bottom: v.bottom };
}

/** The main area that scrolls inside `root` (it included): the one with the most on screen. */
export function mainScroller(root: Element, exclude: Element | null = null): HTMLElement | null {
  let best: HTMLElement | null = null;
  let most = 0;
  const all = [root, ...Array.from(root.querySelectorAll('*'))];
  for (const n of all) {
    if (!(n instanceof HTMLElement) || exclude?.contains(n) || !scrollsY(n)) continue;
    const r = n.getBoundingClientRect();
    const area = Math.max(0, r.width) * Math.max(0, Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0));
    if (area > most) {
      most = area;
      best = n;
    }
  }
  return best;
}
