// A file in its own window: the viewer alone, so a video plays on while the main window is
// used. Booted by main.tsx from ?pane=file&ws=..&kind=..&id=..&name=..; main.tsx binds the
// window to the file's workspace before the first render.
import { useEffect } from 'react';
import { isWebClient } from '../lib/daemon';
import ThemeProvider from '../components/ThemeProvider';
import FileViewer from '../components/viewer/FileViewer';
import { useTitleBarInset } from '../lib/titleBar';
import type { FileRef } from '../lib/openFile';

export default function FileWindow({ file }: { file: FileRef }) {
  const titleInset = useTitleBarInset();
  // The native title names the file (document.title doesn't reach the macOS window).
  useEffect(() => {
    document.title = `${file.name} — Ganban`;
    if (isWebClient()) return;
    void import('@tauri-apps/api/window')
      .then(({ getCurrentWindow }) => getCurrentWindow().setTitle(`${file.name} — Ganban`))
      .catch(() => {});
  }, [file.name]);

  return (
    <ThemeProvider>
      <div className="h-screen bg-base text-text flex flex-col min-h-0">
        <div
          className="flex-none h-[44px] flex items-center gap-2 px-2.5 bg-crust border-b border-gilt-b"
          style={titleInset ? { paddingLeft: titleInset } : undefined}
          data-title-inset={titleInset || undefined}
          data-tauri-drag-region
        >
          <span className="flex-1 min-w-0 truncate text-center text-[13px] text-subtext-0" data-tauri-drag-region>
            {file.name}
          </span>
        </div>
        <div className="flex-1 min-h-0">
          <FileViewer file={file} />
        </div>
      </div>
    </ThemeProvider>
  );
}
