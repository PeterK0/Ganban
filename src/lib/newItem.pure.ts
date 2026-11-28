// A new task, event or area from Home: which projects the form offers, when it may be saved,
// and what it says. Nothing exists outside a project, so the project is the form's first field
// and nothing is chosen for the user. Pure (no React, no transport): scripts/test-new-item.mjs.

export type NewKind = 'task' | 'event' | 'area';

/** What I may do on one workspace's host. Its owner may do everything; anyone else has a role
 * per project (`roles`, by project id). `roles: null` means the host didn't say (an older host,
 * or `/me` failed): the form offers every project, and the host's refusal shows if it refuses. */
export interface HostAccess {
  owner: boolean;
  roles: Record<number, string> | null;
}

export interface ProjectLike {
  id: number;
  name: string;
  archived: boolean;
  pinned?: boolean;
  /** K2: the workspace the project came from; absent = this machine's ('local'). */
  workspaceId?: string;
}

export interface WorkspaceLike {
  id: string;
  label: string;
}

export interface ProjectGroup<P extends ProjectLike> {
  workspaceId: string;
  label: string;
  projects: P[];
}

const LOCAL = 'local';
const RANK: Record<string, number> = { owner: 3, admin: 2, member: 1 };

/** The least project role each kind needs, from the host's command table: `create_task` asks for
 * a member of the project, `create_area` for an admin, and `create_event` for an admin of the
 * project it's linked to. */
export const MIN_ROLE: Record<NewKind, 'member' | 'admin'> = { task: 'member', event: 'admin', area: 'admin' };

/** Ids collide across hosts (K2): a project is known by `workspace:id`. */
export const projectKey = (p: { id: number; workspaceId?: string }): string => `${p.workspaceId ?? LOCAL}:${p.id}`;

export function mayCreate(kind: NewKind, access: HostAccess | undefined, projectId: number): boolean {
  if (!access || access.owner || access.roles == null) return true;
  return (RANK[access.roles[projectId] ?? ''] ?? 0) >= RANK[MIN_ROLE[kind]];
}

/** The projects a new `kind` may go in: not archived, ones I may create it in, grouped by
 * workspace in the workspaces' order, pinned first and then by name. A project whose workspace
 * isn't connected is left out (there's no host to create it on). */
export function projectChoices<P extends ProjectLike>(
  kind: NewKind,
  projects: P[],
  workspaces: WorkspaceLike[],
  access: Record<string, HostAccess>,
): ProjectGroup<P>[] {
  return workspaces
    .map((ws) => ({
      workspaceId: ws.id,
      label: ws.label,
      projects: projects
        .filter((p) => (p.workspaceId ?? LOCAL) === ws.id && !p.archived && mayCreate(kind, access[ws.id], p.id))
        .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || a.name.localeCompare(b.name)),
    }))
    .filter((g) => g.projects.length > 0);
}

/** Workspace headings only help when there's more than one to tell apart. */
export const showGroups = (groups: ProjectGroup<ProjectLike>[]): boolean => groups.length > 1;

export function findChoice<P extends ProjectLike>(groups: ProjectGroup<P>[], key: string): P | null {
  for (const g of groups) for (const p of g.projects) if (projectKey(p) === key) return p;
  return null;
}

/** The project the form starts with: the one Home is filtered to (or the project page's own),
 * when it's on offer. Otherwise none: the user chooses. */
export function initialProject(groups: ProjectGroup<ProjectLike>[], preferred: string | null): string {
  return preferred && findChoice(groups, preferred) ? preferred : '';
}

const NOUN: Record<NewKind, string> = { task: 'task', event: 'event', area: 'area' };

/** Always under the Project field: why it's asked. */
export function projectHint(kind: NewKind): string {
  // The calendar still makes events without a project; the ones made here go in one.
  return kind === 'event' ? 'An event made here goes in a project.' : `Every ${NOUN[kind]} belongs to a project.`;
}

export interface Draft {
  projectKey: string;
  /** The task's or event's title, the area's name. */
  title: string;
  /** Events only: the day, as YYYY-MM-DD. */
  date?: string;
}

/** Why the form can't be saved yet, or null when it can. The project comes first. */
export function saveProblem(kind: NewKind, draft: Draft, groups: ProjectGroup<ProjectLike>[]): string | null {
  if (!draft.projectKey || !findChoice(groups, draft.projectKey)) {
    return kind === 'event'
      ? 'Choose a project first: an event made here goes in one.'
      : `Choose a project first: every ${NOUN[kind]} belongs to one.`;
  }
  if (!draft.title.trim()) return kind === 'area' ? 'Give the area a name.' : `Give the ${NOUN[kind]} a title.`;
  if (kind === 'event' && !/^\d{4}-\d{2}-\d{2}$/.test(draft.date ?? '')) return 'Choose a day for the event.';
  return null;
}

/** What the form says when no project is on offer. */
export function noProjectsText(kind: NewKind, activeProjects: number): string {
  if (activeProjects === 0) {
    return kind === 'event'
      ? 'There are no projects yet. Create one first.'
      : `There are no projects yet. Create one first: every ${NOUN[kind]} belongs to a project.`;
  }
  if (MIN_ROLE[kind] === 'admin') {
    return `You aren't an admin of any project. A project's admins add its ${NOUN[kind]}s: ask one, or ask to be made an admin.`;
  }
  return `None of your projects can take a new ${NOUN[kind]}.`;
}

/** What a project's own home says when the user may not create `kind` in that project. */
export function notAllowedIn(kind: NewKind, projectName: string): string {
  return MIN_ROLE[kind] === 'admin'
    ? `Only ${projectName}'s admins can add ${NOUN[kind]}s to it.`
    : `You can't add ${NOUN[kind]}s to ${projectName}.`;
}

/** Today as YYYY-MM-DD, in local time. */
export function todayYmd(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** An all-day event's date: local midnight of that day, as the calendar stores it. */
export function eventDateIso(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d).toISOString();
}
