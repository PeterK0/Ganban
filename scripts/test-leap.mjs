#!/usr/bin/env node
// Unit test for leap (src/lib/leap.pure.ts): labels named after their targets, unique and stable,
// with collisions and nameless targets; and the key state machine: the leader, the first and
// second letter, cancelling, the `g` sequences and their timeout. Also times the labels for 200
// targets. Transpiles the real source with esbuild.
//   node scripts/test-leap.mjs
import { execSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'leap-'));
execSync(`npx esbuild src/lib/leap.pure.ts --bundle --format=esm --outfile=${join(dir, 'leap.mjs')} --log-level=error`, { cwd: root, stdio: 'inherit' });
execSync(`npx esbuild src/lib/keymap.pure.ts --bundle --format=esm --outfile=${join(dir, 'keymap.mjs')} --log-level=error`, { cwd: root, stdio: 'inherit' });

const L = await import(join(dir, 'leap.mjs'));
const K = await import(join(dir, 'keymap.mjs'));
let pass = 0, fail = 0;
const eq = (got, want, m) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else (fail++, console.log(`FAIL: ${m}\n  got  ${g}\n  want ${w}`));
};
const ok = (c, m) => eq(!!c, true, m);

// ----- labels named after their targets
eq(L.leapLabels(['Tasks', 'Home', 'Save changes']), ['ta', 'ho', 'sa'], 'Tasks = TA, Home = HO, Save changes = SA');
eq(L.leapLabels(['Settings', 'Save changes']), ['se', 'sa'], 'two S names keep their own second letters');
eq(L.leapLabels(['Save', 'Save changes']), ['sa', 'sc'], 'the second takes its second word');
eq(L.leapLabels(['Open', 'Open', 'Open']), ['op', 'oe', 'on'], 'duplicates get other letters of the name');
eq(L.leapLabels(['Événements', 'Ünder']), ['ev', 'un'], 'accents are dropped');
const nameless = L.leapLabels([null, '', 'Проекты', '★']);
eq(nameless, ['aa', 'as', 'ad', 'af'], 'nameless targets get easy pairs, in order');
const page = ['Home', 'Projects', 'Events', 'Atlas', 'Assistant', 'Contacts', 'Reports', 'Bin', 'Tasks', 'Files', 'Settings', 'Search', null, null, 'New task', 'New event', 'New area'];
const a = L.leapLabels(page), b = L.leapLabels(page);
eq(a, b, 'the same screen gives the same labels');
eq(new Set(a).size, a.length, 'labels are unique');
ok(a.every((l) => /^[a-z]{2}$/.test(l)), 'every label is two letters');
eq([a[0], a[1], a[2], a[3], a[4]], ['ho', 'pr', 'ev', 'at', 'as'], 'the sidebar reads as its names');
// A later target keeps its first wish when an earlier one can do with another.
eq(L.leapLabels(['Tab', 'Tasks']), ['ta', 'ts'], 'the first in order wins a shared wish');
// The app's controls choose before the data: Status keeps ST whatever rows come first.
eq(L.leapLabels(['Studio Accounts', 'Status'], [1, 0]), ['sa', 'st'], 'a control in tier 0 chooses first');
eq(L.leapLabels(['Studio Accounts', 'Status'], [0, 0]), ['st', 'sa'], 'without tiers, document order');
const ctl = (rows) => L.leapLabels([...rows, 'Status', 'Save changes'], [...rows.map(() => 1), 0, 0]).slice(-2);
eq(ctl(['Sync now', 'Sample', 'Store']), ctl(['Something else entirely', 'Stairs']), 'the same controls get the same labels whatever the rows');
// The leader never starts a label: pressed again it widens.
eq(L.leapLabels(['Files', 'Filter & sort', 'Home', 'Finance'], undefined, 'f'), ['il', 'is', 'ho', 'in'], 'names starting with the leader start one letter in');
ok(L.leapLabels(Array.from({ length: 300 }, () => null), undefined, 'f').every((l) => l[0] !== 'f'), 'no easy pair starts with the leader');
eq(L.leapLabels(['F', 'Ff'], undefined, 'f'), ['aa', 'as'], 'a name of only the leader gets an easy pair');
const many = Array.from({ length: 700 }, (_, i) => `Row ${i}`);
const ml = L.leapLabels(many);
eq(ml.filter(Boolean).length, 676, 'at most 676 labels');
eq(new Set(ml.filter(Boolean)).size, 676, 'all of them unique');
const rows = Array.from({ length: 200 }, (_, i) => `Task number ${i} with a long title`);
const t0 = performance.now();
for (let i = 0; i < 10; i++) L.leapLabels(rows);
const ms = (performance.now() - t0) / 10;
console.log(`labels for 200 targets: ${ms.toFixed(2)} ms`);
ok(ms < 20, 'labelling 200 targets takes under 20 ms');

