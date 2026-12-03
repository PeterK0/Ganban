#!/usr/bin/env node
// Which host each request reaches when the active workspace changes under it, through the
// real lib/api, lib/daemon, lib/hostApi and workspace registry. A fake Tauri records the host
// (and credential) each request was created for. Ids repeat across hosts, so a request that
// reaches the wrong one reads or overwrites another workspace's item.
//   - a bound call of each kind (a command, an upload, a download, a stream) reaches its
//     workspace while another is active;
//   - a function that makes several requests keeps its host across its awaits when the
//     active workspace changes in between;
//   - a window bound to A keeps talking to A after the shared settings say B.
//   node scripts/test-host-pin.mjs
import { execSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'hostpin-'));
writeFileSync(
  join(dir, 'entry.ts'),
  `export { setActiveWorkspace, onWorkspaceSwitch, onHost, addRemoteWorkspace, removeWorkspace, bindWindowToWorkspace, windowWorkspace, setLocalUrl, getActiveWorkspaceId } from '${root}/src/lib/workspaces';
export { updateTask, getTaskComments } from '${root}/src/lib/api';
export { getDeviceToken, setUnauthorizedHandler, hostNow } from '${root}/src/lib/daemon';
export { hostApi } from '${root}/src/lib/hostApi';
export { saveFormChecked } from '${root}/src/lib/taskConflict';
export { formFromTask } from '${root}/src/lib/taskForm';
`
);
// The desktop app's remote calls go through Rust: record the host and credential of each.
// The answers come from globalThis.__answer (command or path -> body), else a plain task.
writeFileSync(
  join(dir, 'tauri.js'),
  `const rec = (url, auth, what) => globalThis.__sent.push(new URL(url).origin + ' ' + (auth ?? '') + (globalThis.__verbose ? ' ' + what : ''));
const answer = (key) => globalThis.__answer?.(key) ?? { status: 200, body: { id: 8, title: 'x', updated_at: 'now' } };
export class Channel { onmessage = () => {}; }
export const invoke = async (cmd, args) => {
  await Promise.resolve();
  if (cmd === 'daemon_http') {
    const body = args.req.body ? JSON.parse(args.req.body) : null;
    const key = body?.command ?? new URL(args.req.url).pathname;
    rec(args.req.url, args.req.headers?.authorization, key);
    const a = answer(key);
    return { status: a.status, body: JSON.stringify(a.body) };
  }
  if (cmd === 'daemon_upload_from_disk') {
    rec(args.req.url, args.req.headers?.authorization, 'upload');
    return { status: 200, body: '{"id":3}' };
  }
  if (cmd === 'daemon_http_stream') {
    rec(args.req.url, args.req.headers?.authorization, 'stream');
    queueMicrotask(() => {
      args.onEvent.onmessage({ event: 'status', status: 200 });
      args.onEvent.onmessage({ event: 'chunk', data: [104, 105] });
      args.onEvent.onmessage({ event: 'done' });
    });
    return;
  }
  if (cmd === 'open_remote_file') {
    rec(args.baseUrl, args.token ? 'Bearer ' + args.token : '', 'open');
    return;
  }
  if (cmd === 'run_command') {
    globalThis.__sent.push('local ' + args.command);
    return { id: 8, title: 'x', updated_at: 'now' };
  }
  throw new Error('no ' + cmd + ' in this test');
};
export default {};
`
);
const out = join(dir, 'out.mjs');
execSync(
  `npx esbuild ${join(dir, 'entry.ts')} --bundle --format=esm --platform=browser --outfile=${out} --log-level=error --alias:@tauri-apps/api/core=${join(dir, 'tauri.js')}`,
  { cwd: root, stdio: 'inherit' }
);

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
// The installed desktop app (Tauri), so the transport follows the active workspace.
globalThis.window = { __TAURI_INTERNALS__: {}, location: { search: '', origin: 'tauri://localhost', href: 'tauri://localhost/' }, addEventListener() {}, removeEventListener() {}, dispatchEvent() {} };
// A local write's pulse to the loopback host goes through fetch.
globalThis.fetch = async (url) => {
  globalThis.__sent.push(new URL(url).origin + ' pulse');
  return new Response('{}');
};
globalThis.__sent = [];
for (const k of ['log', 'info', 'debug', 'warn', 'error']) console[k] = () => {};
const say = (...a) => process.stdout.write(a.join(' ') + '\n');

