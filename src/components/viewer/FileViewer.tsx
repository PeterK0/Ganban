// The file viewer: one file, shown inside Ganban by a renderer for its kind (lib/fileView.pure).
// It sits in the side pane (DetailPane's `file` target) or a window of its own
// (windows/FileWindow), and reads the file from its own workspace's host.
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import ScrollArea from '../ScrollArea';
import { HostScope } from '../../lib/hostApi';
import type { FileRef } from '../../lib/openFile';
import { KIND_LABEL, viewKindOf, type ViewKind } from '../../lib/fileView.pure';
import { fmtSize } from '../files/fileKinds';
import { blobUrl, canOpenWithSystem, downloadFile, openWithSystem, watchMediaUrl } from './fileSource';
import { relayMediaUrl } from '../../lib/fileRelay';
import { Notice } from './Notice';
import TextView from './TextView';
import { useViewerZoom, ZoomControl, type ViewerZoom } from './Zoom';
import { clampZoom, wheelZoom } from '../../lib/viewerZoom.pure';

const PdfView = lazy(() => import('./PdfView'));

export default function FileViewer({ file }: { file: FileRef }) {
  const kind = viewKindOf(file.name, file.type);
  const [msg, setMsg] = useState<string | null>(null);
  // The size as listed, then as saved.
  const [size, setSize] = useState(file.size ?? null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const zoom = useViewerZoom(kind, rootRef);
  const z = zoom.zoom === 'fit' ? 1 : zoom.zoom;
  // The viewer takes the focus as it opens, so its keys (the zoom's) work at once and don't
  // reach the page around it.
  useEffect(() => {
    const el = rootRef.current;
    if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
  }, [file.ws, file.kind, file.id]);
  const fail = (e: unknown) => setMsg(e instanceof Error ? e.message : String(e));
  const onDownload = () => {
    setMsg(null);
    void downloadFile(file).catch(fail);
  };
  const onSystem = () => {
    setMsg(null);
    void openWithSystem(file).catch(fail);
  };

  let body: ReactNode;
  switch (kind) {
    case 'markdown':
    case 'text':
    case 'code':
    case 'html':
      body = <TextView file={file} kind={kind} zoom={z} onDownload={onDownload} onSystem={onSystem} onSaved={setSize} />;
      break;
    case 'pdf':
      body = (
        <Suspense fallback={<div className="flex-1 grid place-items-center text-sm text-subtext-0">Loading…</div>}>
          <PdfView file={file} zoom={z} onDownload={onDownload} onSystem={onSystem} />
        </Suspense>
      );
      break;
    case 'image':
      body = <ImageView file={file} z={zoom} onDownload={onDownload} onSystem={onSystem} />;
      break;
    case 'video':
    case 'audio':
      body = <MediaView file={file} kind={kind} onDownload={onDownload} onSystem={onSystem} />;
      break;
    default:
      body = (
        <Notice
          icon="📎"
          title="No preview for this kind of file"
          line={[file.type || 'Unknown type', file.size != null ? fmtSize(file.size) : null].filter(Boolean).join(' · ')}
          onDownload={onDownload}
          onSystem={onSystem}
        />
      );
  }

  return (
    <HostScope ws={file.ws}>
      <div ref={rootRef} tabIndex={-1} className="h-full min-h-0 flex flex-col focus:outline-none" data-testid="file-viewer" data-kind={kind}>
        <div className="shrink-0 flex items-center gap-2 px-3 py-1.5 border-b border-gilt-b text-xs text-subtext-0">
          <span className="flex-1 min-w-0 truncate">
            {KIND_LABEL[kind]}
            {size != null ? ` · ${fmtSize(size)}` : ''}
          </span>
          <ZoomControl z={zoom} />
          <button type="button" onClick={onDownload} className="g-lnk text-xs" title={`Download ${file.name}`}>
            Download
          </button>
          {canOpenWithSystem() && (
            <button type="button" onClick={onSystem} className="g-lnk text-xs" title="Open with the system’s app for this kind of file">
              Open with system app
            </button>
          )}
        </div>
        {msg && (
          <div className="shrink-0 px-3 py-1.5 text-xs text-error bg-error/10 border-b border-gilt-b" role="alert">
            {msg}
          </div>
        )}
        {body}
      </div>
    </HostScope>
  );
}

/** The bytes as an object URL for as long as the renderer shows them. */
function useObjectUrl(file: FileRef, load: (f: FileRef) => Promise<{ url: string; release: () => void }>) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    let release: (() => void) | null = null;
    setUrl(null);
    setError(null);
    load(file).then(
      (r) => {
        if (!live) return r.release();
        release = r.release;
        setUrl(r.url);
      },
      (e) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
      release?.();
    };
  }, [file.ws, file.kind, file.id, attempt]); // eslint-disable-line react-hooks/exhaustive-deps
  return { url, error, retry: () => setAttempt((a) => a + 1) };
}

