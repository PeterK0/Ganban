// The file viewer's zoom: one control in its bar (smaller, the percentage, larger), the keys
// and the wheel while the viewer has the focus, and the zoom each kind remembers on this
// device (a cosmetic preference; a pop-out window reads the same). Rules: lib/viewerZoom.pure.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import {
  isZoomKind,
  isZoomWheel,
  stepZoom,
  wheelZoom,
  writeZoom,
  zoomBounds,
  zoomFor,
  zoomKey,
  zoomLabel,
  type Zoom,
  type ZoomKind,
} from '../../lib/viewerZoom.pure';
import { isMac } from '../../lib/titleBar';

const STORE = 'ganban:viewer-zoom';

function stored(): string | null {
  try {
    return localStorage.getItem(STORE);
  } catch {
    return null;
  }
}

export interface ViewerZoom {
  /** The kind that zooms, or null (video, audio, other). */
  kind: ZoomKind | null;
  zoom: Zoom;
  setZoom: (z: Zoom) => void;
  /** − or +: the next stop. */
  step: (dir: 1 | -1) => void;
  /** An image's renderer tells the scale "fit" shows at, to step on from. */
  fitScale: { current: (() => number) | null };
  /** The zoom as a number (fit: the scale it shows at). */
  current: () => number;
}

/** The zoom for a file of this kind, remembered per kind. `root` (the viewer) takes the keys
 * and the Cmd/Ctrl wheel while it has the focus, so they don't zoom the whole app. */
export function useViewerZoom(viewKind: string, root: RefObject<HTMLElement | null>): ViewerZoom {
  const kind = isZoomKind(viewKind) ? viewKind : null;
  const [zoom, setState] = useState<Zoom>(() => (kind ? zoomFor(kind, stored()) : 1));
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const fitScale = useRef<(() => number) | null>(null);
  useEffect(() => {
    setState(kind ? zoomFor(kind, stored()) : 1);
  }, [kind]);

  const setZoom = useCallback(
    (z: Zoom) => {
      if (!kind) return;
      zoomRef.current = z;
      setState(z);
      try {
        localStorage.setItem(STORE, writeZoom(stored(), kind, z));
      } catch {
        /* private mode: this viewing only */
      }
    },
    [kind],
  );
  const current = useCallback(() => {
    const z = zoomRef.current;
    return z === 'fit' ? fitScale.current?.() ?? 1 : z;
  }, []);
  const step = useCallback((dir: 1 | -1) => kind && setZoom(stepZoom(current(), dir, kind)), [kind, setZoom, current]);

  useEffect(() => {
    const el = root.current;
    if (!el || !kind) return;
    const onKey = (e: KeyboardEvent) => {
      const act = zoomKey(e);
      if (!act) return;
      e.preventDefault();
      e.stopPropagation();
      if (act === 'reset') setZoom(1);
      else step(act === 'in' ? 1 : -1);
    };
    // React's wheel listener is passive: this one is attached by hand, to keep the page still.
    const onWheel = (e: WheelEvent) => {
      if (!isZoomWheel(e)) return;
      e.preventDefault();
      setZoom(wheelZoom(current(), e, kind));
    };
    el.addEventListener('keydown', onKey);
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('keydown', onKey);
      el.removeEventListener('wheel', onWheel);
    };
  }, [root, kind, setZoom, step, current]);

  return { kind, zoom, setZoom, step, fitScale, current };
}

/** − 100 % +, for the viewer's bar. The percentage puts it back to 100 %. */
export function ZoomControl({ z }: { z: ViewerZoom }) {
  if (!z.kind) return null;
  const { min, max } = zoomBounds(z.kind);
  const n = z.zoom === 'fit' ? null : z.zoom;
  const mod = isMac() ? '⌘' : 'Ctrl+';
  return (
    <div className="flex items-center gap-1" role="group" aria-label="Zoom" data-testid="viewer-zoom">
      <button
        type="button"
        onClick={() => z.step(-1)}
        disabled={n != null && n <= min + 1e-6}
        title={`Smaller (${mod}−)`}
        aria-label="Zoom out"
        className="g-iconbtn !w-7 !h-7"
        data-testid="viewer-zoom-out"
      >
        −
      </button>
      <button
        type="button"
        onClick={() => z.setZoom(1)}
        title={z.kind === 'pdf' ? `Back to 100 %: the page fills the width (${mod}0)` : `Back to 100 % (${mod}0)`}
        className="g-btn g-btn-sm g-btn-ghost !min-w-[3.75rem] !px-1.5 tabular-nums"
        data-testid="viewer-zoom-reset"
      >
        {zoomLabel(z.zoom)}
      </button>
      <button
        type="button"
        onClick={() => z.step(1)}
        disabled={n != null && n >= max - 1e-6}
        title={`Larger (${mod}+)`}
        aria-label="Zoom in"
        className="g-iconbtn !w-7 !h-7"
        data-testid="viewer-zoom-in"
      >
        +
      </button>
    </div>
  );
}