const W = await import(out);
let pass = 0, fail = 0;
const eq = (got, want, m) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else (fail++, say(`FAIL: ${m}\n  got  ${g}\n  want ${w}`));
};
const settle = () => new Promise((r) => setTimeout(r, 10));
const sent = async () => {
  await settle();
  const s = globalThis.__sent;
  globalThis.__sent = [];
  return s;
};
const A = 'http://a.test Bearer ta';
const B = 'http://b.test Bearer tb';

const a = W.addRemoteWorkspace({ url: 'http://a.test', token: 'ta' });
const b = W.addRemoteWorkspace({ url: 'http://b.test', token: 'tb' });
W.setActiveWorkspace(a);

// --- Saves at a switch (the editors' second line of defence) ---------------------------

// A pane's flush started in the switch listener (App's and Home's panes do this) is created
// before the transport moves: it reaches A.
let off = W.onWorkspaceSwitch(() => void W.updateTask(8, { title: 'dirty edit' }));
W.setActiveWorkspace(b);
off();
eq(await sent(), [A], 'a flush started at the switch reaches the host the task came from');

// A save that starts later (an editor's save on unmount, after React commits), bound to the
// workspace its item was read from.
W.setActiveWorkspace(a);
off = W.onWorkspaceSwitch(() => {
  void (async () => {
    await Promise.resolve(); // late, as an unmount save is
    await W.hostApi(a).updateTask(8, { title: 'late edit' });
  })();
});
W.setActiveWorkspace(b);
off();
eq(await sent(), [A], 'a late bound save reaches its own host');

// Without the binding the same late save lands on B: the case the bound API exists for.
W.setActiveWorkspace(a);
off = W.onWorkspaceSwitch(() => void (async () => { await Promise.resolve(); await W.updateTask(8, { title: 'late' }); })());
W.setActiveWorkspace(b);
off();
eq(await sent(), [B], 'an unbound late save goes to the new host (why the binding exists)');

// A bound call changes nothing shared: the next plain call goes to the active host, and
// the shared settings other windows read never pointed at A.
const tokens = [];
await W.onHost(a, () => { tokens.push(store.get('ganban-device-token')); return W.updateTask(8, { title: 'pinned' }); });
await W.updateTask(8, { title: 'plain' });
eq([tokens, await sent()], [['tb'], [A, B]], 'a bound call leaves the shared settings alone');

// --- Bound calls of each kind, while B is active ----------------------------------------
const onA = W.hostApi(a);
eq(onA === W.hostApi(a) && onA.getTaskComments === W.hostApi(a).getTaskComments, true, 'the bound API keeps its identity');
await onA.getTaskComments(8);
eq(await sent(), [A], 'a bound command reaches its host');
await onA.uploadTaskFile(8, { path: '/tmp/x.txt', name: 'x.txt', size: 2 }, undefined, { quiet: true });
eq(await sent(), [A], 'a bound upload reaches its host');
await onA.getDaemonFileBlob(4);
eq(await sent(), [A], 'a bound download reaches its host');
await onA.streamChat({ project_id: 1, message: 'hi' }, { onToken() {}, onDone() {}, onError() {} }).catch(() => {});
eq(await sent(), [A], 'a bound stream reaches its host');
// Opening a file reads its credential after an await: it must be A's, not the active one's.
await onA.openSharedFile(4, 'x.txt');
eq(await sent(), [A], 'a bound open-in-app carries its host\'s credential');
// Opening a file in place (lib/fileAccess): the ticket, the URL it makes, and the text calls.
globalThis.__answer = (k) => ({
  get_file_ticket: { status: 200, body: { url: '/files/4?ticket=t1', expiresIn: 600 } },
  get_file_text: { status: 200, body: { text: 'hi', version: 'v1', size: 2, name: 'x.md', fileType: null } },
  save_file_text: { status: 200, body: { version: 'v2', size: 3 } },
})[k];
const fileUrl = await onA.streamUrl({ kind: 'attachment', id: 4 });
eq([fileUrl, await sent()], ['http://a.test/files/4?ticket=t1', [A]], 'a bound stream URL is a ticket from its host, for its host');
await onA.readText({ kind: 'attachment', id: 4 });
await onA.saveText({ kind: 'attachment', id: 4 }, 'hi!', 'v1');
eq(await sent(), [A, A], 'a bound text read and save reach its host');
globalThis.__answer = undefined;

