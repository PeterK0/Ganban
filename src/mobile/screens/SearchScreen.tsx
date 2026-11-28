// More › Search on the phone: the same host search as the desktop's top bar
// (`get_search_results`), in the same groups.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { searchAll } from "../../lib/api";
import { GROUPS, LIMIT, SHOWN, commentDate, latestOnly, shownRows, type GroupKey, type SearchResults } from "../../lib/search.pure";
import { statusMark } from "../../components/taskMarks";
import Marked from "../../components/search/Marked";
import { useNav } from "../nav";
import { focusComment } from "../../lib/focusComment";
import { Chevron, Screen, SectionHeader, Spinner } from "../ui";
import ProjectDetailScreen from "./ProjectDetailScreen";
import TaskDetailScreen from "./TaskDetailScreen";
import { EventDetailScreen } from "./CalendarScreen";

const PAUSE_MS = 250;

function Row({ head, sub, meta, onClick }: { head: ReactNode; sub?: ReactNode; meta?: ReactNode; onClick: () => void }) {
  return (
    <button onClick={onClick} className="w-full flex items-center gap-3 px-4 py-2.5 min-h-[56px] text-left border-b border-gilt-b active:bg-surface-0">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 min-w-0 text-[15px] font-medium text-text">{head}</div>
        {sub && <div className="text-[13px] text-subtext-1 line-clamp-2 break-words mt-0.5">{sub}</div>}
        {meta && <div className="text-[12px] gm-mut truncate mt-0.5">{meta}</div>}
      </div>
      <Chevron />
    </button>
  );
}

export default function SearchScreen() {
  const nav = useNav();
  const [q, setQ] = useState("");
  const [answer, setAnswer] = useState<{ q: string; results: SearchResults } | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<GroupKey>>(new Set());
  const seq = useRef(latestOnly());

  const run = (query: string, id: number) =>
    searchAll(query, LIMIT)
      .then((results) => {
        if (!seq.current.isLatest(id)) return;
        setAnswer({ q: query, results });
        setOpen(new Set());
        setError(null);
      })
      .catch((e) => seq.current.isLatest(id) && setError(String(e?.message ?? e)))
      .finally(() => seq.current.isLatest(id) && setSearching(false));

  useEffect(() => {
    const query = q.trim();
    const id = seq.current.next();
    setError(null);
    if (!query) {
      setAnswer(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    const timer = setTimeout(() => run(query, id), PAUSE_MS);
    return () => clearTimeout(timer);
  }, [q]);

  // After an edit in a detail screen, search again so the rows stay true.
  const reload = () => {
    const query = q.trim();
    if (query) run(query, seq.current.next());
  };

  const r = answer?.results;
  const rows = r ? shownRows(r, open) : [];

  return (
    <Screen title="Search" onBack={nav.pop}>
      <div className="p-3 sticky top-0 bg-mantle border-b border-gilt-b z-10">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          autoFocus
          placeholder="Search tasks, comments, events…"
          aria-label="Search"
          className="g-field gm-field"
        />
      </div>

      {error ? (
        <p className="px-4 py-6 text-sm text-error text-center">Search failed: {error}</p>
      ) : !q.trim() ? (
        <p className="px-4 py-6 text-sm gm-mut text-center">Type to search task names, descriptions, comments, events and projects.</p>
      ) : !r || (searching && rows.length === 0) ? (
        <Spinner />
      ) : rows.length === 0 ? (
        <p className="px-4 py-6 text-sm gm-mut text-center">Nothing found for “{answer.q}”.</p>
      ) : (
        <div className="pb-8">
          {searching && <p className="px-4 pt-2 text-xs gm-mut">Searching…</p>}
          {GROUPS.filter(({ key }) => r[key].total > 0).map(({ key, label }) => (
            <section key={key} aria-label={label}>
              <SectionHeader right={<span className="text-xs gm-mut">{r[key].total}</span>}>{label}</SectionHeader>
              {rows
                .filter((row) => row.group === key)
                .map(({ index: i }) => {
                  if (key === "tasks") {
                    const h = r.tasks.hits[i];
                    return (
                      <Row
                        key={`t${i}`}
                        head={<><span className={statusMark(h.task.status)} aria-label={h.task.status} /><span className="truncate"><Marked text={h.task.title} marks={h.marks} /></span></>}
                        meta={h.project_name}
                        onClick={() => nav.push(<TaskDetailScreen task={h.task} onChanged={reload} />)}
                      />
                    );
                  }
                  if (key === "descriptions" || key === "comments") {
                    const h = key === "descriptions" ? r.descriptions.hits[i] : r.comments.hits[i];
                    const c = key === "comments" ? r.comments.hits[i] : null;
                    return (
                      <Row
                        key={`${key}${i}`}
                        head={<><span className={statusMark(h.task.status)} aria-label={h.task.status} /><span className="truncate"><Marked text={h.task.title} marks={h.name_marks} /></span></>}
                        sub={<Marked text={h.snippet} marks={h.marks} />}
                        meta={
                          c
                            ? `${c.author ?? "Someone"} · ${commentDate(c.created_at)} · ${h.project_name}${c.more > 0 ? ` · +${c.more} more in this task` : ""}`
                            : h.project_name
                        }
                        onClick={() => {
                          nav.push(<TaskDetailScreen task={h.task} onChanged={reload} />);
                          if (c) focusComment(h.task.id, c.comment_id);
                        }}
                      />
                    );
                  }
                  if (key === "events") {
                    const h = r.events.hits[i];
                    return (
                      <Row
                        key={`e${i}`}
                        head={<span className="truncate"><Marked text={h.event.title} marks={h.marks} /></span>}
                        sub={h.snippet ? <Marked text={h.snippet} marks={h.snippet_marks} /> : undefined}
                        meta={new Date(h.event.event_date).toLocaleDateString()}
                        onClick={() => nav.push(<EventDetailScreen event={h.event} onChanged={reload} />)}
                      />
                    );
                  }
                  const h = r.projects.hits[i];
                  return (
                    <Row
                      key={`p${i}`}
                      head={<span className="truncate"><Marked text={h.project.name} marks={h.marks} /></span>}
                      sub={h.snippet ? <Marked text={h.snippet} marks={h.snippet_marks} /> : undefined}
                      onClick={() => nav.push(<ProjectDetailScreen project={h.project} onChanged={reload} />)}
                    />
                  );
                })}
              {!open.has(key) && r[key].hits.length > SHOWN && (
                <button className="g-lnk text-sm px-4 min-h-[44px]" onClick={() => setOpen((s) => new Set(s).add(key))}>
                  Show all {r[key].total}
                </button>
              )}
            </section>
          ))}
        </div>
      )}
    </Screen>
  );
}
