// The task editor's Repeat row (GLOSSARY: Repeating task): Never, or every [N] [unit], the
// day it next comes back, and one line on what happens. The value is the rule as one form
// value (lib/repeat.pure.ts `encodeRule`). The phone's task form uses it too.
import { useEffect, useState } from 'react';
import type { RepeatUnit } from '../types';
import { decodeRule, defaultNext, encodeRule, isRealDay, MAX_EVERY, REPEAT_UNITS, ruleSentence } from '../lib/repeat.pure';

const UNIT_LABEL: Record<RepeatUnit, [string, string]> = {
  days: ['day', 'days'],
  weeks: ['week', 'weeks'],
  months: ['month', 'months'],
  years: ['year', 'years'],
};

export default function RepeatField({
  value,
  status,
  onChange,
  fieldClass = 'g-field',
}: {
  value: string;
  status: string;
  onChange: (value: string) => void;
  /** The fields' class: the phone form passes its touch-size one. */
  fieldClass?: string;
}) {
  const rule = decodeRule(value);
  // N as typed: a half-typed number doesn't clear the rule; it's kept once it is 1 to 999.
  const [everyText, setEveryText] = useState(rule ? String(rule.every) : '1');
  useEffect(() => {
    if (rule && Number(everyText) !== rule.every) setEveryText(String(rule.every));
  }, [rule?.every]);

  /** A new interval: the next day follows it unless it was picked by hand. */
  const setRhythm = (every: number, unit: RepeatUnit) => {
    const next =
      rule && rule.next !== defaultNext(rule.every, rule.unit) ? rule.next : defaultNext(every, unit);
    onChange(encodeRule({ every, unit, next }));
  };

  const pickUnit = (u: string) => {
    if (u === '') {
      onChange('');
      return;
    }
    setRhythm(rule?.every ?? 1, u as RepeatUnit);
  };

  return (
    <div>
      <label className="g-flbl" htmlFor="task-repeat-unit">
        Repeat
      </label>
      <div className="flex items-center gap-2">
        {rule && (
          <>
            <span className="text-sm text-subtext-0 shrink-0">Every</span>
            <input
              type="number"
              min={1}
              max={MAX_EVERY}
              inputMode="numeric"
              aria-label="Repeat every"
              value={everyText}
              onChange={(e) => {
                setEveryText(e.target.value);
                const n = Number(e.target.value);
                if (Number.isInteger(n) && n >= 1 && n <= MAX_EVERY) setRhythm(n, rule.unit);
              }}
              onBlur={() => setEveryText(String(rule.every))}
              className={`${fieldClass} !w-16 shrink-0`}
            />
          </>
        )}
        <select
          id="task-repeat-unit"
          value={rule?.unit ?? ''}
          onChange={(e) => pickUnit(e.target.value)}
          className={`${fieldClass} min-w-0 flex-1`}
        >
          <option value="">Never</option>
          {REPEAT_UNITS.map((u) => (
            <option key={u} value={u}>
              {UNIT_LABEL[u][rule && rule.every !== 1 ? 1 : 0]}
            </option>
          ))}
        </select>
      </div>
      {rule && (
        <>
          <div className="flex items-center gap-2 mt-2">
            <label className="text-sm text-subtext-0 shrink-0" htmlFor="task-repeat-next">
              Next
            </label>
            <input
              id="task-repeat-next"
              type="date"
              value={rule.next}
              onChange={(e) => {
                if (isRealDay(e.target.value)) onChange(encodeRule({ ...rule, next: e.target.value }));
              }}
              className={`${fieldClass} min-w-0 flex-1`}
            />
          </div>
          <p className="text-xs text-subtext-0 mt-1.5" data-testid="repeat-sentence">
            {ruleSentence(rule, status)}
          </p>
        </>
      )}
    </div>
  );
}
