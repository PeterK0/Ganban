// The top bar's search (the magnifier, ⌘K / Ctrl+K). Typing asks each connected
// workspace's host (`get_search_results`) after a short pause, and the answers show in
// groups: Tasks (the name matched), Descriptions, Comments, Events, Projects. ↑/↓ walk the
// rows across groups, Enter opens one (App's `openResult`: the active workspace's in the search's
// pane, another workspace's at its own place), Esc closes.
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import ScrollArea from './ScrollArea';
import { useAppStore } from '../store/appStore';
import { getActiveWorkspaceId, listWorkspaces, LOCAL_ID } from '../lib/workspaces';
import { wsSearch } from '../lib/workspaceData';
import { moveCursor } from '../lib/composer.pure';
import {
  GROUPS,
  LIMIT,
  SHOWN,
  commentDate,
  latestOnly,
  merge,
  shownRows,
  type GroupKey,
  type Merged,
  type Row,
} from '../lib/search.pure';
import { statusMark } from './taskMarks';
import { projectColorClass } from '../lib/projectColor';
import Marked from './search/Marked';
import { OPEN_SEARCH } from './keyboard/bus';
import type { DetailTarget } from './DetailPane';

/** How long typing pauses before the host is asked. */
const PAUSE_MS = 180;

/** How long one workspace's host may take before the others' answers show without it. */
const HOST_TIMEOUT_MS = 5000;

const SearchIcon = ({ className = 'w-[18px] h-[18px]' }: { className?: string }) => (
  <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
  </svg>
);

const CalendarIcon = () => (
  <svg className="w-3.5 h-3.5 text-subtext-0 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
  </svg>
);

const fmtEventDate = (iso: string) =>
  new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

interface Answer {
  /** The query this answer is for. */
  q: string;
  merged: Merged;
  /** Workspaces that couldn't answer (offline, or a host without the search). */
  failed: string[];
}

/** What a result asks to open: the item (tagged with its workspace, `workspaceId`) and, for a
 * comment hit, the comment to show. Where it opens is the caller's (search.pure `openWhere`). */
export type OpenResult = (target: DetailTarget, opts?: { commentId?: number }) => void;

