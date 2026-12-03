#!/usr/bin/env node
// Unit test for the file viewer's pure rules (src/lib/fileView.pure.ts): which renderer a file
// gets, the text cap, and the sealed frame an HTML page runs in.
// Transpiles the real source with esbuild and asserts against it.  node scripts/test-file-view.mjs
import { execSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(mkdtempSync(join(tmpdir(), 'file-view-')), 'fileView.mjs');
execSync(`npx esbuild src/lib/fileView.pure.ts --format=esm --outfile=${out} --log-level=error`, { cwd: root, stdio: 'inherit' });
const V = await import(out);

let pass = 0, fail = 0;
const eq = (got, want, m) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else (fail++, console.log(`FAIL: ${m}\n  got  ${g}\n  want ${w}`));
};

// The kind of a file: [name, stored type, kind].
const KINDS = [
  ['notes.md', 'text/markdown', 'markdown'],
  ['README.MD', null, 'markdown'],
  ['notes.md', 'text/plain', 'markdown'],
  ['page.html', null, 'html'],
  ['page.HTM', 'application/octet-stream', 'html'],
  ['report.pdf', null, 'pdf'],
  ['scan', 'application/pdf', 'pdf'],
  ['photo.JPG', null, 'image'],
  ['drawing.svg', 'image/svg+xml', 'image'],
  ['clip.mov', 'video/quicktime', 'video'],
  ['clip.mp4', null, 'video'],
  ['song.m4a', 'audio/x-m4a', 'audio'],
  ['song.mp3', null, 'audio'],
  ['beep.wav', null, 'audio'],
  ['voice.ogg', null, 'audio'],
  ['list.txt', null, 'text'],
  ['data.csv', null, 'text'],
  ['main.rs', null, 'code'],
  ['config.yaml', null, 'code'],
  ['Makefile', null, 'code'],
  ['LICENSE', null, 'other'],
  ['LICENSE', 'text/plain', 'text'],
  ['no-extension', 'text/markdown; charset=utf-8', 'markdown'],
  ['blob', 'video/webm', 'video'],
  ['archive.zip', 'application/zip', 'other'],
  ['deck.pptx', null, 'other'],
  ['.env', null, 'other'],
  ['weird.', null, 'other'],
  ['data.json', null, 'code'],
  ['x', 'application/json', 'code'],
  ['x', 'text/x-python', 'code'],
];
for (const [name, type, kind] of KINDS) eq(V.viewKindOf(name, type), kind, `kind of ${name} (${type})`);

eq(V.extOf('A.Tar.GZ'), 'gz', 'the last extension, lowercased');
eq(V.extOf('.bashrc'), '', 'a leading dot is no extension');

// Edit and text.
eq(['markdown', 'text', 'code', 'html', 'pdf'].map(V.isEditableKind), [true, true, false, false, false], 'only Markdown and plain text edit');
eq(['markdown', 'text', 'code', 'html', 'image'].map(V.isTextKind), [true, true, true, true, false], 'the kinds read as text');
eq(V.TEXT_CAP, 2 * 1024 * 1024, 'the text cap is 2 MB');
eq([V.overTextCap(V.TEXT_CAP), V.overTextCap(V.TEXT_CAP + 1), V.overTextCap(null), V.overTextCap(undefined)], [false, true, false, false], 'over the cap only past it; unknown size reads (the read refuses past the cap)');

// The sealed frame.
for (const scripts of [false, true]) {
  const sb = V.frameSandbox(scripts);
  eq(/allow-same-origin/.test(sb), false, `scripts ${scripts}: never allow-same-origin`);
  eq(/allow-(top-navigation|popups|forms|modals|downloads)/.test(sb), false, `scripts ${scripts}: no navigation, popups, forms, modals or downloads`);
  const csp = V.frameCsp(scripts);
  eq(csp.startsWith("default-src 'none'"), true, `scripts ${scripts}: everything off by default`);
  eq(/https?:|\*|'self'/.test(csp), false, `scripts ${scripts}: nothing from the network or Ganban's origin`);
  eq(csp.includes("connect-src 'none'"), true, `scripts ${scripts}: no fetch or XHR`);
}
eq(V.frameSandbox(false), '', 'scripts off: the empty sandbox (everything off)');
eq(V.frameSandbox(true), 'allow-scripts', 'scripts on: scripts alone');
eq(V.frameCsp(false).includes("script-src 'none'"), true, 'scripts off: the policy refuses scripts too');
eq(V.frameCsp(true).includes("script-src 'unsafe-inline'"), true, 'scripts on: the page\'s own scripts run');

const doc = V.frameDoc('<!DOCTYPE html><html><head><title>x</title></head><body><script>document.title="ran"</script></body></html>', false);
eq(doc.startsWith('<!DOCTYPE html><meta http-equiv="Content-Security-Policy"'), true, 'the policy follows the doctype');
eq(doc.indexOf('Content-Security-Policy') < doc.indexOf('<script>'), true, 'the policy comes before the page\'s scripts');
eq(V.frameDoc('<p>hi</p>', true).startsWith('<meta http-equiv="Content-Security-Policy"'), true, 'no doctype: the policy goes first');
eq(/content="[^"]*"/.exec(V.frameDoc('', false))[0].includes('<'), false, 'the policy attribute is escaped');
for (const r of ['<meta http-equiv="refresh" content="0;url=https://x.test/?leak">', "<META HTTP-EQUIV='Refresh' CONTENT='1; URL=https://x.test'>", '<meta content="0;url=https://x.test" http-equiv=refresh>']) {
  eq(/x\.test/.test(V.frameDoc(`<head>${r}</head><p>hi</p>`, false)), false, `a refresh to another address is taken out: ${r}`);
}
eq(V.frameDoc('<p>refresh me</p>', false).includes('<p>refresh me</p>'), true, 'the word alone stays');

// Where a web page's scripts may run: a browser always; the app only on macOS.
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';
const LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
eq([MAC, WIN, LINUX, ANDROID, ''].map((ua) => V.frameScriptsAllowed(false, ua)), [true, true, true, true, true], 'a browser: always');
eq(V.frameScriptsAllowed(true, MAC), true, 'the macOS app');
eq(V.frameScriptsAllowed(true, WIN), false, 'the Windows app: WebView2 gives every frame the IPC script');
eq(V.frameScriptsAllowed(true, LINUX), false, 'the Linux app: the IPC names the window, not the frame');
eq(V.frameScriptsAllowed(true, ANDROID), false, 'the phone app');
eq(V.frameScriptsAllowed(true, ''), false, 'unknown: no scripts');
eq(V.frameSandbox(false), '', 'scripts off: an empty sandbox, so no script at all');

console.log(`file-view: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
