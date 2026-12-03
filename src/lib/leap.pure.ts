// Leap (GLOSSARY.md): press the leader key, every target in view gets a two-letter label, type
// the label and the target does what a click would. This module is the pure part: the labels
// (names in, unique two-letter labels out) and the key state machine (the leader, the first and
// second letter, cancelling; the `g` sequences and their timeout). The DOM side lives in
// src/components/keyboard/. Tested by scripts/test-leap.mjs.

import { commandFor, isChord, prefixes, type CommandId, type Keymap } from './keymap.pure';

// ----- labels -----

/** Letters for labels nothing names, home row first: easy to reach. */
const EASY = 'asdfghjklqwertyuiopzxcvbnm';

/** A name's words, in plain Latin letters (accents dropped; other scripts give none). */
export function nameWords(name: string | null | undefined): string[] {
  if (!name) return [];
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
}

/**
 * The labels a name would like, best first: Tasks → ta, Save changes → sa then sc. No label starts
 * with `avoid` (the leader: pressed again it widens leap), so a name that does starts one letter in
 * (Files → il).
 */
export function wishes(name: string | null | undefined, avoid = ''): string[] {
  let words = nameWords(name);
  if (avoid && words.length && words[0][0] === avoid) words = [words[0].slice(1), ...words.slice(1)].filter(Boolean);
  if (avoid && words.length && words[0][0] === avoid) return [];
  if (!words.length) return [];
  const out: string[] = [];
  const add = (l: string) => {
    if (l.length === 2 && !out.includes(l)) out.push(l);
  };
  const [w0, ...rest] = words;
  const a = w0[0];
  if (w0.length > 1) add(a + w0[1]);
  if (rest.length) add(a + rest[0][0]);
  for (const ch of w0.slice(2)) add(a + ch);
  for (const w of rest) for (const ch of w) add(a + ch);
  for (const w of rest) if (w.length > 1) add(w[0] + w[1]);
  for (const ch of EASY) add(a + ch);
  return out;
}

/**
 * One unique two-letter label per name, in the order given. Each name gets its best wish that is
 * still free, the names taking turns (all first wishes, then all second wishes…), so a name later
 * on the screen keeps its own letters when an earlier one can do with others. `tiers` (default
 * all 0) lets the app's own controls choose before the data shown (rows, links in text): then
 * Status is ST on every task, whatever the task's list or text holds. Duplicates and nameless
 * targets get the next free easy pair. The same names in the same order always give the same
 * labels. Past 676 names (650 with `avoid`), the rest get ''.
 */
export function leapLabels(names: readonly (string | null | undefined)[], tiers?: readonly number[], avoid = ''): string[] {
  const want = names.map((n) => wishes(n, avoid).filter((l) => l[0] !== avoid));
  const out: string[] = names.map(() => '');
  const taken = new Set<string>();
  const longest = want.reduce((m, w) => Math.max(m, w.length), 0);
  const tierOf = (i: number) => tiers?.[i] ?? 0;
  const levels = Array.from(new Set(names.map((_, i) => tierOf(i)))).sort((a, b) => a - b);
  for (const tier of levels) {
    for (let round = 0; round < longest; round++) {
      for (let i = 0; i < want.length; i++) {
        if (out[i] || tierOf(i) !== tier) continue;
        const l = want[i][round];
        if (l && !taken.has(l)) {
          out[i] = l;
          taken.add(l);
        }
      }
    }
  }
  let next = 0;
  const pool: string[] = [];
  for (const x of EASY) if (x !== avoid) for (const y of EASY) pool.push(x + y);
  for (let i = 0; i < out.length; i++) {
    if (out[i]) continue;
    while (next < pool.length && taken.has(pool[next])) next++;
    if (next >= pool.length) break;
    out[i] = pool[next];
    taken.add(pool[next]);
  }
  return out;
}

// ----- the key state machine -----

export type KeyState =
  | { mode: 'idle' }
  /** Labels show; `typed` is the first letter once pressed. Labels are empty until collected. */
  | { mode: 'leap'; labels: readonly string[]; typed: string }
  /** The first key of a two-key shortcut (`g`) is waiting for the second. */
  | { mode: 'prefix'; prefix: string };

