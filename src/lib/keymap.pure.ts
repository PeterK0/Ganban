// The keyboard's single-key shortcuts (Settings › Keyboard): which key is which shortcut, how a
// key press is named whatever the keyboard layout, whether a key press belongs to a field
// ("is this typing?"), and the per-device settings as stored (defaults, rebinding, clashes, a
// damaged or older stored value). Pure: the DOM side lives in src/components/keyboard/.
// Tested by scripts/test-keymap.mjs.

/** A shortcut that can be rebound. `leap` is the leader key. */
export type CommandId =
  | 'leap'
  | 'goto.home' | 'goto.projects' | 'goto.events' | 'goto.atlas' | 'goto.assistant' | 'goto.contacts'
  | 'goto.reports' | 'goto.finance' | 'goto.bin'
  | 'scroll.down' | 'scroll.up' | 'scroll.halfDown' | 'scroll.halfUp' | 'scroll.top' | 'scroll.bottom'
  | 'act.search' | 'act.newTask' | 'act.help' | 'act.prevTab' | 'act.nextTab' | 'act.timer'
  | 'task.next' | 'task.prev' | 'status.todo' | 'status.inProgress' | 'status.done' | 'status.blocked';

export type Group = 'Leap' | 'Go to' | 'Scroll' | 'Tasks' | 'Act';

export interface Command {
  id: CommandId;
  group: Group;
  /** What it does, as the list of shortcuts says it. */
  label: string;
  /** Keys pressed one after the other, space-separated: `f`, `g h`, `G`. */
  keys: string;
}

export const COMMANDS: readonly Command[] = [
  { id: 'leap', group: 'Leap', label: 'Leader: label what you can press, then type a label to press it', keys: 'f' },
  { id: 'goto.home', group: 'Go to', label: 'Home', keys: 'g h' },
  { id: 'goto.projects', group: 'Go to', label: 'Projects', keys: 'g p' },
  { id: 'goto.events', group: 'Go to', label: 'Events', keys: 'g e' },
  { id: 'goto.atlas', group: 'Go to', label: 'Atlas', keys: 'g a' },
  { id: 'goto.assistant', group: 'Go to', label: 'Assistant', keys: 'g s' },
  { id: 'goto.contacts', group: 'Go to', label: 'Contacts', keys: 'g c' },
  { id: 'goto.reports', group: 'Go to', label: 'Reports', keys: 'g r' },
  { id: 'goto.finance', group: 'Go to', label: 'Finance', keys: 'g f' },
  { id: 'goto.bin', group: 'Go to', label: 'Bin', keys: 'g b' },
  { id: 'scroll.down', group: 'Scroll', label: 'Down a few lines', keys: 'j' },
  { id: 'scroll.up', group: 'Scroll', label: 'Up a few lines', keys: 'k' },
  { id: 'scroll.halfDown', group: 'Scroll', label: 'Down half a page', keys: 'd' },
  { id: 'scroll.halfUp', group: 'Scroll', label: 'Up half a page', keys: 'u' },
  { id: 'scroll.top', group: 'Scroll', label: 'To the top', keys: 'g g' },
  { id: 'scroll.bottom', group: 'Scroll', label: 'To the bottom', keys: 'G' },
  { id: 'task.next', group: 'Tasks', label: 'Open the next task in the list', keys: 'J' },
  { id: 'task.prev', group: 'Tasks', label: 'Open the previous task in the list', keys: 'K' },
  { id: 'status.todo', group: 'Tasks', label: 'Mark the open task To Do', keys: 's t' },
  { id: 'status.inProgress', group: 'Tasks', label: 'Mark the open task In Progress', keys: 's p' },
  { id: 'status.done', group: 'Tasks', label: 'Mark the open task Done', keys: 's d' },
  { id: 'status.blocked', group: 'Tasks', label: 'Mark the open task Blocked', keys: 's b' },
  { id: 'act.search', group: 'Act', label: 'Search', keys: '/' },
  { id: 'act.newTask', group: 'Act', label: 'New task', keys: 'n' },
  { id: 'act.help', group: 'Act', label: 'This list of shortcuts', keys: '?' },
  { id: 'act.prevTab', group: 'Act', label: "The project's previous tab", keys: '[' },
  { id: 'act.nextTab', group: 'Act', label: "The project's next tab", keys: ']' },
  { id: 'act.timer', group: 'Act', label: 'Start or stop the timer on the open task', keys: 't' },
];

export const GROUPS: readonly Group[] = ['Leap', 'Go to', 'Scroll', 'Tasks', 'Act'];

