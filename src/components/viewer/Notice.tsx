// A renderer's message in place of the file: too large, can't play, couldn't read. Offers
// the download, and on the desktop the system's app.
import { canOpenWithSystem } from './fileSource';

export function Notice({
  title,
  line,
  onDownload,
  onSystem,
  onRetry,
  icon = '📄',
}: {
  title: string;
  line?: string;
  onDownload?: () => void;
  onSystem?: () => void;
  onRetry?: () => void;
  icon?: string;
}) {
  return (
    <div className="flex-1 min-h-0 grid place-items-center p-6">
      <div className="g-card max-w-sm w-full p-5 text-center space-y-3" role="status">
        <div className="text-4xl" aria-hidden="true">
          {icon}
        </div>
        <div className="g-h2 !mb-0">{title}</div>
        {line && <p className="text-xs text-subtext-1 break-words">{line}</p>}
        <div className="flex flex-wrap justify-center gap-2 pt-1">
          {onDownload && (
            <button type="button" onClick={onDownload} className="g-btn g-btn-sm g-btn-pri">
              Download
            </button>
          )}
          {onSystem && canOpenWithSystem() && (
            <button type="button" onClick={onSystem} className="g-btn g-btn-sm g-btn-ghost">
              Open with the system’s app
            </button>
          )}
          {onRetry && (
            <button type="button" onClick={onRetry} className="g-btn g-btn-sm g-btn-ghost">
              Try again
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
