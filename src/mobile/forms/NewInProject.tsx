import { useState } from "react";
import type { Area, Project } from "../../types";
import { getAreas } from "../../lib/api";
import { getMe } from "../../lib/daemon";
import { projectColorClass } from "../../lib/projectColor";
import { noProjectsText, projectChoices, projectHint, type HostAccess, type NewKind } from "../../lib/newItem.pure";
import { ListRow, Sheet, Spinner, errMsg, useAsync } from "../ui";
import TaskForm from "./TaskForm";
import { EventDetailScreen, EventForm } from "../screens/CalendarScreen";
import { AreaSheet } from "../screens/ProjectDetailScreen";
import TaskDetailScreen from "../screens/TaskDetailScreen";
import { useNav } from "../nav";

const NOUN: Record<NewKind, string> = { task: "task", event: "event", area: "area" };

/**
 * The phone home screen's "+": a new task, event, area or project. A task, an event and an area
 * ask for their project first (nothing exists outside one; lib/newItem.pure.ts decides which
 * projects are on offer), then open the phone's own form for that thing.
 */
export default function NewFromHome({
  projects,
  onClose,
  onNewProject,
  onChanged,
}: {
  /** The host's projects (archived ones are left out here). */
  projects: Project[];
  onClose: () => void;
  onNewProject: () => void;
  /** Something was created: the home screen refetches. */
  onChanged: () => void;
}) {
  const nav = useNav();
  const [kind, setKind] = useState<NewKind | null>(null);
  const [project, setProject] = useState<Project | null>(null);
  const [areas, setAreas] = useState<Area[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Who I am on the host: areas and events take a project admin.
  const { data: access, loading } = useAsync(async (): Promise<HostAccess> => {
    try {
      const me = await getMe();
      return { owner: !!me.user?.is_owner, roles: Object.fromEntries((me.memberships ?? []).map((m) => [m.project_id, m.role])) };
    } catch {
      return { owner: false, roles: null };
    }
  }, []);

  const choose = async (p: Project) => {
    setError(null);
    if (kind === "task") {
      try {
        setAreas(await getAreas(p.id));
      } catch (e) {
        setError(errMsg(e));
        return;
      }
    }
    setProject(p);
  };

  // Step 3: the thing's own form.
  if (kind && project) {
    if (kind === "task" && areas) {
      return (
        <TaskForm
          projectId={project.id}
          projectName={project.name}
          areas={areas}
          onClose={onClose}
          onSaved={(t) => {
            onClose();
            onChanged();
            nav.push(<TaskDetailScreen task={t} onChanged={onChanged} />);
          }}
        />
      );
    }
    if (kind === "event") {
      return (
        <EventForm
          projectId={project.id}
          onClose={onClose}
          onSaved={(e) => {
            onClose();
            onChanged();
            nav.push(<EventDetailScreen event={e} onChanged={onChanged} />);
          }}
        />
      );
    }
    if (kind === "area") {
      return (
        <AreaSheet
          projectId={project.id}
          onClose={onClose}
          onSaved={() => {
            onClose();
            onChanged();
          }}
        />
      );
    }
  }

  // Step 2: its project.
  if (kind) {
    const active = projects.filter((p) => !p.archived);
    const groups = access ? projectChoices(kind, active, [{ id: "local", label: "" }], { local: access }) : [];
    const offered = groups[0]?.projects ?? [];
    return (
      <Sheet title={`New ${NOUN[kind]}: its project`} onClose={onClose}>
        <p className="text-sm gm-mut">{projectHint(kind)} Choose it first.</p>
        {loading && !access ? (
          <Spinner />
        ) : offered.length === 0 ? (
          <p className="text-sm text-[color:var(--g-fg2)]">{noProjectsText(kind, active.length)}</p>
        ) : (
          <div className="-mx-5">
            {offered.map((p) => (
              <ListRow
                key={p.id}
                title={p.name}
                left={<span className={`g-gem ${projectColorClass(p)}`} aria-hidden="true" />}
                onClick={() => void choose(p)}
              />
            ))}
          </div>
        )}
        {error && <p className="text-sm text-error">{error}</p>}
      </Sheet>
    );
  }

  // Step 1: what to create.
  return (
    <Sheet title="New" onClose={onClose}>
      <div className="-mx-5 -my-4">
        <ListRow title="New task" subtitle="In one of your projects" onClick={() => setKind("task")} />
        <ListRow title="New event" subtitle="On a project's calendar" onClick={() => setKind("event")} />
        <ListRow title="New area" subtitle="A part of a project" onClick={() => setKind("area")} />
        <ListRow
          title="New project"
          onClick={() => {
            onClose();
            onNewProject();
          }}
        />
      </div>
    </Sheet>
  );
}
