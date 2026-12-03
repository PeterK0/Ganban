// The file viewer's text renderers: Markdown (rendered or its source), plain text and code
// in the mono face, an HTML page in its sealed frame, and the edit of Markdown and plain text.
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import ScrollArea from '../ScrollArea';
import MarkdownPreview from '../MarkdownPreview';
import { confirmDialog } from '../../lib/confirm';
import { onCloseGuard } from '../../lib/restartFlush';
import { fileKey, type FileRef } from '../../lib/openFile';
import { TEXT_CAP, frameDoc, frameSandbox, frameScriptsAllowed, isEditableKind, overTextCap, type ViewKind } from '../../lib/fileView.pure';
import { isTauri } from '../../lib/daemon';
import { canOpenWithSystem } from './fileSource';
import { fmtSize } from '../files/fileKinds';
import { ChangedSinceError, TooLargeError, readText, saveText } from './fileSource';

/** A web page's scripts may run here (lib/fileView.pure: not in the app off macOS). */
const SCRIPTS_HERE = frameScriptsAllowed(isTauri(), typeof navigator === 'undefined' ? '' : navigator.userAgent);
import { Notice } from './Notice';

/** Edits not yet saved, by file: a pane closed or moved on keeps them for this session, and
 * the file opened again offers them back. */
const drafts = new Map<string, { text: string; version: string | null }>();
/** Files with unsaved edits on screen: the pane asks before closing over one. */
const dirtyNow = new Set<string>();
export function hasUnsavedEdits(f: FileRef): boolean {
  return dirtyNow.has(fileKey(f));
}
/** The question before a pane closes over unsaved edits. */
export const UNSAVED_CLOSE = 'Close with unsaved edits? They’re kept until you reload, and come back when you open the file again.';

type Loaded = { text: string; version: string | null };

/** The HTML frame at `z`: laid out at the pane's size over `z` and scaled up by `z`, so the
 * page reflows and redraws sharp (a style on the frame element: its page isn't touched, so it
 * keeps its place and, with scripts on, its state). */
export function frameScale(z: number): CSSProperties {
  if (Math.abs(z - 1) < 1e-3) return { width: '100%', height: '100%' };
  return { width: `${100 / z}%`, height: `${100 / z}%`, transform: `scale(${z})`, transformOrigin: '0 0' };
}

