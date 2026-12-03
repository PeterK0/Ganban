#!/usr/bin/env node
// Unit test for the keyboard's keymap (src/lib/keymap.pure.ts): a key's name whatever the layout,
// "is this typing?", the defaults, rebinding and its clashes, and reading a damaged or older
// stored value. Transpiles the real source with esbuild.
//   node scripts/test-keymap.mjs
import { execSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(mkdtempSync(join(tmpdir(), 'keymap-')), 'keymap.mjs');
execSync(`npx esbuild src/lib/keymap.pure.ts --bundle --format=esm --outfile=${out} --log-level=error`, { cwd: root, stdio: 'inherit' });

const K = await import(out);
let pass = 0, fail = 0;
const eq = (got, want, m) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else (fail++, console.log(`FAIL: ${m}\n  got  ${g}\n  want ${w}`));
};
const ok = (c, m) => eq(!!c, true, m);
const key = (key, code, shiftKey = false) => K.keyName({ key, code, shiftKey });

// ----- a key's name
eq(key('f', 'KeyF'), 'f', 'a Latin letter is itself');
eq(key('G', 'KeyG', true), 'G', 'Shift gives the capital');
eq(key('а', 'KeyF'), 'f', 'a Cyrillic layout: the F key is still f');
eq(key('П', 'KeyG', true), 'G', 'a Cyrillic layout with Shift: G');
eq(key('/', 'Slash'), '/', 'a sign is itself');
eq(key('.', 'Slash'), '.', 'a sign the layout gives is that sign');
eq(key('ю', 'Period'), '.', 'a key with no Latin sign: by its place');
eq(key('Ю', 'Period', true), '>', 'by its place, with Shift');
eq(key('х', 'BracketLeft'), '[', 'a Cyrillic layout: [ by its place');
eq(key('[', 'BracketLeft'), '[', '[ is itself');
eq(key('Escape', 'Escape'), null, 'Esc has no name');
eq(key('ArrowDown', 'ArrowDown'), null, 'an arrow has no name');
eq(key('Dead', 'Quote'), "'", 'a dead key by its place');
eq(key('Enter', 'Enter'), null, 'Enter has no name');
eq(K.showKeys('g h'), ['g', 'h'], 'a sequence shows its keys');
eq(K.showKeys('G'), ['Shift+G'], 'a capital shows Shift');

// ----- is this typing?
const facts = (o = {}) => ({ isComposing: false, imeKey: false, repeat: false, metaKey: false, ctrlKey: false, altKey: false, tag: 'BODY', editable: false, inMenu: false, ownKeys: false, ...o });
eq(K.typingReason(facts()), null, 'the page: keys act');
eq(K.typingReason(facts({ tag: 'BUTTON' })), null, 'a focused button: keys act');
eq(K.typingReason(facts({ tag: 'INPUT', type: 'text' })), 'field', 'a text field types');
eq(K.typingReason(facts({ tag: 'INPUT' })), 'field', 'an input with no type types');
eq(K.typingReason(facts({ tag: 'INPUT', type: 'search' })), 'field', 'a search field types');
eq(K.typingReason(facts({ tag: 'INPUT', type: 'checkbox' })), null, 'a checkbox does not type');
eq(K.typingReason(facts({ tag: 'INPUT', type: 'range' })), null, 'a slider does not type');
eq(K.typingReason(facts({ tag: 'TEXTAREA' })), 'field', 'a text area types');
eq(K.typingReason(facts({ tag: 'SELECT' })), 'field', 'a select types (letters pick options)');
eq(K.typingReason(facts({ tag: 'DIV', editable: true })), 'field', 'an editor types');
eq(K.typingReason(facts({ inMenu: true })), 'menu', 'an open menu has the keys');
eq(K.typingReason(facts({ ownKeys: true })), 'own-keys', 'the Oracle canvas keeps its keys');
eq(K.typingReason(facts({ isComposing: true })), 'composing', 'IME composition');
eq(K.typingReason(facts({ imeKey: true })), 'composing', 'IME key 229');
eq(K.typingReason(facts({ repeat: true })), 'repeat', 'a held key');
eq(K.typingReason(facts({ metaKey: true })), 'modifier', 'Cmd held');
eq(K.typingReason(facts({ ctrlKey: true })), 'modifier', 'Ctrl held');
eq(K.typingReason(facts({ altKey: true })), 'modifier', 'Alt held');

