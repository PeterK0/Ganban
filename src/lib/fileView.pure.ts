// How Ganban shows a file inside the app (the file viewer, components/viewer): which
// renderer a file gets, how much text it reads, and the sealed frame an HTML page runs in.
// Pure, so it can be tested without a DOM: scripts/test-file-view.mjs.

/** The renderer a file gets. */
export type ViewKind = 'markdown' | 'text' | 'code' | 'html' | 'pdf' | 'image' | 'video' | 'audio' | 'other';

const BY_EXT: Record<string, ViewKind> = {};
const put = (kind: ViewKind, exts: string) => exts.split(' ').forEach((e) => (BY_EXT[e] = kind));
put('markdown', 'md markdown mdown mkd mkdn mdx');
put('html', 'html htm xhtml');
put('pdf', 'pdf');
put('image', 'png jpg jpeg gif webp bmp svg avif ico heic heif tif tiff');
put('video', 'mp4 m4v mov webm mkv ogv avi');
put('audio', 'mp3 m4a wav wave flac ogg oga opus aac weba');
put('text', 'txt text log csv tsv rtf');
put(
  'code',
  'json jsonc js mjs cjs ts tsx jsx py rb rs go java kt swift c h cc cpp hpp cs php lua pl r sql sh bash zsh fish ' +
    'ps1 bat toml yaml yml ini cfg conf env xml css scss less vue svelte gradle makefile dockerfile ipynb tex diff patch',
);

/** The lowercased extension ("" for none, and for a name that only starts with a dot). */
export function extOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
}

/** The renderer for a file, from its name first (a stored type is often a guess, `.md`
 * stored as text/plain; a name without an extension is looked up whole: Makefile) and then
 * its stored type. */
export function viewKindOf(name: string, type?: string | null): ViewKind {
  const ext = extOf(name);
  const byExt = BY_EXT[ext] ?? (ext === '' ? BY_EXT[name.toLowerCase()] : undefined);
  if (byExt) return byExt;
  const t = (type || '').toLowerCase().split(';')[0].trim();
  if (!t || t === 'application/octet-stream') return 'other';
  if (t === 'text/markdown' || t === 'text/x-markdown') return 'markdown';
  if (t === 'text/html' || t === 'application/xhtml+xml') return 'html';
  if (t === 'application/pdf') return 'pdf';
  if (t.startsWith('image/')) return 'image';
  if (t.startsWith('video/')) return 'video';
  if (t.startsWith('audio/')) return 'audio';
  if (t === 'text/plain' || t === 'text/csv') return 'text';
  if (t.startsWith('text/') || /^application\/(json|xml|javascript|x-sh|toml|yaml|x-yaml)$/.test(t)) return 'code';
  return 'other';
}

/** A word for the kind, for the viewer's line under the title. */
export const KIND_LABEL: Record<ViewKind, string> = {
  markdown: 'Markdown',
  text: 'Text',
  code: 'Code',
  html: 'Web page',
  pdf: 'PDF',
  image: 'Image',
  video: 'Video',
  audio: 'Audio',
  other: 'File',
};

/** Text the viewer reads and shows: past this it says so and offers the download. */
export const TEXT_CAP = 2 * 1024 * 1024;

/** Whether a file this large (bytes; unknown: null) is over the text cap. */
export function overTextCap(size: number | null | undefined, cap = TEXT_CAP): boolean {
  return typeof size === 'number' && size > cap;
}

/** The kinds that read as text. */
export function isTextKind(kind: ViewKind): boolean {
  return kind === 'markdown' || kind === 'text' || kind === 'code' || kind === 'html';
}

/** The kinds the viewer can edit and save back. */
export function isEditableKind(kind: ViewKind): boolean {
  return kind === 'markdown' || kind === 'text';
}

// ----- the sealed frame (HTML) -----

/** The frame's `sandbox`: nothing, or scripts alone. Never `allow-same-origin` (the page
 * would share Ganban's origin: its storage and sign-in), nor forms, popups or navigation
 * of the app. */
export function frameSandbox(scripts: boolean): string {
  return scripts ? 'allow-scripts' : '';
}

/** The page's content policy: nothing from the network in either mode. Inline styles and
 * images or fonts written into the page itself (data:) show; scripts only when switched on,
 * and then only the page's own (inline), still with no network. */
export function frameCsp(scripts: boolean): string {
  return [
    "default-src 'none'",
    "img-src data: blob:",
    "media-src data: blob:",
    "font-src data:",
    "style-src 'unsafe-inline' data:",
    scripts ? "script-src 'unsafe-inline' data: blob:" : "script-src 'none'",
    "connect-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ');
}

const escAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** A `<meta http-equiv="refresh">`: it would send the frame to another address on its own
 * (no policy stops a frame navigating itself). */
const REFRESH = /<meta\b[^>]*http-equiv\s*=\s*["']?\s*refresh[^>]*>/gi;

/** The page as the frame's `srcdoc`: the policy goes first (after a doctype, which must
 * stay first), so it covers everything the page holds, and a refresh that would load
 * another address is taken out. */
export function frameDoc(html: string, scripts: boolean): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${escAttr(frameCsp(scripts))}">`;
  const page = html.replace(REFRESH, '');
  const m = /^\uFEFF?\s*<!doctype[^>]*>/i.exec(page);
  return m ? m[0] + meta + page.slice(m[0].length) : meta + page;
}

/** Whether a web page's own scripts may run in the sealed frame here (the "Run scripts"
 * switch). In a browser, yes: the frame's opaque origin keeps it from the app. In the
 * desktop or phone app only where the webview's source shows a sandboxed frame can't reach
 * the app's IPC: macOS (WKWebView injects Tauri's IPC script and its key into the top frame
 * only, and names the calling frame, so `about:srcdoc` is refused as a remote origin).
 * Windows' WebView2 injects that script into every frame, and on Linux and Android the IPC
 * names the window, not the frame: there, and anywhere unknown, a page's scripts don't run.
 * `ua` is the user agent. */
export function frameScriptsAllowed(app: boolean, ua: string): boolean {
  if (!app) return true;
  return /Macintosh|Mac OS X/.test(ua) && !/Android|Windows|Linux|iPhone|iPad/.test(ua);
}
