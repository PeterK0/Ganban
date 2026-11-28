import { useEffect, useState } from 'react';
import { DaemonError, getHostStats, hasDaemon, listActiveOracleRuns, type HostStats } from './daemon';

/**
 * Shared, polite polling for the host's live state. Each piece of state is
 * fetched by ONE poller no matter how many components show it (the header
 * chip and the Bridge used to poll the same endpoints side by side), at the
 * fastest rate any visible subscriber asked for:
 *
 * - paused while the window is hidden (and caught up when it shows again);
 * - after an owner-only refusal (401/403 — a member's client) it stops for
 *   10 minutes instead of retrying every few seconds forever;
 * - `adapt` lets a poller speed up only while something is happening
 *   (active runs: 20 s idle → 2.5 s while a run is live).
 */
class SharedPoll<T> {
  private subs = new Map<number, { ms: number; cb: (v: T) => void; more: boolean }>();
  private seq = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private last: T | undefined;
  private lastAt = 0;
  private deniedUntil = 0;
  private inflight: Promise<void> | null = null;
  /** Whether the last fetch asked for `more` (see subscribe). */
  private lastMore = false;

  constructor(
    private fetcher: (more: boolean) => Promise<T>,
    private adapt?: (last: T | undefined, ms: number) => number
  ) {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') this.clear();
        else this.schedule();
      });
    }
  }

  /** `more`: this subscriber shows something the fetcher only fetches on request
   * (the host's GPU figure). A new one fetches at once if the last fetch lacked it. */
  subscribe(ms: number, cb: (v: T) => void, more = false): () => void {
    const id = ++this.seq;
    this.subs.set(id, { ms, cb, more });
    if (this.last !== undefined) cb(this.last);
    const pending = this.inflight;
    if (more && pending) {
      // The fetch on its way may lack it: fetch again once it's back, if so.
      void pending.then(() => (this.lastMore || !this.subs.has(id) ? undefined : this.tick()));
    } else if (more && !this.lastMore && this.lastAt > 0) void this.tick();
    else this.schedule();
    return () => {
      this.subs.delete(id);
      this.schedule();
    };
  }

  /** Fetch now (e.g. right after starting a run), then resume the cadence. */
  refresh(): Promise<void> {
    return this.tick();
  }

  private interval(): number | null {
    if (this.subs.size === 0 || Date.now() < this.deniedUntil) return null;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return null;
    let ms = Math.min(...[...this.subs.values()].map((s) => s.ms));
    if (this.adapt) ms = this.adapt(this.last, ms);
    return ms;
  }

  private clear() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule() {
    this.clear();
    const ms = this.interval();
    if (ms == null) {
      // Denied: look again when the back-off ends (if anyone still cares).
      if (this.subs.size && Date.now() < this.deniedUntil) {
        this.timer = setTimeout(() => this.schedule(), this.deniedUntil - Date.now());
      }
      return;
    }
    const due = Math.max(0, ms - (Date.now() - this.lastAt));
    this.timer = setTimeout(() => void this.tick(), due);
  }

  private tick(): Promise<void> {
    if (this.inflight) return this.inflight;
    this.clear();
    if (!hasDaemon()) {
      this.schedule();
      return Promise.resolve();
    }
    const more = [...this.subs.values()].some((s) => s.more);
    this.inflight = this.fetcher(more)
      .then((v) => {
        this.lastMore = more;
        this.last = v;
        this.lastAt = Date.now();
        for (const s of this.subs.values()) s.cb(v);
      })
      .catch((e) => {
        this.lastAt = Date.now(); // a failure waits a full interval too
        if (e instanceof DaemonError && (e.status === 401 || e.status === 403)) {
          this.deniedUntil = Date.now() + 10 * 60_000;
        }
      })
      .finally(() => {
        this.inflight = null;
        this.schedule();
      });
    return this.inflight;
  }
}

export type ActiveRuns = Awaited<ReturnType<typeof listActiveOracleRuns>>;

const activeRuns = new SharedPoll<ActiveRuns>(listActiveOracleRuns, (last, ms) =>
  last && Object.keys(last).length > 0 ? Math.min(ms, 2500) : ms
);

/** The host's in-flight agent runs. `ms` = how fresh you need it while idle;
 * any live run speeds everyone up to 2.5 s until it ends. */
export function useActiveRuns(ms: number, onUpdate?: (runs: ActiveRuns) => void): ActiveRuns {
  const [runs, setRuns] = useState<ActiveRuns>({});
  useEffect(
    () =>
      activeRuns.subscribe(ms, (r) => {
        setRuns(r);
        onUpdate?.(r);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ms]
  );
  return runs;
}

/** Look now — call right after starting or cancelling a run. */
export const refreshActiveRuns = () => activeRuns.refresh();

// The live tiles only need `now` + counters; the 8-hour series is fetched
// separately, rarely (see useHostHistory).
// The GPU figure costs the host a program start, so it's read only while a view
// that shows it is open (`gpu`), never for the header chip's colour alone.
const hostNow = new SharedPoll<HostStats>((gpu) => getHostStats({ history: false, gpu }));

/** Live host vitals + traffic (owner-only; quietly absent for members). `gpu`:
 * this view shows the GPU figure, so keep it fresh. */
export function useHostStats(ms: number, gpu = false): HostStats | null {
  const [stats, setStats] = useState<HostStats | null>(null);
  useEffect(() => hostNow.subscribe(ms, setStats, gpu), [ms, gpu]);
  return stats;
}

const hostHistory = new SharedPoll<HostStats>(() => getHostStats({ history: true }));

/** The 8-hour series behind the charts — sampled every 30 s on the host, so
 * once a minute is plenty. */
export function useHostHistory(): HostStats['history'] {
  const [h, setH] = useState<HostStats['history']>([]);
  useEffect(() => hostHistory.subscribe(60_000, (s) => setH(s.history)), []);
  return h;
}