// ----- where the labels go
const V = { width: 1440, height: 900 };
const R = (left, top, w, h) => ({ left, top, right: left + w, bottom: top + h });
const boxOf = (p) => R(p.left, p.top, L.LABEL_W, L.LABEL_H);
const meet = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const within = (a, v) => a.left >= 0 && a.top >= 0 && a.right <= v.width && a.bottom <= v.height;
/** The checks every layout must pass: no two labels meet; none covers another target; all in view. */
const sound = (name, targets, view = V, free) => {
  const got = L.placeLabels(targets, view, free);
  eq(got.length, targets.length, `${name}: one place per target`);
  const boxes = got.map(boxOf);
  let pairs = 0, covers = 0, out = 0;
  for (let i = 0; i < boxes.length; i++) {
    if (!within(boxes[i], view)) out++;
    for (let j = i + 1; j < boxes.length; j++) if (meet(boxes[i], boxes[j])) pairs++;
    for (let j = 0; j < targets.length; j++) {
      const t = targets[j].rect;
      const holds = t.left <= targets[i].rect.left && t.top <= targets[i].rect.top && t.right >= targets[i].rect.right && t.bottom >= targets[i].rect.bottom;
      if (j !== i && !holds && meet(boxes[i], t)) covers++;
    }
  }
  eq([pairs, covers, out], [0, 0, 0], `${name}: no labels meet, none covers another target, all in view`);
  return got;
};
// A row of eight 24-pixel buttons 4 apart (the comment toolbar), with room above.
const row8 = Array.from({ length: 8 }, (_, i) => ({ rect: R(400 + i * 28, 300, 24, 24) }));
let pl = sound('a row of eight 24-px buttons', row8);
ok(pl.every((p) => p.place === 'above'), 'a toolbar: every label above, none on its neighbour');
eq(new Set(pl.map((p) => p.top)).size, 1, 'a toolbar: its labels on one line');
// The same row with text above it (the page says it isn't free) and a field below (a target).
const field = { rect: R(396, 326, 400, 120) };
pl = sound('the toolbar between text and its field', [...row8, field], V, (i, b) => !(b.bottom <= 300 && b.top >= 280));
ok(pl.slice(0, 8).every((p) => p.place !== 'inside' && p.place !== 'edge'), 'glyph buttons keep their glyphs clear: their labels go over the text above');
// Too dense for one line (16-px buttons 2 apart, narrower than a label): target by target.
const dense = Array.from({ length: 10 }, (_, i) => ({ rect: R(200 + i * 18, 400, 16, 16) }));
pl = sound('ten 16-px buttons 2 apart', dense);
eq(pl.slice(1, 5).map((p) => p.place), ['above', 'below', 'above', 'below'], 'a row too dense for one line alternates above and below');
// A few dense ones still fit on one line, each label shifted right of the one before.
pl = sound('three 16-px buttons 2 apart', dense.slice(0, 3));
eq(new Set(pl.map((p) => p.top)).size, 1, 'three dense buttons: one line');
// Rows: low targets side by side on one line; a list of rows is no row.
eq(L.rowsOf([{ rect: R(0, 0, 40, 20) }, { rect: R(50, 1, 40, 19) }, { rect: R(400, 0, 40, 20) }, { rect: R(0, 40, 40, 20) }]), [[0, 1]], 'rowsOf: side by side, middles close, gaps under 160');
eq(L.rowsOf(Array.from({ length: 5 }, (_, i) => ({ rect: R(0, i * 36, 600, 36) }))), [], 'rowsOf: a list of rows is no row');

// The owner's window (desktop app on a Mac): the top bar with the traffic lights in its left
// inset, a project's twelve tabs under it, the sidebar's rows and the page's toolbar.
const lights = R(0, 0, 78, 60);
const bar = [[86, 24], [114, 24], [140, 130], [280, 125], [428, 66], [500, 50], [556, 56], [618, 50], [690, 16], [718, 16], [746, 16], [774, 16], [802, 16], [836, 56], [910, 30], [958, 22], [1000, 22], [1028, 18], [1056, 110], [1180, 88], [1274, 16], [1294, 36]]
  .map(([x, w]) => ({ rect: R(x, 11, w, 38), ink: R(x + 4, 22, Math.max(w - 8, 8), 16) }));