// --- Functions that make more than one request ------------------------------------------
// Each starts on A; the active workspace becomes B after its first request goes out.
const switchAfterFirst = () => {
  let n = 0;
  const push = globalThis.__sent.push.bind(globalThis.__sent);
  globalThis.__sent.push = (x) => {
    if (n++ === 0) queueMicrotask(() => W.setActiveWorkspace(b));
    return push(x);
  };
  return () => delete globalThis.__sent.push;
};
const hosts = (list) => [...new Set(list)];

// A day of a series edited alone: links read, copy made, links copied, series re-read, skip saved.
W.setActiveWorkspace(a);
globalThis.__answer = (k) => ({
  get_event_projects: { status: 200, body: [{ id: 2 }] },
  get_event_tasks: { status: 200, body: [{ id: 7 }] },
  create_event: { status: 200, body: { id: 99 } },
  get_event: { status: 200, body: { id: 5, exdates: null, rrule: 'FREQ=DAILY', event_date: '2026-11-01T09:00:00' } },
})[k];
let done = switchAfterFirst();
await W.hostApi(a).detachDay({ id: 5, title: 'Stand-up', event_date: '2026-11-01T09:00:00', rrule: 'FREQ=DAILY', exdates: null }, '2026-11-03');
done();
let s = await sent();
eq([s.length >= 6, hosts(s)], [true, [A]], `a series' day edit keeps its host across ${s.length} requests`);

// The same, called plainly while A is active: it takes A at entry.
W.setActiveWorkspace(a);
done = switchAfterFirst();
await W.hostApi(null).markDays({ id: 5, title: 'Stand-up', event_date: '2026-11-01T09:00:00', rrule: 'FREQ=DAILY', exdates: null }, ['2026-11-04'], true, 'this');
done();
s = await sent();
eq([s.length >= 7, hosts(s)], [true, [A]], 'a series\' day marked done keeps the host it started on');

// The checked save: a conflict on fields the edit doesn't touch is sent again, on A.
W.setActiveWorkspace(a);
let tries = 0;
globalThis.__answer = (k) =>
  k === 'update_task' && tries++ === 0
    ? { status: 409, body: { error: 'changed', code: 'TASK_CHANGED', current: { id: 8, title: 'x', status: 'Done', priority: 'Medium', updated_at: 'later' } } }
    : undefined;
done = switchAfterFirst();
const base = { id: 8, title: 'x', status: 'To Do', priority: 'Medium', updated_at: 'then' };
const form = { ...W.formFromTask(base), title: 'mine' };
await W.saveFormChecked(base, form, (input, stamp) => W.hostApi(a).updateTask(8, input, stamp));
done();
s = await sent();
eq([s.length, hosts(s)], [2, [A]], 'the checked save sends again on its own host after a conflict');

// A workflow run polls the host it started on.
W.setActiveWorkspace(a);
globalThis.__answer = (k) =>
  k === '/ai/oracle/3/run' ? { status: 200, body: { job_id: 'j' } } : k === '/ai/agent-task/j' ? { status: 200, body: { status: 'done', result: {} } } : undefined;
done = switchAfterFirst();
await W.hostApi(null).runOracleWorkflow(3);
done();
s = await sent();
eq([s.length, hosts(s)], [2, [A]], 'a workflow run polls the host it started on');
globalThis.__answer = undefined;

