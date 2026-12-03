#!/usr/bin/env node
// Unit test for src/lib/scrollView.pure.ts: which scroll offset shows a line (vim's cursor, a row)
// in a scrolling area, and how Ctrl+d shares a scroll among nested areas. Transpiles the real
// source with esbuild.
//   node scripts/test-scrollview.mjs
import { execSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(mkdtempSync(join(tmpdir(), 'scrollview-')), 'scrollview.mjs');
execSync(`npx esbuild src/lib/scrollView.pure.ts --bundle --format=esm --outfile=${out} --log-level=error`, { cwd: root, stdio: 'inherit' });
const S = await import(out);

let pass = 0, fail = 0;
const eq = (got, want, m) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else (fail++, console.log(`FAIL: ${m}\n  got  ${g}\n  want ${w}`));
};

// A view 400 high over 2000 of content (max offset 1600), lines 20 high, a margin of two lines (40).
// [what, offset, top, bottom, margin, want]
const reveal = [
  ['in view: nothing moves', 0, 100, 120, 40, 0],
  ['in view, scrolled: nothing moves', 500, 700, 720, 40, 500],
  ['at the very top of the view, with a margin: two lines down', 500, 500, 520, 40, 460],
  ['in the bottom margin: just enough for the margin', 0, 370, 390, 40, 30],
  ['gg from the end: the first line, at the top', 1600, 0, 20, 40, 0],
  ['G from the top: the last line and the end', 0, 1980, 2000, 40, 1600],
  ['40j from the top: line 41 with two lines under it', 0, 800, 820, 40, 460],
  ['a jump far up: two lines above it', 1200, 300, 320, 40, 260],
  ['a jump far down: two lines below it', 0, 1500, 1520, 40, 1160],
  ['no margin: just in', 0, 400, 420, 0, 20],
  ['no margin, above: its top', 300, 200, 220, 0, 200],
  ['the margin shrinks to fit a small view', 0, 1000, 1020, 1000, 810],
  ['never past the end', 0, 1990, 2010, 40, 1600],
  ['never above the start', 100, -10, 10, 40, 0],
  ['taller than the view, filling it: nothing moves', 500, 400, 1000, 40, 500],
  ['taller than the view, below: its top', 0, 600, 1200, 40, 600],
  ['taller than the view, above: its bottom', 1200, 100, 700, 40, 300],
  ['partly shown at the bottom: in, with the margin', 0, 390, 410, 40, 50],
  ['half pixels round', 0, 400.4, 420.4, 0, 20],
];
for (const [what, offset, top, bottom, margin, want] of reveal) eq(S.revealOffset(offset, 400, 1600, top, bottom, margin), want, what);
eq(S.revealOffset(0, 0, 100, 50, 60, 10), 0, 'a view with no height: nothing moves');
eq(S.revealOffset(0, 200, 0, 300, 320, 20), 0, 'nothing to scroll: stays at 0');

eq(S.clipSpan({ top: 0, bottom: 100 }, { top: 50, bottom: 200 }), { top: 50, bottom: 100 }, 'clip: the overlap');
eq(S.clipSpan({ top: 0, bottom: 40 }, { top: 50, bottom: 200 }), null, 'clip: apart');
eq(S.clipSpan({ top: 60, bottom: 70 }, { top: 50, bottom: 200 }), { top: 60, bottom: 70 }, 'clip: inside');

// Ctrl+d: the field takes what it can, the pane the rest.
eq(S.shareScroll([{ offset: 0, max: 100 }, { offset: 0, max: 1000 }], 300), [100, 200], 'Ctrl+d: the field, then the pane');
eq(S.shareScroll([{ offset: 900, max: 1000 }, { offset: 50, max: 60 }], 300), [1000, 60], 'Ctrl+d at the end: as far as each goes');
eq(S.shareScroll([{ offset: 30, max: 100 }, { offset: 500, max: 1000 }], -200), [0, 330], 'Ctrl+u: the field to its top, the pane the rest');
eq(S.shareScroll([], 100), [], 'no areas');

console.log(`${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
