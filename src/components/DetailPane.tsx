import { useEffect, useRef } from 'react';
import type { Project, Task } from '../types';
import { deleteTask } from '../lib/api';
import RepeatMark from './RepeatMark';
import TaskEditor from './TaskEditor';
import EventEditor from './EventEditor';
import ProjectDetailPanel from './ProjectDetailPanel';
import DayOverview from './DayOverview';
import { openFileWindow, openTaskWindow } from '../lib/windows';
import { FileOpener } from '../lib/openFile';
import { confirmDialog } from '../lib/confirm';
import FileViewer from './viewer/FileViewer';
import { hasUnsavedEdits, UNSAVED_CLOSE } from './viewer/TextView';
import { isTauri, isWebClient } from '../lib/daemon';
import { openInProjectTasks } from '../lib/gotoTask';
// Re-export the hook + types so existing imports (`from './DetailPane'`) keep
// working. The hook lives in its own module so Vite's React Fast Refresh
// doesn't reject the file (a hook exported alongside a component breaks the
// "consistent components exports" rule and forces a full reload on every HMR).
export { useDetailStack } from './useDetailStack';
export type { DetailTarget, DetailController } from './useDetailStack';
import type { DetailController } from './useDetailStack';

/** Renders the current detail target with a back/forward header. Linked items
 * inside the editors call onOpen → push onto the stack.
 *
 * `collapsible`: when true, the close (✕) button calls `onClose` instead of
 * clearing the stack — the parent hides the pane entirely (a slide-out), and
 * a reopen shows the same stack. The TaskEditor's auto-save-on-switch handles
 * persistence when navigating between tasks; an explicit close also saves. */
