#!/usr/bin/env node
// Unit test for the pure parts of opening a stored file (src/lib/fileAccess.pure.ts): the
// ticket cache key, when a ticket is renewed, the player URL, and the text caps.
// Transpiles the real source with esbuild and asserts against it.  node scripts/test-file-access.mjs
import { execSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(mkdtempSync(join(tmpdir(), 'file-access-')), 'fileAccess.mjs');
execSync(`npx esbuild src/lib/fileAccess.pure.ts --format=esm --outfile=${out} --log-level=error`, { cwd: root, stdio: 'inherit' });

const F = await import(out);
let pass = 0, fail = 0;
const eq = (got, want, m) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else (fail++, console.log(`FAIL: ${m}\n  got  ${g}\n  want ${w}`));
};

// Ids repeat across hosts and kinds: each pair is its own ticket.
const a = { kind: 'attachment', id: 7 };
eq(F.ticketKey('http://h:8765/', a, 't'), F.ticketKey('http://h:8765', a, 't'), 'a trailing slash is the same host');
eq(F.ticketKey('http://h:8765', a, 't') === F.ticketKey('http://k:8765', a, 't'), false, 'another host, another ticket');
eq(F.ticketKey('http://h', a, 't') === F.ticketKey('http://h', { kind: 'project', id: 7 }, 't'), false, 'another kind, another ticket');
eq(F.ticketKey('http://h', a, 't') === F.ticketKey('http://h', a, 'u'), false, 'another sign-in, another ticket');

// The host's reply becomes an absolute URL with an end on this clock.
const t = F.holdTicket('http://h:8765/', { url: '/files/7?ticket=ab', expiresIn: 600 }, 1_000);
eq(t, { url: 'http://h:8765/files/7?ticket=ab', expiresAt: 601_000 }, 'held ticket');
eq(F.playerUrl(t, false), 'http://h:8765/files/7?ticket=ab', 'a plain URL');
eq(F.playerUrl(t, true), 'http://h:8765/files/7?ticket=ab&inline=1', 'inline asks to show in place');

// Renewed two minutes before it ends.
eq(F.isFresh(t, 1_000), true, 'fresh when new');
eq(F.isFresh(t, 601_000 - F.RENEW_MARGIN_MS - 1), true, 'fresh just outside the margin');
eq(F.isFresh(t, 601_000 - F.RENEW_MARGIN_MS), false, 'renewed inside the margin');
eq(F.isFresh(undefined, 0), false, 'no ticket yet');
eq(F.renewIn(t, 1_000), 600_000 - F.RENEW_MARGIN_MS, 'renew timer');
eq(F.renewIn(t, 700_000), 0, 'an overdue renewal runs now');
eq(F.holdTicket('http://h', { url: '/x', expiresIn: -5 }, 10).expiresAt, 10, 'a nonsense life is already over');

// Caps: the caller's, never past the host's 5 MB.
eq(F.effectiveCap(undefined), F.TEXT_CAP_DEFAULT, 'the default cap');
eq(F.effectiveCap(100), 100, "the caller's cap");
eq(F.effectiveCap(50 * 1024 * 1024), F.TEXT_MAX_BYTES, "bounded by the host's");
eq(F.effectiveCap(-1), 0, 'never negative');
eq(F.knownOverCap({ ...a, size: 101 }, 100), true, 'a known size over the cap is refused without asking');
eq(F.knownOverCap({ ...a, size: 100 }, 100), false, 'at the cap is fine');
eq(F.knownOverCap(a, 100), false, 'an unknown size asks the host');
eq(F.byteLength('é'), 2, 'the cap counts UTF-8 bytes');

// This machine (reached directly) or another host (its media through the desktop's relay).
for (const u of ['http://127.0.0.1:8765/files/1', 'http://localhost:8765/x', 'http://[::1]:8765/x', 'http://127.1:8765/x', 'http://2130706433/x', 'http://app.localhost/x'])
  eq(F.isThisMachineUrl(u), true, `this machine: ${u}`);
for (const u of ['http://192.168.1.20:8765/files/1', 'http://studio.lan:8765/x', 'https://team.example.com/x', 'http://localhost.evil.com/x', 'not a url'])
  eq(F.isThisMachineUrl(u), false, `another host: ${u}`);

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
