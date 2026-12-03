// The file viewer's PDF: PDF Studio's page browser (components/pdf/PdfPages), at the viewer's zoom.
// Loaded on demand, so pdf.js stays out of the app's first load.
import { useCallback, useEffect, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import PdfPages, { PdfPageNav } from '../pdf/PdfPages';
import { openPdf } from '../../tabs/pdf/pdfUtils';
import type { FileRef } from '../../lib/openFile';
import { fetchBlob } from './fileSource';
import { Notice } from './Notice';

/** `zoom` is the viewer's: 1 fills the pane's width (PdfPages). */
export default function PdfView({ file, zoom, onDownload, onSystem }: { file: FileRef; zoom: number; onDownload: () => void; onSystem: () => void }) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [jump, setJump] = useState({ page: 1, nonce: 0 });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    let opened: PDFDocumentProxy | null = null;
    setDoc(null);
    setError(null);
    (async () => {
      try {
        const bytes = await (await fetchBlob(file)).arrayBuffer();
        const d = await openPdf(bytes);
        if (!live) return void d.loadingTask.destroy();
        opened = d;
        setDoc(d);
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      live = false;
      void opened?.loadingTask.destroy();
    };
  }, [file.ws, file.kind, file.id, attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  const onJump = useCallback(
    (p: number) => {
      const max = doc?.numPages ?? 1;
      const n = Math.max(1, Math.min(max, Math.floor(p) || 1));
      setPage(n);
      setJump((j) => ({ page: n, nonce: j.nonce + 1 }));
    },
    [doc],
  );

  if (error) return <Notice title="Couldn’t open this PDF" line={error} onDownload={onDownload} onSystem={onSystem} onRetry={() => setAttempt((a) => a + 1)} />;
  if (!doc) return <div className="flex-1 grid place-items-center text-sm text-subtext-0">Loading…</div>;
  return (
    <div className="flex-1 min-h-0 flex flex-col" data-testid="viewer-pdf" data-pages={doc.numPages}>
      <div className="g-bar shrink-0 px-3 py-1.5 min-h-[44px] flex-wrap !gap-2">
        <PdfPageNav page={page} pageCount={doc.numPages} onJump={onJump} />
      </div>
      <PdfPages doc={doc} pageCount={doc.numPages} jump={jump} onVisiblePage={setPage} zoom={zoom} />
    </div>
  );
}
