#!/usr/bin/env node
// Unit test for the file viewer's zoom (src/lib/viewerZoom.pure.ts): the steps and their
// bounds, the wheel and pinch, the keys, and what a kind remembers.
// Transpiles the real source with esbuild and asserts against it.  node scripts/test-viewer-zoom.mjs
import { execSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(mkdtempSync(join(tmpdir(), 'viewer-zoom-')), 'viewerZoom.mjs');
execSync(`npx esbuild src/lib/viewerZoom.pure.ts --format=esm --outfile=${out} --log-level=error`, { cwd: root, stdio: 'inherit' });
const Z = await import(out);

let pass = 0, fail = 0;
const eq = (got, want, m) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else (fail++, console.log(`FAIL: ${m}\n  got  ${g}\n  want ${w}`));
};

// Steps: up and down from a stop, from between stops, at the bounds.
eq(Z.stepZoom(1, 1, 'markdown'), 1.1, '+ from 100 %');
eq(Z.stepZoom(1, -1, 'markdown'), 0.9, '− from 100 %');
eq(Z.stepZoom(1.05, 1, 'markdown'), 1.1, '+ from between stops: the next one up');
eq(Z.stepZoom(1.05, -1, 'markdown'), 1, '− from between stops: the next one down');
eq(Z.stepZoom(5, 1, 'markdown'), 5, 'text stops at 500 %');
eq(Z.stepZoom(0.25, -1, 'html'), 0.25, 'a page stops at 25 %');
eq(Z.stepZoom(3, 1, 'pdf'), 3, 'a PDF stops at 300 %');
eq(Z.stepZoom(0.5, -1, 'pdf'), 0.5, 'a PDF stops at 50 %');
eq(Z.stepZoom(2.9, 1, 'pdf'), 3, 'a PDF steps onto its bound');
eq(Z.stepZoom(5, 1, 'image'), 8, 'an image goes past the last stop to its bound');
eq(Z.stepZoom(0.25, -1, 'image'), 0.1, 'and down to its own');
eq(Z.stepZoom(0.1, -1, 'image'), 0.1, 'and no further');
// Every kind walks the same stops.
const walk = (kind) => {
  const seen = [];
  let z = 1;
  for (let i = 0; i < 30; i++) seen.push((z = Z.stepZoom(z, 1, kind)));
  return seen;
};
eq(walk('markdown').slice(0, 5), [1.1, 1.25, 1.5, 1.75, 2], 'Markdown walks the stops');
eq(walk('pdf').slice(0, 5), [1.1, 1.25, 1.5, 1.75, 2], 'a PDF walks the same');
eq(walk('image').slice(0, 5), [1.1, 1.25, 1.5, 1.75, 2], 'an image walks the same');

// Clamping.
eq(Z.clampZoom(9, 'text'), 5, 'clamped to the top');
eq(Z.clampZoom(0.01, 'code'), 0.25, 'clamped to the bottom');
eq(Z.clampZoom(NaN, 'html'), 1, 'not a number: 100 %');
eq(Z.clampZoom(-2, 'html'), 1, 'negative: 100 %');
eq(Z.clampZoom(0.3, 'pdf'), 0.5, 'a PDF\'s own floor');

// The wheel: a mouse's notch is a stop, a pinch is smooth and settles on 100 %.
eq(Z.wheelZoom(1, { deltaY: -100, deltaMode: 0 }, 'markdown'), 1.1, 'a notch up: one stop');
eq(Z.wheelZoom(1, { deltaY: 100, deltaMode: 0 }, 'markdown'), 0.9, 'a notch down: one stop');
eq(Z.wheelZoom(1, { deltaY: 3, deltaMode: 1 }, 'markdown'), 0.9, 'lines: one stop');
const pinch = Z.wheelZoom(1, { deltaY: -10, deltaMode: 0 }, 'markdown');
eq(pinch > 1.1 && pinch < 1.12, true, 'a pinch out zooms a little');
eq(Z.wheelZoom(0.99, { deltaY: -1, deltaMode: 0 }, 'markdown'), 1, 'near 100 % settles on 100 %');
eq(Z.wheelZoom(5, { deltaY: -10, deltaMode: 0 }, 'markdown'), 5, 'a pinch stops at the bound');
eq(Z.wheelZoom(1.3, { deltaY: 0, deltaMode: 0 }, 'markdown'), 1.3, 'no movement, no change');

// Keys: Cmd or Ctrl with + = − 0; nothing else.
const key = (key, mods = {}) => Z.zoomKey({ key, metaKey: false, ctrlKey: false, altKey: false, ...mods });
eq(key('=', { metaKey: true }), 'in', '⌘=');
eq(key('+', { ctrlKey: true }), 'in', 'Ctrl++');
eq(key('-', { metaKey: true }), 'out', '⌘−');
eq(key('0', { ctrlKey: true }), 'reset', 'Ctrl+0');
eq(key('+'), null, 'a plain + is typing');
eq(key('0', { metaKey: true, altKey: true }), null, 'with Alt: not ours');
eq(key('k', { metaKey: true }), null, 'another key');
eq(Z.isZoomWheel({ metaKey: false, ctrlKey: true }), true, 'a pinch (Ctrl and the wheel) zooms');
eq(Z.isZoomWheel({ metaKey: false, ctrlKey: false }), false, 'a plain wheel scrolls');

// Labels.
eq(Z.zoomLabel(1), '100 %', '100 %');
eq(Z.zoomLabel(0.667), '67 %', 'rounded');
eq(Z.zoomLabel('fit'), 'Fit', 'an image fitting the pane');

// What a kind remembers.
eq(Z.zoomFor('markdown', null), 1, 'nothing stored: 100 %');
eq(Z.zoomFor('image', null), 'fit', 'nothing stored, an image: fit');
eq(Z.zoomFor('html', '{"html":1.5}'), 1.5, 'stored');
eq(Z.zoomFor('html', 'not json'), 1, 'broken storage: the default');
eq(Z.zoomFor('pdf', '{"pdf":7}'), 3, 'out of bounds: brought in');
eq(Z.zoomFor('text', '{"text":"fit"}'), 1, 'only an image fits');
eq(Z.zoomFor('code', '[1,2]'), 1, 'not an object: the default');
eq(Z.readZooms('{"video":2,"markdown":1.25}'), { markdown: 1.25 }, 'unknown kinds dropped');
const raw = Z.writeZoom('{"markdown":1.25}', 'html', 2);
eq(JSON.parse(raw), { markdown: 1.25, html: 2 }, 'a kind written beside the others');
eq(Z.zoomFor('markdown', Z.writeZoom(raw, 'markdown', 1.0999999)), 1.1, 'written rounded');
eq(Z.zoomFor('image', Z.writeZoom(raw, 'image', 'fit')), 'fit', 'an image remembers fit');
eq(Z.isZoomKind('video'), false, 'video has no zoom');
eq(Z.isZoomKind('pdf'), true, 'a PDF has');

console.log(`viewer-zoom: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
