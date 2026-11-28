// A search hit on a comment: once the task's pane has rendered its comments, scroll the
// comment into view and flash it. A pane that shows comments behind a tab is asked to open it
// (TaskEditor listens for `ganban:show-comments`).
import { notify } from '../store/notifications';

/** Look for comment `commentId` of task `taskId` inside `root()` (the pane it opened in; the
 * whole page when that's not known). Comment and task ids repeat across hosts, so the comment
 * must sit in that task's list (`data-comments-for`). Gives up after about three seconds with
 * a word: the comment was deleted since the results were drawn. Stops when `live()` says
 * another result was opened since. */
export function focusComment(
  taskId: number,
  commentId: number,
  root: () => ParentNode | null = () => document,
  /** False once something else was opened since: the search stops looking. */
  live: () => boolean = () => true
): void {
  let tries = 0;
  const tick = () => {
    if (!live()) return;
    const el = root()?.querySelector<HTMLElement>(`[data-comments-for="${taskId}"] [data-comment-id="${commentId}"]`);
    if (el) {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.classList.add('g-flash');
      setTimeout(() => el.classList.remove('g-flash'), 2400);
    } else if (++tries < 30) {
      window.dispatchEvent(new CustomEvent('ganban:show-comments', { detail: { taskId } }));
      setTimeout(tick, 100);
    } else {
      notify({ kind: 'info', title: 'That comment is no longer there', body: 'It was deleted after the search ran.' });
    }
  };
  setTimeout(tick, 150);
}
