// Vim keys inside a multi-line text field (Settings › Keyboard › "Vim keys in text fields"). A pure
// engine: the field's text and selection, the engine's state and one key go in; the new text,
// selection and state come out, with what the field should do besides (copy a yank to the
// clipboard, leave the field, show a note). No DOM: components/keyboard/vim/ drives a textarea
// with it. Tested by scripts/test-vim.mjs.
//
// Positions are UTF-16 offsets that always sit between two graphemes: a "letter" is what the eye
// sees as one (an emoji, an accented letter), never half of one.
//
// In Insert mode the field types as usual; the engine only hears Esc. In Normal and Visual mode
// it hears every key but those with Cmd, Alt or Ctrl (Ctrl+r, redo, aside).

export type Mode = 'normal' | 'insert' | 'visual' | 'vline' | 'search';

/** The field as the engine sees it: its text and its selection. */
export interface Buf {
  text: string;
  start: number;
  end: number;
}

interface Snap {
  text: string;
}

/** What a run of typing in Insert mode did, kept for the dot: units removed before and after the caret, then the text typed. */
interface Ins {
  back: number;
  fwd: number;
  text: string;
}

export interface VimState {
  mode: Mode;
  /** The keys of the Normal or Visual command being typed (a count, an operator…). */
  pending: string[];
  /** Visual mode: where the selection started, and the cursor. */
  anchor: number;
  cursor: number;
  /** The column j and k aim for (in letters), Infinity after `$`, null when none. */
  want: number | null;
  /** The field's own register: the last yank or delete. */
  reg: { text: string; line: boolean } | null;
  undo: Snap[];
  redo: Snap[];
  /** The Insert run under way: the text before the change that opened it, the text and caret when typing began, the command's keys. */
  run: { before: Snap; textAt: string; at: number; keys: string[] | null; count: number; open?: boolean } | null;
  /** The text as the engine last left it: a field showing other text since (another task, a sent message) starts a fresh undo history. */
  last: string | null;
  /** The last change, for `.`. */
  dot: { keys: string[]; ins: Ins | null } | null;
  /** The last f/F/t/T, for `;` and `,`. */
  find: { key: string; ch: string } | null;
  /** The last search, for n and N. */
  search: { query: string; dir: 1 | -1; word: boolean } | null;
  /** The `/` prompt while it is open: what's typed, its direction, the mode it came from. */
  prompt: { query: string; dir: 1 | -1; from: 'normal' | 'visual' | 'vline' } | null;
}

export interface Step {
  state: VimState;
  buf: Buf;
  /** Text yanked: the field copies it to the system clipboard too. */
  yank: string | null;
  /** Esc in Normal mode: the field is left. */
  leave: boolean;
  /** A word for the field's foot ("Pattern not found: foo"). */
  note: string | null;
}

export const SHIFT = '    ';
const UNDO_MAX = 200;

export function initial(): VimState {
  return {
    mode: 'insert',
    pending: [],
    anchor: 0,
    cursor: 0,
    want: null,
    reg: null,
    undo: [],
    redo: [],
    run: null,
    dot: null,
    find: null,
    search: null,
    prompt: null,
    last: null,
  };
}

// ----- letters (graphemes) -----

type Seg = { segment(s: string): Iterable<{ segment: string }> };
const segmenter: Seg | null = (() => {
  const I = Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => Seg };
  return typeof Intl !== 'undefined' && I.Segmenter ? new I.Segmenter(undefined, { granularity: 'grapheme' }) : null;
})();

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** The position after the letter at `i`. */
export function gNext(t: string, i: number): number {
  const n = t.length;
  if (i >= n) return n;
  const c = t.charCodeAt(i);
  if (c === 10) return i + 1;
  const d = i + 1 < n ? t.charCodeAt(i + 1) : 0;
  // A plain letter followed by another plain one (nothing that joins it) stands alone.
  if (c < 0x300 && d < 0x300 && !(c === 13 && d === 10)) return i + 1;
  if (!segmenter) return isHigh(c) && isLow(d) ? i + 2 : i + 1;
  for (const s of segmenter.segment(t.slice(i, i + 64))) return Math.min(n, i + s.segment.length);
  return i + 1;
}

/** The position of the letter before `i`. */
export function gPrev(t: string, i: number): number {
  if (i <= 0) return 0;
  const c = t.charCodeAt(i - 1);
  if (c < 0x300 && c !== 10) return i - 1;
  if (c === 10) return i - 1;
  if (!segmenter) return isLow(c) && i >= 2 && isHigh(t.charCodeAt(i - 2)) ? i - 2 : i - 1;
  const from = Math.max(0, i - 64);
  let last = 1;
  for (const s of segmenter.segment(t.slice(from, i))) last = s.segment.length;
  return i - last;
}

/** The letter at `i`. */
const letter = (t: string, i: number) => t.slice(i, gNext(t, i));

// ----- lines -----

export const lineStart = (t: string, i: number) => (i <= 0 ? 0 : t.lastIndexOf('\n', i - 1) + 1);
export function lineEnd(t: string, i: number): number {
  const k = t.indexOf('\n', i);
  return k < 0 ? t.length : k;
}
/** The last letter of the line holding `i`, or its start when the line is empty. */
function lastOfLine(t: string, i: number): number {
  const s = lineStart(t, i);
  const e = lineEnd(t, i);
  return e > s ? gPrev(t, e) : s;
}
function firstNonBlank(t: string, i: number): number {
  let k = lineStart(t, i);
  const e = lineEnd(t, i);
  while (k < e && (t[k] === ' ' || t[k] === '\t')) k++;
  return k;
}
/** In Normal mode the cursor sits on a letter, never past a line's last. */
export function clampNormal(t: string, i: number): number {
  i = Math.max(0, Math.min(i, t.length));
  const s = lineStart(t, i);
  const e = lineEnd(t, i);
  return i >= e && e > s ? gPrev(t, e) : i;
}
/** The column (in letters) of `i` on its line. */
function col(t: string, i: number): number {
  let k = lineStart(t, i);
  let n = 0;
  while (k < i) {
    k = gNext(t, k);
    n++;
  }
  return n;
}
/** The position at column `c` of the line starting at `s`; past the end, its last letter (or its end, `past`). */
function atCol(t: string, s: number, c: number, past = false): number {
  const e = lineEnd(t, s);
  let k = s;
  for (let n = 0; n < c && k < e; n++) {
    const q = gNext(t, k);
    if (q >= e && !past) break;
    k = q;
  }
  return k;
}
const lineNo = (t: string, i: number) => {
  let n = 0;
  for (let k = t.indexOf('\n'); k >= 0 && k < i; k = t.indexOf('\n', k + 1)) n++;
  return n;
};
function lineAt(t: string, n: number): number {
  let s = 0;
  for (let k = 0; k < n; k++) {
    const nl = t.indexOf('\n', s);
    if (nl < 0) return s;
    s = nl + 1;
  }
  return s;
}
const lineCount = (t: string) => t.split('\n').length;

// ----- kinds of letter, for words -----

const BLANK = /^\s/u;
const WORD = /^[\p{L}\p{N}\p{M}_]/u;
const PICTO = /^\p{Extended_Pictographic}/u;
function kind(t: string, i: number, big: boolean): number {
  const ch = t[i];
  if (ch === undefined) return 0;
  const c = t.charCodeAt(i);
  if (c < 0x80) {
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') return 0;
    if (big) return 2;
    return /[A-Za-z0-9_]/.test(ch) ? 2 : 1;
  }
  const l = letter(t, i);
  if (BLANK.test(l)) return 0;
  if (big) return 2;
  if (WORD.test(l)) return 2;
  return PICTO.test(l) ? 3 : 1;
}