/** An image: fit to the pane, or zoomed (the viewer's control, the wheel, or + − 0). */
function ImageView({ file, z, onDownload, onSystem }: { file: FileRef; z: ViewerZoom; onDownload: () => void; onSystem: () => void }) {
  const { url, error, retry } = useObjectUrl(file, blobUrl);
  const zoom = z.zoom;
  const [broken, setBroken] = useState(false);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);

  /** The scale "fit" shows at, to zoom on from. */
  z.fitScale.current = () => {
    const box = boxRef.current;
    if (!box || !natural) return 1;
    return Math.min(1, (box.clientWidth - 32) / natural.w, (box.clientHeight - 32) / natural.h);
  };
  // A plain wheel zooms too (the image is what the pane holds), gentler than a pinch; Cmd/Ctrl
  // and the wheel is the viewer's. React's wheel listener is passive, so this one is attached
  // by hand to stop the page scrolling.
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const onWheel = (e: WheelEvent) => {
      if (e.metaKey || e.ctrlKey) return;
      e.preventDefault();
      const cur = z.current();
      z.setZoom(e.deltaMode !== 0 || Math.abs(e.deltaY) >= 50 ? wheelZoom(cur, e, 'image') : clampZoom(cur * Math.exp(-e.deltaY * 0.0025), 'image'));
    };
    box.addEventListener('wheel', onWheel, { passive: false });
    return () => box.removeEventListener('wheel', onWheel);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <Notice icon="🖼️" title="Couldn’t load this image" line={error} onDownload={onDownload} onRetry={retry} />;
  if (broken)
    return <Notice icon="🖼️" title="This image can’t be shown here" line={`${file.type || file.name}: this app can’t draw it.`} onDownload={onDownload} onSystem={onSystem} />;
  const fit = zoom === 'fit';
  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="g-bar shrink-0 px-3 py-1.5 min-h-[44px] !gap-2">
        <button type="button" className="g-chip" aria-pressed={fit} onClick={() => z.setZoom('fit')} title="Fit the pane (0)" data-testid="viewer-fit">
          Fit
        </button>
        <span className="text-xs text-subtext-0 tabular-nums">{natural ? `${natural.w} × ${natural.h}` : ''}</span>
      </div>
      <div
        ref={boxRef}
        tabIndex={0}
        aria-label={`${file.name}: + and − zoom, 0 fits`}
        onKeyDown={(e) => {
          if (e.metaKey || e.ctrlKey || e.altKey) return;
          if (e.key === '+' || e.key === '=') z.step(1);
          else if (e.key === '-') z.step(-1);
          else if (e.key === '0') z.setZoom('fit');
          else return;
          e.preventDefault();
        }}
        className={`flex-1 min-h-0 overflow-auto bg-mantle focus:outline-none ${fit ? 'grid place-items-center p-4' : 'p-4'}`}
      >
        {url ? (
          <img
            src={url}
            alt={file.name}
            draggable={false}
            onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            onError={() => setBroken(true)}
            className={fit ? 'max-w-full max-h-full object-contain' : 'max-w-none mx-auto'}
            style={!fit && natural ? { width: natural.w * (zoom as number), height: natural.h * (zoom as number) } : undefined}
          />
        ) : (
          <span className="text-sm text-subtext-0">Loading…</span>
        )}
      </div>
    </div>
  );
}

const SPEEDS = [0.75, 1, 1.25, 1.5, 2];
/** The largest file the player falls back to holding whole in memory. */
const FALLBACK_CAP = 512 * 1024 * 1024;

