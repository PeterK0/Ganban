// The search's client side, kept pure for scripts/test-search.mjs: the host's answer
// (`get_search_results`, crates/core/src/search.rs), merging the answers of several
// workspaces, the rows ↑/↓ walk through, marked text, and "the newest answer wins".
import type { Event, Project, Task } from '../types';

/** A range of UTF-16 units to mark, [start, end). */
export type Mark = [number, number];

export interface TaskHit { task: Task; project_name: string; marks: Mark[] }
export interface DescriptionHit {
  task: Task;
  project_name: string;
  snippet: string;
  marks: Mark[];
  /** Marks in the task's name, when some words matched there (the name as context). */
  name_marks?: Mark[];
}
export interface CommentHit {
  task: Task;
  project_name: string;
  comment_id: number;
  author: string | null;
  created_at: string;
  snippet: string;
  marks: Mark[];
  name_marks?: Mark[];
  /** On the last row shown for a task: how many more of its comments matched. */
  more: number;
}
export interface EventHit {
  event: Event;
  field: 'title' | 'description' | 'location';
  marks: Mark[];
  snippet: string | null;
  snippet_marks: Mark[];
}
export interface ProjectHit { project: Project; marks: Mark[]; snippet: string | null; snippet_marks: Mark[] }

export interface Group<T> { total: number; hits: T[] }
export interface SearchResults {
  tasks: Group<TaskHit>;
  descriptions: Group<DescriptionHit>;
  comments: Group<CommentHit>;
  events: Group<EventHit>;
  projects: Group<ProjectHit>;
}

export type GroupKey = keyof SearchResults;

/** The groups, in the order they show. */
export const GROUPS: { key: GroupKey; label: string }[] = [
  { key: 'tasks', label: 'Tasks' },
  { key: 'descriptions', label: 'Descriptions' },
  { key: 'comments', label: 'Comments' },
  { key: 'events', label: 'Events' },
  { key: 'projects', label: 'Projects' },
];

/** Rows a group shows before "Show all". */
export const SHOWN = 5;

/** Rows per group asked of each host ("Show all" shows what came back). */
export const LIMIT = 50;

export const emptyResults = (): SearchResults => ({
  tasks: { total: 0, hits: [] },
  descriptions: { total: 0, hits: [] },
  comments: { total: 0, hits: [] },
  events: { total: 0, hits: [] },
  projects: { total: 0, hits: [] },
});

/** A hit with the workspace it came from (`ws`: its id, `wsLabel`: its name). */
export type Tagged<T> = T & { ws: string; wsLabel: string };
export interface Merged {
  groups: { [K in GroupKey]: Group<Tagged<SearchResults[K]['hits'][number]>> };
  /** Several workspaces answered with hits: rows name theirs. */
  several: boolean;
}

/** One workspace's answer, with its tasks, events and projects tagged with the workspace
 * (`workspaceId`, as everywhere else in the app). */
export function tagWorkspace(r: SearchResults, ws: string): SearchResults {
  const t = <T extends { workspaceId?: string }>(x: T): T => ({ ...x, workspaceId: ws });
  return {
    tasks: { ...r.tasks, hits: r.tasks.hits.map((h) => ({ ...h, task: t(h.task) })) },
    descriptions: { ...r.descriptions, hits: r.descriptions.hits.map((h) => ({ ...h, task: t(h.task) })) },
    comments: { ...r.comments, hits: r.comments.hits.map((h) => ({ ...h, task: t(h.task) })) },
    events: { ...r.events, hits: r.events.hits.map((h) => ({ ...h, event: t(h.event) })) },
    projects: { ...r.projects, hits: r.projects.hits.map((h) => ({ ...h, project: t(h.project) })) },
  };
}

/** Several workspaces' answers as one: each group's totals add up, and its hits follow the
 * workspaces' order (the active one first). */