export default function DetailPane({
  controller,
  onChanged,
  onOpenProject,
  onClose,
  emptyHint,
  taskPage = false,
  flush,
  hidden,
  fill,
}: {
  controller: DetailController;
  onChanged?: () => void;
  onOpenProject?: (p: Project) => void;
  /** Called when the user clicks ✕ in collapsible mode. The parent hides the
   * pane; the stack is preserved so reopening shows the same target. */
  onClose?: () => void;
  emptyHint?: string;
  /** Render tasks in the full-page two-pane layout (Tasks tab only). */
  taskPage?: boolean;
  /** Filled with the task editor's save, for a parent that must save it now (before the
   * active workspace changes, say). */
  flush?: { current: (() => Promise<void>) | null };
  /** The parent has hidden the pane (Hide editor, the `e` key): the editors stay mounted, so
   * the open task's or event's edits are saved here as it hides. */
  hidden?: boolean;
  /** The pane can widen over the whole view (the app's side pane): shown for a file, so a
   * document has room. */
  fill?: { on: boolean; toggle: () => void };
}) {
  const { current, open, replace, back, close } = controller;
  // The task editor's save, for ✕ in collapsible mode: the pane hides but the
  // editor stays mounted, so its save on unmount wouldn't run.
  const ownFlush = useRef<(() => Promise<void>) | null>(null);
  const flushTask = flush ?? ownFlush;
  const flushEvent = useRef<(() => Promise<void>) | null>(null);
  const kindRef = useRef<string | undefined>(undefined);
  kindRef.current = current?.kind;
  // Hiding saves what's open, as ✕ does.
  const wasHidden = useRef(!!hidden);
  useEffect(() => {
    if (hidden && !wasHidden.current) {
      const save = kindRef.current === 'task' ? flushTask.current : kindRef.current === 'event' ? flushEvent.current : null;
      save?.().catch((e) => console.warn('Save on hide failed:', e));
    }
    wasHidden.current = !!hidden;
  }, [hidden, flushTask]);

  if (!current) {
    return (
      <div className="h-full flex items-center justify-center bg-base text-subtext-0 text-sm p-8 text-center">
        {emptyHint ?? 'Pick something on the left to see it here.'}
      </div>
    );
  }

  const title =
    current.kind === 'task'
      ? current.task.title
      : current.kind === 'event'
      ? current.event.title
      : current.kind === 'project'
      ? current.project.name
      : current.kind === 'file'
      ? current.file.name
      : new Date(`${current.date}T00:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

  // A linked item an editor opens came from the same host as the item showing: it carries
  // that item's workspace, so a pane over several workspaces keeps it on its host.
  const ws =
    current.kind === 'task' ? current.task.workspaceId : current.kind === 'event' ? current.event.workspaceId : current.kind === 'project' ? current.project.workspaceId : current.kind === 'file' ? current.file.ws : undefined;
  const sameHost = <T extends { workspaceId?: string }>(x: T): T => (ws && !x.workspaceId ? { ...x, workspaceId: ws } : x);

  const kindLabel = current.kind === 'task' ? 'Task' : current.kind === 'event' ? 'Event' : current.kind === 'project' ? 'Project' : current.kind === 'file' ? 'File' : 'Day';
  // Pop a task or a file out into its own OS window (desktop only; not from a window
  // that's already standalone).
  // A file pops out in a browser too (a popup), so a video plays on there as well.
  const canPopOut =
    (current.kind === 'task' ? isTauri() : current.kind === 'file' && (isTauri() || isWebClient())) && !new URLSearchParams(window.location.search).get('pane');
  const showFill = current.kind === 'file' && !!fill;
  // Keep the centred title clear of the corner's buttons (36px each).
  const actionCount = 1 + (current.kind === 'task' && !taskPage ? 1 : 0) + (canPopOut ? 1 : 0) + (showFill ? 1 : 0);
  const actionsInset = `${actionCount * 36 - 14}px`;

  return (
    // data-side-pane: the open task or event beside a list, where leap's labels stay; data-open-item:
    // which one, for J and K (components/keyboard).
    <div
      className="h-full flex flex-col bg-base"
      data-side-pane
      data-open-item={current.kind === 'task' ? `task:${current.task.id}` : current.kind === 'event' ? `event:${current.event.id}` : undefined}
      data-open-ws={ws ?? ''}
    >
      {/* The title block: a gem and the title, centred over a gold hairline,
          with the pane's actions in its corner. Back and forward live in the
          top bar now (app history, which this pane reports to). */}
      <div className="relative shrink-0 px-[22px] pt-3.5 pb-4 text-center border-b border-gilt-a">
        <div className="absolute top-2 right-2 flex items-center gap-0.5">
          {current.kind === 'task' && !taskPage && (
            <button
              onClick={() => void openInProjectTasks(current.task)}
              title="Open in Project > Tasks"
              aria-label="Open in Project > Tasks"
              className="g-iconbtn"
            >
              <ProjectTasksIcon />
            </button>
          )}
          {showFill && fill && (
            <button
              onClick={fill.toggle}
              title={fill.on ? 'Back to the side' : 'Fill the view'}
              aria-label={fill.on ? 'Back to the side' : 'Fill the view'}
              aria-pressed={fill.on}
              className="g-iconbtn"
              data-testid="pane-fill"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                {fill.on ? <path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" /> : <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />}
              </svg>
            </button>
          )}
          {canPopOut && current.kind === 'file' && (
            <button
              onClick={() => void openFileWindow(current.file)}
              title="Open in its own window (it plays on while you work here)"
              aria-label="Open in its own window"
              className="g-iconbtn"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M14 4h6v6M20 4l-8 8M18 14v6H4V6h6" /></svg>
            </button>
          )}
          {canPopOut && current.kind === 'task' && (
            <button
              onClick={() => void openTaskWindow(current.task.id, current.task.project_id, current.task.title, current.task.workspaceId)}
              title="Open this task in a separate window"
              aria-label="Open in new window"
              className="g-iconbtn"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M14 4h6v6M20 4l-8 8M18 14v6H4V6h6" /></svg>
            </button>
          )}
          <button
            onClick={async () => {
              // A file with unsaved edits asks first (they'd stay as a draft, but say so).
              if (current.kind === 'file' && hasUnsavedEdits(current.file) && !(await confirmDialog(UNSAVED_CLOSE))) return;
              // In collapsible mode, hide the pane (the parent controls
              // visibility); the stack is preserved so reopening shows the same
              // target. Otherwise clear the stack (the original behavior).
              if (onClose) {
                if (current.kind === 'task') flushTask.current?.().catch((e) => console.warn('Save on close failed:', e));
                if (current.kind === 'event') flushEvent.current?.().catch((e) => console.warn('Save on close failed:', e));
                // Saved: the hide that follows (a parent passing `hidden`) needn't save again.
                if (hidden !== undefined) wasHidden.current = true;
                onClose();
              } else close();
            }}
            title={onClose ? 'Close (saves and hides)' : 'Close'}
            aria-label="Close"
            className="g-iconbtn"
            data-kb="pane-close"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
        <div className="flex items-start justify-center gap-2.5" style={{ paddingInline: actionsInset }}>
          <span className="g-gem mt-[0.6em]" aria-hidden="true" title={kindLabel} />
          <span className="sr-only">{kindLabel}: </span>
          <div className="min-w-0 text-xl font-bold leading-snug text-text break-words line-clamp-3" title={title}>{title}</div>
        </div>
        {current.kind === 'task' && <TaskMarks task={current.task} />}
      </div>

      <div className="flex-1 min-h-0 min-w-0 overflow-hidden">
       <FileOpener open={(file) => open({ kind: 'file', file })}>
        {current.kind === 'file' && <FileViewer key={`${current.file.ws}:${current.file.kind}:${current.file.id}`} file={current.file} />}
        {current.kind === 'task' && (
          <TaskEditor
            // Keyed by workspace only: TaskEditor resets its form on a [task?.id]
            // change AND auto-saves the *previous* task on that switch, which needs
            // the same instance. Ids repeat across hosts, so another workspace's
            // task is another editor (the old one saves on unmount, to its host).
            key={current.task.workspaceId ?? ''}
            task={current.task}
            fill
            page={taskPage}
            flushOnClose={flushTask}
            onSave={(t) => {
              // TaskEditor also fires onSave for the *previous* task when the
              // task prop switches — only refresh the stack entry if it's the
              // one we're showing, never overwrite the new current target.
              if (current.kind === 'task' && current.task.id === t.id) replace({ kind: 'task', task: t });
              onChanged?.();
            }}
            onDelete={async () => {
              // TaskEditor delegates deletion to the parent (unlike EventEditor).
              try {
                await deleteTask(current.task.id);
              } catch (e) {
                alert(`Failed to delete task: ${e}`);
                return false;
              }
              onChanged?.();
              back();
              return true;
            }}
            onOpenEvent={(event) => open({ kind: 'event', event: sameHost(event) })}
          />
        )}
        {current.kind === 'event' && (
          <EventEditor
            // Keyed by workspace only (as TaskEditor): it resets its form on an
            // [event] prop change, but the same id on another host is another event.
            key={current.event.workspaceId ?? ''}
            event={current.event}
            occurrence={current.occurrence ?? null}
            // A change to one day of a series moved the editor to a one-off copy
            // or a new series: show that here.
            onReplaced={(e, occurrence, fromId) => controller.swapEvent(fromId, e, occurrence)}
            fill
            flushOnClose={flushEvent}
            onSave={(e) => {
              // The editor also saves after the pane has moved on (on close or
              // switch), so update the event's entries wherever they are.
              controller.refresh({ kind: 'event', event: e });
              onChanged?.();
            }}
            onDuplicated={(e) => {
              onChanged?.();
              open({ kind: 'event', event: sameHost(e) });
            }}
            onDelete={() => {
              // EventEditor already called deleteEvent — just clean up.
              onChanged?.();
              back();
            }}
            onOpenTask={(task) => open({ kind: 'task', task: sameHost(task) })}
          />
        )}
        {current.kind === 'project' && (
          <ProjectDetailPanel
            project={current.project}
            onOpenProject={onOpenProject}
            onOpenTask={(task) => open({ kind: 'task', task: sameHost(task) })}
          />
        )}
        {current.kind === 'day' && (
          <DayOverview
            date={current.date}
            scopeProjectId={current.scopeProjectId}
            onOpenEvent={(event, occurrence) => open({ kind: 'event', event: sameHost(event), occurrence })}
            onChanged={onChanged}
          />
        )}
       </FileOpener>
      </div>
    </div>
  );
}

/** "Open in Project > Tasks": a task list with the row in focus marked. */
export function ProjectTasksIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <path d="M9 6h11M9 12h11M9 18h11" />
      <path d="M4 5.5h1v1H4zM4 17.5h1v1H4z" />
      <path d="M3.5 10l2.5 2-2.5 2" />
    </svg>
  );
}

const STATUS_MARK: Record<string, string> = {
  'To Do': 'g-st',
  'In Progress': 'g-st g-st-progress',
  Done: 'g-st g-st-done',
  Blocked: 'g-st g-st-blocked',
};

/** The task's status, priority, deadline and repeat as Gilt tags under its title. */
function TaskMarks({ task }: { task: Task }) {
  const due = task.deadline ? new Date(task.deadline) : null;
  const late = !!due && task.status !== 'Done' && due.getTime() < new Date().setHours(0, 0, 0, 0);
  return (
    <div className="flex flex-wrap justify-center gap-1.5 mt-2.5">
      <span className="g-tag">
        <span className={STATUS_MARK[task.status] ?? 'g-st'} style={{ width: 11, height: 11 }} aria-hidden="true" />
        {task.status}
      </span>
      <span className={task.priority === 'High' ? 'g-tag g-tag-hi' : 'g-tag'}>{task.priority}</span>
      {due && (
        <span className={late ? 'g-tag g-tag-red' : 'g-tag'}>
          {late ? 'Overdue · ' : 'Due '}
          {due.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
        </span>
      )}
      <RepeatMark task={task} />
    </div>
  );
}