function wordFwd(t: string, i: number, big: boolean): number {
  const n = t.length;
  if (i >= n) return n;
  const c = kind(t, i, big);
  let j = i;
  if (c !== 0) while (j < n && kind(t, j, big) === c) j = gNext(t, j);
  while (j < n && kind(t, j, big) === 0) {
    if (t[j] === '\n') {
      j++;
      if (j < n && t[j] === '\n') return j; // an empty line is a word
      continue;
    }
    j = gNext(t, j);
  }
  return j;
}

function wordBack(t: string, i: number, big: boolean): number {
  if (i <= 0) return 0;
  let j = gPrev(t, i);
  while (j > 0 && kind(t, j, big) === 0) {
    if (t[j] === '\n' && t[j - 1] === '\n') return j;
    j = gPrev(t, j);
  }
  if (kind(t, j, big) === 0) return j;
  const c = kind(t, j, big);
  while (j > 0) {
    const p = gPrev(t, j);
    if (kind(t, p, big) !== c) break;
    j = p;
  }
  return j;
}

function wordEnd(t: string, i: number, big: boolean): number {
  const n = t.length;
  let j = gNext(t, i);
  while (j < n && kind(t, j, big) === 0) j = gNext(t, j);
  if (j >= n) return i;
  const c = kind(t, j, big);
  for (;;) {
    const q = gNext(t, j);
    if (q >= n || kind(t, q, big) !== c) return j;
    j = q;
  }
}

// ----- motions -----

type MKind = 'excl' | 'incl' | 'line';
interface Move {
  pos: number;
  kind: MKind;
  want?: number | null;
}

const MOTIONS = new Set([
  'h', 'j', 'k', 'l', 'w', 'b', 'e', 'W', 'B', 'E', '0', '^', '$', 'G', '{', '}', '%', ';', ',', 'n', 'N', '*', '#',
  '<Left>', '<Right>', '<Up>', '<Down>', '<BS>', ' ', '<CR>', '+', '-', '_', '<Home>', '<End>', '|',
]);
const ARG_MOTIONS = new Set(['f', 'F', 't', 'T']);
const OPS = new Set(['d', 'c', 'y', '>', '<']);
const CASE_OPS = new Set(['u', 'U', '~']);
const OBJECTS = new Set(['w', 'W', '"', "'", '`', '(', ')', 'b', '[', ']', '{', '}', 'B', '<', '>', 'p']);

interface Ctx {
  st: VimState;
  note: string | null;
}

function findChar(t: string, cur: number, key: string, ch: string, count: number, again: boolean): number | null {
  const s = lineStart(t, cur);
  const e = lineEnd(t, cur);
  const fwd = key === 'f' || key === 't';
  const till = key === 't' || key === 'T';
  const hit = (q: number) => t.startsWith(ch, q) && gNext(t, q) === q + ch.length;
  const step = (q: number) => (fwd ? gNext(t, q) : q > s ? gPrev(t, q) : -1);
  let p = cur;
  for (let k = 0; k < count; k++) {
    let q = step(p);
    // `;` after t steps past the letter it stopped before.
    if (till && again && k === 0 && q >= 0) q = step(q);
    let found = -1;
    for (; q >= s && q < e; q = step(q)) {
      if (hit(q)) {
        found = q;
        break;
      }
      if (!fwd && q === s) break;
    }
    if (found < 0) return null;
    p = found;
  }
  if (till) return fwd ? gPrev(t, p) : gNext(t, p);
  return p;
}

function paragraph(t: string, cur: number, dir: 1 | -1, count: number): number {
  const lines = t.split('\n');
  let l = lineNo(t, cur);
  for (let c = 0; c < count; c++) {
    let seen = false;
    for (let first = true; ; first = false) {
      if (lines[l] !== '') seen = true;
      if (!first && seen && lines[l] === '') break;
      const nl = l + dir;
      if (nl < 0 || nl >= lines.length) {
        if (dir > 0) return t.length;
        return 0;
      }
      l = nl;
    }
  }
  return lineAt(t, l);
}

const PAIRS: Record<string, [string, string]> = {
  '(': ['(', ')'], ')': ['(', ')'], b: ['(', ')'], '[': ['[', ']'], ']': ['[', ']'], '{': ['{', '}'], '}': ['{', '}'], B: ['{', '}'], '<': ['<', '>'], '>': ['<', '>'],
};

function matchPair(t: string, cur: number): number | null {
  const e = lineEnd(t, cur);
  let k = cur;
  while (k < e && !'()[]{}'.includes(t[k])) k++;
  if (k >= e) return null;
  const ch = t[k];
  const [open, close] = PAIRS[ch];
  let depth = 0;
  if (ch === open) {
    for (let j = k + 1; j < t.length; j++) {
      if (t[j] === open) depth++;
      else if (t[j] === close) {
        if (depth === 0) return j;
        depth--;
      }
    }
  } else {
    for (let j = k - 1; j >= 0; j--) {
      if (t[j] === close) depth++;
      else if (t[j] === open) {
        if (depth === 0) return j;
        depth--;
      }
    }
  }
  return null;
}