export type Effect =
  /** Not ours: the key does what it does today. */
  | { kind: 'pass' }
  /** Collect the targets and show their labels (then call `labelled`). */
  | { kind: 'open-leap' }
  /** The first letter: fade the labels that don't start with it. */
  | { kind: 'narrow'; typed: string }
  /** The leader again before any letter: label the whole window, not only where you are. */
  | { kind: 'widen' }
  /** A whole label: act on its target. */
  | { kind: 'pick'; label: string }
  /** Labels or a waiting prefix go away; the key does nothing else. */
  | { kind: 'cancel' }
  /** The first key of a two-key shortcut: show that it waits. */
  | { kind: 'wait'; prefix: string }
  | { kind: 'run'; command: CommandId };

export const IDLE: KeyState = { mode: 'idle' };
/** How long a first key (`g`) waits for its second. */
export const PREFIX_TIMEOUT_MS = 1500;

export interface Step {
  state: KeyState;
  effect: Effect;
}

/**
 * One key press. `key` is the key's name (`keyName`), `'Escape'` for Esc, or null for a key with
 * no name (an arrow, Enter). The caller has already decided the key may act (not typing).
 */
export function press(state: KeyState, key: string | null, map: Keymap): Step {
  if (state.mode === 'leap') {
    const k = key && key.length === 1 ? key.toLowerCase() : null;
    if (!k || !state.labels.length) return { state: IDLE, effect: { kind: 'cancel' } };
    if (!state.typed) {
      if (key === map.leap) return { state, effect: { kind: 'widen' } };
      if (!state.labels.some((l) => l[0] === k)) return { state: IDLE, effect: { kind: 'cancel' } };
      return { state: { ...state, typed: k }, effect: { kind: 'narrow', typed: k } };
    }
    const label = state.typed + k;
    if (state.labels.includes(label)) return { state: IDLE, effect: { kind: 'pick', label } };
    return { state: IDLE, effect: { kind: 'cancel' } };
  }
  if (state.mode === 'prefix') {
    // After a Ctrl chord, the second key may come with Ctrl still held (Ctrl+w Ctrl+h, as in vim).
    const bare = key && isChord(state.prefix) && isChord(key) ? key.slice(5) : null;
    const command = key && key !== 'Escape' ? commandFor(map, `${state.prefix} ${key}`) ?? (bare ? commandFor(map, `${state.prefix} ${bare}`) : null) : null;
    if (command) return { state: IDLE, effect: { kind: 'run', command } };
    return { state: IDLE, effect: { kind: 'cancel' } };
  }
  if (!key || key === 'Escape') return { state, effect: { kind: 'pass' } };
  if (key === map.leap) return { state: { mode: 'leap', labels: [], typed: '' }, effect: { kind: 'open-leap' } };
  if (prefixes(map).has(key)) return { state: { mode: 'prefix', prefix: key }, effect: { kind: 'wait', prefix: key } };
  const command = commandFor(map, key);
  if (command) return { state: IDLE, effect: { kind: 'run', command } };
  return { state, effect: { kind: 'pass' } };
}

/** The targets' labels are in: with none, leap gives up at once. */
export function labelled(state: KeyState, labels: readonly string[]): Step {
  if (state.mode !== 'leap') return { state, effect: { kind: 'pass' } };
  if (!labels.length) return { state: IDLE, effect: { kind: 'cancel' } };
  return { state: { mode: 'leap', labels, typed: '' }, effect: { kind: 'pass' } };
}

/** The waiting first key gives up. */
export function timeout(state: KeyState): Step {
  if (state.mode !== 'prefix') return { state, effect: { kind: 'pass' } };
  return { state: IDLE, effect: { kind: 'cancel' } };
}

// ----- the panes -----

/** The window's panes, left to right: the sidebar, the content, the open task or event. */
export type PaneId = 'sidebar' | 'main' | 'side';
export type PaneMove = 'left' | 'right' | 'cycle';

/**
 * The pane a move lands on. `panes` are those shown, left to right; `from` is where you are
 * (null: nowhere yet, as the content). Left and right stop at the ends, as in vim; cycle goes
 * round. Null when there is no pane.
 */
export function paneStep(panes: readonly PaneId[], from: PaneId | null, move: PaneMove): PaneId | null {
  if (!panes.length) return null;
  let at = from ? panes.indexOf(from) : -1;
  if (at < 0) at = Math.max(panes.indexOf('main'), 0);
  if (move === 'cycle') return panes[(at + 1) % panes.length];
  return panes[Math.min(Math.max(at + (move === 'right' ? 1 : -1), 0), panes.length - 1)];
}

// ----- where the labels go -----

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface PlaceTarget {
  /** The target's box, in window pixels. */
  rect: Rect;
  /** Where its text or glyph is (default: the whole box). A label inside the box avoids it. */
  ink?: Rect;
}

