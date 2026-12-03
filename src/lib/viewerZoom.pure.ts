// The file viewer's zoom (components/viewer): the steps − and + move through, their bounds,
// the wheel and pinch, the keys, and the zoom each kind remembers on this device.
// Pure, so it can be tested without a DOM: scripts/test-viewer-zoom.mjs.

/** The kinds that zoom, each remembered on its own. */
export type ZoomKind = 'markdown' | 'text' | 'code' | 'html' | 'pdf' | 'image';
/** A zoom: times the kind's normal size (1 is 100 %); an image may also fit the pane. */
export type Zoom = number | 'fit';

const KINDS: readonly ZoomKind[] = ['markdown', 'text', 'code', 'html', 'pdf', 'image'];

/** Whether a viewer kind zooms. */
export function isZoomKind(kind: string): kind is ZoomKind {
  return (KINDS as readonly string[]).includes(kind);
}

/** The stops − and + move through, for every kind (a browser's, roughly). */
export const ZOOM_STEPS: readonly number[] = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];

/** The smallest and largest zoom of a kind. A PDF stops at 3× its width-filling size (each
 * page is drawn at that size); an image goes further. */
export function zoomBounds(kind: ZoomKind): { min: number; max: number } {
  if (kind === 'pdf') return { min: 0.5, max: 3 };
  if (kind === 'image') return { min: 0.1, max: 8 };
  return { min: 0.25, max: 5 };
}

/** The zoom a kind starts at before anything is remembered. */
export function defaultZoom(kind: ZoomKind): Zoom {
  return kind === 'image' ? 'fit' : 1;
}

/** `z` inside the kind's bounds (a value that isn't a finite number: 100 %). */
export function clampZoom(z: number, kind: ZoomKind): number {
  const { min, max } = zoomBounds(kind);
  if (!Number.isFinite(z) || z <= 0) return 1;
  return Math.min(max, Math.max(min, z));
}

const EPS = 1e-3;

/** The next stop past `z` (+1 larger, −1 smaller), within the kind's bounds. From a value
 * between stops (the wheel's), the nearest stop that way. */
export function stepZoom(z: number, dir: 1 | -1, kind: ZoomKind): number {
  const cur = clampZoom(z, kind);
  const { min, max } = zoomBounds(kind);
  const steps = ZOOM_STEPS.filter((s) => s >= min - EPS && s <= max + EPS);
  const next = dir > 0 ? steps.find((s) => s > cur + EPS) : [...steps].reverse().find((s) => s < cur - EPS);
  return next ?? (dir > 0 ? max : min);
}

/** A wheel turn as the browser reports it. `deltaMode` 0 is pixels, else lines or pages. */
export interface WheelLike {
  deltaY: number;
  deltaMode: number;
}

/** A mouse's notch (lines, or a large pixel jump) moves one stop; a trackpad's pinch or
 * scroll (small pixel deltas) zooms smoothly; near 100 % it settles on 100 %. */
export function wheelZoom(z: number, e: WheelLike, kind: ZoomKind): number {
  if (!e.deltaY) return clampZoom(z, kind);
  if (e.deltaMode !== 0 || Math.abs(e.deltaY) >= 50) return stepZoom(z, e.deltaY < 0 ? 1 : -1, kind);
  const next = clampZoom(clampZoom(z, kind) * Math.exp(-e.deltaY * 0.01), kind);
  return Math.abs(next - 1) < 0.015 ? 1 : next;
}

/** The percentage shown for a zoom. */
export function zoomLabel(z: Zoom): string {
  return z === 'fit' ? 'Fit' : `${Math.round(z * 100)} %`;
}

/** What a key does to the zoom: Cmd (Ctrl) with + (or =), − and 0. Anything else: null. */
export function zoomKey(e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean }): 'in' | 'out' | 'reset' | null {
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return null;
  if (e.key === '+' || e.key === '=') return 'in';
  if (e.key === '-' || e.key === '_' || e.key === '−') return 'out';
  if (e.key === '0') return 'reset';
  return null;
}

/** Whether a wheel event zooms the viewer: Cmd or Ctrl held (a trackpad's pinch comes as
 * Ctrl and the wheel). */
export function isZoomWheel(e: { metaKey: boolean; ctrlKey: boolean }): boolean {
  return e.metaKey || e.ctrlKey;
}

/** The zooms remembered on this device, read back from storage: unknown kinds and broken
 * values are dropped, values out of bounds are brought in. */
export function readZooms(raw: string | null): Partial<Record<ZoomKind, Zoom>> {
  const out: Partial<Record<ZoomKind, Zoom>> = {};
  let parsed: unknown;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    return out;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (!isZoomKind(k)) continue;
    if (v === 'fit' && k === 'image') out[k] = 'fit';
    else if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[k] = clampZoom(v, k);
  }
  return out;
}

/** The kind's remembered zoom, else its default. */
export function zoomFor(kind: ZoomKind, raw: string | null): Zoom {
  return readZooms(raw)[kind] ?? defaultZoom(kind);
}

/** The stored zooms with `kind` set to `z`. */
export function writeZoom(raw: string | null, kind: ZoomKind, z: Zoom): string {
  return JSON.stringify({ ...readZooms(raw), [kind]: z === 'fit' ? 'fit' : Math.round(clampZoom(z, kind) * 1000) / 1000 });
}