// ----- defaults
const d = K.keymapOf(K.DEFAULT_SETTINGS);
eq(K.DEFAULT_SETTINGS.on, false, 'off by default');
eq(d.leap, 'f', 'the leader is f');
eq([d['goto.home'], d['scroll.top'], d['scroll.bottom'], d['act.search'], d['act.help']], ['g h', 'g g', 'G', '/', '?'], 'the default keys');
const all = Object.values(d);
eq(all.filter((k, i) => all.some((o, j) => j !== i && (o === k || o.startsWith(k + ' ')))), [], 'the defaults never clash');
eq([...K.prefixes(d)], ['g', 's', 'Ctrl+w'], 'g, s and Ctrl+w are the prefixes');
eq([d['task.next'], d['task.prev'], d['status.todo'], d['status.inProgress'], d['status.done'], d['status.blocked']], ['J', 'K', 's t', 's p', 's d', 's b'], 'the Tasks keys');
eq(K.commandFor(d, 'J'), 'task.next', 'J is the next task');
eq(K.commandFor(d, 'j'), 'scroll.down', 'j is still a scroll');
eq(K.commandFor(d, 's d'), 'status.done', 's d marks Done');
eq(K.STATUS_OF['status.done'], 'Done', 's d gives Done');
eq(K.COMMANDS.filter((c) => c.group === 'Tasks').length, 6, 'six keys in the Tasks group');
ok(K.GROUPS.includes('Tasks'), 'Tasks is a group of its own');
eq(K.commandFor(d, 'g e'), 'goto.events', 'g e is Events');

// ----- rebinding
let r = K.rebind(K.DEFAULT_SETTINGS, 'leap', ';');
eq([r.ok, r.ok && K.keymapOf(r.settings).leap], [true, ';'], 'the leader moves to ;');
r = K.rebind(K.DEFAULT_SETTINGS, 'leap', 'j');
eq(r, { ok: false, error: '“j” is already Scroll down a few lines (j).' }, 'a clash names the other shortcut');
r = K.rebind(K.DEFAULT_SETTINGS, 'act.newTask', 'g');
eq(r, { ok: false, error: '“g” starts Go to Home (g h).' }, 'a single key that starts a sequence clashes');
r = K.rebind(K.DEFAULT_SETTINGS, 'goto.home', 'f h');
eq(r, { ok: false, error: '“f h” starts with the key of the leader key (f).' }, 'a sequence that starts with a single key clashes');
eq(K.rebind(K.DEFAULT_SETTINGS, 'goto.finance', 'f').ok, false, 'a sequence rebound to the leader clashes');
r = K.rebind(K.DEFAULT_SETTINGS, 'leap', 'f j');
eq(r.ok, false, 'the leader is one key');
r = K.rebind(K.DEFAULT_SETTINGS, 'goto.home', 'g o');
eq([r.ok, r.ok && r.settings.keys], [true, { 'goto.home': 'g o' }], 'g o for Home');
r = K.rebind(r.settings, 'goto.home', 'g h');
eq(r.ok && r.settings.keys, {}, 'back to its default: no change kept');
r = K.rebind(K.DEFAULT_SETTINGS, 'scroll.down', 'j');
eq(r.ok, true, 'a key may keep its own keys');
eq(K.rebind(K.DEFAULT_SETTINGS, 'act.newTask', 's'), { ok: false, error: '“s” starts Mark the open task To Do (s t).' }, 'a single key that starts the status keys clashes');
eq(K.rebind(K.DEFAULT_SETTINGS, 'status.done', 's p').ok, false, 'two status keys on one sequence clash');
r = K.rebind(K.DEFAULT_SETTINGS, 'status.done', 'x d');
eq([r.ok, r.ok && K.keymapOf(r.settings)['status.done']], [true, 'x d'], 'a status key can move to another prefix');
eq(K.rebind(K.DEFAULT_SETTINGS, 'task.next', 'j').ok, false, 'J rebound to j clashes with the scroll');
eq(K.rebind(K.DEFAULT_SETTINGS, 'task.next', 'N').ok, true, 'J can become N');
eq(K.rebind(K.DEFAULT_SETTINGS, 'act.timer', 'Enter').ok, false, 'not a key name');
eq(K.rebind(K.DEFAULT_SETTINGS, 'act.timer', '').ok, false, 'nothing');
// Swap through a free key: j → x, then n → j.
let s = K.rebind(K.DEFAULT_SETTINGS, 'scroll.down', 'x').settings;
r = K.rebind(s, 'act.newTask', 'j');
eq(r.ok && K.keymapOf(r.settings)['act.newTask'], 'j', 'a freed key can be taken');