export type Place = 'left' | 'above' | 'below' | 'right' | 'inside' | 'edge' | 'near' | 'low' | 'high';

export interface Placed {
  /** The label's box (its ring included), in window pixels. */
  left: number;
  top: number;
  place: Place;
}

export interface View {
  width: number;
  height: number;
  /** Where no label may go: the window's own controls (the Mac's traffic lights over the top bar). */
  avoid?: readonly Rect[];
}

/** A label's box with its ring: two letters on a small chip. */
export const LABEL_W = 22;
export const LABEL_H = 17;
/** Space kept between a label and its target, and between two labels. */
const GAP = 1;
/** How far a label on a long target's edge may reach over the start of its text (a gem, an icon). */
const EDGE_SLACK = 4;
/** A row: targets this low at most, their middles this close, the gaps between them this wide at most. */
const ROW_MAX_H = 48;
const ROW_MID = 3;
const ROW_GAP = 160;

const hits = (a: Rect, b: Rect): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const holds = (outer: Rect, inner: Rect): boolean =>
  outer.left <= inner.left && outer.top <= inner.top && outer.right >= inner.right && outer.bottom >= inner.bottom;

/**
 * The rows among the targets: two or more low targets side by side on one line (their middles
 * within a few pixels, each gap under 160 px): the top bar, a tab strip, a toolbar, the status
 * chips. Each row's targets by index, left to right.
 */
export function rowsOf(targets: readonly PlaceTarget[]): number[][] {
  const mid = (i: number) => (targets[i].rect.top + targets[i].rect.bottom) / 2;
  const low = targets.map((_, i) => i).filter((i) => {
    const h = targets[i].rect.bottom - targets[i].rect.top;
    return h > 0 && h <= ROW_MAX_H;
  });
  low.sort((a, b) => mid(a) - mid(b) || targets[a].rect.left - targets[b].rect.left);
  const lines: number[][] = [];
  for (const i of low) {
    const line = lines[lines.length - 1];
    if (line && Math.abs(mid(i) - mid(line[0])) <= ROW_MID) line.push(i);
    else lines.push([i]);
  }
  const rows: number[][] = [];
  for (const line of lines) {
    line.sort((a, b) => targets[a].rect.left - targets[b].rect.left || a - b);
    let row: number[] = [];
    for (const i of line) {
      const prev = row[row.length - 1];
      const gap = prev == null ? 0 : targets[i].rect.left - targets[prev].rect.right;
      if (prev != null && (gap < 0 || gap > ROW_GAP)) {
        if (row.length > 1) rows.push(row);
        row = [];
      }
      row.push(i);
    }
    if (row.length > 1) rows.push(row);
  }
  return rows;
}

/**
 * Where each target's label goes, so that no two labels overlap and no label covers another
 * target, nor the text or glyph of its own where a free place exists, nor the window's own
 * controls (`view.avoid`). The same screen always gives the same places.
 *
 * A row of targets side by side (rowsOf: the top bar, a tab strip, a toolbar; rows apart on the
 * same line first try one line together) keeps its labels on one line, all on the same side at the same height: left of each, above the row, below it,
 * over its bottom edge, over its top edge, or inside each target at its start, the first of
 * these where every label fits; a label may shift right of its target's start to clear the one
 * before it. Only a row too dense for one line (labels wider than its targets) is placed target
 * by target.
 *
 * A target on its own tries, in order: left of it, over the edge of a long one if its text leaves
 * room, above, below, right of a short one, then a corner inside it. `free(i, box)` says whether
 * a box beside target i covers nothing else on the page (the DOM side asks the page; default:
 * all free). When no free place is left: a glyph button (too narrow to hold its label beside its
 * glyph) takes a place over the page's other content; anything else covers its own edge, then a
 * place nearby; never another target nor another label, unless the window is truly full.
 */
