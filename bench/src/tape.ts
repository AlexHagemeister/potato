// The TMDB tape: a recording of TMDB's answers, on disk outside the repo, that
// the bench replays offline.
//
// The bench runs the app's own TMDB client (src/core/tmdb) with a fetch that
// goes through the tape, so offline and live see the same requests and the
// same normalized shapes. In record mode a request the tape lacks goes to TMDB
// (throttled, 429-aware) and its answer is kept; in replay mode a miss throws
// and is counted. Only the status and body are kept, never request headers
// (the token travels there).
//
// TMDB's terms allow caching for at most 6 months. The tape notes the date of
// its first recording; `bench:fetch` and `bench:eval` refuse a tape older than
// TAPE_MAX_AGE_DAYS, and the data directory's README says to delete it.

import { AsyncLocalStorage } from "node:async_hooks";
import { Database } from "bun:sqlite";
import { writeFileSync } from "node:fs";
import { TMDB_API_BASE } from "../../src/core/tmdb/constants";
import type { FetchFn } from "../../src/core/tmdb/http";
import { dataPath } from "./paths";

/** TMDB's terms: cached content may be kept at most 6 months. The bench stops using a tape a little before that. */
export const TAPE_MAX_AGE_DAYS = 170;

export interface TapeStats {
  hits: number;
  misses: number;
  recorded: number;
  rateLimited: number;
}

/**
 * Per-user miss counting. The deck service skips a stream whose list is missing (as the app skips a failed
 * stream), so a miss can thin one user's deck without failing it. Scoring runs each user inside
 * `missScope.run({ misses: 0 }, ...)` and reads the count after, so the report can say whose decks were thinner.
 */
export const missScope = new AsyncLocalStorage<{ misses: number }>();

export class Tape {
  readonly db: Database;
  readonly stats: TapeStats = { hits: 0, misses: 0, recorded: 0, rateLimited: 0 };
  private readonly getStmt;
  private readonly putStmt;

  constructor(file = dataPath("tmdb-tape", "tape.sqlite")) {
    this.db = new Database(file, { create: true });
    this.db.exec("PRAGMA journal_mode = WAL");
    // Two bench processes may share the tape (a fetch and an accounts run): wait for the other writer.
    this.db.exec("PRAGMA busy_timeout = 30000");
    this.db.exec("CREATE TABLE IF NOT EXISTS responses (path TEXT PRIMARY KEY, status INTEGER NOT NULL, body TEXT, fetched_at TEXT NOT NULL)");
    this.db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    this.db.exec("CREATE TABLE IF NOT EXISTS titles (key TEXT PRIMARY KEY, json TEXT, fetched_at TEXT NOT NULL)");
    this.getStmt = this.db.prepare<{ status: number; body: string | null }, [string]>("SELECT status, body FROM responses WHERE path = ?");
    this.putStmt = this.db.prepare("INSERT OR REPLACE INTO responses (path, status, body, fetched_at) VALUES (?, ?, ?, ?)");
    writeReadme();
  }

  /** When the first response was recorded, or null for an empty tape. */
  firstRecorded(): Date | null {
    const row = this.db.prepare<{ value: string }, []>("SELECT value FROM meta WHERE key = 'first_recorded'").get();
    return row ? new Date(row.value) : null;
  }

  /** Throws when the tape is older than TMDB's terms allow the bench to use. */
  assertFresh(now = new Date()): void {
    const first = this.firstRecorded();
    if (first === null) return;
    const days = (now.getTime() - first.getTime()) / 86_400_000;
    if (days > TAPE_MAX_AGE_DAYS) {
      throw new Error(
        `The TMDB tape was first recorded ${first.toISOString().slice(0, 10)}, ${Math.floor(days)} days ago. TMDB's terms allow caching for at most 6 months: delete ${dataPath("tmdb-tape")} and record again.`,
      );
    }
  }

  get(path: string): { status: number; body: string | null } | null {
    return this.getStmt.get(path) ?? null;
  }

  put(path: string, status: number, body: string | null): void {
    const now = new Date().toISOString();
    this.db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('first_recorded', ?)").run(now);
    this.putStmt.run(path, status, body, now);
    this.stats.recorded++;
  }

  /** A compact per-title record the bench derives (details, credits, keywords). */
  getTitle(key: string): unknown | undefined {
    const row = this.db.prepare<{ json: string | null }, [string]>("SELECT json FROM titles WHERE key = ?").get(key);
    if (!row) return undefined;
    return row.json === null ? null : JSON.parse(row.json);
  }

  putTitle(key: string, value: unknown): void {
    const now = new Date().toISOString();
    this.db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('first_recorded', ?)").run(now);
    this.db.prepare("INSERT OR REPLACE INTO titles (key, json, fetched_at) VALUES (?, ?, ?)").run(key, value === null ? null : JSON.stringify(value), now);
  }