// ----- the stored value
eq(K.parseSettings(null), K.DEFAULT_SETTINGS, 'nothing stored');
eq(K.parseSettings('{oops'), K.DEFAULT_SETTINGS, 'damaged JSON');
eq(K.parseSettings('42'), K.DEFAULT_SETTINGS, 'not an object');
eq(K.parseSettings('{"on":"yes"}'), { on: false, keys: {} }, 'only true turns it on');
eq(K.parseSettings('{"on":true,"keys":{"nope":"x","scroll.down":7,"act.timer":"T"}}'), { on: true, keys: { 'act.timer': 'T' } }, 'unknown and wrong-typed keys are dropped');
eq(K.parseSettings('{"on":true,"leader":";"}'), { on: true, keys: { leap: ';' } }, 'an older value with its own leader');
eq(K.parseSettings('{"on":true,"keys":{"leap":"j"}}'), { on: true, keys: {} }, 'a stored clash with a default goes back to the default');
eq(K.parseSettings('{"on":true,"keys":{"scroll.down":"x","act.newTask":"j"}}'), { on: true, keys: { 'scroll.down': 'x', 'act.newTask': 'j' } }, 'a stored swap stands');
eq(K.parseSettings('{"on":true,"keys":{"act.newTask":"x","act.timer":"x"}}'), { on: true, keys: {} }, 'two changes on one key both go back');
eq(K.parseSettings('{"on":true,"keys":{"leap":"f j"}}'), { on: true, keys: {} }, 'a two-key leader is refused');
eq(K.parseSettings(K.serializeSettings({ on: true, keys: { leap: ';' } })), { on: true, keys: { leap: ';' } }, 'round trip');
eq(K.parseSettings('{"on":false,"keys":{},"vim":true}'), { on: false, keys: {}, vim: true }, 'vim keys in fields have their own switch');
eq(K.parseSettings('{"on":true,"vim":"yes"}'), { on: true, keys: {} }, 'only true turns vim keys on');
eq(K.parseSettings(K.serializeSettings({ on: false, keys: {}, vim: true })).vim, true, 'vim keys: round trip');

// ----- Caps Lock: a letter's case comes from Shift
eq(key('J', 'KeyJ'), 'j', 'Caps Lock on, no Shift: j is still j');
eq(key('j', 'KeyJ', true), 'J', 'Caps Lock on with Shift: J');
eq(key('G', 'KeyG'), 'g', 'Caps Lock on: G reads g');

