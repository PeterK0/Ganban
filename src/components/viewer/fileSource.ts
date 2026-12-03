// What the file viewer asks of a file's host: its bytes, a URL a player can stream, its text
// and a save (lib/fileAccess for the last three). Every call goes to the file's own workspace (`f.ws`), whatever is active.
import { hostApi } from '../../lib/hostApi';
import { isMobilePlatform, isTauri } from '../../lib/daemon';
import { filePath, type FileRef } from '../../lib/openFile';
import { hostErrorCode } from '../../lib/hostError.pure';
import { FILE_CHANGED, FILE_TOO_LARGE, NOT_TEXT } from '../../lib/fileAccess.pure';

/** The file's bytes, whole (images, PDFs). */
export function fetchBlob(f: FileRef, signal?: AbortSignal): Promise<Blob> {
  return hostApi(f.ws).daemonFetchBlob(filePath(f), 120_000, signal);
}

/** A blob's object URL, freed by `release`. */
export async function blobUrl(f: FileRef): Promise<{ url: string; release: () => void }> {
  const url = URL.createObjectURL(await fetchBlob(f));
  return { url, release: () => URL.revokeObjectURL(url) };
}

/** A URL a <video> or <audio> streams from, with seeking (a short-lived ticket, lib/fileAccess):
 * `onUrl` hears the first and then a renewed one before each ticket ends. Returns the stop. */
export function watchMediaUrl(f: FileRef, onUrl: (url: string) => void, onError: (e: unknown) => void): () => void {
  return hostApi(f.ws).watchStreamUrl(f, onUrl, { inline: true, onError });
}

/** The read refused: the file is larger than the cap (its size, when known). */
export class TooLargeError extends Error {
  constructor(public size: number | null) {
    super('too large');
  }
}

/** The save refused: the file changed on the host since it was read. */
export class ChangedSinceError extends Error {
  constructor() {
    super('This file changed since you opened it.');
  }
}

/** The file's text and the version a save names. */
export async function readText(f: FileRef, cap: number): Promise<{ text: string; version: string | null }> {
  try {
    const r = await hostApi(f.ws).readText(f, cap);
    return { text: r.text, version: r.version };
  } catch (e) {
    if (hostErrorCode(e) === FILE_TOO_LARGE) throw new TooLargeError(f.size ?? null);
    if (hostErrorCode(e) === NOT_TEXT) throw new Error('This file isn’t text.');
    throw e;
  }
}

/** Save `text` over the file, refused (ChangedSinceError) when it changed since `version`.
 * Returns the new version. */
export async function saveText(f: FileRef, text: string, version: string | null): Promise<string | null> {
  try {
    return (await hostApi(f.ws).saveText(f, text, version ?? '')).version;
  } catch (e) {
    if (hostErrorCode(e) === FILE_CHANGED) throw new ChangedSinceError();
    if (hostErrorCode(e) === FILE_TOO_LARGE) throw new Error('The text is over 5 MB and can’t be saved.');
    throw e;
  }
}

/** Save a copy to this device (the browser's download, the desktop's save). */
export function downloadFile(f: FileRef): Promise<void> {
  const api = hostApi(f.ws);
  return f.kind === 'project' ? api.downloadProjectFile(f.id, f.name) : f.kind === 'event' ? api.downloadEventFile(f.id, f.name) : api.downloadSharedFile(f.id, f.name);
}

/** The desktop app can hand a file to the system's own app. */
export function canOpenWithSystem(): boolean {
  return isTauri() && !isMobilePlatform();
}

/** Open the file with the system's app for its type (desktop). */
export function openWithSystem(f: FileRef): Promise<void> {
  const api = hostApi(f.ws);
  return f.kind === 'project' ? api.openProjectFile(f.id, f.name) : f.kind === 'event' ? api.openEventFile(f.id, f.name) : api.openSharedFile(f.id, f.name);
}