  allTitles(): Map<string, unknown> {
    const out = new Map<string, unknown>();
    for (const row of this.db.prepare<{ key: string; json: string | null }, []>("SELECT key, json FROM titles").iterate()) {
      out.set(row.key, row.json === null ? null : JSON.parse(row.json));
    }
    return out;
  }
}

/** The tape key for a TMDB URL: its path and sorted query, as the client builds it. */
export function tapePath(url: string): string {
  if (!url.startsWith(TMDB_API_BASE)) throw new Error(`not a TMDB API URL: ${url}`);
  return url.slice(TMDB_API_BASE.length);
}

export class FixtureMiss extends Error {
  constructor(readonly path: string) {
    super(`no recorded TMDB answer for ${path} (run bench:fetch)`);
    this.name = "FixtureMiss";
  }
}

/** A polite throttle: at most `perSecond` requests started per second, `concurrency` in flight. */
export function throttle(perSecond: number, concurrency: number) {
  let next = 0;
  let inFlight = 0;
  const waiting: (() => void)[] = [];
  let pausedUntil = 0;
  return {
    /** Pause every request (a 429 told us to back off). */
    pause(ms: number) {
      pausedUntil = Math.max(pausedUntil, Date.now() + ms);
    },
    async run<T>(fn: () => Promise<T>): Promise<T> {
      if (inFlight >= concurrency) await new Promise<void>((r) => waiting.push(r));
      inFlight++;
      try {
        const now = Date.now();
        const at = Math.max(now, next, pausedUntil);
        next = at + 1000 / perSecond;
        if (at > now) await new Promise((r) => setTimeout(r, at - now));
        return await fn();
      } finally {
        inFlight--;
        waiting.shift()?.();
      }
    },
  };
}

export type TapeMode = "record" | "replay";

/**
 * A fetch for the app's TMDB client that answers from the tape. In record mode a miss goes to TMDB and is kept
 * (200 and 404 only; a 429 waits for Retry-After and tries again; other errors pass through unrecorded).
 */
export function tapeFetch(tape: Tape, mode: TapeMode, limiter: Limiter = throttle(20, 6)): FetchFn {
  const live = politeFetch(limiter, () => tape.stats.rateLimited++);
  return async (input, init) => {
    const path = tapePath(input);
    const hit = tape.get(path);
    if (hit) {
      tape.stats.hits++;
      return new Response(hit.body, { status: hit.status, headers: { "content-type": "application/json" } });
    }
    if (mode === "replay") {
      tape.stats.misses++;
      const scope = missScope.getStore();
      if (scope) scope.misses++;
      throw new FixtureMiss(path);
    }
    const res = await live(input, init);
    if (res.status === 200 || res.status === 404) {
      const body = await res.text();
      tape.put(path, res.status, res.status === 200 ? body : null);
      return new Response(res.status === 200 ? body : null, { status: res.status, headers: { "content-type": "application/json" } });
    }
    return res;
  };
}

export type Limiter = ReturnType<typeof throttle>;

/**
 * A throttled, 429-aware fetch to TMDB that keeps nothing. A 429 pauses every request for Retry-After and tries
 * again. The client's per-attempt timeout signal is left off: a throttled wait is not TMDB being slow.
 */
export function politeFetch(limiter: Limiter, onRateLimited: () => void = () => {}): FetchFn {
  return async (input, init) => {
    for (let attempt = 0; ; attempt++) {
      const res = await limiter.run(() => fetch(input, { headers: init?.headers, signal: AbortSignal.timeout(20_000) }));
      if (res.status === 429 && attempt < 8) {
        onRateLimited();
        const wait = Math.max(1, Number(res.headers.get("retry-after")) || 2) * 1000;
        limiter.pause(wait);
        await res.body?.cancel();
        continue;
      }
      return res;
    }
  };
}

function writeReadme(): void {
  writeFileSync(
    dataPath("README.md"),
    `# Potato bench data (local only, never commit)

This directory holds the offline For You bench's inputs (issue 284): the public
ratings datasets, the users prepared from them, and a recording of TMDB answers
(tmdb-tape/tape.sqlite). Nothing here goes into git or any database.

- **TMDB tape.** TMDB's API terms allow caching its content for at most 6 months.
  The tape's first recording date is in its \`meta\` table (key first_recorded);
  the bench refuses a tape older than ${TAPE_MAX_AGE_DAYS} days. Delete
  \`tmdb-tape/\` by then, or record afresh.
- **Datasets.** Letterboxd (CC BY-NC 4.0), MovieLens 32M (research use only) and
  the Trakt users dataset. Used on this laptop only, for tuning. Trakt usernames
  are never read; \`trakt/stripped.parquet\` holds only titles, ratings and times.
`,
  );
}
