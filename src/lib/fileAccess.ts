// Opening a stored file in Ganban: a URL a player can use, and a text file read and saved
// back. Each call goes to the file's own host: inside an editor, call these through
// useHostApi() (lib/hostApi binds them like every lib/api call); a call takes its host at
// entry (hostNow), so a workspace switch mid-call can't send the rest elsewhere. On the
// desktop app's own machine they reach the embedded host.
//
// The host side: crates/server/src/file_bytes.rs (byte routes, tickets) and
// crates/core/src/file_text.rs (text read and save).
import { getFileTicket, getFileText, saveFileText } from './api';
import { DaemonError, currentDaemonUrl, currentTransport, hostNow } from './daemon';
import {
  FILE_TOO_LARGE,
  TEXT_MAX_BYTES,
  byteLength,
  effectiveCap,
  holdTicket,
  isFresh,
  knownOverCap,
  playerUrl,
  renewIn,
  ticketKey,
  type FileRef,
  type HeldTicket,
} from './fileAccess.pure';

export type { FileRef };
export { FILE_CHANGED, FILE_TOO_LARGE, NOT_TEXT, TEXT_CAP_DEFAULT, TEXT_MAX_BYTES } from './fileAccess.pure';

/** A text file as read: its content and the version to save against. */
export interface FileText {
  text: string;
  version: string;
  size: number;
  name: string;
  fileType: string | null;
}

const held = new Map<string, HeldTicket>();
const asking = new Map<string, Promise<HeldTicket>>();

/** A URL for `file`'s bytes that a `<video>`, `<audio>`, `<img>` or PDF frame can use
 * without the sign-in header: the host's byte route with a ticket for this file and this
 * user. It supports ranges (seeking). A ticket lasts minutes: this returns the held one
 * while it has more than two minutes left, else a new one, so calling it again before a
 * new request is enough. `inline` shows a safe type (PDF, images, audio, video, plain text)
 * in place rather than saving it. For a long playback, see {@link watchStreamUrl}. */
export async function streamUrl(file: FileRef, opts: { inline?: boolean } = {}): Promise<string> {
  const on = hostNow();
  const base = on(() => currentDaemonUrl());
  if (!base) throw new DaemonError('Not connected to a host.');
  const key = ticketKey(base, file, on(() => currentTransport().token) ?? '');
  const cached = held.get(key);
  if (isFresh(cached, Date.now())) return playerUrl(cached, !!opts.inline);
  let pending = asking.get(key);
  if (!pending) {
    pending = on(() => getFileTicket(file.kind, file.id)).then((reply) => {
      const now = Date.now();
      for (const [k, old] of held) if (old.expiresAt <= now) held.delete(k);
      const t = holdTicket(base, reply, now);
      held.set(key, t);
      return t;
    });
    asking.set(key, pending);
    void pending.then(
      () => asking.delete(key),
      () => asking.delete(key)
    );
  }
  return playerUrl(await pending, !!opts.inline);
}

/** Keep a player's URL alive: `onUrl` gets the first URL, then a renewed one shortly
 * before each ticket ends (a player keeps its place by setting `currentTime` back after
 * swapping `src`). `onError` hears a failed renewal. Returns the stop function. */
export function watchStreamUrl(
  file: FileRef,
  onUrl: (url: string) => void,
  opts: { inline?: boolean; onError?: (e: unknown) => void } = {}
): () => void {
  const on = hostNow();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const next = () => {
    on(() => streamUrl(file, opts)).then(
      (url) => {
        if (stopped) return;
        onUrl(url);
        const base = on(() => currentDaemonUrl()) ?? '';
        const t = held.get(ticketKey(base, file, on(() => currentTransport().token) ?? ''));
        timer = setTimeout(next, t ? renewIn(t, Date.now()) + 1_000 : 60_000);
      },
      (e) => {
        if (!stopped) opts.onError?.(e);
      }
    );
  };
  next();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

/** `file` as UTF-8 text with the version to save against. Refused (code FILE_TOO_LARGE)
 * past `cap` bytes (default 2 MB; the host's limit is 5 MB), before any request when the
 * file's size is known, and (code NOT_TEXT) when it isn't text. */
export async function readText(file: FileRef, cap?: number): Promise<FileText> {
  const c = effectiveCap(cap);
  if (knownOverCap(file, c)) {
    throw new DaemonError(`The file is over ${Math.round(c / 1024 / 1024)} MB and can't be opened as text.`, 400, FILE_TOO_LARGE);
  }
  return getFileText(file.kind, file.id, c);
}

/** Replace `file`'s text, based on the `version` its read returned; resolves to the new
 * version. Refused with a DaemonError of code FILE_CHANGED (status 409, `current.version`
 * the version now) when the file changed since that read, and FILE_TOO_LARGE past 5 MB.
 * The file keeps its id, task, folder and name. Whoever may rename the file may save it. */
export async function saveText(file: FileRef, text: string, version: string): Promise<{ version: string; size: number }> {
  if (byteLength(text) > TEXT_MAX_BYTES) {
    throw new DaemonError("The text is over 5 MB and can't be saved.", 400, FILE_TOO_LARGE);
  }
  return saveFileText(file.kind, file.id, text, version);
}
