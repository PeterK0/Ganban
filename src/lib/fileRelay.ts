// The desktop shell's relay for a stored file's bytes (src-tauri/src/file_relay.rs): a player
// streams video and audio from another host through it (a built desktop app's own origin may
// refuse a plain-http host as mixed content), and a download goes to disk through it rather
// than through the page's memory. The shell reaches only this profile's connected
// workspaces' byte routes, with the file's ticket and never the device's sign-in.
import { isMobilePlatform, isTauri } from './daemon';
import { isThisMachineUrl } from './fileAccess.pure';

/** The scheme the shell answers (file_relay.rs SCHEME). */
const SCHEME = 'ganban-relay';

/** The desktop app has the relay; a browser and the phone don't need it. */
export function hasRelay(): boolean {
  return isTauri() && !isMobilePlatform();
}

/** Tell the shell which hosts it may reach: this profile's workspaces, as they are now. */
export async function syncRelayHosts(): Promise<void> {
  const [{ invoke }, { listWorkspaces }] = await Promise.all([import('@tauri-apps/api/core'), import('./workspaces')]);
  const hosts = listWorkspaces()
    .map((w) => w.url)
    .filter((u): u is string => !!u);
  await invoke('relay_set_hosts', { hosts });
}

/** The URL a player loads `url` (a ticket URL on another host) from through the relay, or
 * null where there's no relay or the host is this machine (reached directly). */
export async function relayMediaUrl(url: string): Promise<string | null> {
  if (!hasRelay() || isThisMachineUrl(url)) return null;
  await syncRelayHosts();
  const { convertFileSrc } = await import('@tauri-apps/api/core');
  return convertFileSrc(url, SCHEME);
}

/** Save the file at `url` (its ticket URL) to a place the user chooses in the system's save
 * dialog (the shell opens it, so no page names a path), streamed there by the shell.
 * `onProgress` hears the bytes so far and the size, when known. A failure leaves nothing
 * under the chosen name. Resolves to where it went, or null when the user cancelled. */
export async function relayDownload(
  url: string,
  fileName: string,
  onProgress: (received: number, total: number | null) => void,
): Promise<{ path: string; bytes: number } | null> {
  await syncRelayHosts();
  const { invoke, Channel } = await import('@tauri-apps/api/core');
  const ch = new Channel<{ received: number; total: number | null }>();
  ch.onmessage = (m) => onProgress(m.received, m.total ?? null);
  return invoke<{ path: string; bytes: number } | null>('relay_download', { url, fileName, onProgress: ch });
}