/** The keyword under the cursor or after it on the line, for `*`. */
function wordUnder(t: string, cur: number): Range | null {
  const e = lineEnd(t, cur);
  let k = cur;
  while (k < e && kind(t, k, false) !== 2) k = gNext(t, k);
  if (k >= e) return null;
  return wordObj(t, k, false, false);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every match of a search, in order. Smart case: a capital in it makes it match case. */
function matches(t: string, query: string, word: boolean): number[] {
  if (!query) return [];
  const re = new RegExp(escapeRe(query), /\p{Lu}/u.test(query) && !word ? 'gu' : 'giu');
  const out: number[] = [];
  for (let m = re.exec(t); m; m = re.exec(t)) {
    const a = m.index;
    const b = a + m[0].length;
    if (!m[0].length) re.lastIndex++;
    if (word && ((a > 0 && kind(t, gPrev(t, a), false) === 2) || (b < t.length && kind(t, b, false) === 2))) continue;
    out.push(a);
  }
  return out;
}

function searchFrom(ctx: Ctx, t: string, cur: number, dir: 1 | -1, count: number): number | null {
  const s = ctx.st.search;
  if (!s) {
    ctx.note = 'No previous search';
    return null;
  }
  const all = matches(t, s.query, s.word);
  if (!all.length) {
    ctx.note = `Pattern not found: ${s.query}`;
    return null;
  }
  let p = cur;
  for (let c = 0; c < count; c++) {
    let next = -1;
    if (dir > 0) {
      for (const m of all) if (m > p) { next = m; break; }
      if (next < 0) {
        next = all[0];
        ctx.note = 'Search hit the end, went on from the top';
      }
    } else {
      for (let i = all.length - 1; i >= 0; i--) if (all[i] < p) { next = all[i]; break; }
      if (next < 0) {
        next = all[all.length - 1];
        ctx.note = 'Search hit the top, went on from the end';
      }
    }
    p = next;
  }
  return p;
}

/**
 * Where a motion goes from `cur`. `op` is true under an operator, where `l` may reach the end of
 * the line. Null when it can't move (vim would beep).
 */
function motion(ctx: Ctx, t: string, cur: number, key: string, arg: string | null, count: number, hasCount: boolean, op: boolean): Move | null {
  const st = ctx.st;
  const s = lineStart(t, cur);
  const e = lineEnd(t, cur);
  switch (key) {
    case 'h':
    case '<Left>':
    case '<BS>': {
      if (cur <= s) return null;
      let p = cur;
      for (let k = 0; k < count && p > s; k++) p = gPrev(t, p);
      return { pos: p, kind: 'excl' };
    }
    case 'l':
    case '<Right>':
    case ' ': {
      let p = cur;
      for (let k = 0; k < count; k++) {
        const q = gNext(t, p);
        if (q > e || (!op && q >= e)) break;
        p = q;
      }
      if (p === cur && !(op && cur < e)) return null;
      return { pos: p, kind: 'excl' };
    }
    case 'j':
    case 'k':
    case '<Down>':
    case '<Up>':
    case '<CR>':
    case '+':
    case '-':
    case '_': {
      const down = key === 'j' || key === '<Down>' || key === '<CR>' || key === '+' || key === '_';
      const n = key === '_' ? count - 1 : count;
      const from = lineNo(t, cur);
      const to = Math.max(0, Math.min(lineCount(t) - 1, from + (down ? n : -n)));
      if (to === from && n > 0) return null;
      const ls = lineAt(t, to);
      if (key === '<CR>' || key === '+' || key === '-' || key === '_') return { pos: firstNonBlank(t, ls), kind: 'line', want: null };
      const w = st.want ?? col(t, cur);
      return { pos: w === Infinity ? lastOfLine(t, ls) : atCol(t, ls, w), kind: 'line', want: w };
    }
    case 'gg':
    case 'G': {
      const to = hasCount ? Math.min(count, lineCount(t)) - 1 : key === 'gg' ? 0 : lineCount(t) - 1;
      const ls = lineAt(t, to);
      const w = st.want ?? col(t, cur);
      return { pos: w === Infinity ? lastOfLine(t, ls) : atCol(t, ls, w), kind: 'line', want: w };
    }
    case '0':
    case '<Home>':
      return { pos: s, kind: 'excl' };
    case '^':
      return { pos: firstNonBlank(t, cur), kind: 'excl' };
    case '$':
    case '<End>': {
      const to = Math.min(lineCount(t) - 1, lineNo(t, cur) + count - 1);
      const ls = lineAt(t, to);
      if (op) {
        const le = lineEnd(t, ls);
        return le > ls ? { pos: gPrev(t, le), kind: 'incl', want: Infinity } : { pos: le, kind: 'excl', want: Infinity };
      }
      return { pos: lastOfLine(t, ls), kind: 'incl', want: Infinity };
    }
    case 'w':
    case 'W': {
      let p = cur;
      for (let k = 0; k < count; k++) {
        const q = wordFwd(t, p, key === 'W');
        // Under an operator, the last word doesn't take the line break after it.
        if (op && k === count - 1 && q > lineEnd(t, p) && lineEnd(t, p) > p) {
          p = lineEnd(t, p);
          break;
        }
        p = q;
      }
      if (p === cur) return null;
      return { pos: p, kind: 'excl' };
    }
    case 'b':
    case 'B': {
      let p = cur;
      for (let k = 0; k < count; k++) p = wordBack(t, p, key === 'B');
      return p === cur ? null : { pos: p, kind: 'excl' };
    }
    case 'e':
    case 'E': {
      let p = cur;
      for (let k = 0; k < count; k++) p = wordEnd(t, p, key === 'E');
      return p === cur ? null : { pos: p, kind: 'incl' };
    }
    case 'f':
    case 'F':
    case 't':
    case 'T': {
      if (!arg) return null;
      st.find = { key, ch: arg };
      const p = findChar(t, cur, key, arg, count, false);
      return p == null ? null : { pos: p, kind: key === 'f' || key === 't' ? 'incl' : 'excl' };
    }
    case ';':
    case ',': {
      const f = st.find;
      if (!f) return null;
      const flip: Record<string, string> = { f: 'F', F: 'f', t: 'T', T: 't' };
      const k2 = key === ';' ? f.key : flip[f.key];
      const p = findChar(t, cur, k2, f.ch, count, true);
      return p == null ? null : { pos: p, kind: k2 === 'f' || k2 === 't' ? 'incl' : 'excl' };
    }
    case '{':
    case '}':
      return { pos: paragraph(t, cur, key === '}' ? 1 : -1, count), kind: 'excl' };
    case '|':
      return { pos: atCol(t, s, count - 1, op), kind: 'excl' };
    case 'g_': {
      const ls = lineAt(t, Math.min(lineCount(t) - 1, lineNo(t, cur) + count - 1));
      let k = lineEnd(t, ls);
      while (k > ls && (t[k - 1] === ' ' || t[k - 1] === '\t')) k--;
      return { pos: k > ls ? gPrev(t, k) : ls, kind: 'incl' };
    }
    case '%': {
      if (hasCount) {
        // 50%: that far down the text.
        const l = Math.max(0, Math.min(lineCount(t), Math.ceil((count * lineCount(t)) / 100)) - 1);
        return { pos: firstNonBlank(t, lineAt(t, l)), kind: 'line', want: null };
      }
      const p = matchPair(t, cur);
      return p == null ? null : { pos: p, kind: 'incl' };
    }
    case 'n':
    case 'N': {
      const d = st.search?.dir ?? 1;
      const p = searchFrom(ctx, t, cur, key === 'n' ? d : (-d as 1 | -1), count);
      return p == null ? null : { pos: p, kind: 'excl' };
    }
    case '*':
    case '#': {
      const w = wordUnder(t, cur);
      if (!w) {
        ctx.note = 'No word under the cursor';
        return null;
      }
      const dir = key === '*' ? 1 : -1;
      st.search = { query: t.slice(w.a, w.b), dir, word: true };
      // From the word's start, so neither stops on the word itself.
      const p = searchFrom(ctx, t, w.a, dir, count);
      return p == null ? null : { pos: p, kind: 'excl' };
    }
  }
  return null;
}

// ----- text objects -----

interface Range {
  a: number;
  b: number;
  line?: boolean;
}

function wordObj(t: string, i: number, big: boolean, around: boolean): Range | null {
  const s = lineStart(t, i);
  const e = lineEnd(t, i);
  if (e === s) return { a: i, b: i };
  if (i >= e) i = gPrev(t, e);
  const c = kind(t, i, big);
  let a = i;
  while (a > s) {
    const p = gPrev(t, a);
    if (kind(t, p, big) !== c) break;
    a = p;
  }
  let b = gNext(t, i);
  while (b < e && kind(t, b, big) === c) b = gNext(t, b);
  if (!around) return { a, b };
  if (c === 0) {
    if (b < e) {
      const c2 = kind(t, b, big);
      while (b < e && kind(t, b, big) === c2) b = gNext(t, b);
    }
    return { a, b };
  }
  let b2 = b;
  while (b2 < e && kind(t, b2, big) === 0) b2 = gNext(t, b2);
  if (b2 > b) return { a, b: b2 };
  let a2 = a;
  while (a2 > s && kind(t, gPrev(t, a2), big) === 0) a2 = gPrev(t, a2);
  // The indent at the line's start stays.
  return { a: a2 > s || a2 === a ? a2 : a, b };
}

function quoteObj(t: string, i: number, q: string, around: boolean): Range | null {
  const s = lineStart(t, i);
  const e = lineEnd(t, i);
  const qs: number[] = [];
  for (let k = s; k < e; k++) if (t[k] === q && t[k - 1] !== '\\') qs.push(k);
  let open: number | undefined;
  let close: number | undefined;
  const at = qs.indexOf(i);
  if (at >= 0) {
    if (at % 2 === 0) [open, close] = [i, qs[at + 1]];
    else [open, close] = [qs[at - 1], i];
  } else {
    const before = qs.filter((k) => k < i).length;
    if (before % 2 === 1) [open, close] = [qs[before - 1], qs[before]];
    else [open, close] = [qs[before], qs[before + 1]];
  }
  if (open === undefined || close === undefined) return null;
  if (!around) return { a: open + 1, b: close };
  const a = open;
  const b = close + 1;
  let b2 = b;
  while (b2 < e && (t[b2] === ' ' || t[b2] === '\t')) b2++;
  if (b2 > b) return { a, b: b2 };
  let a2 = a;
  while (a2 > s && (t[a2 - 1] === ' ' || t[a2 - 1] === '\t')) a2--;
  return { a: a2, b };
}

function pairObj(t: string, i: number, open: string, close: string, around: boolean): Range | null {
  let a = -1;
  if (t[i] === open) a = i;
  else {
    let depth = 0;
    for (let k = i - 1; k >= 0; k--) {
      if (t[k] === close) depth++;
      else if (t[k] === open) {
        if (depth === 0) {
          a = k;
          break;
        }
        depth--;
      }
    }
  }
  if (a < 0) return null;
  let b = -1;
  let depth = 0;
  for (let k = a + 1; k < t.length; k++) {
    if (t[k] === open) depth++;
    else if (t[k] === close) {
      if (depth === 0) {
        b = k;
        break;
      }
      depth--;
    }
  }
  if (b < 0) return null;
  if (around) return { a, b: b + 1 };
  // A block whose brackets sit on their own lines: its inside is whole lines.
  if (t[a + 1] === '\n') {
    let k = b;
    while (k > a + 1 && (t[k - 1] === ' ' || t[k - 1] === '\t')) k--;
    if (k > a + 2 && t[k - 1] === '\n') return { a: a + 2, b: k, line: true };
  }
  return { a: a + 1, b };
}

function paraObj(t: string, i: number, around: boolean): Range {
  const lines = t.split('\n');
  const blank = (l: number) => lines[l].trim() === '';
  const cur = lineNo(t, i);
  const type = blank(cur);
  let first = cur;
  let last = cur;
  while (first > 0 && blank(first - 1) === type) first--;
  while (last < lines.length - 1 && blank(last + 1) === type) last++;
  if (around) {
    if (last < lines.length - 1) {
      const t2 = blank(last + 1);
      while (last < lines.length - 1 && blank(last + 1) === t2) last++;
    } else if (!type) {
      while (first > 0 && blank(first - 1)) first--;
    }
  }
  const a = lineAt(t, first);
  const lastStart = lineAt(t, last);
  const le = lineEnd(t, lastStart);
  return { a, b: le < t.length ? le + 1 : le, line: true };
}

function textObject(t: string, i: number, around: boolean, ch: string): Range | null {
  if (ch === 'w' || ch === 'W') return wordObj(t, i, ch === 'W', around);
  if (ch === '"' || ch === "'" || ch === '`') return quoteObj(t, i, ch, around);
  if (ch === 'p') return paraObj(t, i, around);
  const p = PAIRS[ch];
  return p ? pairObj(t, i, p[0], p[1], around) : null;
}

// ----- the command parser -----

interface Cmd {
  count: number;
  hasCount: boolean;
  /** The operator (d c y > <), if any. */
  op: string | null;
  /** The command or motion key (`gg` for g g). */
  key: string;
  arg: string | null;
  /** A text object: `i` or `a`, then its letter in `arg`. */
  obj: 'i' | 'a' | null;
}

type Parse = { s: 'more' } | { s: 'bad' } | { s: 'ok'; cmd: Cmd };

function readCount(keys: string[], i: number): [number, number] {
  let n = '';
  while (i < keys.length && /^[0-9]$/.test(keys[i]) && !(n === '' && keys[i] === '0')) n += keys[i++];
  return [n ? Math.min(9999, parseInt(n, 10)) : 0, i];
}

const NORMAL_CMDS = new Set(['i', 'a', 'I', 'A', 'o', 'O', 'x', 'X', '<Del>', 's', 'S', '~', 'J', 'D', 'C', 'Y', 'p', 'P', 'u', '<C-r>', '.', 'v', 'V', '/', '?', '<Esc>']);
const VISUAL_CMDS = new Set(['d', 'x', '<Del>', 'X', 'D', 'c', 's', 'C', 'S', 'R', 'y', 'Y', '>', '<', '~', 'u', 'U', 'J', 'p', 'P', 'o', 'O', 'v', 'V', '/', '?', '<Esc>']);

function parse(keys: string[], visual: boolean): Parse {
  let [c1, i] = readCount(keys, 0);
  if (i >= keys.length) return { s: 'more' };
  const k = keys[i++];
  const done = (cmd: Partial<Cmd> & { key: string }): Parse => ({ s: 'ok', cmd: { count: c1 || 1, hasCount: c1 > 0, op: null, arg: null, obj: null, ...cmd } });
  const motionAt = (j: number, op: string | null, count: number, hasCount: boolean): Parse => {
    if (j >= keys.length) return { s: 'more' };
    const m = keys[j];
    if (op && (m === 'i' || m === 'a')) {
      if (j + 1 >= keys.length) return { s: 'more' };
      return OBJECTS.has(keys[j + 1]) ? { s: 'ok', cmd: { count, hasCount, op, key: m, arg: keys[j + 1], obj: m } } : { s: 'bad' };
    }
    if (MOTIONS.has(m)) return { s: 'ok', cmd: { count, hasCount, op, key: m, arg: null, obj: null } };
    if (ARG_MOTIONS.has(m)) return j + 1 >= keys.length ? { s: 'more' } : { s: 'ok', cmd: { count, hasCount, op, key: m, arg: keys[j + 1], obj: null } };
    if (m === 'g') {
      if (j + 1 >= keys.length) return { s: 'more' };
      const g2 = keys[j + 1];
      return g2 === 'g' || g2 === '_' ? { s: 'ok', cmd: { count, hasCount, op, key: 'g' + g2, arg: null, obj: null } } : { s: 'bad' };
    }
    return { s: 'bad' };
  };
  if (visual) {
    if (k === 'i' || k === 'a') {
      if (i >= keys.length) return { s: 'more' };
      return OBJECTS.has(keys[i]) ? done({ key: k, obj: k, arg: keys[i] }) : { s: 'bad' };
    }
    if (VISUAL_CMDS.has(k)) return done({ key: k });
    if (k === 'r') return i >= keys.length ? { s: 'more' } : done({ key: 'r', arg: keys[i] });
    return motionAt(i - 1, null, c1 || 1, c1 > 0);
  }
  if (NORMAL_CMDS.has(k)) return done({ key: k });
  if (k === 'r') return i >= keys.length ? { s: 'more' } : done({ key: 'r', arg: keys[i] });
  if (k === 'g' && i < keys.length && CASE_OPS.has(keys[i])) {
    // gu gU g~: case operators; doubled (gUU, gUgU) the whole line.
    const c = keys[i];
    const op = 'g' + c;
    const [c2, j] = readCount(keys, i + 1);
    const count = (c1 || 1) * (c2 || 1);
    const hasCount = c1 > 0 || c2 > 0;
    if (j >= keys.length) return { s: 'more' };
    const line = { s: 'ok' as const, cmd: { count, hasCount, op, key: op, arg: null, obj: null } };
    if (keys[j] === c) return line;
    if (keys[j] === 'g') {
      if (j + 1 >= keys.length) return { s: 'more' };
      if (keys[j + 1] === c) return line;
    }
    return motionAt(j, op, count, hasCount);
  }
  if (OPS.has(k)) {
    const [c2, j] = readCount(keys, i);
    const count = (c1 || 1) * (c2 || 1);
    const hasCount = c1 > 0 || c2 > 0;
    if (j >= keys.length) return { s: 'more' };
    if (keys[j] === k) return { s: 'ok', cmd: { count, hasCount, op: k, key: k, arg: null, obj: null } };
    return motionAt(j, k, count, hasCount);
  }
  return motionAt(i - 1, null, c1 || 1, c1 > 0);
}

/** Whether the next key is a letter to find or to put (f, t, r…) or the search prompt's: the field sends the character typed, not the key's place. */
export function wantsChar(s: VimState): boolean {
  if (s.mode === 'search') return true;
  const p = s.pending;
  if (!p.length) return false;
  const last = p[p.length - 1];
  if (!['f', 'F', 't', 'T', 'r'].includes(last)) return false;
  // After an operator's i or a, the letter names a text object.
  const before = p[p.length - 2];
  return before !== 'i' && before !== 'a';
}

// ----- editing -----

interface Ed {
  t: string;
  cur: number;
  st: VimState;
  yank: string | null;
  note: string | null;
}

function pushUndo(st: VimState, before: string) {
  st.undo.push({ text: before });
  if (st.undo.length > UNDO_MAX) st.undo.shift();
  st.redo = [];
}

/** Where two texts start to differ: the cursor's place after an undo. */
function firstDiff(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  // Not inside a letter.
  while (i > 0 && i < b.length && isLow(b.charCodeAt(i))) i--;
  // Lines put back at the end: the cursor goes to the first of them, not the line break before.
  if (i >= a.length && b[i] === '\n') i++;
  return i;
}

function splice(ed: Ed, a: number, b: number, ins: string) {
  ed.t = ed.t.slice(0, a) + ins + ed.t.slice(b);
}

/** The whole lines from the one holding `a` to the one holding `b`: start, and end before its line break. */
function lines(t: string, a: number, b: number): [number, number] {
  return [lineStart(t, Math.min(a, b)), lineEnd(t, Math.max(a, b))];
}

function deleteLines(ed: Ed, s: number, e: number) {
  ed.st.reg = { text: ed.t.slice(s, e) + '\n', line: true };
  if (e < ed.t.length) {
    splice(ed, s, e + 1, '');
    ed.cur = firstNonBlank(ed.t, s);
  } else if (s > 0) {
    splice(ed, s - 1, e, '');
    ed.cur = firstNonBlank(ed.t, lineStart(ed.t, s - 1));
  } else {
    splice(ed, s, e, '');
    ed.cur = 0;
  }
}

function shiftLines(ed: Ed, s: number, e: number, dir: 1 | -1, times: number) {
  const block = ed.t.slice(s, e).split('\n').map((l) => {
    for (let k = 0; k < times; k++) {
      if (dir > 0) l = l === '' ? l : SHIFT + l;
      else if (l.startsWith('\t')) l = l.slice(1);
      else {
        const lead = l.length - l.trimStart().length;
        l = l.slice(Math.min(SHIFT.length, lead));
      }
    }
    return l;
  });
  splice(ed, s, e, block.join('\n'));
  ed.cur = firstNonBlank(ed.t, s);
}

function toggleCase(s: string, how: '~' | 'u' | 'U'): string {
  let out = '';
  for (const ch of s) {
    const lo = ch.toLowerCase();
    const up = ch.toUpperCase();
    out += how === 'u' ? lo : how === 'U' ? up : ch === lo ? up : lo;
  }
  return out;
}

function joinLines(ed: Ed, count: number) {
  const joins = Math.max(1, count - 1);
  for (let k = 0; k < joins; k++) {
    const t = ed.t;
    const e = lineEnd(t, ed.cur);
    if (e >= t.length) return;
    const s = lineStart(t, e);
    let n = e + 1;
    while (n < t.length && (t[n] === ' ' || t[n] === '\t')) n++;
    const nextEmpty = n >= t.length || t[n] === '\n';
    const glue = nextEmpty || e === s || t[e - 1] === ' ' || t[e - 1] === '\t' || t[n] === ')' ? '' : ' ';
    splice(ed, e, n, glue);
    ed.cur = glue || !nextEmpty || e === s ? e : gPrev(ed.t, e);
  }
}

function put(ed: Ed, before: boolean, count: number) {
  const r = ed.st.reg;
  if (!r) return;
  if (r.line) {
    const text = r.text.repeat(count);
    if (before) {
      const s = lineStart(ed.t, ed.cur);
      splice(ed, s, s, text);
      ed.cur = firstNonBlank(ed.t, s);
    } else {
      const e = lineEnd(ed.t, ed.cur);
      if (e < ed.t.length) {
        splice(ed, e + 1, e + 1, text);
        ed.cur = firstNonBlank(ed.t, e + 1);
      } else {
        splice(ed, e, e, '\n' + text.slice(0, -1));
        ed.cur = firstNonBlank(ed.t, e + 1);
      }
    }
    return;
  }
  const text = r.text.repeat(count);
  const empty = lineStart(ed.t, ed.cur) === lineEnd(ed.t, ed.cur);
  const at = before || empty ? ed.cur : gNext(ed.t, ed.cur);
  splice(ed, at, at, text);
  ed.cur = text.includes('\n') ? at : gPrev(ed.t, at + text.length);
}

/** Apply an operator to a range. Returns true when it opens Insert mode. */
function operate(ed: Ed, op: string, r: Range, count: number): boolean {
  const t = ed.t;
  if (op.startsWith('g')) {
    const how = op[1] === 'u' ? 'u' : op[1] === 'U' ? 'U' : '~';
    const [a, b] = r.line ? [lineStart(t, r.a), lineEnd(t, r.b)] : [Math.min(r.a, r.b), Math.max(r.a, r.b)];
    splice(ed, a, b, toggleCase(t.slice(a, b), how));
    if (!r.line) ed.cur = a;
    else if (ed.cur < a || ed.cur > b) ed.cur = a;
    return false;
  }
  if (op === '>' || op === '<') {
    const [s, e] = lines(t, r.a, r.line ? r.b : Math.max(r.a, r.b - 1));
    shiftLines(ed, s, e, op === '>' ? 1 : -1, count);
    return false;
  }
  if (r.line) {
    // A linewise range: `a` and `b` are anywhere in its first and last lines.
    const s = lineStart(t, r.a);
    const e = lineEnd(t, Math.max(s, r.b));
    if (op === 'y') {
      ed.st.reg = { text: t.slice(s, e) + '\n', line: true };
      ed.yank = ed.st.reg.text;
      if (lineStart(t, ed.cur) !== s && ed.cur > s) ed.cur = atCol(t, s, col(t, ed.cur));
      return false;
    }
    if (op === 'd') {
      deleteLines(ed, s, e);
      return false;
    }
    // c: the lines' text goes, its indent stays (autoindent).
    ed.st.reg = { text: t.slice(s, e) + '\n', line: true };
    const ind = /^[ \t]*/.exec(t.slice(s, e))![0];
    splice(ed, s, e, ind);
    ed.cur = s + ind.length;
    return true;
  }
  const a = Math.min(r.a, r.b);
  const b = Math.max(r.a, r.b);
  const text = t.slice(a, b);
  if (op === 'y') {
    ed.st.reg = { text, line: false };
    ed.yank = text;
    ed.cur = a;
    return false;
  }
  if (text) ed.st.reg = { text, line: false };
  splice(ed, a, b, '');
  ed.cur = a;
  return op === 'c';
}

// ----- the step -----

function viewOf(st: VimState, t: string, cur: number): Buf {
  if (st.mode === 'insert') return { text: t, start: cur, end: cur };
  if (st.mode === 'visual' || st.mode === 'vline' || (st.mode === 'search' && st.prompt && st.prompt.from !== 'normal')) {
    const vl = st.mode === 'vline' || st.prompt?.from === 'vline';
    const a = Math.min(st.anchor, st.cursor);
    const b = Math.max(st.anchor, st.cursor);
    if (vl) {
      const e = lineEnd(t, b);
      return { text: t, start: lineStart(t, a), end: e < t.length ? e + 1 : e };
    }
    return { text: t, start: a, end: gNext(t, b) };
  }
  const c = clampNormal(t, cur);
  return { text: t, start: c, end: gNext(t, c) };
}

function out(st: VimState, t: string, cur: number, extra: Partial<Step> = {}): Step {
  if (st.mode === 'normal') cur = clampNormal(t, cur);
  st.last = t;
  return { state: st, buf: viewOf(st, t, cur), yank: null, leave: false, note: null, ...extra };
}

const clone = (s: VimState): VimState => ({ ...s, pending: [...s.pending], undo: [...s.undo], redo: [...s.redo] });

/** The field took the focus: it starts in Insert, as typing always did. */
export function enter(s: VimState, b: Buf): VimState {
  const st = clone(s);
  st.mode = 'insert';
  st.pending = [];
  st.prompt = null;
  if (st.last != null && st.last !== b.text) {
    // Other text than the engine left (another task in the same field, a reload): its undo would bring the old text back.
    st.undo = [];
    st.redo = [];
  }
  st.last = b.text;
  st.run = { before: { text: b.text }, textAt: b.text, at: b.start, keys: null, count: 1 };
  return st;
}

/** The field lost the focus: a run of typing ends there (one undo step); next time it starts in Insert. */
export function leave(s: VimState, b: Buf): VimState {
  const st = clone(s);
  if (st.mode === 'insert') endRun(st, b, false);
  st.mode = 'insert';
  st.pending = [];
  st.prompt = null;
  st.run = null;
  st.last = b.text;
  return st;
}

/** End an Insert run: one undo step for it, and the dot learns what was typed. Returns the text, the typed text repeated for a count. */
function endRun(st: VimState, b: Buf, repeat: boolean): { text: string; caret: number } {
  let text = b.text;
  let caret = b.start;
  const run = st.run;
  st.run = null;
  if (!run) return { text, caret };
  const t0 = run.textAt;
  const p = Math.min(run.at, t0.length);
  let pre = 0;
  const maxPre = Math.min(p, text.length);
  while (pre < maxPre && t0.charCodeAt(pre) === text.charCodeAt(pre)) pre++;
  let suf = 0;
  while (suf < t0.length - pre && suf < text.length - pre && t0.charCodeAt(t0.length - 1 - suf) === text.charCodeAt(text.length - 1 - suf)) suf++;
  const typed = text.slice(pre, text.length - suf);
  const removed = t0.length - pre - suf;
  const ins: Ins = { back: p - pre, fwd: Math.max(0, removed - (p - pre)), text: typed };
  if (repeat && run.count > 1 && run.open) {
    // 3o: the new lines again, below.
    const block = text.slice(lineStart(text, Math.min(run.at, text.length)), lineEnd(text, caret));
    const at = lineEnd(text, caret);
    const more = ('\n' + block).repeat(run.count - 1);
    text = text.slice(0, at) + more + text.slice(at);
    caret = at + more.length;
  } else if (repeat && run.count > 1 && typed && ins.back === 0 && ins.fwd === 0) {
    const more = typed.repeat(run.count - 1);
    const at = pre + typed.length;
    text = text.slice(0, at) + more + text.slice(at);
    caret = at + more.length;
  }
  if (run.keys) st.dot = { keys: run.keys, ins };
  if (text !== run.before.text) pushUndo(st, run.before.text);
  return { text, caret };
}

function startInsert(ed: Ed, keys: string[] | null, before: string, count = 1, open = false) {
  ed.st.mode = 'insert';
  ed.st.run = { before: { text: before }, textAt: ed.t, at: ed.cur, keys, count, open };
}

/** Feed one key. `b` is the field as it is now (the user may have clicked or typed since). */
export function feed(s: VimState, b: Buf, key: string): Step {
  const st = clone(s);
  // Line breaks are \n here; a field normally gives no \r, but a pasted CRLF is mended.
  if (b.text.includes('\r')) {
    const fix = (i: number) => i - (b.text.slice(0, i).match(/\r(?=\n)/g)?.length ?? 0);
    b = { text: b.text.replace(/\r\n/g, '\n').replace(/\r/g, '\n'), start: fix(b.start), end: fix(b.end) };
  }
  const t = b.text;

  if (key === '<Click>') {
    st.pending = [];
    st.prompt = null;
    if (st.mode !== 'insert') st.mode = 'normal';
    st.want = null;
    return out(st, t, b.start);
  }

  if (st.mode === 'insert') {
    if (key !== '<Esc>') return out(st, t, b.start);
    const r = endRun(st, b, true);
    st.mode = 'normal';
    st.want = null;
    const c = r.caret > lineStart(r.text, r.caret) ? gPrev(r.text, r.caret) : r.caret;
    return out(st, r.text, c);
  }

  if (st.mode === 'search') return searchKey(st, t, key);

  const visual = st.mode === 'visual' || st.mode === 'vline';
  const cur = visual ? Math.min(st.cursor, t.length) : clampNormal(t, b.start);
  if (visual) st.anchor = Math.min(st.anchor, t.length);

  if (key === '<Esc>' && st.pending.length) {
    st.pending = [];
    return out(st, t, cur);
  }
  st.pending.push(key);
  const p = parse(st.pending, visual);
  if (p.s === 'more') return out(st, t, visual ? st.cursor : cur);
  const keys = st.pending;
  st.pending = [];
  if (p.s === 'bad') return out(st, t, cur);
  return visual ? visualCmd(st, t, cur, p.cmd) : normalCmd(st, t, cur, p.cmd, keys, false);
}

function searchKey(st: VimState, t: string, key: string): Step {
  const pr = st.prompt!;
  const back = (mode: Mode) => {
    st.mode = mode;
    st.prompt = null;
  };
  const cur = st.cursor;
  if (key === '<Esc>') {
    back(pr.from);
    return out(st, t, cur);
  }
  if (key === '<BS>') {
    if (!pr.query) {
      back(pr.from);
      return out(st, t, cur);
    }
    st.prompt = { ...pr, query: pr.query.slice(0, gPrev(pr.query, pr.query.length)) };
    return out(st, t, cur);
  }
  if (key === '<CR>') {
    back(pr.from);
    if (pr.query) st.search = { query: pr.query, dir: pr.dir, word: false };
    else if (st.search) st.search = { ...st.search, dir: pr.dir };
    const ctx: Ctx = { st, note: null };
    const p = searchFrom(ctx, t, cur, pr.dir, 1);
    if (p != null) {
      st.cursor = p;
      st.want = null;
    }
    return out(st, t, p ?? cur, { note: ctx.note });
  }
  if (key.startsWith('<')) return out(st, t, cur);
  st.prompt = { ...pr, query: pr.query + (key === ' ' ? ' ' : key) };
  return out(st, t, cur);
}

const countKeys = (n: number) => String(n).split('');

function normalCmd(st: VimState, t: string, cur: number, cmd: Cmd, keys: string[], replay: boolean): Step {
  const ed: Ed = { t, cur, st, yank: null, note: null };
  const before = t;
  const { count } = cmd;
  /** A change: one undo step, and the dot remembers it. */
  const changed = (insert: boolean, dotKeys: string[] = keys) => {
    if (insert) {
      const counted = !cmd.op && ['i', 'a', 'I', 'A', 'o', 'O'].includes(cmd.key);
      startInsert(ed, replay ? null : dotKeys, before, counted ? count : 1, cmd.key === 'o' || cmd.key === 'O');
      return finish();
    }
    if (ed.t !== before) pushUndo(st, before);
    if (!replay) st.dot = { keys: dotKeys, ins: null };
    return finish();
  };
  const finish = (): Step => {
    const s = out(st, ed.t, ed.cur, { yank: ed.yank, note: ed.note });
    return s;
  };

  if (cmd.op) {
    const op = cmd.op;
    st.want = null;
    let r: Range | null = null;
    if (cmd.key === op) {
      // dd, cc, yy, >>, <<: count lines.
      const last = Math.min(lineCount(t) - 1, lineNo(t, cur) + count - 1);
      const s = lineStart(t, cur);
      const e = lineEnd(t, lineAt(t, last));
      r = { a: s, b: e, line: true };
      if (op === '>' || op === '<') {
        shiftLines(ed, s, e, op === '>' ? 1 : -1, 1);
        return changed(false);
      }
    } else if (cmd.obj) {
      r = textObject(t, cur, cmd.obj === 'a', cmd.arg!);
      if (r && r.line && r.b > r.a) r = { a: r.a, b: r.b - (t[r.b - 1] === '\n' ? 1 : 0), line: true };
      else if (r && r.line) r = { a: r.a, b: r.a };
    } else {
      // cw on a word is ce.
      let key = cmd.key;
      let m: Move | null;
      const ctx: Ctx = { st, note: null };
      if (op === 'c' && (key === 'w' || key === 'W') && kind(t, cur, key === 'W') !== 0) {
        key = key === 'w' ? 'e' : 'E';
        let p = cur;
        for (let k = 0; k < count; k++) {
          const q = gNext(t, p);
          // Already on a word's last letter: the first count stops there.
          if (k === 0 && (q >= t.length || kind(t, q, key === 'E') !== kind(t, p, key === 'E'))) continue;
          p = wordEnd(t, p, key === 'E');
        }
        m = { pos: p, kind: 'incl' };
      } else m = motion(ctx, t, cur, key, cmd.arg, count, cmd.hasCount, true);
      ed.note = ctx.note;
      if (!m) return finish();
      if (m.kind === 'line') r = { a: Math.min(cur, m.pos), b: lineEnd(t, Math.max(cur, m.pos)), line: true };
      else {
        let a = Math.min(cur, m.pos);
        let bb = Math.max(cur, m.pos);
        if (m.kind === 'incl') bb = gNext(t, bb);
        // An exclusive motion ending at a line's start stops at the end of the line before; from the
        // first letter of a line it takes whole lines (as d} does).
        let line = false;
        if (m.kind === 'excl' && bb > a && t[bb - 1] === '\n' && lineNo(t, bb) > lineNo(t, a)) {
          bb--;
          if (a <= firstNonBlank(t, a)) line = true;
        }
        r = line ? { a, b: bb, line: true } : { a, b: bb };
        if (a === bb && !line && op !== 'c') return finish();
      }
    }
    if (!r) return finish();
    const ins = operate(ed, op, r, 1);
    if (op === 'y') return finish();
    return changed(ins);
  }

  switch (cmd.key) {
    case '<Esc>':
      return { ...finish(), leave: true };
    case 'i':
    case 'a':
    case 'I':
    case 'A':
    case 'o':
    case 'O': {
      const s = lineStart(t, cur);
      const e = lineEnd(t, cur);
      if (cmd.key === 'a') ed.cur = e > s ? gNext(t, cur) : cur;
      else if (cmd.key === 'I') ed.cur = firstNonBlank(t, cur);
      else if (cmd.key === 'A') ed.cur = e;
      else if (cmd.key === 'o' || cmd.key === 'O') {
        const ind = /^[ \t]*/.exec(t.slice(s, e))![0];
        if (cmd.key === 'o') {
          splice(ed, e, e, '\n' + ind);
          ed.cur = e + 1 + ind.length;
        } else {
          splice(ed, s, s, ind + '\n');
          ed.cur = s + ind.length;
        }
      }
      return changed(true);
    }
    case 'x':
    case '<Del>':
    case 's':
    case 'X': {
      const s = lineStart(t, cur);
      const e = lineEnd(t, cur);
      let a = cur;
      let bb = cur;
      if (cmd.key === 'X') {
        for (let k = 0; k < count && a > s; k++) a = gPrev(t, a);
      } else for (let k = 0; k < count && bb < e; k++) bb = gNext(t, bb);
      if (a === bb && cmd.key !== 's') return finish();
      operate(ed, 'd', { a, b: bb }, 1);
      return changed(cmd.key === 's');
    }
    case 'S':
      return normalCmd(st, t, cur, { ...cmd, op: 'c', key: 'c' }, keys, replay);
    case 'D':
    case 'C':
    case 'Y':
      return normalCmd(st, t, cur, { ...cmd, op: cmd.key === 'D' ? 'd' : cmd.key === 'C' ? 'c' : 'y', key: '$' }, keys, replay);
    case 'r': {
      const arg = cmd.arg;
      if (!arg || (arg.startsWith('<') && arg !== '<CR>')) return finish();
      const e = lineEnd(t, cur);
      let bb = cur;
      for (let k = 0; k < count; k++) {
        if (bb >= e) return finish();
        bb = gNext(t, bb);
      }
      const n = count;
      if (arg === '<CR>') {
        // r Enter: the letters become one line break.
        splice(ed, cur, bb, '\n');
        ed.cur = cur + 1;
        return changed(false);
      }
      splice(ed, cur, bb, arg.repeat(n));
      ed.cur = cur + arg.length * (n - 1);
      return changed(false);
    }
    case '~': {
      const e = lineEnd(t, cur);
      let bb = cur;
      for (let k = 0; k < count && bb < e; k++) bb = gNext(t, bb);
      if (bb === cur) return finish();
      const nt = toggleCase(t.slice(cur, bb), '~');
      splice(ed, cur, bb, nt);
      ed.cur = cur + nt.length;
      return changed(false);
    }
    case 'J':
      joinLines(ed, count);
      return changed(false);
    case 'p':
    case 'P':
      if (!st.reg) return finish();
      put(ed, cmd.key === 'P', count);
      return changed(false);
    case 'u':
    case '<C-r>': {
      const from = cmd.key === 'u' ? st.undo : st.redo;
      const to = cmd.key === 'u' ? st.redo : st.undo;
      let text = t;
      let n = 0;
      for (; n < count && from.length; n++) {
        to.push({ text });
        text = from.pop()!.text;
      }
      if (!n) {
        ed.note = cmd.key === 'u' ? 'Already at the oldest change' : 'Already at the newest change';
        return finish();
      }
      ed.t = text;
      ed.cur = firstDiff(t, text);
      return finish();
    }
    case '.': {
      const d = st.dot;
      if (!d) return finish();
      const mark = st.undo.length;
      let dk = d.keys;
      if (cmd.hasCount) {
        const [, i] = readCount(dk, 0);
        dk = [...countKeys(count), ...dk.slice(i)];
      }
      let s: VimState = st;
      let buf: Buf = { text: t, start: cur, end: cur };
      for (const k of dk) {
        const r = replayKey(s, buf, k);
        s = r.state;
        buf = r.buf;
      }
      if (s.mode === 'insert') {
        const ins = d.ins;
        let text = buf.text;
        let c = buf.start;
        if (ins) {
          const a = Math.max(0, c - ins.back);
          text = text.slice(0, a) + ins.text + text.slice(Math.min(text.length, c + ins.fwd));
          c = a + ins.text.length;
        }
        const r = feed(s, { text, start: c, end: c }, '<Esc>');
        s = r.state;
        buf = r.buf;
      }
      // One undo step for the whole repeat; the dot stays what it was.
      s.undo = s.undo.slice(0, mark + 1);
      s.dot = d;
      return { state: s, buf: buf, yank: null, leave: false, note: null };
    }
    case 'v':
    case 'V':
      st.mode = cmd.key === 'v' ? 'visual' : 'vline';
      st.anchor = cur;
      st.cursor = cur;
      return finish();
    case '/':
    case '?':
      st.mode = 'search';
      st.cursor = cur;
      st.prompt = { query: '', dir: cmd.key === '/' ? 1 : -1, from: 'normal' };
      return finish();
  }

  // A motion.
  const ctx: Ctx = { st, note: null };
  const m = motion(ctx, t, cur, cmd.key, cmd.arg, count, cmd.hasCount, false);
  ed.note = ctx.note;
  if (m) {
    ed.cur = m.pos;
    st.want = m.want !== undefined ? m.want : null;
  }
  return finish();
}

/** One key of a dot repeat: as typed, but the change it makes isn't learned again. */
function replayKey(s: VimState, b: Buf, key: string): Step {
  if (s.mode === 'insert') return { state: s, buf: b, yank: null, leave: false, note: null };
  const st = clone(s);
  const visual = st.mode === 'visual' || st.mode === 'vline';
  const cur = visual ? st.cursor : clampNormal(b.text, b.start);
  st.pending.push(key);
  const p = parse(st.pending, visual);
  if (p.s === 'more') return out(st, b.text, cur);
  const keys = st.pending;
  st.pending = [];
  if (p.s === 'bad') return out(st, b.text, cur);
  const r = visual ? visualCmd(st, b.text, cur, p.cmd, true) : normalCmd(st, b.text, cur, p.cmd, keys, true);
  // A Visual selection's cursor is the engine's, not the field's selection start.
  return { ...r, buf: { ...r.buf, start: r.state.mode === 'visual' || r.state.mode === 'vline' ? r.state.cursor : r.buf.start } };
}

function visualCmd(st: VimState, t: string, cur: number, cmd: Cmd, replay = false): Step {
  const line = st.mode === 'vline';
  const ed: Ed = { t, cur, st, yank: null, note: null };
  const before = t;
  const a0 = Math.min(st.anchor, cur);
  const b0 = Math.max(st.anchor, cur);
  /** The keys that select the same amount again from the cursor, for the dot. */
  const reselect = (): string[] => {
    const rows = lineNo(t, b0) - lineNo(t, a0);
    if (line) return ['V', ...(rows ? [...countKeys(rows), 'j'] : [])];
    if (!rows) {
      const n = col(t, b0) - col(t, a0);
      return ['v', ...(n ? [...countKeys(n), 'l'] : [])];
    }
    const c = col(t, b0);
    return ['v', ...countKeys(rows), 'j', '0', ...(c ? [...countKeys(c), 'l'] : [])];
  };
  const toNormal = () => {
    st.want = null;
    st.mode = 'normal';
  };
  const changed = (insert: boolean, op: string) => {
    const dk = [...reselect(), op];
    if (insert) {
      startInsert(ed, replay ? null : dk, before);
      return out(st, ed.t, ed.cur, { yank: ed.yank });
    }
    if (ed.t !== before) pushUndo(st, before);
    if (!replay) st.dot = { keys: dk, ins: null };
    toNormal();
    return out(st, ed.t, ed.cur, { yank: ed.yank });
  };
  const range = (): Range => {
    if (line) {
      const e = lineEnd(t, b0);
      return { a: lineStart(t, a0), b: e, line: true };
    }
    return { a: a0, b: gNext(t, b0) };
  };

  switch (cmd.key) {
    case '<Esc>':
      toNormal();
      return out(st, t, cur);
    case 'v':
    case 'V': {
      const m = cmd.key === 'v' ? 'visual' : 'vline';
      if (st.mode === m) toNormal();
      else st.mode = m;
      return out(st, t, cur);
    }
    case 'o':
    case 'O': {
      const a = st.anchor;
      st.anchor = cur;
      st.cursor = a;
      return out(st, t, a);
    }
    case 'i':
    case 'a': {
      const r = textObject(t, cur, cmd.key === 'a', cmd.arg!);
      if (!r || r.b <= r.a) return out(st, t, cur);
      if (r.line) {
        st.mode = 'vline';
        st.anchor = r.a;
        st.cursor = Math.max(r.a, r.b - 1);
        if (t[st.cursor] === '\n' && st.cursor > r.a) st.cursor = gPrev(t, st.cursor);
      } else {
        st.anchor = r.a;
        st.cursor = gPrev(t, r.b);
      }
      return out(st, t, st.cursor);
    }
    case 'd':
    case 'x':
    case '<Del>':
    case 'X':
    case 'D': {
      const r = cmd.key === 'X' || cmd.key === 'D' ? { ...range(), ...lineRange(t, a0, b0) } : range();
      operate(ed, 'd', r, 1);
      return changed(false, 'd');
    }
    case 'c':
    case 's':
    case 'C':
    case 'S':
    case 'R': {
      const r = cmd.key === 'c' || cmd.key === 's' ? range() : { ...range(), ...lineRange(t, a0, b0) };
      const ins = operate(ed, 'c', r, 1);
      return changed(ins, 'c');
    }
    case 'y':
    case 'Y': {
      const r = cmd.key === 'Y' ? { ...range(), ...lineRange(t, a0, b0) } : range();
      operate(ed, 'y', r, 1);
      ed.cur = r.line ? (lineStart(t, cur) === lineStart(t, a0) ? cur : a0) : r.a;
      toNormal();
      return out(st, ed.t, ed.cur, { yank: ed.yank });
    }
    case '>':
    case '<': {
      const [s, e] = lines(t, a0, b0);
      shiftLines(ed, s, e, cmd.key === '>' ? 1 : -1, cmd.count);
      return changed(false, cmd.key);
    }
    case '~':
    case 'u':
    case 'U': {
      const r = range();
      const nt = toggleCase(t.slice(r.a, r.b), cmd.key as '~' | 'u' | 'U');
      splice(ed, r.a, r.b, nt);
      ed.cur = r.line ? a0 : r.a;
      return changed(false, cmd.key);
    }
    case 'J': {
      ed.cur = a0;
      joinLines(ed, Math.max(2, lineNo(t, b0) - lineNo(t, a0) + 1));
      return changed(false, 'J');
    }
    case 'r': {
      const arg = cmd.arg;
      if (!arg || arg.startsWith('<')) return out(st, t, cur);
      const r = range();
      let k = r.a;
      let nt = '';
      while (k < r.b) {
        const q = gNext(t, k);
        nt += t[k] === '\n' ? '\n' : arg;
        k = q;
      }
      splice(ed, r.a, r.b, nt);
      ed.cur = r.a;
      return changed(false, 'r');
    }
    case 'p':
    case 'P': {
      const reg = st.reg;
      if (!reg) return out(st, t, cur);
      const r = range();
      const old = r.line ? t.slice(r.a, r.b) + '\n' : t.slice(r.a, r.b);
      let text = reg.text;
      if (r.line && !reg.line) text = text + '\n';
      if (!r.line && reg.line) text = '\n' + text;
      const end = r.line && r.b < t.length ? r.b + 1 : r.b;
      splice(ed, r.a, end, r.line && r.b >= t.length && text.endsWith('\n') ? text.slice(0, -1) : text);
      ed.cur = r.line ? firstNonBlank(ed.t, r.a) : Math.max(r.a, gPrev(ed.t, r.a + text.length));
      if (cmd.key === 'p') st.reg = { text: old, line: r.line === true };
      return changed(false, cmd.key);
    }
    case '/':
    case '?':
      st.prompt = { query: '', dir: cmd.key === '/' ? 1 : -1, from: st.mode as 'visual' | 'vline' };
      st.mode = 'search';
      st.cursor = cur;
      return out(st, t, cur);
  }

  const ctx: Ctx = { st, note: null };
  const m = motion(ctx, t, cur, cmd.key, cmd.arg, cmd.count, cmd.hasCount, false);
  if (m) {
    st.cursor = m.pos;
    st.want = m.want !== undefined ? m.want : null;
    // In Visual, $ takes the line break too (v$d joins the next line up).
    if ((cmd.key === '$' || cmd.key === '<End>') && st.mode === 'visual') {
      const e = lineEnd(t, m.pos);
      if (e < t.length) st.cursor = e;
    }
  }
  return out(st, t, st.cursor, { note: ctx.note });
}

function lineRange(t: string, a: number, b: number): Range {
  return { a: lineStart(t, a), b: lineEnd(t, b), line: true };
}

/** The mark in the field's corner. */
export function modeLabel(s: VimState): string {
  const m = s.mode === 'search' ? s.prompt?.from ?? 'normal' : s.mode;
  return m === 'insert' ? 'INSERT' : m === 'visual' ? 'VISUAL' : m === 'vline' ? 'V-LINE' : 'NORMAL';
}

/** What the field's foot shows: the search prompt while it's open, else the keys of a command being typed. */
export function promptText(s: VimState): string | null {
  if (s.mode === 'search' && s.prompt) return (s.prompt.dir > 0 ? '/' : '?') + s.prompt.query;
  return null;
}

export const pendingKeys = (s: VimState): string => s.pending.join('');
