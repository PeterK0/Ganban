#!/usr/bin/env node
// Unit test for the search's client side (src/lib/search.pure.ts): marked text, merging
// several workspaces' answers, the rows ↑/↓ walk, and "the newest answer wins".
//   node scripts/test-search.mjs
import { execSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(mkdtempSync(join(tmpdir(), 'search-')), 's.mjs');
execSync(`npx esbuild src/lib/search.pure.ts --format=esm --outfile=${out} --log-level=error`, { cwd: root, stdio: 'inherit' });

const S = await import(out);
let pass = 0, fail = 0;
const eq = (got, want, m) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else (fail++, console.log(`FAIL: ${m}\n  got  ${g}\n  want ${w}`));
};

// Marked text.
const seg = (t, m) => S.segments(t, m).map((s) => (s.hit ? `[${s.text}]` : s.text)).join('');
eq(seg('Shopping list', [[0, 2], [3, 4], [9, 10], [11, 13]]), '[Sh]o[p]ping [l]i[st]', 'gappy marks');
eq(seg('buy milk', []), 'buy milk', 'no marks');
eq(seg('', null), '', 'empty text');
eq(seg('abc', [[1, 9]]), 'a[bc]', 'a mark past the end is clipped');
eq(seg('abcdef', [[3, 5], [0, 1], [4, 6]]), '[a]bc[de][f]', 'unsorted and overlapping marks');
eq(seg('🎉 Noël', [[3, 7]]), '🎉 [Noël]', 'UTF-16 units, as the host counts them');

// Merging workspaces.
const task = (id, title) => ({ id, title, status: 'To Do', project_id: 1 });
const answer = (ids) => {
  const r = S.emptyResults();
  r.tasks = { total: ids.length, hits: ids.map((id) => ({ task: task(id, `t${id}`), project_name: 'P', marks: [] })) };
  return r;
};
const local = S.tagWorkspace(answer([1, 2]), 'local');
eq(local.tasks.hits[0].task.workspaceId, 'local', 'tasks are tagged with their workspace');
const remote = S.tagWorkspace(answer([1]), 'ws-b');
let m = S.merge([
  { ws: 'local', wsLabel: 'This machine', results: local },
  { ws: 'ws-b', wsLabel: 'Studio', results: remote },
]);
eq(m.groups.tasks.total, 3, 'totals add up');
eq(m.groups.tasks.hits.map((h) => `${h.ws}:${h.task.id}`), ['local:1', 'local:2', 'ws-b:1'], 'the active workspace first');
eq(m.several, true, 'two workspaces with hits name theirs');
m = S.merge([
  { ws: 'local', wsLabel: 'This machine', results: local },
  { ws: 'ws-b', wsLabel: 'Studio', results: S.emptyResults() },
]);
eq(m.several, false, 'one workspace with hits: no names');

// Rows: each group's best five, all once expanded; empty groups have none.
const big = S.emptyResults();
big.tasks = { total: 9, hits: Array.from({ length: 9 }, (_, i) => ({ task: task(i, 'x'), marks: [] })) };
big.events = { total: 2, hits: [{}, {}] };
const rows = (open) => S.shownRows(big, new Set(open)).map((r) => `${r.group[0]}${r.index}`).join(' ');
eq(rows([]), 't0 t1 t2 t3 t4 e0 e1', 'five per group, groups in order');
eq(rows(['tasks']), 't0 t1 t2 t3 t4 t5 t6 t7 t8 e0 e1', 'Show all');
eq(S.GROUPS.map((g) => g.label), ['Tasks', 'Descriptions', 'Comments', 'Events', 'Projects'], 'group order');

// Where a result opens: only the active workspace's in the pane (ids repeat across hosts).
eq(['task', 'event', 'project'].map((k) => S.openWhere(k, 'local', 'local')), ['pane', 'pane', 'pane'], 'active workspace: the pane');
eq(S.openWhere('task', undefined, 'ws-b'), 'pane', 'no workspace tag: the active one');
eq(S.openWhere('task', 'ws-b', 'local'), 'task-place', "another workspace's task: its project's Tasks tab");
eq(S.openWhere('project', 'ws-b', 'local'), 'project-page', "another workspace's project: its page");
eq(S.openWhere('event', 'local', 'ws-b'), 'events-view', "another workspace's event: the Events view there");
// Two hosts' answers keep their own workspace on every hit, so a result can't lose it.
const twin = S.emptyResults();
twin.tasks = { total: 1, hits: [{ task: task(8, 'Zebra'), marks: [] }] };
const both = S.merge([
  { ws: 'local', wsLabel: 'This machine', results: S.tagWorkspace(twin, 'local') },
  { ws: 'ws-b', wsLabel: 'Studio', results: S.tagWorkspace(twin, 'ws-b') },
]);
eq(
  both.groups.tasks.hits.map((h) => S.openWhere('task', h.task.workspaceId, 'local')),
  ['pane', 'task-place'],
  'the same task id from two hosts: only the active one opens in the pane'
);

// The task already open in Project > Tasks shows there, not in a second editor.
const place = (key, id, scope = 'tasks') => ({ projectKey: key, pane: { scope, target: { kind: 'task', task: { id } } } });
eq(S.shownInPlace(place('local:1', 8), 8, 'local'), true, 'the same task in the Tasks pane');
eq(S.shownInPlace(place('ws-b:1', 8), 8, 'local'), false, 'the same id on another host is another task');
eq(S.shownInPlace(place('local:1', 8, 'home'), 8, 'local'), false, "Home's pane can be hidden: not counted");
eq(S.shownInPlace({ projectKey: 'local:1', pane: null }, 8, 'local'), false, 'no pane open');
eq(S.shownInPlace(undefined, 8, 'local'), false, 'no history yet');

// The newest answer wins.
const seq = S.latestOnly();
const a = seq.next();
const b = seq.next();
eq([seq.isLatest(a), seq.isLatest(b)], [false, true], 'an older answer is dropped');

// Comment dates.
const now = new Date('2026-11-26T15:00:00');
eq(S.commentDate('2026-03-04 10:00:00', now), '4 Mar', 'this year: day and month (SQLite UTC text)');
eq(S.commentDate('2025-03-04T10:00:00Z', now), '4 Mar 2025', 'another year: with the year');
eq(S.commentDate('nonsense', now), '', 'unreadable: nothing');
eq(/^\d\d:\d\d$/.test(S.commentDate(new Date('2026-11-26T14:05:00').toISOString(), now)), true, 'today: the time');

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