// A local write's pulse goes to this machine's own host, even when a switch comes before it.
W.setLocalUrl('http://127.0.0.1:9');
W.setActiveWorkspace('local');
const write = W.updateTask(8, { title: 'local' });
W.setActiveWorkspace(b);
await write;
eq(await sent(), ['local update_task', 'http://127.0.0.1:9 pulse'], 'a local write pulses its own host after a switch');

// A workspace that's gone: refused, nothing sent, nothing thrown before the promise.
W.setActiveWorkspace(a);
const gone = W.addRemoteWorkspace({ url: 'http://gone.test', token: 'tg' });
const onGone = W.hostApi(gone);
W.removeWorkspace(gone);
let refused = null;
await onGone.updateTask(8, { title: 'x' }).catch((e) => (refused = e.message));
eq([/no longer connected/.test(refused ?? ''), await sent()], [true, []], 'a forgotten workspace: refused, nothing sent');

// A pinned call's 401 is that host's own: this session's credential stays.
globalThis.__answer = () => ({ status: 401, body: { error: 'nope' } });
await W.hostApi(b).getTaskComments(8).catch(() => {});
globalThis.__answer = undefined;
eq([W.getDeviceToken(), await sent()], ['ta', ['http://b.test Bearer tb']], 'a bound call\'s 401 keeps the active credential');

// Inside a call pinned to B, a call bound to the active workspace (A) still reaches A.
W.setActiveWorkspace(a);
W.hostApi(b).hasDaemon(); // (a plain bound call, to warm nothing up)
await W.onHost(b, () => W.hostApi(a).getTaskComments(8));
eq(await sent(), [A], 'a call bound to the active workspace, made inside one pinned to another, reaches its own');

// Two calls on the active host both refused: the session is signed out once, not twice.
let signOuts = 0;
W.setUnauthorizedHandler(() => signOuts++);
globalThis.__answer = () => ({ status: 401, body: { error: 'nope' } });
await Promise.all([W.getTaskComments(8).catch(() => {}), W.getTaskComments(9).catch(() => {})]);
globalThis.__answer = undefined;
W.setUnauthorizedHandler(null);
eq([signOuts, W.getDeviceToken(), (await sent()).length], [1, null, 2], 'two refused calls sign the session out once');
W.setActiveWorkspace(b);

// --- A window bound to A --------------------------------------------------------------
// (Last: binding is for the window's whole life.) Another window then makes B active: the
// shared settings say B, and this window still talks to A, before and after an await.
W.setActiveWorkspace(a);
// Which workspace a window binds to as it boots, from its URL.
const q = (x) => W.windowWorkspace(new URLSearchParams(x));
eq([q(''), q('join=abc')], [null, null], 'the main window is bound to nothing');
eq(q('ws=' + b), b, 'a second app window is bound to the workspace it was opened in');
eq([q('pane=task&ws=' + b), q('pane=tab&ws=' + b)], [b, b], 'a task or pinned tab window is bound to the workspace it names');
eq(q('pane=file&kind=project&id=3&ws=' + b), b, "a file's window is bound to the file's workspace");
eq(q('pane=task'), a, 'a task window that names none takes the one active as it opens');
eq(q('pane=other&ws=' + b), null, 'another kind of pane window is not bound');
W.bindWindowToWorkspace(a);
store.set('ganban-active-workspace', b);
store.set('ganban-daemon-url', 'http://b.test');
store.set('ganban-device-token', 'tb');
await W.getTaskComments(8);
await W.updateTask(8, { title: 'from the task window' });
eq([W.getActiveWorkspaceId(), await sent()], [a, [A, A]], 'a window bound to A keeps talking to A when another window makes B active');
// Its own switch moves only itself.
W.setActiveWorkspace(b);
eq([store.get('ganban-active-workspace'), W.getActiveWorkspaceId()], [b, b], 'a bound window\'s switch writes nothing shared');
W.setActiveWorkspace(a);
eq(store.get('ganban-active-workspace'), b, 'a bound window\'s switch back writes nothing shared either');

say(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