export function merge(answers: { ws: string; wsLabel: string; results: SearchResults }[]): Merged {
  const groups = emptyResults() as Merged['groups'];
  let withHits = 0;
  for (const { ws, wsLabel, results } of answers) {
    let any = false;
    for (const { key } of GROUPS) {
      const g = results[key] as Group<object>;
      (groups[key] as Group<object>).total += g.total;
      (groups[key] as Group<object>).hits.push(...g.hits.map((h) => ({ ...h, ws, wsLabel })));
      any ||= g.total > 0;
    }
    if (any) withHits++;
  }
  return { groups, several: withHits > 1 };
}

/** Where a result opens. Every editor reads and writes through the active workspace's host,
 * and task, event and project ids repeat across hosts, so only the active workspace's results
 * open in the search's pane. Another workspace's go to their own place, which makes that
 * workspace the active one: a task to its project's Tasks tab, a project to its page, an event
 * to the Events view (and then the pane). No workspace (`undefined`) is the active one. */
export type OpenWhere = 'pane' | 'task-place' | 'project-page' | 'events-view';
export function openWhere(kind: 'task' | 'event' | 'project', ws: string | undefined, active: string): OpenWhere {
  if (ws === undefined || ws === active) return 'pane';
  return kind === 'task' ? 'task-place' : kind === 'project' ? 'project-page' : 'events-view';
}

/** Whether the page's own task pane (Project > Tasks) already shows task `taskId` of
 * workspace `ws`: the result then shows there, not in a second editor over it. `entry` is the
 * app history's current place (`projectKey` is 'workspace:projectId'). */
export function shownInPlace(
  entry: { projectKey: string | null; pane: { scope: string; target: { kind: string; task?: { id: number } } } | null } | undefined,
  taskId: number,
  ws: string
): boolean {
  const t = entry?.pane?.scope === 'tasks' ? entry.pane.target : null;
  const key = entry?.projectKey;
  return !!t && t.kind === 'task' && t.task?.id === taskId && !!key && key.slice(0, key.lastIndexOf(':')) === ws;
}

/** A row the list shows: its group and its place in the group's hits. */
export interface Row { group: GroupKey; index: number }

/** The rows shown, in order: each group's best `SHOWN`, or all of them once expanded. Empty
 * groups are left out. */
export function shownRows(groups: { [K in GroupKey]: Group<unknown> }, expanded: ReadonlySet<GroupKey>): Row[] {
  const rows: Row[] = [];
  for (const { key } of GROUPS) {
    const n = groups[key].hits.length;
    const shown = expanded.has(key) ? n : Math.min(n, SHOWN);
    for (let i = 0; i < shown; i++) rows.push({ group: key, index: i });
  }
  return rows;
}

/** A text cut into plain and marked pieces. Marks out of range or overlapping are
 * clipped. */
export function segments(text: string, marks: Mark[] | null | undefined): { text: string; hit: boolean }[] {
  const out: { text: string; hit: boolean }[] = [];
  let at = 0;
  for (const [s0, e0] of [...(marks ?? [])].sort((a, b) => a[0] - b[0])) {
    const s = Math.max(s0, at);
    const e = Math.min(e0, text.length);
    if (e <= s) continue;
    if (s > at) out.push({ text: text.slice(at, s), hit: false });
    out.push({ text: text.slice(s, e), hit: true });
    at = e;
  }
  if (at < text.length || out.length === 0) out.push({ text: text.slice(at), hit: false });
  return out;
}

/** "Newest answer wins": `next()` numbers a request, `isLatest(n)` says whether it's still
 * the newest when its answer comes back. */
export function latestOnly() {
  let n = 0;
  return { next: () => ++n, isLatest: (id: number) => id === n };
}

/** A comment's date for its row: "14:05" today, "3 Nov" this year, "3 Nov 2025" before. */
export function commentDate(iso: string, now: Date = new Date()): string {
  // SQLite's "YYYY-MM-DD HH:MM:SS" is UTC.
  const d = new Date(/^\d{4}-\d\d-\d\d \d/.test(iso) ? iso.replace(' ', 'T') + 'Z' : iso);
  if (Number.isNaN(d.getTime())) return '';
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  }
  const opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' };
  if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString('en-GB', opts);
}
