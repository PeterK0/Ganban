// The pure parts of lib/fileAccess: which file, when a ticket needs renewing, the caps.
// No requests here (scripts/test-file-access.mjs runs this module in node).

/** A stored file on its host: what the Files tab's entries and a task's file list hold
 * (`{ kind: 'attachment', id }` for a task's file row). `size`, when known, lets a text
 * read past the cap be refused without a request. */
export interface FileRef {
  kind: 'attachment' | 'project' | 'event';
  id: number;
  size?: number | null;
}

/** A ticket as the host gives it: the byte route plus `?ticket=`, and its life in seconds. */
export interface TicketReply {
  url: string;
  expiresIn: number;
}

/** A ticket held by this client: the absolute URL and when it ends (ms, this clock). */
export interface HeldTicket {
  url: string;
  expiresAt: number;
}

/** Renew a ticket this long before it ends, so a player never starts a request on a dead one. */
export const RENEW_MARGIN_MS = 2 * 60_000;

/** The host's own limit for a text read or save (file_text.rs TEXT_MAX_BYTES): 5 MB. */
export const TEXT_MAX_BYTES = 5 * 1024 * 1024;

/** The default cap for readText: 2 MB, plenty for Markdown. */
export const TEXT_CAP_DEFAULT = 2 * 1024 * 1024;

/** Refusal codes the host sends (file_text.rs codes). */
export const FILE_TOO_LARGE = 'FILE_TOO_LARGE';
export const NOT_TEXT = 'NOT_TEXT';
export const FILE_CHANGED = 'FILE_CHANGED';

/** The cache key of a file's ticket: ids repeat across hosts, and a ticket is its user's,
 * so the host and the sign-in (`who`, the device token or '' on the host itself) are part of it. */
export function ticketKey(base: string, file: FileRef, who: string): string {
  return `${base.replace(/\/+$/, '')} ${file.kind} ${file.id} ${who}`;
}

/** A held ticket from the host's reply, received at `now`. */
export function holdTicket(base: string, reply: TicketReply, now: number): HeldTicket {
  return { url: base.replace(/\/+$/, '') + reply.url, expiresAt: now + Math.max(0, reply.expiresIn) * 1000 };
}

/** Whether a held ticket is still good to hand out at `now` (not inside the renew margin). */
export function isFresh(t: HeldTicket | undefined, now: number): t is HeldTicket {
  return !!t && t.expiresAt - now > RENEW_MARGIN_MS;
}

/** How long until a held ticket should be renewed (never negative). */
export function renewIn(t: HeldTicket, now: number): number {
  return Math.max(0, t.expiresAt - RENEW_MARGIN_MS - now);
}

/** The URL to give a player: `inline` asks the host to show a safe type in place
 * (PDF, images, audio, video, plain text) rather than save it. */
export function playerUrl(t: HeldTicket, inline: boolean): string {
  return inline ? `${t.url}&inline=1` : t.url;
}

/** UTF-8 length of a text, in bytes. */
export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** The cap a read uses: the caller's, bounded by the host's. */
export function effectiveCap(cap: number | undefined): number {
  const c = cap == null || !Number.isFinite(cap) ? TEXT_CAP_DEFAULT : Math.max(0, Math.floor(cap));
  return Math.min(c, TEXT_MAX_BYTES);
}

/** Whether a file is known to be over the cap before asking the host. */
export function knownOverCap(file: FileRef, cap: number): boolean {
  return typeof file.size === 'number' && file.size > cap;
}

/** Whether a URL's host is this machine (a loopback address or `localhost`): the desktop
 * app reaches it directly; any other host's media goes through the shell's relay. */
export function isThisMachineUrl(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  } catch {
    return false;
  }
  return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || host === '0.0.0.0' || /^127\./.test(host) || /^::ffff:(127\.|7f)/.test(host);
}
