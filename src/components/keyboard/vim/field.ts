// Vim keys in a text field: the DOM side of lib/vim.pure.ts. Every multi-line field (a textarea
// that is neither disabled nor read-only on its own, and not inside `data-no-vim`) takes them
// while Settings › Keyboard › "Vim keys in text fields" is on. KeyboardLayer hands each key press
// here first; the rest (the mode mark, focus and clicks) is VimLayer's.
//
// A change goes in as React hears one (the native value setter, then an `input` event), so the
// component's own state, its auto-save and its conflict check see it. In Normal and Visual mode
// the field is read-only, so neither a stray key nor an IME can type into it, and the cursor shows
// as a one-letter selection.

import { enter, feed, gNext, gPrev, initial, leave, modeLabel, pendingKeys, promptText, wantsChar, type Buf, type Step, type VimState } from '../../../lib/vim.pure';
import { chordActs, chordName, keyName } from '../../../lib/keymap.pure';
import { getKeyboardSettings, getKeymap } from '../settings';
import { leaveField } from '../dom';
import { letterBox, letterTop, revealLetter } from './caret';
import { scrollChain, shownRect } from '../../../lib/scrollView';

const states = new WeakMap<HTMLTextAreaElement, VimState>();
/** Marks a read-only we set (Normal mode), so we never undo the field's own. */
const OURS = 'data-vim-ro';
const NOTE_MS = 2500;

// ----- what the mark shows -----

export interface VimView {
  el: HTMLTextAreaElement;
  mode: string;
  prompt: string | null;
  pending: string;
  note: string | null;
  /** Normal mode: the cursor's letter (start, end), drawn over the field. */
  cursor: [number, number] | null;
}
let view: VimView | null = null;
const listeners = new Set<() => void>();
let noteTimer: ReturnType<typeof setTimeout> | undefined;
const emit = () => listeners.forEach((l) => l());
export const getVimView = (): VimView | null => view;
export function subscribeVim(l: () => void): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}
function show(el: HTMLTextAreaElement | null, st?: VimState, note?: string | null) {
  if (!el || !st) {
    view = null;
    emit();
    return;
  }
  const keep = note === undefined && view?.el === el ? view.note : (note ?? null);
  const normal = st.mode === 'normal' || (st.mode === 'search' && st.prompt?.from === 'normal');
  view = { el, mode: modeLabel(st), prompt: promptText(st), pending: pendingKeys(st), note: keep, cursor: normal ? [el.selectionStart, el.selectionEnd] : null };
  if (note) {
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => {
      if (view?.note) {
        view = { ...view, note: null };
        emit();
      }
    }, NOTE_MS);
  }
  emit();
}

// ----- which fields -----

export const vimOn = (): boolean => getKeyboardSettings().vim === true;

/** Whether this element takes vim keys (the switch aside). */
export function vimField(el: Element | null): el is HTMLTextAreaElement {
  return el instanceof HTMLTextAreaElement && !el.disabled && (!el.readOnly || el.hasAttribute(OURS)) && !el.closest('[data-no-vim]');
}

function read(el: HTMLTextAreaElement): Buf {
  return { text: el.value, start: el.selectionStart, end: el.selectionEnd };
}

const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;

/** Show the engine's result in the field. False when the field didn't take the new text. */
function write(el: HTMLTextAreaElement, st: VimState, b: Buf): boolean {
  if (el.value !== b.text) {
    // As typing would: React's onChange, the component's state and its saves all hear it.
    if (setValue) setValue.call(el, b.text);
    else el.value = b.text;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    if (el.value !== b.text) return false;
  }
  const typing = st.mode === 'insert';
  if (typing && el.hasAttribute(OURS)) {
    el.readOnly = false;
    el.removeAttribute(OURS);
  } else if (!typing && !el.readOnly) {
    el.readOnly = true;
    el.setAttribute(OURS, '');
  }
  if (typing) el.removeAttribute('data-vim-mode');
  else el.setAttribute('data-vim-mode', st.mode === 'search' ? (st.prompt?.from ?? 'normal') : st.mode);
  // Backwards, so the browser keeps the cursor's letter (the selection's start) in view.
  el.setSelectionRange(b.start, b.end, typing ? 'none' : 'backward');
  states.set(el, st);
  // A component that renders the value again a moment later mustn't lose the cursor.
  requestAnimationFrame(() => {
    if (document.activeElement === el && el.value === b.text && (el.selectionStart !== b.start || el.selectionEnd !== b.end)) {
      el.setSelectionRange(b.start, b.end, typing ? 'none' : 'backward');
    }
  });
  return true;
}

function release(el: HTMLTextAreaElement) {
  el.removeAttribute('data-vim-mode');
  if (el.hasAttribute(OURS)) {
    el.readOnly = false;
    el.removeAttribute(OURS);
  }
}