// ----- Ctrl chords (Ctrl+w then h: the pane on the left)
const chord = (k, code, mods = {}) => K.chordName({ key: k, code, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...mods });
eq(chord('w', 'KeyW', { ctrlKey: true }), 'Ctrl+w', 'Ctrl+W is Ctrl+w');
eq(chord('ц', 'KeyW', { ctrlKey: true }), 'Ctrl+w', 'a Cyrillic layout: by its place');
eq(chord('w', 'KeyW'), null, 'no Ctrl: no chord');
eq(chord('w', 'KeyW', { ctrlKey: true, metaKey: true }), null, 'Ctrl with Cmd: no chord');
eq(chord('W', 'KeyW', { ctrlKey: true, shiftKey: true }), null, 'Ctrl+Shift: no chord');
eq(chord('[', 'BracketLeft', { ctrlKey: true }), null, 'Ctrl and a sign: no chord');
eq(K.showKeys('Ctrl+w h'), ['Ctrl+W', 'h'], 'a chord shows as Ctrl+W');
ok(K.validKeys('Ctrl+w h') && K.validKeys('Ctrl+e'), 'a chord is a valid key');
ok(!K.validKeys('Ctrl+W') && !K.validKeys('Alt+w') && !K.validKeys('Ctrl+w h j'), 'not a capital chord, Alt, or three keys');
const dm = K.keymapOf(K.DEFAULT_SETTINGS);
eq([dm['pane.left'], dm['pane.right'], dm['pane.cycle'], dm['pane.close'], dm['pane.editor']], ['Ctrl+w h', 'Ctrl+w l', 'Ctrl+w w', 'Ctrl+w c', 'e'], 'the pane keys, as in vim');
const ime = { isComposing: false, imeKey: false };
ok(K.chordActs('Ctrl+w', ime, dm), 'Ctrl+w starts a binding: it acts (in a field too)');
ok(!K.chordActs('Ctrl+w', { ...ime, isComposing: true }, dm), 'not while an IME composes');
ok(!K.chordActs('Ctrl+a', ime, dm), 'an unbound chord is not ours (Ctrl+A selects all)');
ok(K.browserTakes('Ctrl+w h') && !K.browserTakes('Ctrl+e h') && !K.browserTakes('e'), 'a browser keeps Ctrl+W');
let rb = K.rebind(K.DEFAULT_SETTINGS, 'pane.left', 'Ctrl+e h');
ok(rb.ok, 'Ctrl+w h can move to Ctrl+e h (a browser keeps Ctrl+W)');
rb = K.rebind(K.DEFAULT_SETTINGS, 'pane.left', 'Ctrl+w l');
eq(rb.ok ? 'ok' : rb.error, '“Ctrl+w l” is already To the pane on the right (Ctrl+w l).', 'a chord clash names the other');
rb = K.rebind(K.DEFAULT_SETTINGS, 'leap', 'Ctrl+f');
ok(!rb.ok, 'the leader takes no Ctrl');
eq(K.parseSettings('{"on":true,"keys":{"leap":"Ctrl+f","pane.cycle":"Ctrl+e e"}}'), { on: true, keys: { 'pane.cycle': 'Ctrl+e e' } }, 'stored chords: kept, but not as the leader');
eq(K.rebind(K.DEFAULT_SETTINGS, 'pane.editor', 'j').ok, false, 'e moved to j clashes with scrolling');

// ----- the list's search
const m = (name, keys, q) => K.shortcutMatches(name, keys, q);
ok(m('Go to Home', 'g h', ''), 'an empty search shows all');
ok(m('Scroll To the bottom', 'G', 'bottom the'), 'words in any order');
ok(m('Panes To the pane on the left', 'Ctrl+w h', 'PANE LEFT'), 'any case');
ok(m('Évènements', 'g e', 'evene'), 'any accents');
ok(!m('Go to Home', 'g h', 'home projects'), 'every word must be there');
ok(m('Scroll To the bottom', 'G', 'G') && !m('Scroll Down a few lines', 'j', 'G'), 'by its key: G is Shift+G only');
ok(m('Scroll To the bottom', 'G', 'shift+g'), 'by its shown key, any case');
ok(m('Go to Home', 'g h', 'g h') && m('Go to Home', 'g h', 'gh'), 'a sequence, with or without its space');
ok(m('Go to Home', 'g h', 'g') && m('Scroll To the top', 'g g', 'g'), 'g: every key starting with g');
ok(m('Panes To the pane on the left', 'Ctrl+w h', 'ctrl+w') && m('Panes To the pane on the left', 'Ctrl+w h', 'Ctrl+W h'), 'Ctrl+W: the pane keys');
ok(!m('Act Search', '/', 'ctrl+w'), 'Ctrl+W is no other key');

console.log(`keymap: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
