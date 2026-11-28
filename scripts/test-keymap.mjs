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
eq([...K.prefixes(d)], ['g', 's'], 'g and s are the prefixes');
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

console.log(`keymap: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
