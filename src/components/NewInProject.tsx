import { useEffect, useId, useMemo, useState, type KeyboardEvent } from 'react';
import { Modal } from './gilt';
import { listWorkspaces, LOCAL_ID } from '../lib/workspaces';
import { wsCreateArea, wsCreateEvent, wsCreateTask, wsGetAccess } from '../lib/workspaceData';
import { projectColorClass } from '../lib/projectColor';
import {
  eventDateIso,
  findChoice,
  initialProject,
  noProjectsText,
  notAllowedIn,
  projectChoices,
  projectHint,
  projectKey,
  saveProblem,
  showGroups,
  todayYmd,
  type HostAccess,
  type NewKind,
} from '../lib/newItem.pure';
import type { Area, Event, Project, Task } from '../types';

/** What a new item from Home became: Home opens a task or an event where it opens such things. */
export type Created =
  | { kind: 'task'; task: Task; project: Project }
  | { kind: 'event'; event: Event; project: Project }
  | { kind: 'area'; area: Area; project: Project };

const TITLE: Record<NewKind, string> = { task: 'New task', event: 'New event', area: 'New area' };
const MUTED = 'text-[color:var(--g-mut)]';

/** Home's and a project home's "New" buttons: a task first, then an event and an area. */
export function NewButtons({ onPick, className = '' }: { onPick: (k: NewKind) => void; className?: string }) {
  const plus = (
    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeWidth={2.2} d="M12 5v14M5 12h14" />
    </svg>
  );
  return (
    <div className={`flex items-center gap-2 flex-wrap ${className}`} role="group" aria-label="Create">
      <button onClick={() => onPick('task')} className="g-btn g-btn-pri" data-kb="new-task">
        {plus}
        New task
      </button>
      <button onClick={() => onPick('event')} className="g-btn g-btn-ghost">
        {plus}
        New event
      </button>
      <button onClick={() => onPick('area')} className="g-btn g-btn-ghost">
        {plus}
        New area
      </button>
    </div>
  );
}

/**
 * The form for a new task, event or area from Home, with the project as its first field: the
 * project is required, nothing is chosen for the user (except the project Home is filtered to,
 * or the project page's own), and the form says why it can't be saved yet. It asks for what each
 * place that creates the thing asks (a task's title, as a project's task list does; an event's
 * title and day, as the calendar does; an area's name and description, as Manage Areas does),
 * then hands the task or event to the editor where Home opens it. The rules live in
 * lib/newItem.pure.ts.
 */
