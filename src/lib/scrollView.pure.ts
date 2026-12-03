// Which scroll offset shows a thing (a cursor's line, a row) in a scrolling area, moving as little
// as possible. Pure: the DOM side is lib/scrollView.ts. Tested by scripts/test-scrollview.mjs.

/**
 * The offset that shows `top`..`bottom` (in the area's content coordinates) in a view `view`
 * high now scrolled to `offset`, with `margin` around it where the view has room (vim's
 * scrolloff), between 0 and `max`. The same offset when it already shows, margin included. A
 * thing taller than the view stays when it fills the view, else shows as much as fits from the
 * side it comes in by.
 */
export function revealOffset(offset: number, view: number, max: number, top: number, bottom: number, margin = 0): number {
  if (!(view > 0)) return offset;
  const size = Math.max(0, bottom - top);
  // The margin shrinks so the thing and both margins fit.
  const m = Math.max(0, Math.min(margin, (view - size) / 2));
  let next = offset;
  if (size > view) {
    if (top > offset) next = top;
    else if (bottom < offset + view) next = bottom - view;
  } else if (top - m < offset) next = top - m;
  else if (bottom + m > offset + view) next = bottom + m - view;
  return Math.round(Math.max(0, Math.min(Math.max(0, max), next)));
}

export interface Span {
  top: number;
  bottom: number;
}

/** The part of `a` inside `b`, or null when they don't meet. */
export function clipSpan(a: Span, b: Span): Span | null {
  const top = Math.max(a.top, b.top);
  const bottom = Math.min(a.bottom, b.bottom);
  return bottom > top ? { top, bottom } : null;
}

/**
 * How far to scroll a chain of areas (innermost first) to move the view by `delta` px, as Ctrl+d
 * and Ctrl+u do: each takes what it can (between 0 and its `max`), the rest goes to the next.
 * Returns each area's new offset.
 */
export function shareScroll(areas: { offset: number; max: number }[], delta: number): number[] {
  let left = delta;
  return areas.map(({ offset, max }) => {
    const next = Math.max(0, Math.min(max, offset + left));
    left -= next - offset;
    return next;
  });
}