export default function SearchBar({ onSelectResult }: { onSelectResult?: OpenResult } = {}) {
  const { activeTask } = useAppStore();
  const [query, setQuery] = useState('');
  const [isExpanded, setIsExpanded] = useState(false);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [searching, setSearching] = useState(false);
  const [openGroups, setOpenGroups] = useState<Set<GroupKey>>(new Set());
  const [cursor, setCursor] = useState(0);
  const seq = useRef(latestOnly());
  const searchRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const expand = (delay = 0) => {
    setIsExpanded(true);
    setTimeout(() => inputRef.current?.focus(), delay);
  };
  const close = () => {
    setIsExpanded(false);
    inputRef.current?.blur();
  };

  // Click outside closes.
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) setIsExpanded(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  // ⌘K / Ctrl+K opens.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        expand();
      }
    };
    // `/` with the single-key shortcuts on (components/keyboard).
    const onOpen = () => expand(50);
    window.addEventListener('keydown', onKey);
    window.addEventListener(OPEN_SEARCH, onOpen);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener(OPEN_SEARCH, onOpen);
    };
  }, []);

  // Ask every connected workspace after a pause; only the newest request's answer shows.
  useEffect(() => {
    const q = query.trim();
    const id = seq.current.next();
    if (!q) {
      setAnswer(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    const timer = setTimeout(async () => {
      const active = getActiveWorkspaceId();
      const wss = listWorkspaces()
        .filter((w) => w.id === LOCAL_ID || w.url)
        .sort((a, b) => Number(b.id === active) - Number(a.id === active));
      const answers = await Promise.all(
        wss.map((ws) =>
          Promise.race([
            wsSearch(ws, q, LIMIT),
            // A host that's asleep or gone doesn't hold up the others' answers.
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timed out')), HOST_TIMEOUT_MS)),
          ])
            .then((results) => ({ ws: ws.id, wsLabel: ws.label, results }))
            .catch(() => ({ ws: ws.id, wsLabel: ws.label, results: null }))
        )
      );
      if (!seq.current.isLatest(id)) return;
      const ok = answers.flatMap((a) => (a.results ? [{ ...a, results: a.results }] : []));
      setAnswer({ q, merged: merge(ok), failed: answers.filter((a) => !a.results).map((a) => a.wsLabel) });
      setOpenGroups(new Set());
      setCursor(0);
      setSearching(false);
    }, PAUSE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  const rows: Row[] = answer ? shownRows(answer.merged.groups, openGroups) : [];

  // Keep the cursor's row in view.
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [cursor, openGroups]);

  const open = (row: Row) => {
    if (!answer) return;
    const g = answer.merged.groups;
    if (row.group === 'tasks' || row.group === 'descriptions' || row.group === 'comments') {
      const hit = g[row.group].hits[row.index];
      const commentId = row.group === 'comments' ? g.comments.hits[row.index].comment_id : undefined;
      onSelectResult?.({ kind: 'task', task: hit.task }, { commentId });
    } else if (row.group === 'events') {
      onSelectResult?.({ kind: 'event', event: g.events.hits[row.index].event });
    } else {
      onSelectResult?.({ kind: 'project', project: g.projects.hits[row.index].project });
    }
    close();
    setQuery('');
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setCursor((c) => moveCursor(c, e.key === 'ArrowDown' ? 1 : -1, rows.length));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      // The rows on screen are still the last query's: wait for this one's.
      if (answer?.q !== query.trim()) return;
      const row = rows[cursor];
      if (row) open(row);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  };

  const q = query.trim();
  const panel = isExpanded && q ? (
    <Results
      answer={answer}
      searching={searching}
      query={q}
      rows={rows}
      cursor={cursor}
      openGroups={openGroups}
      listRef={listRef}
      onHover={setCursor}
      onOpen={open}
      onShowAll={(key) => {
        setOpenGroups((s) => new Set(s).add(key));
        inputRef.current?.focus();
      }}
    />
  ) : null;

  const input = (className: string) => (
    <input
      ref={inputRef}
      type="text"
      value={query}
      onChange={(e) => setQuery(e.target.value)}
      onKeyDown={onKeyDown}
      placeholder="Search tasks, comments, events…"
      aria-label="Search"
      // Esc closes the search, as it always has (not "leave the field", components/keyboard).
      data-own-esc
      role="combobox"
      aria-expanded={!!panel}
      aria-controls="search-results"
      aria-activedescendant={rows.length ? `search-row-${cursor}` : undefined}
      className={className}
    />
  );

  // No active task: the field opens leftwards OVER the bar (absolute), so expanding it never
  // changes the top bar's layout or its fit.
  if (!activeTask) {
    return (
      <div ref={searchRef} data-keeps-search-pane className="relative w-9 h-9 shrink-0">
        <div
          className={`absolute right-0 top-0 h-9 flex items-center rounded transition-all duration-300 overflow-hidden ${
            isExpanded ? 'w-80 z-40 bg-base ring-1 ring-inset ring-gilt-a shadow-xl' : 'w-9 hover:bg-surface-0'
          }`}
        >
          <button
            onClick={() => !isExpanded && expand(100)}
            className="w-9 h-9 grid place-items-center flex-shrink-0 text-subtext-1 hover:text-text rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-gold"
            title="Search (⌘K)"
            aria-label="Search"
          >
            <SearchIcon />
          </button>
          {isExpanded &&
            input('flex-1 min-w-0 pr-4 h-9 bg-transparent focus:outline-none text-text placeholder:text-subtext-0 text-sm')}
        </div>
        {panel && <div className="absolute right-0 top-full mt-3 z-50">{panel}</div>}
      </div>
    );
  }

  // An active task in the bar leaves less room: the field drops down under the button.
  return (
    <div ref={searchRef} data-keeps-search-pane className="relative">
      {!isExpanded ? (
        <button onClick={() => expand()} className="g-iconbtn" title="Search (⌘K)" aria-label="Search">
          <SearchIcon />
        </button>
      ) : (
        <div className="absolute right-0 top-full mt-3 z-50 flex flex-col gap-2">
          <div className="g-card g-corners relative p-3 w-[min(32rem,calc(100vw-1rem))]">
            {input(
              'w-full pl-9 pr-3 min-h-[38px] bg-mantle border border-gilt-a rounded focus:outline-none focus:border-gold text-text placeholder:text-subtext-0 text-sm'
            )}
            <SearchIcon className="absolute left-6 top-1/2 -translate-y-1/2 w-4 h-4 text-subtext-0 pointer-events-none" />
          </div>
          {panel}
        </div>
      )}
    </div>
  );
}

function Results({
  answer,
  searching,
  query,
  rows,
  cursor,
  openGroups,
  listRef,
  onHover,
  onOpen,
  onShowAll,
}: {
  answer: Answer | null;
  searching: boolean;
  query: string;
  rows: Row[];
  cursor: number;
  openGroups: Set<GroupKey>;
  listRef: React.RefObject<HTMLDivElement | null>;
  onHover: (i: number) => void;
  onOpen: (row: Row) => void;
  onShowAll: (key: GroupKey) => void;
}) {
  const stale = answer && answer.q !== query;
  let body: ReactElement;
  if (!answer) {
    body = <p className="p-4 text-center text-subtext-0 text-sm">Searching…</p>;
  } else if (rows.length === 0) {
    body = (
      <p className="p-4 text-center text-subtext-0 text-sm">
        {searching ? 'Searching…' : `Nothing found for “${answer.q}”.`}
      </p>
    );
  } else {
    const g = answer.merged.groups;
    let n = -1;
    body = (
      <div role="listbox" id="search-results" aria-label="Search results" className="py-1">
        {GROUPS.filter(({ key }) => g[key].total > 0).map(({ key, label }) => {
          const group = g[key];
          const shown = rows.filter((r) => r.group === key);
          const more = group.total - shown.length;
          return (
            <section key={key} aria-label={label} className="pb-1">
              <h3 className="g-cap px-4 pt-3 pb-1 flex items-center gap-2">
                {label}
                <span className="font-normal tracking-normal normal-case">{group.total}</span>
              </h3>
              {shown.map((row) => {
                n++;
                const i = n;
                return (
                  <ResultRow
                    key={`${key}-${row.index}`}
                    answer={answer}
                    row={row}
                    id={`search-row-${i}`}
                    selected={i === cursor}
                    onHover={() => onHover(i)}
                    onOpen={() => onOpen(row)}
                  />
                );
              })}
              {more > 0 && !openGroups.has(key) && group.hits.length > SHOWN && (
                <button type="button" className="g-lnk text-xs px-4 py-1" onClick={() => onShowAll(key)}>
                  Show all {group.total}
                </button>
              )}
              {openGroups.has(key) && group.total > group.hits.length && (
                <p className="text-xs text-subtext-0 px-4 py-1">
                  The best {group.hits.length} of {group.total}: type more to narrow it.
                </p>
              )}
            </section>
          );
        })}
      </div>
    );
  }
  return (
    <div className="g-card shadow-2xl w-[min(32rem,calc(100vw-1rem))] whitespace-normal">
      {answer && (searching || stale) && rows.length > 0 && (
        <p className="px-4 pt-2 text-xs text-subtext-0" aria-live="polite">
          Searching…
        </p>
      )}
      <ListBox listRef={listRef}>{body}</ListBox>
      {answer && answer.failed.length > 0 && (
        <p className="px-4 py-2 text-xs text-subtext-0 border-t border-gilt-b">
          Couldn't search {answer.failed.join(', ')}: offline, or its host needs an update.
        </p>
      )}
    </div>
  );
}

/** The results' scroller: as tall as its rows, up to 70% of the window (a ScrollArea needs a
 * set height, so the rows are measured). */
function ListBox({ listRef, children }: { listRef: React.RefObject<HTMLDivElement | null>; children: ReactElement }) {
  const contentRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    const fit = () => setHeight(Math.min(el.offsetHeight, Math.round(window.innerHeight * 0.7), 576));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div style={{ height }}>
      <ScrollArea className="h-full" scrollRef={listRef}>
        <div ref={contentRef}>{children}</div>
      </ScrollArea>
    </div>
  );
}

function ResultRow({
  answer,
  row,
  id,
  selected,
  onHover,
  onOpen,
}: {
  answer: Answer;
  row: Row;
  id: string;
  selected: boolean;
  onHover: () => void;
  onOpen: () => void;
}) {
  const g = answer.merged.groups;
  const several = answer.merged.several;
  const where = (project: string, wsLabel: string) => (several ? `${project} · ${wsLabel}` : project);
  let head: ReactElement;
  let sub: ReactElement | null = null;
  let extra: ReactElement | null = null;

  if (row.group === 'tasks') {
    const h = g.tasks.hits[row.index];
    head = (
      <>
        <span className={statusMark(h.task.status)} aria-label={h.task.status} />
        <span className="truncate text-sm text-text">
          <Marked text={h.task.title} marks={h.marks} />
        </span>
        <span className="ml-auto shrink-0 text-xs text-subtext-0 truncate max-w-[40%]">{where(h.project_name, h.wsLabel)}</span>
      </>
    );
  } else if (row.group === 'descriptions' || row.group === 'comments') {
    const h = row.group === 'descriptions' ? g.descriptions.hits[row.index] : g.comments.hits[row.index];
    head = (
      <>
        <span className={statusMark(h.task.status)} aria-label={h.task.status} />
        <span className="truncate text-sm text-text">
          <Marked text={h.task.title} marks={h.name_marks} />
        </span>
        <span className="ml-auto shrink-0 text-xs text-subtext-0 truncate max-w-[40%]">{where(h.project_name, h.wsLabel)}</span>
      </>
    );
    sub = (
      <p className="text-xs text-subtext-1 line-clamp-2 break-words">
        <Marked text={h.snippet} marks={h.marks} />
      </p>
    );
    if (row.group === 'comments') {
      const c = g.comments.hits[row.index];
      extra = (
        <p className="text-[11px] text-subtext-0">
          {c.author ?? 'Someone'} · {commentDate(c.created_at)}
          {c.more > 0 && <span> · +{c.more} more in this task</span>}
        </p>
      );
    }
  } else if (row.group === 'events') {
    const h = g.events.hits[row.index];
    const e = h.event;
    head = (
      <>
        <CalendarIcon />
        <span className="truncate text-sm text-text">
          <Marked text={e.title} marks={h.marks} />
        </span>
        <span className="ml-auto shrink-0 text-xs text-subtext-0">
          {fmtEventDate(e.event_date)}
          {e.start_time ? ` · ${e.start_time}` : ''}
          {several ? ` · ${h.wsLabel}` : ''}
        </span>
      </>
    );
    if (h.snippet) {
      sub = (
        <p className="text-xs text-subtext-1 line-clamp-2 break-words">
          {h.field === 'location' ? '📍 ' : ''}
          <Marked text={h.snippet} marks={h.snippet_marks} />
        </p>
      );
    }
  } else {
    const h = g.projects.hits[row.index];
    head = (
      <>
        <span className={`g-gem ${projectColorClass(h.project)}`} aria-hidden="true" />
        <span className="truncate text-sm text-text">
          <Marked text={h.project.name} marks={h.marks} />
        </span>
        {several && <span className="ml-auto shrink-0 text-xs text-subtext-0">{h.wsLabel}</span>}
      </>
    );
    if (h.snippet) {
      sub = (
        <p className="text-xs text-subtext-1 line-clamp-2 break-words">
          <Marked text={h.snippet} marks={h.snippet_marks} />
        </p>
      );
    }
  }

  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      onMouseEnter={onHover}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onOpen}
      className="g-row !items-start !min-h-0 !gap-1 flex-col mx-1 py-2 cursor-pointer"
    >
      <div className="flex items-center gap-2 w-full min-w-0">{head}</div>
      {sub && <div className="pl-[18px] w-full min-w-0">{sub}</div>}
      {extra && <div className="pl-[18px]">{extra}</div>}
    </div>
  );
}
