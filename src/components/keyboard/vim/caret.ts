// Where a letter of a textarea sits: a hidden copy of the field (same font, width, padding and
// wrapping) holds the text up to it, and a span measures the letter. For the Normal-mode cursor,
// which is drawn over the field rather than left to the selection's colours, and for bringing the
// cursor's line into view.

import { revealSpan, shownRect } from '../../../lib/scrollView';

const PROPS = [
  'boxSizing', 'width', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'paddingTop',
  'paddingRight', 'paddingBottom', 'paddingLeft', 'fontStyle', 'fontVariant', 'fontWeight', 'fontStretch', 'fontSize',
  'lineHeight', 'fontFamily', 'textAlign', 'textTransform', 'textIndent', 'letterSpacing', 'wordSpacing', 'tabSize',
  'whiteSpace', 'wordBreak', 'overflowWrap',
] as const;

let mirror: HTMLDivElement | null = null;

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The letter at `pos` (`end` is where it ends) in the field's content, as if it didn't scroll. */
function letterInField(el: HTMLTextAreaElement, pos: number, end: number): Box {
  if (!mirror) {
    mirror = document.createElement('div');
    mirror.setAttribute('aria-hidden', 'true');
    Object.assign(mirror.style, { position: 'absolute', visibility: 'hidden', top: '0', left: '-9999px', overflow: 'hidden' });
  }
  if (!mirror.isConnected) document.body.appendChild(mirror);
  const cs = getComputedStyle(el);
  const st = mirror.style as unknown as Record<string, string>;
  for (const p of PROPS) st[p] = (cs as unknown as Record<string, string>)[p];
  st.whiteSpace = 'pre-wrap';
  st.overflowWrap = 'break-word';
  st.height = 'auto';
  const text = el.value;
  const ch = text.slice(pos, end);
  mirror.textContent = text.slice(0, pos);
  const span = document.createElement('span');
  // A line break or the end shows as a space-wide block.
  span.textContent = !ch || ch === '\n' ? '\u00a0' : ch;
  mirror.appendChild(span);
  mirror.appendChild(document.createTextNode(text.slice(end) || '.'));
  const lh = parseFloat(cs.lineHeight) || span.offsetHeight;
  return {
    left: el.clientLeft + span.offsetLeft,
    top: el.clientTop + span.offsetTop + (span.offsetHeight - lh) / 2,
    width: Math.max(2, span.offsetWidth),
    height: lh,
  };
}

/** The letter's box in the window, from where it sits in the field. */
function onScreen(el: HTMLTextAreaElement, b: Box): Box {
  const r = el.getBoundingClientRect();
  return { left: r.left + b.left - el.scrollLeft, top: r.top + b.top - el.scrollTop, width: b.width, height: b.height };
}

/**
 * The screen box of the letter at `pos` (`end` is where it ends), or null when it doesn't show:
 * scrolled out of the field, or out of the pane, dialog or page around it.
 */
export function letterBox(el: HTMLTextAreaElement, pos: number, end: number): Box | null {
  const box = onScreen(el, letterInField(el, pos, end));
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  const inside = r.top + el.clientTop + parseFloat(cs.paddingTop) / 2;
  const bottom = r.top + el.clientTop + el.clientHeight;
  if (box.top + box.height <= inside || box.top >= bottom) return null;
  // Out of the pane or dialog around the field: no cursor drawn over what's there instead.
  const shown = shownRect(el);
  const mid = box.top + box.height / 2;
  if (!shown || mid < shown.top || mid > shown.bottom) return null;
  return box;
}

/**
 * Bring the letter at `pos` into view, with `lines` lines of margin (vim's scrolloff) where there
 * is room: in the field when it scrolls, then in every area around it. Nothing moves when it shows.
 */
export function revealLetter(el: HTMLTextAreaElement, pos: number, end: number, lines = 2): void {
  const b = letterInField(el, pos, end);
  revealSpan(el, () => {
    const s = onScreen(el, b);
    return { top: s.top, bottom: s.top + s.height };
  }, b.height * lines, true);
}

/** The cursor's line on screen (its top), for moving the view along with it (Ctrl+d). */
export function letterTop(el: HTMLTextAreaElement, pos: number, end: number): number {
  return onScreen(el, letterInField(el, pos, end)).top;
}
