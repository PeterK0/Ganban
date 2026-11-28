// The small mark on a task row or card that repeats (lib/repeat.pure.ts `repeatMark`):
// "↻ every 2 weeks", and while the task is Done, "↻ back 5 Dec", so it reads as waiting, not
// finished for good.
import type { Task } from '../types';
import { repeatMark } from '../lib/repeat.pure';

export default function RepeatMark({
  task,
  className = '',
}: {
  task: Pick<Task, 'status' | 'repeat_every' | 'repeat_unit' | 'repeat_next'>;
  className?: string;
}) {
  const mark = repeatMark(task);
  if (!mark) return null;
  return mark.waiting ? (
    <span className={`g-tag g-tag-pri !min-h-[22px] !px-2 !text-[11px] ${className}`} title={mark.title} data-repeat="waiting">
      {mark.label}
    </span>
  ) : (
    <span className={`g-tag !min-h-[22px] !px-2 !text-[11px] ${className}`} title={mark.title} data-repeat="on">
      {mark.label}
    </span>
  );
}

/** True when the task carries a repeat rule (for rows that only show a meta line when there's something in it). */
export const repeats = (task: Pick<Task, 'repeat_every'>): boolean => !!task.repeat_every;
