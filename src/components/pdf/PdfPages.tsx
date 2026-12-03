// The PDF page browser PDF Studio (tabs/PdfTab.tsx) and the file viewer share: the pages,
// virtualized, and the page number with its jump.
import { useCallback, useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import ScrollArea from "../ScrollArea";

/**
 * Continuous page scroller, virtualized: every page gets a fixed-height slot
 * (so the scrollbar is honest for the whole document), but only pages near the
 * viewport are actually rendered, and canvases far behind the reader are freed
 * — a 1000-page scan never piles into memory. Reports the page under the
 * reader's eyes via onVisiblePage; `jump` (nonce-keyed) scrolls on command.
 */
export default function PdfPages({
  doc,
  pageCount,
  jump,
  onVisiblePage,
  zoom,
}: {
  doc: PDFDocumentProxy;
  pageCount: number;
  jump: { page: number; nonce: number };
  onVisiblePage: (page: number) => void;
  /** Times the fit-to-width size (the file viewer's zoom). Left out: fit to width, no
   * wider than the column (PDF Studio). */
  zoom?: number;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const slotRefs = useRef<(HTMLDivElement | null)[]>([]);
  const drawn = useRef<Set<number>>(new Set());
  const inFlight = useRef<Set<number>>(new Set());
  // Placeholder size from page 1 at fit-to-width scale; real renders match it
  // closely enough that the scrollbar stays stable.
  const [slotHeight, setSlotHeight] = useState(800);
  // Ignore our own programmatic scrolls so a jump doesn't immediately get
  // reported back (and re-clamped) as user scrolling.
  const suppressUntil = useRef(0);

  const fitScale = useCallback((pageWidth: number) => {
    const cw = containerRef.current?.clientWidth ?? 800;
    return Math.min(2, Math.max(0.4, (cw - 48) / pageWidth)) * (zoom ?? 1);
  }, [zoom]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const page = await doc.getPage(1);
        if (!cancelled) {
          const vp = page.getViewport({ scale: fitScale(page.getViewport({ scale: 1 }).width) });
          setSlotHeight(Math.round(vp.height));
        }
        page.cleanup();
      } catch {
        /* keep the default estimate */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [doc, fitScale]);

  const renderPage = useCallback(
    async (n: number) => {
      if (drawn.current.has(n) || inFlight.current.has(n)) return;
      const canvas = slotRefs.current[n - 1]?.querySelector("canvas");
      if (!canvas) return;
      inFlight.current.add(n);
      try {
        const page = await doc.getPage(n);
        const viewport = page.getViewport({ scale: fitScale(page.getViewport({ scale: 1 }).width) });
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await page.render({ canvas, viewport }).promise;
        page.cleanup();
        drawn.current.add(n);
      } catch {
        /* transient (e.g. doc being destroyed) — redrawn if scrolled back to */
      } finally {
        inFlight.current.delete(n);
      }
    },
    [doc, fitScale],
  );

  // A new scale (zoom) draws every page again.
  useEffect(() => {
    drawn.current.clear();
  }, [renderPage]);

  // Draw pages as their slots approach the viewport (±1.5 screens).
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) void renderPage(Number((e.target as HTMLElement).dataset.page));
        }
      },
      { root: container, rootMargin: "150% 0px" },
    );
    for (const el of slotRefs.current) if (el) io.observe(el);
    return () => io.disconnect();
  }, [pageCount, renderPage]);

  const handleScroll = () => {
    const c = containerRef.current;
    if (!c || Date.now() < suppressUntil.current) return;
    // The page whose slot spans the upper third of the viewport is "current".
    const mark = c.scrollTop + c.clientHeight / 3;
    let current = 1;
    for (let i = 0; i < pageCount; i++) {
      const el = slotRefs.current[i];
      if (el && el.offsetTop <= mark) current = i + 1;
      else break;
    }
    onVisiblePage(current);
    // Free canvases far behind/ahead so long documents stay bounded.
    for (const n of [...drawn.current]) {
      if (Math.abs(n - current) > 8) {
        const canvas = slotRefs.current[n - 1]?.querySelector("canvas");
        if (canvas) {
          canvas.width = 0;
          canvas.height = 0;
        }
        drawn.current.delete(n);
      }
    }
  };

  // Scroll on command (chapter click, ◎ row focus, the page input).
  useEffect(() => {
    const el = slotRefs.current[jump.page - 1];
    const c = containerRef.current;
    if (!el || !c) return;
    suppressUntil.current = Date.now() + 300;
    c.scrollTo({ top: Math.max(0, el.offsetTop - 12) });
    void renderPage(jump.page);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump.nonce]);

  return (
    <ScrollArea
      scrollRef={containerRef}
      onScroll={handleScroll}
      className="flex-1 px-4 py-3 bg-mantle"
      direction={zoom === undefined ? undefined : 'both'}
    >
      <div className={zoom === undefined ? "space-y-3 max-w-4xl mx-auto" : "space-y-3 w-max min-w-full"}>
        {Array.from({ length: pageCount }, (_, i) => (
          <div
            key={i}
            ref={(el) => {
              slotRefs.current[i] = el;
            }}
            data-page={i + 1}
            data-leap-skip
            style={{ minHeight: slotHeight }}
            className="relative"
          >
            <canvas className={zoom === undefined ? "g-paper block mx-auto max-w-full h-auto rounded-sm" : "g-paper block mx-auto rounded-sm"} />
            <span className="absolute bottom-1.5 right-2 text-[10px] px-1.5 py-0.5 rounded bg-black/55 text-white">
              {i + 1}
            </span>
          </div>
        ))}
      </div>
    </ScrollArea>
  );
}

/** ‹ page / count ›: the page under the reader's eyes, and a jump. */
export function PdfPageNav({ page, pageCount, onJump }: { page: number; pageCount: number; onJump: (page: number) => void }) {
  return (
    <div className="flex items-center gap-1.5 shrink-0">
      <button
        onClick={() => onJump(page - 1)}
        disabled={page <= 1}
        title="Previous page"
        className="g-iconbtn !w-8 !h-8 bg-surface-0"
      >
        ‹
      </button>
      <input
        type="number"
        min={1}
        max={pageCount}
        value={page}
        onChange={(e) => onJump(Number(e.target.value))}
        aria-label="Page"
        className="g-field g-field-sm !w-16 !px-2 text-center"
      />
      <span className="text-xs text-subtext-0">/ {pageCount}</span>
      <button
        onClick={() => onJump(page + 1)}
        disabled={page >= pageCount}
        title="Next page"
        className="g-iconbtn !w-8 !h-8 bg-surface-0"
      >
        ›
      </button>
    </div>
  );
}