const tabs = [[232, 68], [318, 64], [400, 92], [510, 68], [596, 60], [676, 72], [766, 78], [862, 86], [966, 84], [1068, 108], [1194, 46], [1300, 24]]
  .map(([x, w]) => ({ rect: R(x, 61, w, 36), ink: R(x + 10, 71, w - 20, 16) }));
const side = [R(10, 72, 210, 32), R(10, 108, 210, 32), R(10, 144, 210, 32)].map((rect) => ({ rect, ink: R(rect.left + 12, rect.top + 8, 100, 16) }));
const toolbar = [[240, 90], [340, 90], [1240, 100]].map(([x, w]) => ({ rect: R(x, 110, w, 32) }));
const owner = [...bar, ...side, ...tabs, ...toolbar];
const ownerView = { ...V, avoid: [lights] };
pl = sound("the owner's window: top bar, twelve tabs, sidebar, toolbar", owner, ownerView);
const tabPl = pl.slice(bar.length + side.length, bar.length + side.length + tabs.length);
eq(new Set(tabPl.map((p) => p.top)).size, 1, 'the twelve tabs: every label on the same line');
eq(new Set(tabPl.map((p) => p.place)).size, 1, 'the twelve tabs: every label on the same side');
eq(new Set(pl.slice(0, bar.length).map((p) => p.top)).size, 1, 'the top bar: every label on the same line');
ok(pl.every((p) => !meet(boxOf(p), lights)), 'no label on the traffic lights');
ok(boxOf(pl[0]).left >= 78, "Back's label right of the window's controls");
// The bar's two ends apart (its read-outs between them are no targets): still one line.
const ends = [...bar.slice(0, 4), ...bar.slice(-5)];
pl = sound("the top bar's two ends, 600 px apart", [...ends, ...tabs], ownerView);
eq(new Set(pl.slice(0, ends.length).map((p) => p.top)).size, 1, "the top bar's two ends: one line");
// With text right under the tabs (the page says it isn't free), they still share a line.
pl = sound('the tabs with text under them', owner, ownerView, (i, b) => !(b.top >= 97 && b.top < 108));
eq(new Set(pl.slice(bar.length + side.length, bar.length + side.length + tabs.length).map((p) => p.top)).size, 1, 'with text under the tabs: still one line');
// A pinned tab's or a task's own window: a 44-pixel strip with the lights in its inset.
pl = sound("a task window's strip", [R(86, 8, 28, 28), R(118, 8, 28, 28), R(700, 8, 28, 28), R(732, 8, 28, 28)].map((rect) => ({ rect })), { width: 820, height: 860, avoid: [R(0, 0, 78, 44)] });
ok(pl.every((p) => !meet(boxOf(p), R(0, 0, 78, 44))), "the task window's strip: no label on the lights");
// A target at each edge and corner of the window.
const edges = [R(0, 400, 30, 24), R(1410, 400, 30, 24), R(700, 0, 30, 24), R(700, 876, 30, 24), R(0, 0, 24, 24), R(1416, 876, 24, 24), R(-10, 600, 40, 24), R(1420, 300, 40, 24)];
pl = sound('a target at each edge of the window', edges.map((rect) => ({ rect })));
eq(pl[1].place, 'left', 'at the right edge: left of it');
eq(pl[0].place, 'above', 'at the left edge: above it');
// A tall list of rows touching each other, text starting 12 px in.
const rows40 = Array.from({ length: 23 }, (_, i) => ({ rect: R(260, 60 + i * 36, 600, 36), ink: R(272, 70 + i * 36, 400, 16) }));
pl = sound('a tall list of rows', rows40);
ok(pl.every((p) => p.place === 'left'), 'rows with room on their left: all labels in one column to the left');
// The same list hard against something on its left.
pl = sound('rows with no room on their left', rows40, V, (i, b) => b.left >= 260);
ok(pl.every((p) => p.place === 'edge'), "then on each row's edge, over its padding, in one column");
// The sidebar: rows at the window's left edge, headings between them.
pl = sound('sidebar rows at the left edge', [R(12, 80, 226, 36), R(12, 120, 226, 36), R(12, 450, 226, 30)].map((rect) => ({ rect, ink: R(rect.left + 14, rect.top + 8, 120, 20) })));
ok(pl.every((p) => p.place === 'edge' && p.left === 2), 'rows at the window edge: their labels on their edge, not above or below');
// Half past the right edge with nothing free around: its label still shows, in view.
sound('a target past the right edge', [{ rect: R(1432, 300, 30, 24) }, { rect: R(1380, 300, 48, 24) }], V, () => false);
// A card holding buttons: the buttons' labels may sit on the card.
sound('a card with buttons in it', [{ rect: R(100, 100, 300, 120), ink: R(116, 116, 200, 20) }, { rect: R(340, 108, 24, 24) }, { rect: R(370, 108, 24, 24) }]);
// A row of tiny buttons hard against both window edges, nothing free around: still no overlap.
sound('a wall of tiny buttons', Array.from({ length: 60 }, (_, i) => ({ rect: R(i * 24, 450, 22, 22) })), V, () => false);
// The property over many random screens.
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
let worst = 0;
for (let n = 0; n < 200; n++) {
  const view = n % 2 ? V : { width: 800, height: 700 };
  const ts = [];
  const count = 5 + Math.floor(rnd() * 70);
  for (let k = 0; k < count; k++) {
    const w = rnd() < 0.5 ? 16 + Math.floor(rnd() * 20) : 40 + Math.floor(rnd() * 300);
    const h = 16 + Math.floor(rnd() * 30);
    const rect = R(Math.floor(rnd() * (view.width - 20)), Math.floor(rnd() * (view.height - 16)), w, h);
    if (ts.some((t) => meet(t.rect, rect))) continue; // the page's targets sit side by side
    ts.push({ rect });
  }
  const got = L.placeLabels(ts, view, (i, b) => (b.left * 7 + b.top * 3) % 5 !== 0);
  const boxes = got.map(boxOf);
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (meet(boxes[i], boxes[j])) worst++;
}
eq(worst, 0, '200 random screens: no pair of labels meets');
// Speed: 200 rows.
const many2 = Array.from({ length: 200 }, (_, i) => ({ rect: R(260 + (i % 4) * 300, 40 + Math.floor(i / 4) * 17, 280, 16) }));
const tp = performance.now();
L.placeLabels(many2, V);
const pms = performance.now() - tp;
console.log(`places for 200 targets: ${pms.toFixed(2)} ms`);
ok(pms < 50, 'placing 200 labels takes under 50 ms');