export function NewItemDialog({
  kind,
  projects,
  preferredKey,
  fixed = false,
  onClose,
  onCreated,
}: {
  kind: NewKind;
  /** Every project the app knows (all connected workspaces); the form filters them. */
  projects: Project[];
  /** `workspace:id` of the project to start with, if it's on offer. */
  preferredKey: string | null;
  /** The project is given (a project's own home): shown, not chosen. */
  fixed?: boolean;
  onClose: () => void;
  onCreated: (c: Created) => void;
}) {
  const ids = useId();
  const workspaces = useMemo(() => listWorkspaces().filter((w) => w.id === LOCAL_ID || w.url), []);
  const [access, setAccess] = useState<Record<string, HostAccess> | null>(null);
  const [picked, setPick] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [date, setDate] = useState(todayYmd());
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void Promise.all(workspaces.map(async (w) => [w.id, await wsGetAccess(w)] as const)).then((entries) => {
      if (!cancelled) setAccess(Object.fromEntries(entries));
    });
    return () => {
      cancelled = true;
    };
  }, [workspaces]);

  const groups = useMemo(
    () => (access ? projectChoices(kind, projects, workspaces, access) : []),
    [access, kind, projects, workspaces]
  );
  // Until the user chooses, the form shows the filtered (or given) project if it's on offer.
  const pick = picked ?? initialProject(groups, preferredKey);

  const activeCount = projects.filter((p) => !p.archived).length;
  const given = fixed ? projects.find((p) => projectKey(p) === preferredKey) ?? null : null;
  const chosen = findChoice(groups, pick);
  const problem = saveProblem(kind, { projectKey: pick, title, date }, groups);
  const noun = kind === 'area' ? 'Name' : 'Title';

  const save = async () => {
    if (problem || !chosen || busy) return;
    const ws = workspaces.find((w) => w.id === (chosen.workspaceId ?? LOCAL_ID));
    if (!ws) return;
    setBusy(true);
    setError(null);
    try {
      if (kind === 'task') {
        const task = await wsCreateTask(ws, { project_id: chosen.id, title: title.trim(), status: 'To Do', priority: 'Medium' });
        onCreated({ kind, task, project: chosen });
      } else if (kind === 'event') {
        const event = await wsCreateEvent(
          ws,
          { title: title.trim(), event_date: eventDateIso(date), all_day: true, notification_enabled: false },
          chosen.id
        );
        onCreated({ kind, event, project: chosen });
      } else {
        const area = await wsCreateArea(ws, { project_id: chosen.id, name: title.trim(), description: description.trim() || undefined });
        onCreated({ kind, area, project: chosen });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  const onEnter = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey && !(e.target instanceof HTMLTextAreaElement)) {
      e.preventDefault();
      void save();
    }
  };

  // A given project the user may not create this in: say so instead of a form.
  const givenRefused = access != null && given != null && !findChoice(groups, preferredKey ?? '');

  return (
    <Modal onClose={onClose} title={TITLE[kind]} className="w-[480px] max-w-[calc(100vw-24px)]">
      <div className="px-6 pt-1 pb-6 flex flex-col gap-4" onKeyDown={onEnter}>
        {access == null ? (
          <p className={`text-sm text-center py-4 ${MUTED}`}>Loading your projects…</p>
        ) : givenRefused ? (
          <p className="text-sm text-center py-2 text-[color:var(--g-fg2)]">{notAllowedIn(kind, given!.name)}</p>
        ) : groups.length === 0 ? (
          <p className="text-sm text-center py-2 text-[color:var(--g-fg2)]">{noProjectsText(kind, activeCount)}</p>
        ) : (
          <>
            <div>
              <label className="g-flbl" htmlFor={`${ids}-project`}>
                Project
              </label>
              {fixed && chosen ? (
                <div id={`${ids}-project`} className="g-field flex items-center gap-2.5" aria-readonly="true">
                  <span className={`g-gem ${projectColorClass(chosen)}`} aria-hidden="true" />
                  <span className="truncate">{chosen.name}</span>
                </div>
              ) : (
                <div className="flex items-center gap-2.5">
                  {chosen && <span className={`g-gem ${projectColorClass(chosen)}`} aria-hidden="true" />}
                  <select
                    id={`${ids}-project`}
                    value={pick}
                    onChange={(e) => setPick(e.target.value)}
                    className="g-field"
                    autoFocus={!pick}
                    aria-describedby={`${ids}-hint`}
                    aria-invalid={!pick}
                  >
                    <option value="">Choose a project…</option>
                    {showGroups(groups)
                      ? groups.map((g) => (
                          <optgroup key={g.workspaceId} label={g.label}>
                            {g.projects.map((p) => (
                              <option key={projectKey(p)} value={projectKey(p)}>
                                {p.name}
                              </option>
                            ))}
                          </optgroup>
                        ))
                      : groups[0].projects.map((p) => (
                          <option key={projectKey(p)} value={projectKey(p)}>
                            {p.name}
                          </option>
                        ))}
                  </select>
                </div>
              )}
              <p id={`${ids}-hint`} className={`mt-1.5 text-xs ${MUTED}`}>
                {projectHint(kind)}
                {showGroups(groups) && chosen && !fixed
                  ? ` It's made on ${groups.find((g) => g.projects.includes(chosen))?.label}.`
                  : ''}
              </p>
            </div>

            <div>
              <label className="g-flbl" htmlFor={`${ids}-title`}>
                {noun}
              </label>
              <input
                id={`${ids}-title`}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="g-field"
                placeholder={kind === 'task' ? 'Task title…' : kind === 'event' ? 'Event title…' : 'Area name…'}
                autoFocus={!!pick}
              />
            </div>

            {kind === 'event' && (
              <div>
                <label className="g-flbl" htmlFor={`${ids}-date`}>
                  Day
                </label>
                <input id={`${ids}-date`} type="date" value={date} onChange={(e) => setDate(e.target.value)} className="g-field" />
                <p className={`mt-1.5 text-xs ${MUTED}`}>All day for now: set the time and the rest in the editor that opens.</p>
              </div>
            )}

            {kind === 'area' && (
              <div>
                <label className="g-flbl" htmlFor={`${ids}-desc`}>
                  Description
                </label>
                <textarea
                  id={`${ids}-desc`}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="g-field"
                  rows={2}
                  placeholder="Optional"
                />
              </div>
            )}
          </>
        )}

        {error && (
          <div role="alert" className="text-sm text-error bg-error/10 border border-error/30 rounded px-3 py-2">
            {error}
          </div>
        )}

        {access != null && groups.length > 0 && !givenRefused && problem && (
          <p id={`${ids}-why`} role="status" className="-mb-1 text-[13px] text-right text-[color:var(--g-fg2)]">
            {problem}
          </p>
        )}
        <div className="flex items-center justify-end gap-2 flex-wrap">
          <button onClick={onClose} className="g-btn g-btn-ghost">
            Cancel
          </button>
          {groups.length > 0 && !givenRefused && (
            <button
              onClick={() => void save()}
              disabled={!!problem || busy}
              aria-describedby={problem ? `${ids}-why` : undefined}
              className="g-btn g-btn-pri"
            >
              {busy ? 'Creating…' : `Create ${kind}`}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