export const commandById = (id: string): Command | undefined => COMMANDS.find((c) => c.id === id);

/** The status each `s` shortcut gives the open task. */
export const STATUS_OF: Partial<Record<CommandId, 'To Do' | 'In Progress' | 'Done' | 'Blocked'>> = {
  'status.todo': 'To Do',
  'status.inProgress': 'In Progress',
  'status.done': 'Done',
  'status.blocked': 'Blocked',
};

/** The settings, as kept on this device (localStorage, one key). */
export interface KeyboardSettings {
  /** The single-key shortcuts and leap. Off by default: the app then behaves as without them. */
  on: boolean;
  /** Only the keys changed from the defaults. */
  keys: Partial<Record<CommandId, string>>;
}

export const STORAGE_KEY = 'ganban.keyboard';
export const DEFAULT_SETTINGS: KeyboardSettings = { on: false, keys: {} };

/** Every command's keys: the defaults with this device's changes. */
export type Keymap = Record<CommandId, string>;

export function keymapOf(s: KeyboardSettings): Keymap {
  const m = {} as Keymap;
  for (const c of COMMANDS) m[c.id] = s.keys[c.id] ?? c.keys;
  return m;
}

// ----- one key's identity -----

/** US-layout characters by `event.code`, for keys a non-Latin layout gives other characters. */
const CODE_CHARS: Record<string, [string, string]> = {
  Slash: ['/', '?'], BracketLeft: ['[', '{'], BracketRight: [']', '}'], Semicolon: [';', ':'],
  Quote: ["'", '"'], Comma: [',', '<'], Period: ['.', '>'], Backquote: ['`', '~'], Minus: ['-', '_'],
  Equal: ['=', '+'], Backslash: ['\\', '|'],
};

export interface KeyLike {
  key: string;
  code: string;
  shiftKey: boolean;
}

/**
 * A key press's name: its letter when the layout gives a Latin letter (`f`, `G` with Shift),
 * else the letter or sign at its position (`event.code`), so with a Cyrillic layout the F key is
 * still `f`. Digits and printable ASCII signs are themselves. Null for anything else (arrows,
 * Esc, Enter, a dead key, a key with no Latin place).
 */
export function keyName(e: KeyLike): string | null {
  const k = e.key;
  if (/^[A-Za-z]$/.test(k)) return k;
  const pos = /^Key([A-Z])$/.exec(e.code);
  if (pos) return e.shiftKey ? pos[1] : pos[1].toLowerCase();
  if (/^[\x21-\x7e]$/.test(k)) return k;
  const sign = CODE_CHARS[e.code];
  if (sign) return sign[e.shiftKey ? 1 : 0];
  const digit = /^Digit(\d)$/.exec(e.code);
  if (digit && !e.shiftKey) return digit[1];
  return null;
}

/** How a key shows in the list: `G` reads "Shift+G"; a sequence is its keys in turn. */
export function showKeys(keys: string): string[] {
  return keys.split(' ').filter(Boolean).map((k) => (/^[A-Z]$/.test(k) ? `Shift+${k}` : k));
}

// ----- is this typing? -----

/** The facts about a key press and what has the focus that decide whether a single key may act. */
export interface TypingFacts {
  isComposing: boolean;
  /** keyCode 229: an IME is handling the key (some browsers don't set isComposing). */
  imeKey: boolean;
  repeat: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  /** The focused element's tag (upper case), `type` for an input, and whether it's editable. */
  tag: string;
  type?: string;
  editable: boolean;
  /** The focus is in an open menu or list (role menu/listbox, or a control with aria-expanded). */
  inMenu: boolean;
  /** The focus is in a view that has its own single keys (the Oracle canvas). */
  ownKeys: boolean;
}

/** Input types that hold no text: a letter typed there is no edit. */
const NOT_TEXT = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'range', 'color', 'file']);

/** Whether the focus is in a place that types: a field, a text area, a select, an editor. */
export function inField(f: Pick<TypingFacts, 'tag' | 'type' | 'editable'>): boolean {
  if (f.editable || f.tag === 'TEXTAREA' || f.tag === 'SELECT') return true;
  return f.tag === 'INPUT' && !NOT_TEXT.has((f.type || 'text').toLowerCase());
}

/** Why a single key must not act now, or null when it may. */
export function typingReason(f: TypingFacts): string | null {
  if (f.isComposing || f.imeKey) return 'composing';
  if (f.repeat) return 'repeat';
  if (f.metaKey || f.ctrlKey || f.altKey) return 'modifier';
  if (inField(f)) return 'field';
  if (f.inMenu) return 'menu';
  if (f.ownKeys) return 'own-keys';
  return null;
}