export function placeLabels(targets: readonly PlaceTarget[], view: View, free: (i: number, box: Rect) => boolean = () => true): Placed[] {
  const W = LABEL_W, H = LABEL_H;
  const placed: Rect[] = [];
  const out: Placed[] = [];
  // Each target's neighbours: the other targets near enough to matter, except those holding it
  // (a card around its buttons), whose box a label must be able to sit in.
  const reach = 2 * (W + H);
  const near = (r: Rect, s: Rect) => s.left < r.right + reach && r.left < s.right + reach && s.top < r.bottom + reach && r.top < s.bottom + reach;
  const avoid = view.avoid ?? [];
  const inView = (b: Rect) => b.left >= 0 && b.top >= 0 && b.right <= view.width && b.bottom <= view.height && !avoid.some((a) => hits(b, a));
  const box = (left: number, top: number): Rect => ({ left: Math.round(left), top: Math.round(top), right: Math.round(left) + W, bottom: Math.round(top) + H });
  // Clipped to the window: a target half out of view gets a label on the part that shows.
  const clip = (t: PlaceTarget): Rect => ({
    left: Math.max(t.rect.left, 0),
    top: Math.max(t.rect.top, 0),
    right: Math.min(t.rect.right, view.width),
    bottom: Math.min(t.rect.bottom, view.height),
  });
  const take = (i: number, p: Place, b: Rect) => {
    placed.push(b);
    out[i] = { left: b.left, top: b.top, place: p };
  };

  // ----- a row: one line for all its labels -----
  // Rows on the same line (the top bar's left and right ends, apart by its read-outs) try one
  // line together first, so the whole bar reads on one line; then each alone.
  const rows = rowsOf(targets);
  const midOf = (row: number[]) => (targets[row[0]].rect.top + targets[row[0]].rect.bottom) / 2;
  const lineRows: number[][][] = [];
  for (const row of [...rows].sort((a, b) => midOf(a) - midOf(b))) {
    const last = lineRows[lineRows.length - 1];
    if (last && Math.abs(midOf(row) - midOf(last[0])) <= ROW_MID) last.push(row);
    else lineRows.push([row]);
  }
  const rowOf = new Map<number, number[][]>();
  for (const line of lineRows) for (const row of line) for (const i of row) rowOf.set(i, line);
  const placeRow = (row: number[]): boolean => {
    const rs = row.map((i) => clip(targets[i]));
    const top = Math.min(...rs.map((r) => r.top));
    const bottom = Math.max(...rs.map((r) => r.bottom));
    const midY = (rs[0].top + rs[0].bottom) / 2 - H / 2;
    const span: Rect = { left: rs[0].left, top, right: rs[rs.length - 1].right, bottom };
    const others = targets.map((o, j) => ({ o, j })).filter(({ o, j }) => !row.includes(j) && near(span, o.rect));
    const start = (r: Rect) => (r.right - r.left > W + 8 ? r.left : (r.left + r.right) / 2 - W / 2);
    const lines: [Place, number, (r: Rect) => number][] = [
      ['left', midY, (r) => r.left - W - GAP],
      ['above', top - H - GAP, start],
      ['below', bottom + GAP, start],
      ['low', bottom - Math.ceil(H / 2), start],
      ['high', top - Math.floor(H / 2), start],
      ['inside', midY, (r) => r.left + GAP],
    ];
    let best: { place: Place; boxes: Rect[]; soft: number } | null = null;
    for (const [place, y, x0] of lines) {
      const boxes: Rect[] = [];
      let soft = 0;
      let ok = true;
      for (let k = 0; k < row.length && ok; k++) {
        const i = row[k], r = rs[k];
        const prev = boxes[k - 1];
        let x = x0(r);
        if (prev && x < prev.right + GAP) {
          // Left of each target: no room to shift. Elsewhere: shift right, while still over it.
          if (place === 'left') ok = false;
          x = prev.right + GAP;
        }
        const b = box(x, y);
        if (!ok || b.left >= r.right + GAP || !inView(b)) ok = false;
        else if (placed.some((p) => hits(b, p))) ok = false;
        else if (others.some(({ o }) => hits(b, o.rect) && !holds(o.rect, targets[i].rect))) ok = false;
        // Another target of the row (the label is wider than its own).
        else if (row.some((j) => j !== i && hits(b, targets[j].rect))) ok = false;
        else {
          const over = place === 'low' || place === 'high' || place === 'inside';
          if (!free(i, b) || (over && hits(b, targets[i].ink ?? targets[i].rect))) soft++;
          boxes.push(b);
        }
      }
      if (!ok) continue;
      if (!best || soft < best.soft) best = { place, boxes, soft };
      if (soft === 0) break;
    }
    if (!best) return false;
    row.forEach((i, k) => take(i, best!.place, best!.boxes[k]));
    return true;
  };

  const rowDone = new Set<number[][]>();
  targets.forEach((t, i) => {
    if (out[i]) return;
    const line = rowOf.get(i);
    if (line && !rowDone.has(line)) {
      rowDone.add(line);
      const all = line.flat().sort((a, b) => targets[a].rect.left - targets[b].rect.left || a - b);
      if (line.length > 1 && placeRow(all)) return;
      for (const row of line) placeRow(row);
      if (out[i]) return;
    }
    const r = clip(t);
    const ink = t.ink ?? t.rect;
    const others: Rect[] = [];
    targets.forEach((o, j) => {
      if (j !== i && near(r, o.rect) && !holds(o.rect, t.rect)) others.push(o.rect);
    });
    const labelsNear = () => placed.filter((p) => near(r, p));
    const clearOf = (b: Rect, labels: Rect[], against = others) => inView(b) && !labels.some((p) => hits(b, p)) && !against.some((o) => hits(b, o));

    // Vertically: the middle of the target, or of its first line when it's tall (a card, a field).
    const midY = r.top + Math.min((r.bottom - r.top) / 2, 24) - H / 2;
    const wide = r.right - r.left > W + 8;
    const short = r.right - r.left <= 120;
    // Above and below: at its start when it's wide, else centred on it.
    const startX = wide ? r.left : (r.left + r.right) / 2 - W / 2;
    const outside: [Place, Rect][] = [
      ['left', box(r.left - W - GAP, midY)],
      ['above', box(startX, r.top - H - GAP)],
      ['below', box(startX, r.bottom + GAP)],
      // Right only of a short target: the end of a long row is far from its name.
      ...(short ? [['right', box(r.right + GAP, midY)] as [Place, Rect]] : []),
    ];
    // Over its left edge: half outside, half over its padding.
    const edge: [Place, Rect] = ['edge', box(Math.min(Math.max(r.left - 10, 0), view.width - W), Math.min(Math.max(midY, 0), view.height - H))];
    // Inside: its left corners and edge; the right corners only of a short target.
    const inside: [Place, Rect][] = [
      ['inside', box(r.left + GAP, r.top + GAP)],
      ['inside', box(r.left + GAP, r.bottom - H - GAP)],
      edge,
      ...(short
        ? ([
            ['inside', box(r.right - W - GAP, r.top + GAP)],
            ['inside', box(r.right - W - GAP, r.bottom - H - GAP)],
          ] as [Place, Rect][])
        : []),
    ];
    const inkFree = (b: Rect) => !hits(b, ink);

    const labels = labelsNear();
    const first = (list: [Place, Rect][], ok: (b: Rect) => boolean) => list.find(([, b]) => clearOf(b, labels) && ok(b));

    // 1. A free place: outside, on nothing else; or inside, beside its text.
    // A long target (a row, a wide button) whose padding holds the label keeps it there, on its
    // edge, before trying above and below: its rows' labels then stand in one column.
    const clean =
      first(outside.slice(0, 1), (b) => free(i, b)) ??
      (short ? undefined : first([edge], (b) => !hits(b, { ...ink, left: ink.left + EDGE_SLACK }))) ??
      first(outside.slice(1), (b) => free(i, b)) ??
      first(inside, inkFree);
    if (clean) return take(i, clean[0], clean[1]);
    // 2. A glyph button: a place outside over other content rather than over its glyph.
    const glyph = Math.min(ink.right, r.right) - Math.max(ink.left, r.left) < 2 * W;
    const over = glyph ? first(outside, () => true) : undefined;
    if (over) return take(i, over[0], over[1]);
    // 3. Its own edge, over its text.
    const own = first([edge, ...inside.filter((x) => x !== edge)], () => true);
    if (own) return take(i, own[0], own[1]);
    // 4. The nearest free spot around it (farther than the neighbours looked at so far).
    const all = targets.filter((o, j) => j !== i && !holds(o.rect, t.rect)).map((o) => o.rect);
    for (let d = 1; d <= 6; d++) {
      const step = d * (H + GAP);
      const ring: [Place, Rect][] = [];
      for (let k = -d; k <= d; k++) {
        ring.push(['near', box(r.left + k * (W + GAP), r.top - step)], ['near', box(r.left + k * (W + GAP), r.bottom + step - H)]);
        ring.push(['near', box(r.left - d * (W + GAP), midY + k * (H + GAP))], ['near', box(r.right + (d - 1) * (W + GAP) + GAP, midY + k * (H + GAP))]);
      }
      const spot = ring.find(([, b]) => clearOf(b, placed, all));
      if (spot) return take(i, spot[0], spot[1]);
    }
    // 5. Nowhere left (the window is full of targets): its edge, whatever it covers.
    take(i, edge[0], edge[1]);
  });
  return out;
}
