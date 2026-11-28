#!/usr/bin/env node
// Unit test for PDF Studio's pure modules: section kinds and numbering
// (src/tabs/pdf/sectionKinds.ts), page ranges, the section a page belongs to,
// saved structure info and file names (src/tabs/pdf/structure.ts), and the
// file-list search (src/tabs/pdf/fileSearch.ts).  node scripts/test-pdf-sections.mjs
import { execSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outdir = mkdtempSync(join(tmpdir(), 'pdfsec-'));
execSync(
  `npx esbuild src/tabs/pdf/structure.ts src/tabs/pdf/fileSearch.ts --bundle --format=esm --outdir=${outdir} --log-level=warning`,
  { cwd: root, stdio: 'inherit' },
);
const S = await import(join(outdir, 'structure.js'));
const F = await import(join(outdir, 'fileSearch.js'));
// structure.ts bundles sectionKinds.ts; reach it through a tiny re-export.
const { numberSections, guessSectionKind, annexMarkOf } = await (async () => {
  execSync(`npx esbuild src/tabs/pdf/sectionKinds.ts --format=esm --outfile=${join(outdir, 'kinds.mjs')} --log-level=warning`, {
    cwd: root,
    stdio: 'inherit',
  });
  return import(join(outdir, 'kinds.mjs'));
})();

let pass = 0, fail = 0;
const ok = (c, m) => (c ? pass++ : (fail++, console.log('FAIL:', m)));
const eq = (got, want, m) => ok(JSON.stringify(got) === JSON.stringify(want), `${m}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
const row = (title, level = 0, kind) => ({ title, level, kind });
const nums = (rows) => numberSections(rows).map((n) => `${n.kind[0]}${n.chapterNum}`).join(' ');
const marks = (rows) => numberSections(rows).map((n) => n.mark).join(' ');
const labels = (rows) => numberSections(rows).map((n) => n.label).join(' | ');

// ---- Kinds and chapter numbers (as before tonight) ----

// The reported bug: a cover and an index before chapter 1.
eq(nums([row('Cover'), row('Index'), row('Introduction'), row('The second one')]), 'f0 f0 c1 c2', 'cover + index → chapter 1');

// Front matter of every common sort, then back matter (an appendix is now an annex).
const book = [row('Title page'), row('Table of Contents'), row('Preface to the Third Edition'), row('Acknowledgements'),
  row('Chapter 1 Sea Transport'), row('Chapter 2 Ships'), row('Appendix A'), row('Bibliography'), row('Index')];
eq(nums(book), 'f0 f0 f0 f0 c1 c2 a0 b0 b0', 'full book');

// Nested rows with no kind of their own are part of their parent.
const nested = [row('Contents'), row('1 Getting started'), row('1.1 Install', 1), row('1.2 Run', 1),
  row('2 Advanced'), row('2.1 Tuning', 1)];
eq(nums(nested), 'f0 c1 c1 c1 c2 c2', 'nested');
eq(marks(nested), '00 01 01 01 02 02', 'nested marks');

// The user's choice wins over the guess, both ways.
eq(nums([row('Cover', 0, 'chapter'), row('Intro', 0, 'front'), row('Body')]), 'c1 f0 c2', 'overrides');

// "Index" depends on position; numbered prefixes don't hide a preface.
ok(guessSectionKind('Index', false) === 'front', 'index before chapters is front');
ok(guessSectionKind('Index', true) === 'back', 'index after chapters is back');
ok(guessSectionKind('Indice', false) === 'front', 'Italian indice is front');
ok(guessSectionKind('i. Preface', false) === 'front', 'roman-numbered preface is front');
ok(guessSectionKind('Indexing strategies', false) === 'chapter', 'a title that starts with "Index" as a word is a chapter');
ok(guessSectionKind('Covering the basics', false) === 'chapter', '"Covering" is not a cover');

// Words that are a section only as the whole title, and leading numbers.
ok(guessSectionKind('Abstract Algebra', false) === 'chapter', '"Abstract Algebra" is a chapter');
ok(guessSectionKind('Notes on Method', true) === 'chapter', '"Notes on Method" is a chapter');
ok(guessSectionKind('Notes', true) === 'back', '"Notes" alone is back matter');
ok(guessSectionKind('References.', true) === 'back', 'trailing punctuation is ignored');
ok(guessSectionKind('Civil Notes', true) === 'chapter', '"Civil" is not a roman numeral');
ok(guessSectionKind('1.2 Preface', false) === 'front', 'a dotted number is stripped');
ok(guessSectionKind('Index of Names', true) === 'back', '"Index of Names" after chapters is back matter');

// Empty list, and a first row that is nested (the editor clamps it to level 0).
ok(numberSections([]).length === 0, 'empty');
eq(nums([row('Body', 1)]), 'c1', 'first nested row still starts a section');

// ---- Annexes ----
ok(guessSectionKind('Appendix A', true) === 'annex', 'Appendix is an annex');
ok(guessSectionKind('IV. Appendix', true) === 'annex', 'a roman-numbered appendix is an annex');
ok(guessSectionKind('Annexes', true) === 'annex', 'Annexes is an annex');
ok(guessSectionKind('Annexation of Crimea', false) === 'chapter', '"Annexation" is not an annex');
eq(annexMarkOf('Annex B: Forms'), 'B', 'annex letter kept');
eq(annexMarkOf('Appendix 3'), '3', 'annex number kept');
eq(annexMarkOf('appendix iv'), 'IV', 'annex roman kept');
eq(annexMarkOf('Annex to the report'), null, 'no mark in "Annex to the report"');
const annexBook = [row('1 One'), row('Annex'), row('Annex'), row('Appendix C — Tables'), row('Annex 7')];
eq(labels(annexBook), 'Ch. 1 | Annex 1 | Annex 2 | Annex C | Annex 7', 'annex labels');
eq(marks(annexBook), '01 Annex-01 Annex-02 Annex-C Annex-07', 'annex marks');
// A counted annex after a numbered one goes on from it.
eq(labels([row('Annex 2'), row('Annex')]), 'Annex 2 | Annex 3', 'annex count goes on from a numbered one');

// ---- Sections ----
const secs = [row('Preface'), row('Why', 1, 'section'), row('1 One'), row('Install', 1, 'section'),
  row('Run', 1, 'section'), row('Flags', 2, 'section'), row('Part of Run', 2), row('2 Two'), row('Tuning', 1, 'section'),
  row('Annex B'), row('B tables', 1, 'section')];
eq(labels(secs), 'Front | Section | Ch. 1 | 1.1 | 1.2 | 1.2.1 | 1.2 | Ch. 2 | 2.1 | Annex B | B.1', 'section labels');
eq(marks(secs), '00 00 01 01.1 01.2 01.2.1 01.2 02 02.1 Annex-B Annex-B.1', 'section marks');
eq(nums(secs), 'f0 s0 c1 s1 s1 s1 s1 c2 s2 a0 s0', 'sections keep their chapter');
// A top-level section belongs to the last chapter.
eq(labels([row('1 One'), row('Loose', 0, 'section')]), 'Ch. 1 | 1.1', 'top-level section');

// ---- Excerpts ----
const ex = [row('Cover'), row('Form 0', 0, 'excerpt'), row('1 One'), row('Form A', 1, 'excerpt'), row('1.1 Part', 1, 'section'),
  row('Form B', 2, 'excerpt'), row('Form C', 0, 'excerpt'), row('2 Two')];
eq(marks(ex), '00 00x1 01 01x1 01.1 01.1x1 01x2 02', 'excerpt marks sort beside their chapter');
eq(nums(ex), 'f0 e0 c1 e1 s1 e1 e1 c2', 'excerpts keep the chapter around them');
eq(labels([row('1 One'), row('2 Two')]), 'Ch. 1 | Ch. 2', 'an excerpt does not count as a chapter');

// ---- Page ranges: excerpts and shared pages ----
let id = 0;
const flat = (title, startPage, level = 0, extra = {}) => ({ id: `r${id++}`, title, startPage, level, ...extra });
const ranges = (toc) => S.rangedRows(toc).map((r) => `${r.startPage}-${r.endPage}`).join(' ');

// An excerpt doesn't end the section around it, and has its own last page.
const exFlat = [flat('1 One', 5), flat('1.1 A', 5, 1), flat('Template', 7, 1, { kind: 'excerpt' }), flat('1.2 B', 9, 1),
  flat('Form', 10, 1, { kind: 'excerpt', endPage: 11 }), flat('2 Two', 15), flat('Loose form', 16, 0, { kind: 'excerpt' }), flat('3 Three', 20)];
eq(ranges(S.buildStructure(exFlat, 30)), '5-14 5-8 7-7 9-14 10-11 15-19 16-16 20-30', 'excerpt ranges');
// An excerpt's end never runs past its container or before its start.
eq(ranges(S.buildStructure([flat('1 One', 5), flat('F', 7, 1, { kind: 'excerpt', endPage: 99 }), flat('2', 9)], 20)), '5-8 7-8 9-20', 'excerpt end clamped to its chapter');
eq(ranges(S.buildStructure([flat('F', 7, 0, { kind: 'excerpt', endPage: 3 })], 20)), '7-7', 'excerpt end not before its start');

// A row that starts mid-page: the one before ends on that page too, nested rows with it.
const mid = [flat('1 One', 1), flat('1.1', 1, 1), flat('1.2', 3, 1), flat('2 Two', 6, 0, { startsMidPage: true }), flat('3 Three', 9)];
eq(ranges(S.buildStructure(mid, 12)), '1-6 1-2 3-6 6-8 9-12', 'mid-page start shares the page');
// Two rows starting on one page: with the mark, and without it (no backwards range).
eq(ranges(S.buildStructure([flat('A', 4), flat('B', 4, 0, { startsMidPage: true }), flat('C', 8)], 10)), '4-4 4-7 8-10', 'same page, marked');
eq(ranges(S.buildStructure([flat('A', 4), flat('B', 4), flat('C', 8)], 10)), '4-4 4-7 8-10', 'same page, unmarked');
// A first row (top or inside a section) has no row before it: the mark is dropped.
eq(S.flattenToc(S.buildStructure([flat('A', 1, 0, { startsMidPage: true }), flat('A.1', 1, 1, { startsMidPage: true }), flat('A.2', 2, 1, { startsMidPage: true })], 5)).map((r) => !!r.startsMidPage),
  [false, false, true], 'mid-page mark only where a row before shares the page');
// An excerpt in between doesn't break the mid-page mark either.
eq(ranges(S.buildStructure([flat('A', 1), flat('F', 3, 0, { kind: 'excerpt' }), flat('B', 4, 0, { startsMidPage: true })], 6)), '1-4 3-3 4-6', 'mid-page past an excerpt');

// ---- The section a page belongs to ----
const at = (toc, page) => {
  const rows = S.rangedRows(toc);
  const i = S.sectionAtPage(rows, page);
  return i < 0 ? null : S.flattenToc(toc)[i].title;
};
const tocEx = S.buildStructure(exFlat, 30);
eq([5, 6, 7, 8, 9, 10, 12, 15, 16, 17, 20, 30].map((p) => at(tocEx, p)),
  ['1.1 A', '1.1 A', 'Template', '1.1 A', '1.2 B', 'Form', '1.2 B', '2 Two', 'Loose form', '2 Two', '3 Three', '3 Three'],
  'deepest row, excerpts win');
const tocMid = S.buildStructure(mid, 12);
eq([2, 5, 6, 7].map((p) => at(tocMid, p)), ['1.1', '1.2', '2 Two', '2 Two'], 'a shared page belongs to the section that starts on it');
eq(at(S.buildStructure([flat('A', 3)], 9), 1), null, 'no section before the first row');
eq(at(S.buildStructure([flat('A', 4), flat('B', 4, 0, { startsMidPage: true })], 9), 4), 'B', 'two rows on one page: the later');
eq(S.sectionAtPage([], 3), -1, 'empty structure');

// ---- A structure saved before tonight loads, numbers and names its files as it did ----
// The rows of a book split by the old PDF Studio (no kinds saved, nested rows,
// front and back matter) and the names it gave them.
const legacyRows = [['Cover', 1, 0], ['Contents', 2, 0], ['Preface', 3, 0], ['1 Getting started', 5, 0], ['1.1 Install', 5, 1],
  ['1.2 Run', 8, 1], ['1.2.1 Flags', 9, 2], ['2 Advanced', 12, 0], ['2.1 Tuning', 12, 1], ['3 Ships', 20, 0],
  ['Bibliography', 30, 0], ['Index', 33, 0]];
const legacyNames = [
  '00_Book_Cover_1_1.pdf', '00_Book_Contents_2_2.pdf', '00_Book_Preface_3_4.pdf', '01_Book_1 Getting started_5_11.pdf',
  '01_Book_1.1 Install_5_7.pdf', '01_Book_1.2 Run_8_11.pdf', '01_Book_1.2.1 Flags_9_11.pdf', '02_Book_2 Advanced_12_19.pdf',
  '02_Book_2.1 Tuning_12_19.pdf', '03_Book_3 Ships_20_29.pdf', '00_Book_Bibliography_30_32.pdf', '00_Book_Index_33_35.pdf',
];
// It loads the way PdfTab opens a book: outline → flatten → saved info (none) → nest → ranges.
const outlineTree = S.nestFlat(legacyRows.map(([t, p, l], i) => ({ id: `o${i}`, title: t, startPage: p, level: l })));
const loaded = S.buildStructure(S.applyStructureInfo(S.flattenToc(outlineTree), null), 35);
const names = [];
const walk = (es) => es.forEach((e) => { names.push(S.buildFilename('{chapter}_{book}_{chapter-name}_{start}_{end}', e.mark, 'Book', e.title, e.startPage, e.endPage)); walk(e.children); });
walk(loaded);
eq(names, legacyNames, 'legacy structure names its files as before');
// The chapter number still pads to two digits when passed as a number.
eq(S.buildFilename('{chapter}-{title}', 3, 'B', 'T', 1, 2), '03-T.pdf', 'numeric chapter pads');
eq(S.buildFilename('{chapter}', '01.2', 'B', 'T', 1, 2), '01.2.pdf', 'a mark goes in as is');

// ---- Saved info survives a round trip and ignores an outline edited elsewhere ----
const savedFlat = [flat('Cover', 1), flat('1 One', 2), flat('1.1', 2, 1, { kind: 'section' }), flat('Form', 3, 1, { kind: 'excerpt', endPage: 4 }),
  flat('2 Two', 6, 0, { startsMidPage: true }), flat('Appendix A', 9, 0, { kind: 'back' })];
const savedToc = S.buildStructure(savedFlat, 12);
const info = S.encodeStructureInfo(savedToc);
// Reopening: the outline gives titles, pages and levels only.
const reread = S.flattenToc(savedToc).map(({ id: i, title, startPage, level }) => ({ id: i, title, startPage, level }));
const reopened = S.buildStructure(S.applyStructureInfo(reread, info), 12);
eq(ranges(reopened), ranges(savedToc), 'ranges survive a reopen');
eq(S.flattenToc(reopened).map((r) => r.kind ?? '-').join(' '), 'front chapter section excerpt chapter back', 'kinds survive a reopen');
eq(S.rangedRows(reopened).map((r) => r.id).length, 6, 'all rows back');
eq(S.flattenToc(reopened)[4].startsMidPage, true, 'mid-page mark survives');
const edited = reread.map((r, i) => (i === 1 ? { ...r, title: 'Renamed' } : r));
const partly = S.applyStructureInfo(edited, info);
eq([partly[1].kind, partly[2].kind], [undefined, 'section'], 'a row edited elsewhere falls back to the guess');
eq(S.applyStructureInfo(reread, '{nonsense').length, 6, 'bad info is ignored');

// ---- Where "+ Add at p. N" puts its row ----
const list = [
  { startPage: 1, level: 0 },
  { startPage: 2, level: 0 },
  { startPage: 3, level: 1 },
  { startPage: 7, level: 0 },
  { startPage: 11, level: 0 },
];
eq(S.placeForPage(list, 5), { index: 3, level: 1 }, 'a page inside chapter 1 goes after its last row, at its level');
eq(S.placeForPage(list, 9), { index: 4, level: 0 }, 'a page inside chapter 2 goes before the appendix');
eq(S.placeForPage(list, 30), { index: 5, level: 0 }, 'a page after every row goes last');
eq(S.placeForPage(list, 7), { index: 4, level: 0 }, 'a page a row starts on goes after that row');
eq(S.placeForPage([{ startPage: 4, level: 0 }], 2), { index: 0, level: 0 }, 'a page before every row goes first');
eq(S.placeForPage([], 3), { index: 0, level: 0 }, 'an empty list takes it at the top level');

// ---- File search ----
const files = ['03_Book_3 Ships_20_29.pdf', 'Énergie solaire.pdf', 'Annex B forms.pdf', 'contract-2024.PDF'];
const find = (q) => F.filterByName(files, q, (f) => f).join(' | ');
eq(find(''), files.join(' | '), 'empty query keeps all');
eq(find('ships BOOK'), '03_Book_3 Ships_20_29.pdf', 'words in any order, any case');
eq(find('energie'), 'Énergie solaire.pdf', 'accents ignored');
eq(find('ÉNERG sol'), 'Énergie solaire.pdf', 'accents in the query ignored');
eq(find('forms annex'), 'Annex B forms.pdf', 'every word must match');
eq(find('forms nothing'), '', 'one missing word drops it');
eq(find('  pdf  '), files.join(' | '), 'extra spaces ignored');

console.log(`pdf sections: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