// ----- rebinding and clashes -----

/** A binding is one or two key names, space-separated. */
export function validKeys(keys: unknown): keys is string {
  if (typeof keys !== 'string') return false;
  const parts = keys.split(' ');
  return parts.length >= 1 && parts.length <= 2 && parts.every((p) => /^[\x21-\x7e]$/.test(p));
}

/** Whether two bindings can't both stand: the same keys, or one starts the other. */
function clashes(a: string, b: string): boolean {
  if (a === b) return true;
  const [a1, a2] = a.split(' ');
  const [b1, b2] = b.split(' ');
  return a1 === b1 && (!a2 || !b2);
}

export function describe(c: Command, keys: string): string {
  const name = c.group === 'Go to' ? `Go to ${c.label}` : c.group === 'Scroll' ? `Scroll ${c.label.toLowerCase()}` : c.id === 'leap' ? 'the leader key' : c.label;
  return `${name} (${keys})`;
}

/** The command `keys` would clash with, other than `id` itself. */
export function clashWith(map: Keymap, id: CommandId, keys: string): Command | null {
  for (const c of COMMANDS) if (c.id !== id && clashes(map[c.id], keys)) return c;
  return null;
}

export type Rebind = { ok: true; settings: KeyboardSettings } | { ok: false; error: string };

/** Give `id` new keys, refusing a clash with a sentence that names the other shortcut. */
export function rebind(s: KeyboardSettings, id: CommandId, keys: string): Rebind {
  const c = commandById(id);
  if (!c) return { ok: false, error: 'There is no such shortcut.' };
  if (!validKeys(keys)) return { ok: false, error: 'Use one or two keys: a letter, a digit or a sign.' };
  if (id === 'leap' && keys.includes(' ')) return { ok: false, error: 'The leader is one key.' };
  const map = keymapOf(s);
  const other = clashWith(map, id, keys);
  if (other) {
    const theirs = map[other.id];
    const why = theirs === keys ? 'is already' : theirs.startsWith(keys + ' ') ? 'starts' : 'starts with the key of';
    return { ok: false, error: `“${keys}” ${why} ${describe(other, theirs)}.` };
  }
  const next = { ...s.keys };
  if (keys === c.keys) delete next[id];
  else next[id] = keys;
  return { ok: true, settings: { ...s, keys: next } };
}

/** Read the stored value: anything damaged, unknown or clashing falls back to its default. */
export function parseSettings(raw: string | null | undefined): KeyboardSettings {
  if (!raw) return DEFAULT_SETTINGS;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return DEFAULT_SETTINGS;
  }
  if (!v || typeof v !== 'object') return DEFAULT_SETTINGS;
  const o = v as { on?: unknown; keys?: unknown; leader?: unknown };
  const keys: Partial<Record<CommandId, string>> = {};
  if (o.keys && typeof o.keys === 'object') {
    for (const [id, k] of Object.entries(o.keys as Record<string, unknown>)) {
      const c = commandById(id);
      if (c && validKeys(k) && !(id === 'leap' && k.includes(' '))) keys[c.id] = k;
    }
  }
  // An older value kept the leader on its own.
  if (validKeys(o.leader) && !o.leader.includes(' ') && keys.leap == null) keys.leap = o.leader;
  // Clashing changes go back to their defaults (the defaults never clash), until none is left.
  for (let round = 0; round < COMMANDS.length; round++) {
    const map = keymapOf({ on: false, keys });
    const bad = (Object.keys(keys) as CommandId[]).filter((id) => clashWith(map, id, map[id]));
    if (!bad.length) break;
    for (const id of bad) delete keys[id];
  }
  for (const id of Object.keys(keys) as CommandId[]) if (keys[id] === commandById(id)!.keys) delete keys[id];
  return { on: o.on === true, keys };
}

export function serializeSettings(s: KeyboardSettings): string {
  return JSON.stringify({ v: 1, on: s.on, keys: s.keys });
}

/** The first keys of every two-key binding: pressing one waits for the second. */
export function prefixes(map: Keymap): Set<string> {
  const out = new Set<string>();
  for (const k of Object.values(map)) if (k.includes(' ')) out.add(k.split(' ')[0]);
  return out;
}

/** The command bound to exactly these keys. */
export function commandFor(map: Keymap, keys: string): CommandId | null {
  for (const c of COMMANDS) if (map[c.id] === keys) return c.id;
  return null;
}
