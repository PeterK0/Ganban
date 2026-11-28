// Repeating tasks, as the screens show them (GLOSSARY: Repeating task). The host keeps the
// rule and brings a Done task back as To Do on its day (crates/core/src/repeat.rs); this
// works out what the editor and the rows say: the default next day, the labels, and the
// rule as one form value, so a rule changed in two places is one conflict.
import type { RepeatRule, RepeatUnit, Task } from '../types';

export const REPEAT_UNITS: RepeatUnit[] = ['days', 'weeks', 'months', 'years'];
export const MAX_EVERY = 999;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const pad = (n: number) => String(n).padStart(2, '0');

/** A calendar day as `YYYY-MM-DD`, from a local date. */
export function isoDay(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Today on this device's calendar. */
export const todayIso = (): string => isoDay(new Date());

/** `[y, m (1-12), d]` of a `YYYY-MM-DD` day, or null. */
function parts(iso: string): [number, number, number] | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const check = new Date(Date.UTC(y, mo - 1, d));
  return check.getUTCMonth() === mo - 1 && check.getUTCDate() === d ? [y, mo, d] : null;
}

/** True for a real `YYYY-MM-DD` day. */
export const isRealDay = (iso: string): boolean => parts(iso) !== null;

/** `iso` moved on by `every` `unit`s. A month without the day uses its last day (31 Jan
 * plus a month is 28 or 29 Feb), as the host counts. Null for a day that isn't one. */
export function addInterval(iso: string, every: number, unit: RepeatUnit): string | null {
  const p = parts(iso);
  if (!p) return null;
  const [y, m, d] = p;
  if (unit === 'days' || unit === 'weeks') {
    const t = new Date(Date.UTC(y, m - 1, d + every * (unit === 'weeks' ? 7 : 1)));
    return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
  }
  const months = (m - 1) + every * (unit === 'years' ? 12 : 1);
  const ty = y + Math.floor(months / 12);
  const tm = months % 12; // 0-based
  const last = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  return `${ty}-${pad(tm + 1)}-${pad(Math.min(d, last))}`;
}

/** The next day a new rule starts on: today plus the interval. */
export const defaultNext = (every: number, unit: RepeatUnit, today = todayIso()): string =>
  addInterval(today, every, unit) ?? today;

/** "every day", "every 2 weeks". */
export function everyLabel(every: number, unit: RepeatUnit | string): string {
  return every === 1 ? `every ${unit.replace(/s$/, '')}` : `every ${every} ${unit}`;
}

/** A day, short: "today", "tomorrow", "5 Dec", or "5 Dec 2027" outside this year. */
export function shortDay(iso: string, today = todayIso()): string {
  const p = parts(iso);
  if (!p) return iso;
  if (iso === today) return 'today';
  if (iso === addInterval(today, 1, 'days')) return 'tomorrow';
  const [y, m, d] = p;
  return `${d} ${MONTHS[m - 1]}${today.startsWith(`${y}-`) ? '' : ` ${y}`}`;
}

/** A day with its weekday: "Sat 5 Dec" (and the year outside this one). */
export function longDay(iso: string, today = todayIso()): string {
  const p = parts(iso);
  if (!p) return iso;
  const [y, m, d] = p;
  const wd = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${wd} ${d} ${MONTHS[m - 1]}${today.startsWith(`${y}-`) ? '' : ` ${y}`}`;
}

/** The task's rule, or null when it doesn't repeat. */
export function ruleOf(task: Pick<Task, 'repeat_every' | 'repeat_unit' | 'repeat_next'>): RepeatRule | null {
  const { repeat_every: every, repeat_unit: unit, repeat_next: next } = task;
  if (!every || !unit || !next || !REPEAT_UNITS.includes(unit as RepeatUnit)) return null;
  return { every, unit: unit as RepeatUnit, next };
}

// ----- The rule as one form value --------------------------------------------
// '' for none, else "every|unit|next": one string, so the editor's dirty check and the
// save check (lib/taskConflict.ts) treat the rule as one field.

export function encodeRule(rule: RepeatRule | null): string {
  return rule ? `${rule.every}|${rule.unit}|${rule.next}` : '';
}

/** The rule a form value holds, or null for none (or one that can't be saved). */
export function decodeRule(value: string | undefined): RepeatRule | null {
  const [every, unit, next] = (value ?? '').split('|');
  const n = Number(every);
  if (!Number.isInteger(n) || n < 1 || n > MAX_EVERY) return null;
  if (!REPEAT_UNITS.includes(unit as RepeatUnit) || !isRealDay(next ?? '')) return null;
  return { every: n, unit: unit as RepeatUnit, next };
}

/** What the line under the editor's Repeat control says. */
export function ruleSentence(rule: RepeatRule | null, status: string, today = todayIso()): string {
  if (!rule) return '';
  const day = longDay(rule.next, today);
  const then = `then ${everyLabel(rule.every, rule.unit)} after that`;
  return status === 'Done'
    ? `Done for now: it comes back as To Do on ${day}, ${then}.`
    : `It comes back as To Do on ${day} if it's done by then, ${then}.`;
}

/** The small mark a row or card shows on a task that repeats: "↻ every 2 weeks", and while
 * it is Done, "↻ back 5 Dec", so it doesn't read as finished for good. */
export function repeatMark(
  task: Pick<Task, 'status' | 'repeat_every' | 'repeat_unit' | 'repeat_next'>,
  today = todayIso(),
): { label: string; title: string; waiting: boolean } | null {
  const rule = ruleOf(task);
  if (!rule) return null;
  const every = everyLabel(rule.every, rule.unit);
  if (task.status === 'Done') {
    return {
      label: `↻ back ${shortDay(rule.next, today)}`,
      title: `Repeats ${every}: comes back as To Do on ${longDay(rule.next, today)}`,
      waiting: true,
    };
  }
  return { label: `↻ ${every}`, title: `Repeats ${every}, next ${longDay(rule.next, today)}`, waiting: false };
}

/** What to tell the user who just marked a repeating task Done, or null. */
export function doneNotice(task: Pick<Task, 'title' | 'repeat_every' | 'repeat_unit' | 'repeat_next'>, today = todayIso()): string | null {
  const rule = ruleOf(task);
  return rule ? `${task.title} comes back as To Do on ${longDay(rule.next, today)}.` : null;
}
