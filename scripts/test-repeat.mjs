#!/usr/bin/env node
// Unit test for repeating tasks as the screens show them (src/lib/repeat.pure.ts): the
// default next day (month ends, leap years, as the host counts), the labels on rows and
// cards, the editor's sentence and the rule as one form value.
//   node scripts/test-repeat.mjs
import { execSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(mkdtempSync(join(tmpdir(), 'repeat-')), 'r.mjs');
execSync(`npx esbuild src/lib/repeat.pure.ts --bundle --format=esm --outfile=${out} --log-level=error`, { cwd: root, stdio: 'inherit' });

const R = await import(out);
let pass = 0, fail = 0;
const eq = (got, want, m) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else (fail++, console.log(`FAIL: ${m}\n  got  ${g}\n  want ${w}`));
};

const today = '2026-11-25'; // a Wednesday

// ----- the default next day: today plus the interval, as the host counts
eq(R.defaultNext(1, 'days', today), '2026-11-26', 'tomorrow');
eq(R.defaultNext(2, 'weeks', today), '2026-12-09', 'two weeks');
eq(R.defaultNext(1, 'months', today), '2026-12-25', 'a month');
eq(R.defaultNext(3, 'months', today), '2027-02-25', 'across the year end');
eq(R.defaultNext(1, 'years', today), '2027-11-25', 'a year');
eq(R.addInterval('2026-01-31', 1, 'months'), '2026-02-28', 'the 31st in February: its last day');
eq(R.addInterval('2028-01-31', 1, 'months'), '2028-02-29', 'and in a leap year');
eq(R.addInterval('2024-02-29', 1, 'years'), '2025-02-28', 'a leap day plus a year');
eq(R.addInterval('2024-02-29', 4, 'years'), '2028-02-29', 'plus four');
eq(R.addInterval('2026-12-31', 1, 'days'), '2027-01-01', 'over new year');
eq(R.addInterval('2026-02-30', 1, 'days'), null, 'not a day');
eq(R.isoDay(new Date(2026, 0, 5)), '2026-01-05', 'a local date as a day');

// ----- labels
eq(R.everyLabel(1, 'weeks'), 'every week', 'one');
eq(R.everyLabel(2, 'weeks'), 'every 2 weeks', 'more');
eq(R.shortDay('2026-12-05', today), '5 Dec', 'short day');
eq(R.shortDay('2026-11-25', today), 'today', 'today');
eq(R.shortDay('2026-11-26', today), 'tomorrow', 'tomorrow');
eq(R.shortDay('2027-01-02', today), '2 Jan 2027', 'another year shows it');
eq(R.longDay('2026-12-05', today), 'Sat 5 Dec', 'with its weekday');

// ----- the mark on rows and cards
const t = (over = {}) => ({ title: 'Shopping list', status: 'To Do', repeat_every: 2, repeat_unit: 'weeks', repeat_next: '2026-12-05', ...over });
eq(R.repeatMark(t(), today), { label: '↻ every 2 weeks', title: 'Repeats every 2 weeks, next Sat 5 Dec', waiting: false }, 'a repeating task');
eq(R.repeatMark(t({ status: 'Done' }), today),
  { label: '↻ back 5 Dec', title: 'Repeats every 2 weeks: comes back as To Do on Sat 5 Dec', waiting: true }, 'Done reads as waiting');
eq(R.repeatMark(t({ repeat_every: null, repeat_unit: null, repeat_next: null }), today), null, 'no rule: no mark');
eq(R.repeatMark({ status: 'Done' }, today), null, 'an older host: no mark');
eq(R.repeatMark(t({ repeat_unit: 'hours' }), today), null, 'an unknown unit: no mark');
eq(R.doneNotice(t({ status: 'Done' }), today), 'Shopping list comes back as To Do on Sat 5 Dec.', 'said on Done');
eq(R.doneNotice(t({ repeat_every: null }), today), null, 'nothing to say');

// ----- the editor's sentence
const rule = { every: 2, unit: 'weeks', next: '2026-12-05' };
eq(R.ruleSentence(rule, 'To Do', today), "It comes back as To Do on Sat 5 Dec if it's done by then, then every 2 weeks after that.", 'before');
eq(R.ruleSentence(rule, 'Done', today), 'Done for now: it comes back as To Do on Sat 5 Dec, then every 2 weeks after that.', 'once done');
eq(R.ruleSentence(null, 'Done', today), '', 'no rule');

// ----- the rule as one form value
eq(R.encodeRule(rule), '2|weeks|2026-12-05', 'encoded');
eq(R.encodeRule(null), '', 'none');
eq(R.decodeRule('2|weeks|2026-12-05'), rule, 'decoded');
for (const bad of ['', '0|weeks|2026-12-05', '1000|days|2026-12-05', '1.5|days|2026-12-05', '1|hours|2026-12-05', '1|days|2026-02-30', '1|days|', undefined]) {
  eq(R.decodeRule(bad), null, `not a rule: ${bad}`);
}
eq(R.ruleOf(t()), rule, 'a task\'s rule');

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