function stateOf(el: HTMLTextAreaElement): VimState {
  let st = states.get(el);
  if (!st) {
    st = enter(initial(), read(el));
    states.set(el, st);
  }
  return st;
}

/** Reveal again over the next two frames, after React has drawn a change (one pending at a time). */
let laterFrame = 0;
function later(el: HTMLTextAreaElement) {
  cancelAnimationFrame(laterFrame);
  laterFrame = requestAnimationFrame(() => {
    laterFrame = requestAnimationFrame(() => {
      const st = states.get(el);
      if (st && document.activeElement === el) reveal(el, st);
    });
  });
}

// ----- keys -----

const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'AltGraph', 'Fn', 'Hyper', 'Super', 'OS']);
const NAMED: Record<string, string> = {
  Escape: '<Esc>', Enter: '<CR>', Backspace: '<BS>', Delete: '<Del>', ArrowLeft: '<Left>', ArrowRight: '<Right>',
  ArrowUp: '<Up>', ArrowDown: '<Down>', Home: '<Home>', End: '<End>', ' ': ' ',
};

/** Half the lines of the field that show (a field taller than its pane shows only part), for Ctrl+d and Ctrl+u. */
function halfPage(el: HTMLTextAreaElement): number {
  const lh = parseFloat(getComputedStyle(el).lineHeight) || 20;
  const shown = shownRect(el);
  const h = Math.min(el.clientHeight, shown ? shown.bottom - shown.top : el.clientHeight);
  return Math.max(1, Math.floor(h / lh / 2));
}

// ----- the view follows the cursor -----

/** The cursor's letter: in Visual mode its moving end, else the selection. */
function cursorOf(el: HTMLTextAreaElement, st: VimState): [number, number] {
  if (st.mode === 'visual' || st.mode === 'vline' || (st.mode === 'search' && st.prompt && st.prompt.from !== 'normal')) {
    return [st.cursor, gNext(el.value, st.cursor)];
  }
  return [el.selectionStart, el.selectionEnd];
}

/** Bring the cursor's line into view: in the field, and in the pane, dialog or page around it (`ifHidden`: only when it doesn't show at all). */
function reveal(el: HTMLTextAreaElement, st: VimState, ifHidden = false) {
  if (!el.isConnected) return;
  const [a, b] = cursorOf(el, st);
  if (ifHidden && letterBox(el, a, b)) return;
  revealLetter(el, a, b);
}

const snapOf = (el: HTMLTextAreaElement, st: VimState): string => `${el.value.length}:${el.selectionStart}:${el.selectionEnd}:${st.mode}:${st.cursor}:${st.prompt ? 1 : 0}`;

/** The engine's keys for a key press in Normal or Visual mode, or null to leave it to the browser. */
function keysOf(e: KeyboardEvent, st: VimState, el: HTMLTextAreaElement): string[] | null {
  if (e.metaKey || e.altKey) return null;
  if (e.ctrlKey) {
    // A Ctrl chord of the single keys (Ctrl+w, the panes) stays theirs.
    if (getKeyboardSettings().on && chordActs(chordName(e), { isComposing: false, imeKey: false }, getKeymap())) return null;
    // Ctrl+r redoes; Ctrl+[ is Esc, as in a terminal; Ctrl+d and Ctrl+u move half the field. The rest stay the browser's.
    const k = keyName(e);
    if (e.shiftKey) return null;
    if (k === 'r') return ['<C-r>'];
    if (k === '[') return ['<Esc>'];
    if ((k === 'd' || k === 'u') && !st.pending.length && st.mode !== 'search') return [...String(halfPage(el)).split(''), k === 'd' ? 'j' : 'k'];
    return null;
  }
  if (NAMED[e.key]) return [NAMED[e.key]];
  if (e.key === 'Tab') return null;
  // A letter to find or to put, or the search: what was typed, whatever the layout.
  if (wantsChar(st) && [...e.key].length >= 1 && e.key !== 'Dead' && !/^[A-Z][A-Za-z0-9]+$/.test(e.key)) return [e.key];
  // A command: the key by its letter, or by its place when the layout isn't Latin.
  const k = keyName(e);
  return k == null ? null : [k];
}

/**
 * The key press, if it is the focused field's. Returns true when it was taken (and stopped:
 * neither the field's own Enter nor leap's Esc hears it).
 */