// ----- the state machine
const map = K.keymapOf(K.DEFAULT_SETTINGS);
let st = L.IDLE, step;
const go = (key) => ((step = L.press(st, key, map)), (st = step.state), step.effect);
eq(go('x'), { kind: 'pass' }, 'an unbound key passes');
eq(go('Escape'), { kind: 'pass' }, 'Esc passes when nothing shows');
eq(go(null), { kind: 'pass' }, 'an unnamed key passes');
eq(go('f'), { kind: 'open-leap' }, 'the leader opens leap');
step = L.labelled(st, ['ta', 'ho', 'tb']); st = step.state;
eq(st, { mode: 'leap', labels: ['ta', 'ho', 'tb'], typed: '' }, 'labels arrive');
eq(go('t'), { kind: 'narrow', typed: 't' }, 'the first letter narrows');
eq(go('a'), { kind: 'pick', label: 'ta' }, 'the second picks');
eq(st, L.IDLE, 'back to idle after a pick');
go('f'); st = L.labelled(st, ['ta']).state;
eq(go('T'), { kind: 'narrow', typed: 't' }, 'a capital types the same letter');
eq(go('A'), { kind: 'pick', label: 'ta' }, 'and picks');
go('f'); st = L.labelled(st, ['ta']).state;
eq(go('z'), { kind: 'cancel' }, 'a first letter that matches nothing cancels');
eq(st, L.IDLE, 'idle after a cancel');
go('f'); st = L.labelled(st, ['ta']).state;
go('t');
eq(go('x'), { kind: 'cancel' }, 'a second letter that matches nothing cancels');
go('f'); st = L.labelled(st, ['ta']).state;
eq(go('Escape'), { kind: 'cancel' }, 'Esc cancels');
go('f'); st = L.labelled(st, ['ta']).state;
eq(go(null), { kind: 'cancel' }, 'an arrow cancels');
go('f'); st = L.labelled(st, ['ta']).state;
eq(go('f'), { kind: 'widen' }, 'the leader again widens');
eq(st, { mode: 'leap', labels: ['ta'], typed: '' }, 'and keeps the labels until the wider ones come');
step = L.labelled(st, ['ta', 'ho']); st = step.state;
eq(st.labels, ['ta', 'ho'], 'the wider labels replace them');
eq(go('h'), { kind: 'narrow', typed: 'h' }, 'then a label is typed as usual');
go('o');
go('f');
step = L.labelled(st, []); st = step.state;
eq([step.effect, st], [{ kind: 'cancel' }, L.IDLE], 'nothing to label: leap gives up');
// sequences
eq(go('g'), { kind: 'wait', prefix: 'g' }, 'g waits');
eq(go('h'), { kind: 'run', command: 'goto.home' }, 'g h goes Home');
go('g');
eq(go('g'), { kind: 'run', command: 'scroll.top' }, 'g g scrolls to the top');
go('g');
eq(go('z'), { kind: 'cancel' }, 'g then nothing bound cancels');
go('g');
eq(go('Escape'), { kind: 'cancel' }, 'Esc cancels the wait');
go('g');
step = L.timeout(st); st = step.state;
eq([step.effect, st], [{ kind: 'cancel' }, L.IDLE], 'the wait gives up after a moment');
eq(L.timeout(L.IDLE).effect, { kind: 'pass' }, 'a late timeout does nothing');
eq(go('G'), { kind: 'run', command: 'scroll.bottom' }, 'G scrolls to the bottom');
eq(go('J'), { kind: 'run', command: 'task.next' }, 'J opens the next task');
eq(go('K'), { kind: 'run', command: 'task.prev' }, 'K the previous one');
eq(go('s'), { kind: 'wait', prefix: 's' }, 's waits');
eq(go('d'), { kind: 'run', command: 'status.done' }, 's d marks the open task Done');
go('s');
eq(go('b'), { kind: 'run', command: 'status.blocked' }, 's b marks it Blocked');
go('s');
eq(go('x'), { kind: 'cancel' }, 's then nothing bound cancels');
go('s');
step = L.timeout(st); st = step.state;
eq([step.effect, st], [{ kind: 'cancel' }, L.IDLE], 's gives up after a moment');
eq(go('j'), { kind: 'run', command: 'scroll.down' }, 'j scrolls down');
eq(go('/'), { kind: 'run', command: 'act.search' }, '/ searches');
eq(go('?'), { kind: 'run', command: 'act.help' }, '? lists the shortcuts');
// Ctrl chords: Ctrl+w then a key moves between panes, with Ctrl still held or not.
eq(go('Ctrl+w'), { kind: 'wait', prefix: 'Ctrl+w' }, 'Ctrl+w waits');
eq(go('h'), { kind: 'run', command: 'pane.left' }, 'Ctrl+w h: the pane on the left');
go('Ctrl+w');
eq(go('Ctrl+l'), { kind: 'run', command: 'pane.right' }, 'Ctrl+w Ctrl+l: Ctrl still held');
go('Ctrl+w');
eq(go('w'), { kind: 'run', command: 'pane.cycle' }, 'Ctrl+w w: the next pane, round');
go('Ctrl+w');
eq(go('c'), { kind: 'run', command: 'pane.close' }, 'Ctrl+w c: close the pane');
go('Ctrl+w');
eq(go('z'), { kind: 'cancel' }, 'Ctrl+w then nothing bound cancels');
eq(go('e'), { kind: 'run', command: 'pane.editor' }, 'e shows or hides the pane');
eq(go('Ctrl+h'), { kind: 'pass' }, 'an unbound chord passes');
// panes
eq(L.paneStep(['sidebar', 'main', 'side'], 'side', 'left'), 'main', 'from the task, left: the content');
eq(L.paneStep(['sidebar', 'main', 'side'], 'main', 'left'), 'sidebar', 'from the content, left: the sidebar');
eq(L.paneStep(['sidebar', 'main', 'side'], 'sidebar', 'left'), 'sidebar', 'left stops at the end');
eq(L.paneStep(['sidebar', 'main', 'side'], 'main', 'right'), 'side', 'from the content, right: the task');
eq(L.paneStep(['sidebar', 'main', 'side'], 'side', 'right'), 'side', 'right stops at the end');
eq(L.paneStep(['sidebar', 'main', 'side'], 'side', 'cycle'), 'sidebar', 'cycle goes round');
eq(L.paneStep(['main', 'side'], 'sidebar', 'right'), 'side', 'from a pane gone: as from the content');
eq(L.paneStep(['main'], null, 'left'), 'main', 'one pane: it stays');
eq(L.paneStep([], null, 'cycle'), null, 'no pane: none');
// a rebound leader
const m2 = K.keymapOf(K.rebind(K.DEFAULT_SETTINGS, 'leap', ';').settings);
eq(L.press(L.IDLE, 'f', m2).effect, { kind: 'pass' }, 'f does nothing once the leader moved');
eq(L.press(L.IDLE, ';', m2).effect, { kind: 'open-leap' }, 'the new leader opens leap');

console.log(`leap: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
