#!/usr/bin/env node
// Unit test for a new task, event or area from Home (src/lib/newItem.pure.ts): which projects
// the form offers, which one it starts with, and why it can't be saved yet.
//   node scripts/test-new-item.mjs
import { execSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(mkdtempSync(join(tmpdir(), 'newitem-')), 'ni.mjs');
execSync(`npx esbuild src/lib/newItem.pure.ts --format=esm --outfile=${out} --log-level=error`, { cwd: root, stdio: 'inherit' });

const N = await import(out);
let pass = 0, fail = 0;
const eq = (got, want, m) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else (fail++, console.log(`FAIL: ${m}\n  got  ${g}\n  want ${w}`));
};

const WS = [
  { id: 'local', label: 'This computer' },
  { id: 'ws-b', label: 'Studio host' },
];
const P = [
  { id: 1, name: 'Kitchen', archived: false },
  { id: 2, name: 'Accounts', archived: false, pinned: true },
  { id: 3, name: 'Old', archived: true },
  { id: 1, name: 'Gallery', archived: false, workspaceId: 'ws-b' }, // same id, another host
  { id: 4, name: 'Reading', archived: false, workspaceId: 'ws-b' },
  { id: 9, name: 'Gone host', archived: false, workspaceId: 'ws-x' },
];
const OWNER = { owner: true, roles: null };
const names = (groups) => groups.map((g) => [g.label, g.projects.map((p) => p.name)]);

// ----- the owner: every active project on a connected host, grouped by workspace, pinned first
const all = N.projectChoices('task', P, WS, { local: OWNER, 'ws-b': OWNER });
eq(names(all), [['This computer', ['Accounts', 'Kitchen']], ['Studio host', ['Gallery', 'Reading']]], 'grouped, archived and unconnected left out');
eq(N.showGroups(all), true, 'two workspaces: headings');
eq(N.showGroups(N.projectChoices('task', P, [WS[0]], { local: OWNER })), false, 'one workspace: no headings');

// ----- K2: the same id on two hosts are two projects
eq(N.findChoice(all, 'ws-b:1').name, 'Gallery', 'composite key finds the other host');
eq(N.findChoice(all, 'local:1').name, 'Kitchen', 'and the local one');

// ----- roles: a member may add tasks, only an admin events and areas
const member = { owner: false, roles: { 1: 'member', 4: 'admin' } };
const access = { local: OWNER, 'ws-b': member };
eq(names(N.projectChoices('task', P, WS, access))[1], ['Studio host', ['Gallery', 'Reading']], 'member: tasks anywhere he belongs');
eq(names(N.projectChoices('area', P, WS, access))[1], ['Studio host', ['Reading']], 'areas: admin projects only');
eq(names(N.projectChoices('event', P, WS, access))[1], ['Studio host', ['Reading']], 'events: admin projects only');
eq(N.mayCreate('task', { owner: false, roles: {} }, 4), false, 'not a member: no tasks');
eq(N.mayCreate('area', { owner: false, roles: { 4: 'owner' } }, 4), true, 'project owner may add areas');
eq(N.mayCreate('area', { owner: false, roles: null }, 4), true, 'host did not say: offer it, the host decides');

// ----- the starting project: the filtered one if offered, else none (never chosen for him)
eq(N.initialProject(all, null), '', 'unfiltered Home: nothing chosen');
eq(N.initialProject(all, 'ws-b:4'), 'ws-b:4', 'filtered Home: that project');
eq(N.initialProject(all, 'local:3'), '', 'filtered to an archived project: nothing');
const areas = N.projectChoices('area', P, WS, access);
eq(N.initialProject(areas, 'ws-b:1'), '', 'filtered to a project he cannot add areas to: nothing');

// ----- saving: project first, then the title, then (events) the day
const why = (kind, d) => N.saveProblem(kind, { projectKey: '', title: '', ...d }, all);
eq(why('task', { title: 'Buy tiles' }), 'Choose a project first: every task belongs to one.', 'no project, says why');
eq(why('event', {}), 'Choose a project first: an event made here goes in one.', 'events too');
eq(N.projectHint('event'), 'An event made here goes in a project.', 'events: the calendar still makes them without one');
eq(why('area', { projectKey: 'local:3', title: 'x' }), 'Choose a project first: every area belongs to one.', 'a project not on offer is no project');
eq(why('task', { projectKey: 'local:1', title: '  ' }), 'Give the task a title.', 'blank title');
eq(why('area', { projectKey: 'local:1' }), 'Give the area a name.', 'areas have names');
eq(why('event', { projectKey: 'local:1', title: 'Visit', date: '' }), 'Choose a day for the event.', 'event needs a day');
eq(why('event', { projectKey: 'local:1', title: 'Visit', date: '2026-11-26' }), null, 'event ready');
eq(why('task', { projectKey: 'ws-b:1', title: 'Hang the show' }), null, 'task ready');
eq(N.projectHint('task'), 'Every task belongs to a project.', 'the hint');

// ----- nothing on offer
eq(N.noProjectsText('task', 0), 'There are no projects yet. Create one first: every task belongs to a project.', 'no projects at all');
eq(N.noProjectsText('area', 3).startsWith("You aren't an admin of any project."), true, 'areas need an admin');
eq(N.projectChoices('area', P, WS, { local: { owner: false, roles: { 1: 'member' } }, 'ws-b': member }).length, 1, 'admin on one host only: only its group');

eq(N.notAllowedIn('area', 'Kitchen'), "Only Kitchen's admins can add areas to it.", 'a project page refuses areas');
eq(N.notAllowedIn('task', 'Kitchen'), "You can't add tasks to Kitchen.", 'and names the right thing for tasks');

// ----- dates
eq(N.todayYmd(new Date(2026, 0, 5, 23, 30)), '2026-01-05', 'today, local');
eq(new Date(N.eventDateIso('2026-03-09')).getDate(), 9, 'local midnight of that day');
eq(new Date(N.eventDateIso('2026-03-09')).getHours(), 0, 'at midnight');

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