export function vimKeydown(e: KeyboardEvent): boolean {
  if (!vimOn() || e.isComposing || e.keyCode === 229) return false;
  const el = document.activeElement;
  if (!vimField(el)) return false;
  const st = stateOf(el);
  const esc = (e.key === 'Escape' && !e.ctrlKey) || (e.ctrlKey && keyName(e) === '[');
  if (st.mode === 'insert') {
    // In Insert only Esc (or Ctrl+[) is vim's, and not when the field's own list keeps it (as leap allows).
    if (!esc || e.metaKey || e.altKey || e.shiftKey) return false;
    if (el.getAttribute('aria-expanded') === 'true' || el.closest('[data-own-esc], [role="listbox"], [role="menu"]')) return false;
  }
  if (MODIFIERS.has(e.key)) return false;
  if (esc && e.repeat) {
    // A held Esc doesn't run on out of the field and into what Esc does next.
    e.preventDefault();
    e.stopImmediatePropagation();
    return true;
  }
  const keys = st.mode === 'insert' ? ['<Esc>'] : keysOf(e, st, el);
  if (keys == null) {
    // Unknown keys in Normal mode do nothing (the field is read-only); shortcuts go on.
    return false;
  }
  e.preventDefault();
  e.stopImmediatePropagation();
  if (st.mode !== 'insert' && !el.readOnly) {
    // Something made the field writable again (its own busy state): Normal mode must not type.
    el.readOnly = true;
    el.setAttribute(OURS, '');
  }
  // Ctrl+d and Ctrl+u move the view with the cursor, as in vim: the cursor keeps its place on screen.
  const half = e.ctrlKey && keys.length > 1;
  const was = snapOf(el, st);
  const text = el.value;
  const [c0, c1] = cursorOf(el, st);
  const top0 = half ? letterTop(el, c0, c1) : 0;
  let step: Step | null = null;
  let s2 = st;
  let note: string | null = null;
  for (const k of keys) {
    step = feed(s2, read(el), k);
    s2 = step.state;
    note = step.note ?? note;
    if (!write(el, step.state, step.buf)) {
      // The field refused the change (its component kept its own value): nothing happened.
      s2 = { ...st, pending: [] };
      states.set(el, s2);
      step = { ...step, state: s2, yank: null, leave: false };
      break;
    }
  }
  if (!step) return true;
  if (half) {
    const [a, b] = cursorOf(el, s2);
    scrollChain(el, letterTop(el, a, b) - top0, true);
  }
  // The view follows the cursor (a move, a change, undo, the `/` prompt opening): its line comes into view.
  if (snapOf(el, s2) !== was || el.value !== text) {
    reveal(el, s2);
    // Again once the component has drawn the new text (a field that grows with it), with the latest cursor.
    if (el.value !== text) later(el);
  }
  show(el, s2, note);
  if (step.yank != null) {
    try {
      void navigator.clipboard?.writeText(step.yank).catch(() => {});
    } catch {
      /* no clipboard here (a page not served over https): the field's register still has it */
    }
  }
  if (step.leave) {
    release(el);
    leaveField();
  }
  return true;
}

// ----- focus and the mouse -----

/** The window lost the focus with this field in it: coming back is not entering anew. */
let paused: HTMLTextAreaElement | null = null;

export function onFocusIn(e: FocusEvent) {
  const el = e.target as Element | null;
  if (!vimOn() || !vimField(el)) return;
  if (paused === el && states.has(el)) {
    paused = null;
    show(el, states.get(el));
    return;
  }
  paused = null;
  release(el);
  const st = enter(states.get(el) ?? initial(), read(el));
  states.set(el, st);
  show(el, st);
  // Entering a field whose cursor is out of view (a leap puts it at the end): its line comes into view.
  requestAnimationFrame(() => {
    const now = states.get(el);
    if (now && document.activeElement === el) reveal(el, now, true);
  });
}

export function onFocusOut(e: FocusEvent) {
  const el = e.target as Element | null;
  if (!(el instanceof HTMLTextAreaElement) || !states.has(el)) return;
  if (!document.hasFocus()) {
    paused = el;
    show(null);
    return;
  }
  release(el);
  states.set(el, leave(states.get(el)!, read(el)));
  if (view?.el === el) show(null);
}

/** A click (or a drag) in Normal or Visual mode: the cursor goes where it landed; a drag selects in Visual. */
export function onMouseUp(e: MouseEvent) {
  const el = e.target as Element | null;
  if (!vimOn() || !vimField(el) || document.activeElement !== el) return;
  const st = states.get(el);
  if (!st || st.mode === 'insert') return;
  const b = read(el);
  if (b.end > gNext(b.text, b.start)) {
    const next: VimState = { ...st, mode: 'visual', pending: [], prompt: null, anchor: b.start, cursor: gPrev(b.text, b.end) };
    states.set(el, next);
    el.setAttribute('data-vim-mode', 'visual');
    show(el, next);
    return;
  }
  const step = feed(st, b, '<Click>');
  write(el, step.state, step.buf);
  show(el, step.state);
}

/** The switch went off: every field types as before. */
export function releaseAll() {
  document.querySelectorAll<HTMLTextAreaElement>(`textarea[${OURS}], textarea[data-vim-mode]`).forEach(release);
  paused = null;
  show(null);
}

/** The switch went on with a field already focused: it starts in Insert. */
export function adoptFocused() {
  const el = document.activeElement;
  if (vimField(el)) {
    const st = enter(states.get(el) ?? initial(), read(el));
    states.set(el, st);
    show(el, st);
  }
}
