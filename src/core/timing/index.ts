// One timing line per /api/deck call and per app shell render (issue 292), so
// production's latency can be measured instead of inferred from local runs
// (the performance audit, issue 281). Server only: it uses Node's
// AsyncLocalStorage.
//
// How it works. The route or layout wraps its work in measure(). That opens a
// run for this request, and everything the work awaits inherits it. The
// database client (src/db/client.ts) and the TMDB module (tmdbGet in
// ../tmdb/http.ts) wrap each request they send in timedWait(), and the deck
// service hands its counts to recordDeckStats() through onStats. The client,
// the TMDB module, and the deck service are each one instance for the whole
// process, shared by every request in flight, so the run is how a query is
// counted for the request that sent it. When the work settles, the run prints
// one line, in a `finally`, so a throw prints it too. Outside a run (scripts,
// crons, tests, every other route) the hooks do nothing.
//
// What "ms waiting" means. dbMs and tmdbMs are wall-clock time during which at
// least one request of that kind was in flight, not a sum of each request's
// time: ten queries in parallel for 50 ms count 50, not 500. So neither can
// exceed ms. The two can overlap each other, so dbMs + tmdbMs can exceed ms.
// - dbMs: each Neon HTTP query, from sending it until its response headers
//   arrive (the driver reads the short body after that, uncounted). The TMDB
//   cache's reads are queries, so they count here, never in tmdbMs. On the
//   deck its writes land after the response (issue 291), after the line is
//   printed, so a deck line counts none of them.
//   Queries over Neon's WebSocket Pool (withTransaction) are not counted; the
//   deck and the shell send none.
// - tmdbMs: each request to TMDB's API, body read and any retry with its
//   backoff wait included (a wait TMDB asked for is time spent on TMDB).
// - tmdbMisses: those requests sent (retries of one request count once). A
//   title's details and its providers are cached apart, so one title can cost
//   a request for each, and the count can exceed the deck's lookups.
// - A query is counted for the run that sent it. The session read is memoized
//   per request and shared by the shell layout and the page, which render in
//   parallel: its queries land in the shell line only when the layout asked
//   first.
//
// What the line never holds: a user id, email, username, session, cookie, URL,
// cursor, or shuffle seed (the cursor carries a fingerprint of the user id).
// timingLine() builds it from numbers alone, and its test pins the exact keys.
// Printing is one synchronous console.log of a string: nothing is awaited.

import { AsyncLocalStorage } from "node:async_hooks";
import type { DeckStats } from "../deck-service/types";

/** What a line measures: one /api/deck call, or one render of the app shell layout. */
export type TimedRoute = "deck" | "shell";

/** The fixed name every timing line carries, to find them in the logs. */
export const TIMING_EVENT = "potato.timing";

/** One timing line, before it is printed. Numbers only, besides the event and route names. */
export interface TimingLine {
  event: typeof TIMING_EVENT;
  route: TimedRoute;
  /** The HTTP status the route answered, or null (the shell, or a throw). */
  status: number | null;
  /** True when the work threw. */
  threw: boolean;
  ms: number;
  dbMs: number;
  dbQueries: number;
  tmdbMs: number;
  tmdbMisses: number;
  /** From the deck service's onStats: TMDB list and details lookups, cache hits included. Null when it reported none. */
  listLookups: number | null;
  detailLookups: number | null;
}

type WaitKind = "db" | "tmdb";

interface Wait {
  inFlight: number;
  since: number;
  ms: number;
  count: number;
}

interface Run {
  now: () => number;
  waits: Record<WaitKind, Wait>;
  deck: Pick<DeckStats, "listLookups" | "detailLookups"> | null;
}

const runs = new AsyncLocalStorage<Run>();

export interface MeasureOptions<T> {
  /** The HTTP status to report for the work's result. */
  status?: (result: T) => number;
  /** Milliseconds from any fixed origin. Tests pass a fake clock. */
  now?: () => number;
  /** Where the line goes. Tests pass a collector. */
  log?: (line: string) => void;
}

/** Runs `work` as one timed run and prints its line when it settles, whether it resolves or throws. */
export async function measure<T>(route: TimedRoute, work: () => Promise<T>, options: MeasureOptions<T> = {}): Promise<T> {
  const now = options.now ?? (() => performance.now());
  const run: Run = { now, waits: { db: newWait(), tmdb: newWait() }, deck: null };
  const start = now();
  let status: number | null = null;
  let threw = false;
  try {
    const result = await runs.run(run, work);
    if (options.status) status = options.status(result);
    return result;
  } catch (err) {
    threw = true;
    throw err;
  } finally {
    try {
      (options.log ?? console.log)(JSON.stringify(timingLine(route, run, now() - start, status, threw)));
    } catch {
      // A timing line must never fail the request.
    }
  }
}

/** Times one database query or TMDB request for the current run. Outside a run, it only runs `send`. */
export async function timedWait<T>(kind: WaitKind, send: () => Promise<T>): Promise<T> {
  const run = runs.getStore();
  if (!run) return send();
  const wait = run.waits[kind];
  wait.count++;
  if (wait.inFlight++ === 0) wait.since = run.now();
  try {
    return await send();
  } finally {
    if (--wait.inFlight === 0) wait.ms += run.now() - wait.since;
  }
}

/** The deck service's onStats: keeps its lookup counts for the current run's line. Outside a run, nothing. */
export function recordDeckStats(stats: DeckStats): void {
  const run = runs.getStore();
  if (run) run.deck = { listLookups: stats.listLookups, detailLookups: stats.detailLookups };
}

function newWait(): Wait {
  return { inFlight: 0, since: 0, ms: 0, count: 0 };
}

/** A wait still in flight when the work settled (a request the work stopped waiting for) counts up to now. */
function waitedMs(wait: Wait, now: number): number {
  return wait.ms + (wait.inFlight > 0 ? now - wait.since : 0);
}

function timingLine(route: TimedRoute, run: Run, totalMs: number, status: number | null, threw: boolean): TimingLine {
  const end = run.now();
  return {
    event: TIMING_EVENT,
    route,
    status,
    threw,
    ms: Math.round(totalMs),
    dbMs: Math.round(waitedMs(run.waits.db, end)),
    dbQueries: run.waits.db.count,
    tmdbMs: Math.round(waitedMs(run.waits.tmdb, end)),
    tmdbMisses: run.waits.tmdb.count,
    listLookups: run.deck?.listLookups ?? null,
    detailLookups: run.deck?.detailLookups ?? null,
  };
}