export default function TextView({
  file,
  kind,
  zoom = 1,
  onDownload,
  onSystem,
  onSaved,
}: {
  file: FileRef;
  kind: ViewKind;
  /** The viewer's zoom: the rendered view, the source and the edit field scale with it. */
  zoom?: number;
  onDownload: () => void;
  /** Open it with the system's app (a web page: the browser). */
  onSystem?: () => void;
  onSaved?: (size: number) => void;
}) {
  const key = fileKey(file);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tooLarge, setTooLarge] = useState<{ size: number | null } | null>(overTextCap(file.size) ? { size: file.size ?? null } : null);
  const [mode, setMode] = useState<'rendered' | 'source'>('rendered');
  const [scripts, setScripts] = useState(false);
  // The edit: its text, and the version it started from.
  const [draft, setDraft] = useState<Loaded | null>(() => drafts.get(key) ?? null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [savedNote, setSavedNote] = useState(false);
  const fieldRef = useRef<HTMLTextAreaElement | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await readText(file, TEXT_CAP);
      setLoaded(r);
      return r;
    } catch (e) {
      if (e instanceof TooLargeError) setTooLarge({ size: e.size });
      else setError(e instanceof Error ? e.message : String(e));
      return null;
    }
  }, [file.ws, file.kind, file.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (tooLarge == null) void load();
  }, [load]); // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = !!draft && !!loaded && draft.text !== loaded.text;
  // Keep the edit for this session when the viewer goes (a pane closed, another file opened).
  useEffect(() => {
    if (draft && (!loaded || draft.text !== loaded.text)) drafts.set(key, draft);
    else drafts.delete(key);
  }, [key, draft, loaded]);
  useEffect(() => {
    if (!dirty) return;
    dirtyNow.add(key);
    // Leaving the page (a reload, a browser tab or popup closing) or closing a desktop window asks.
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onUnload);
    const offGuard = onCloseGuard(() => confirmDialog(`Close this window and lose your unsaved edits to ${file.name}?`));
    return () => {
      dirtyNow.delete(key);
      window.removeEventListener('beforeunload', onUnload);
      offGuard();
    };
  }, [dirty, key]);

  const startEdit = () => {
    if (!loaded) return;
    setDraft({ text: loaded.text, version: loaded.version });
    setSaveError(null);
    setConflict(false);
    requestAnimationFrame(() => fieldRef.current?.focus());
  };
  const cancel = async () => {
    if (dirty && !(await confirmDialog('Discard your unsaved edits to this file?'))) return;
    setDraft(null);
    setConflict(false);
    setSaveError(null);
  };
  const save = async (over?: string | null) => {
    if (!draft || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const version = await saveText(file, draft.text, over === undefined ? draft.version : over);
      setLoaded({ text: draft.text, version });
      onSaved?.(new Blob([draft.text]).size);
      setDraft(null);
      setConflict(false);
      setSavedNote(true);
      window.setTimeout(() => setSavedNote(false), 2500);
    } catch (e) {
      if (e instanceof ChangedSinceError) setConflict(true);
      else setSaveError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };
  /** The file changed on the host: save mine over it (against its new version). */
  const keepMine = async () => {
    if (saving) return;
    setSaving(true);
    const fresh = await readText(file, TEXT_CAP).catch((e) => {
      setSaveError(e instanceof Error ? e.message : String(e));
      return null;
    });
    setSaving(false);
    if (fresh) await save(fresh.version);
  };
  /** …or drop my edit and show theirs. */
  const takeOther = async () => {
    if (!(await confirmDialog('Drop your edits and show the file as it is now?'))) return;
    setDraft(null);
    setConflict(false);
    await load();
  };

  if (tooLarge != null) {
    return (
      <Notice
        title="Too large to show here"
        line={`${tooLarge.size != null ? `This file is ${fmtSize(tooLarge.size)}; t` : 'T'}he viewer shows text files up to ${fmtSize(TEXT_CAP)}.`}
        onDownload={onDownload}
      />
    );
  }
  if (error) return <Notice title="Couldn’t read this file" line={error} onDownload={onDownload} onRetry={() => void load()} />;
  if (!loaded) return <div className="flex-1 grid place-items-center text-sm text-subtext-0">Loading…</div>;

  const editable = isEditableKind(kind);
  const editing = !!draft;
  const toolbar = (
    <div className="g-bar shrink-0 px-3 py-1.5 min-h-[44px] flex-wrap !gap-2">
      {!editing && (kind === 'markdown' || kind === 'html') && (
        <div className="g-seg" role="group" aria-label="Show">
          <button type="button" className="g-chip" aria-pressed={mode === 'rendered'} onClick={() => setMode('rendered')}>
            {kind === 'html' ? 'Page' : 'Rendered'}
          </button>
          <button type="button" className="g-chip" aria-pressed={mode === 'source'} onClick={() => setMode('source')}>
            Source
          </button>
        </div>
      )}
      {!editing && kind === 'html' && mode === 'rendered' && !SCRIPTS_HERE && (
        <span className="text-xs text-subtext-1 flex items-center gap-2 flex-wrap" data-testid="viewer-no-scripts">
          Scripts don’t run inside the app here: on this system a page’s frame can’t be kept from the app for certain.
          {onSystem && canOpenWithSystem() && (
            <button type="button" onClick={onSystem} className="g-lnk text-xs">
              Open in your browser
            </button>
          )}
        </span>
      )}
      {!editing && kind === 'html' && mode === 'rendered' && SCRIPTS_HERE && (
        <label className="flex items-center gap-2 text-xs text-subtext-1">
          <button
            type="button"
            role="switch"
            aria-checked={scripts}
            aria-label="Run scripts"
            onClick={() => setScripts((s) => !s)}
            className="g-tog"
            data-testid="viewer-run-scripts"
          >
            <span className="g-tog-k" />
          </button>
          Run scripts
        </label>
      )}
      {editing && (
        <span className="text-xs text-subtext-1" data-testid="viewer-unsaved">
          {dirty ? <><span className="text-gold" aria-hidden="true">● </span>Unsaved changes</> : 'No changes yet'}
        </span>
      )}
      {savedNote && !editing && <span className="text-xs text-success" role="status">Saved</span>}
      <span className="flex-1" />
      {editable && !editing && (
        <button type="button" onClick={startEdit} className="g-btn g-btn-sm g-btn-gilt" data-testid="viewer-edit">
          Edit
        </button>
      )}
      {editing && (
        <>
          <button type="button" onClick={() => void cancel()} className="g-btn g-btn-sm g-btn-ghost">
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving || !dirty}
            className="g-btn g-btn-sm g-btn-pri"
            title="Save (⌘/Ctrl+Enter)"
            data-testid="viewer-save"
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
        </>
      )}
    </div>
  );

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {toolbar}
      {kind === 'html' && mode === 'rendered' && !editing && (
        <p className="shrink-0 px-3 py-1.5 text-[11px] text-subtext-0 border-b border-gilt-b bg-mantle">
          {scripts && SCRIPTS_HERE
            ? 'Scripts run for this viewing only, sealed off from Ganban and your sign-in, and can’t fetch from the network.'
            : 'Shown sealed off from Ganban: no scripts, nothing from the network.'}{' '}
          Only this one file shows: the images, styles or pages beside it don’t load.
        </p>
      )}
      {conflict && (
        <div className="shrink-0 px-3 py-2 text-xs bg-warning/10 border-b border-gilt-b flex flex-wrap items-center gap-2" role="alert">
          <span className="flex-1 min-w-[12rem] text-text">This file changed since you opened it.</span>
          <button type="button" onClick={() => void keepMine()} disabled={saving} className="g-btn g-btn-sm g-btn-pri">
            Keep mine
          </button>
          <button type="button" onClick={() => void takeOther()} disabled={saving} className="g-btn g-btn-sm g-btn-ghost">
            Take the other
          </button>
        </div>
      )}
      {saveError && (
        <div className="shrink-0 px-3 py-1.5 text-xs text-error bg-error/10 border-b border-gilt-b" role="alert">
          Not saved: {saveError}
        </div>
      )}
      {editing ? (
        <div className="flex-1 min-h-0 p-3 flex">
          <textarea
            ref={fieldRef}
            value={draft.text}
            onChange={(e) => setDraft({ ...draft, text: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void save();
              }
            }}
            spellCheck={kind === 'markdown'}
            aria-label={`Edit ${file.name}`}
            className="g-field flex-1 min-h-0 w-full resize-none font-mono text-[13px] leading-relaxed"
            style={{ fontSize: `${13 * zoom}px` }}
            data-testid="viewer-field"
          />
        </div>
      ) : kind === 'html' && mode === 'rendered' ? (
        <div className="relative flex-1 min-h-0 overflow-hidden g-paper">
          <iframe
            key={scripts && SCRIPTS_HERE ? 'on' : 'off'}
            title={file.name}
            sandbox={frameSandbox(scripts && SCRIPTS_HERE)}
            srcDoc={frameDoc(loaded.text, scripts && SCRIPTS_HERE)}
            referrerPolicy="no-referrer"
            className="absolute left-0 top-0 border-0 g-paper"
            style={frameScale(zoom)}
            data-testid="viewer-frame"
          />
        </div>
      ) : kind === 'markdown' && mode === 'rendered' ? (
        <ScrollArea className="flex-1">
          <div className="px-5 py-4 g-read" style={{ zoom }} data-testid="viewer-markdown">
            <MarkdownPreview content={loaded.text} className="mx-auto" />
          </div>
        </ScrollArea>
      ) : (
        <ScrollArea className="flex-1" direction={kind === 'text' ? 'vertical' : 'both'}>
          <pre
            className={`px-4 py-3 font-mono text-[12.5px] leading-relaxed text-text ${kind === 'text' ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'}`}
            style={{ zoom }}
            data-testid="viewer-source"
          >
            {loaded.text}
          </pre>
        </ScrollArea>
      )}
    </div>
  );
}