/** Video and audio: the platform's own player, with a speed choice. */
function MediaView({ file, kind, onDownload, onSystem }: { file: FileRef; kind: Extract<ViewKind, 'video' | 'audio'>; onDownload: () => void; onSystem: () => void }) {
  // The player streams from a ticket URL (seeking asks the host for ranges); the URL is
  // renewed before its ticket ends. In the desktop app another host's stream goes through the
  // shell's relay first (its own origin may refuse a plain-http host as mixed content), then
  // straight to the host, then, if neither opens, from the whole file in memory.
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [cantPlay, setCantPlay] = useState(false);
  const [speed, setSpeed] = useState(1);
  const ref = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  /** The newest ticket URL, and the one the source now plays (through the relay or not). */
  const latest = useRef<string | null>(null);
  const playing = useRef<string | null>(null);
  /** Where the source comes from now. */
  const via = useRef<'relay' | 'direct' | 'memory'>('direct');
  const loaded = useRef(false);
  const fallback = useRef<{ url: string; release: () => void } | null>(null);
  const [stopped, setStopped] = useState(false);
  const live = useRef(true);
  const urlRef = useRef(url);
  urlRef.current = url;
  /** Play ticket URL `u`, through the relay while that's the way. */
  const play = async (u: string) => {
    const relayed = via.current === 'relay' ? await relayMediaUrl(u).catch(() => null) : null;
    if (!live.current) return;
    if (!relayed) via.current = 'direct';
    playing.current = u;
    setUrl(relayed ?? u);
  };
  useEffect(() => {
    let on = true;
    let started = false;
    live.current = true;
    setUrl(null);
    setError(null);
    setCantPlay(false);
    setStopped(false);
    loaded.current = false;
    via.current = 'direct';
    const stop = watchMediaUrl(
      file,
      (u) => {
        if (!on) return;
        latest.current = u;
        if (started) return; // a renewed one waits for onMediaError
        started = true;
        void relayMediaUrl(u)
          .catch(() => null)
          .then((relayed) => {
            if (!on) return;
            via.current = relayed ? 'relay' : 'direct';
            playing.current = u;
            setUrl(relayed ?? u);
          });
      },
      (e) => on && !loaded.current && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      on = false;
      live.current = false;
      stop();
      fallback.current?.release();
      fallback.current = null;
    };
  }, [file.ws, file.kind, file.id, attempt]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (ref.current) ref.current.playbackRate = speed;
  }, [speed, url]);
  /** Where to carry on once a swapped source has loaded. */
  const resume = useRef<{ at: number; playing: boolean } | null>(null);
  const onLoaded = () => {
    loaded.current = true;
    const r = resume.current;
    const el = ref.current;
    resume.current = null;
    if (!r || !el) return;
    el.currentTime = r.at;
    if (r.playing) void el.play().catch(() => {});
  };
  const onMediaError = () => {
    const el = ref.current;
    if (loaded.current && el && via.current !== 'memory' && latest.current && latest.current !== playing.current) {
      // Its ticket ran out mid-play: carry on from the same place on the renewed URL.
      resume.current = { at: el.currentTime, playing: !el.paused };
      loaded.current = false;
      void play(latest.current);
      return;
    }
    if (loaded.current) {
      setStopped(true); // played, then failed: the file is fine, the connection wasn't
      return;
    }
    if (via.current === 'relay' && latest.current) {
      // The relay didn't open it: straight to the host.
      via.current = 'direct';
      void play(latest.current);
      return;
    }
    if (url && via.current === 'direct' && (file.size ?? 0) <= FALLBACK_CAP) {
      const forUrl = url;
      void blobUrl(file).then(
        (b) => {
          // Still this file, still this source: else drop it.
          if (!live.current || urlRef.current !== forUrl) return b.release();
          fallback.current?.release();
          fallback.current = b;
          via.current = 'memory';
          setUrl(b.url);
        },
        () => live.current && setCantPlay(true),
      );
      return;
    }
    setCantPlay(true);
  };
  const retry = () => setAttempt((a) => a + 1);

  if (error) return <Notice icon={kind === 'video' ? '🎬' : '🎵'} title={`Couldn’t load this ${kind}`} line={error} onDownload={onDownload} onRetry={retry} />;
  if (stopped) return <Notice icon={kind === 'video' ? '🎬' : '🎵'} title="Playback stopped" line="The connection to the host dropped while it played." onDownload={onDownload} onRetry={retry} />;
  if (cantPlay) {
    return (
      <Notice
        icon={kind === 'video' ? '🎬' : '🎵'}
        title={`This ${kind} can’t play here`}
        line={`${file.type || file.name.split('.').pop()?.toUpperCase() || 'This format'} isn’t a format this app plays. Download it, or open it with an app that can.`}
        onDownload={onDownload}
        onSystem={onSystem}
      />
    );
  }
  const media = url
    ? kind === 'video'
      ? <video ref={ref} src={url} controls playsInline preload="metadata" onLoadedMetadata={onLoaded} onError={onMediaError} className="max-w-full max-h-full bg-crust rounded-sm" data-testid="viewer-media" />
      : <audio ref={ref} src={url} controls preload="metadata" onLoadedMetadata={onLoaded} onError={onMediaError} className="w-full max-w-xl" data-testid="viewer-media" />
    : <span className="text-sm text-subtext-0">Loading…</span>;
  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="g-bar shrink-0 px-3 py-1.5 min-h-[44px] !gap-2">
        <span className="text-xs text-subtext-0">Speed</span>
        <div className="g-seg" role="group" aria-label="Speed">
          {SPEEDS.map((s) => (
            <button key={s} type="button" className="g-chip tabular-nums" aria-pressed={speed === s} onClick={() => setSpeed(s)}>
              {s}×
            </button>
          ))}
        </div>
      </div>
      {kind === 'video' ? (
        <div className="flex-1 min-h-0 flex justify-center items-start p-3 bg-mantle">{media}</div>
      ) : (
        <ScrollArea className="flex-1">
          <div className="p-6 grid place-items-center gap-4">
            <div className="text-6xl" aria-hidden="true">
              🎵
            </div>
            <div className="text-sm text-text text-center break-words">{file.name}</div>
            {media}
          </div>
        </ScrollArea>
      )}
    </div>
  );
}
