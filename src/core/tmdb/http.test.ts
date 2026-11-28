// tmdbGet's overall deadline (issue 108). These call tmdbGet directly with a
// clock that moves: every sleep and every simulated response time advances it,
// so the deadline is measured the way it runs in production.

import { describe, expect, test } from "bun:test";
import {
  TMDB_BASE_BACKOFF_MS,
  TMDB_MIN_ATTEMPT_MS,
  TMDB_REQUEST_DEADLINE_MS,
  TMDB_REQUEST_TIMEOUT_MS,
} from "./constants";
import { tmdbGet, TmdbError, type FetchFn, type TmdbHttpOptions } from "./http";

type Step = { status: number; headers?: Record<string, string>; body?: unknown; latencyMs?: number } | "reset";

/** A fake TMDB: each call takes the next step (the last one repeats) and advances the clock by its latency. */
function harness(steps: Step[], overrides: Partial<TmdbHttpOptions> = {}) {
  const clock = { ms: 1_000_000 };
  const start = clock.ms;
  const sleeps: number[] = [];
  const callTimes: number[] = [];
  const fetch: FetchFn = async () => {
    const step = steps[Math.min(callTimes.length, steps.length - 1)];
    callTimes.push(clock.ms - start);
    if (step === "reset") throw new TypeError("fetch failed");
    clock.ms += step.latencyMs ?? 0;
    return new Response(step.body === undefined ? JSON.stringify({ status_code: step.status }) : JSON.stringify(step.body), {
      status: step.status,
      headers: step.headers,
    });
  };
  const opts: TmdbHttpOptions = {
    token: "t",
    fetch,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock.ms += ms;
    },
    now: () => clock.ms,
    ...overrides,
  };
  return { opts, sleeps, callTimes, elapsed: () => clock.ms - start };
}

const failure = (p: Promise<unknown>) => p.then(() => { throw new Error("expected tmdbGet to fail"); }, (e: unknown) => e as TmdbError);

describe("tmdbGet deadline", () => {
  test("the constants leave room for one retry after an attempt that times out", () => {
    expect(TMDB_REQUEST_TIMEOUT_MS + TMDB_BASE_BACKOFF_MS + TMDB_MIN_ATTEMPT_MS).toBeLessThanOrEqual(TMDB_REQUEST_DEADLINE_MS);
  });

  test("a request that always fails fast gives up within the deadline", async () => {
    const h = harness([{ status: 503 }]);
    const err = await failure(tmdbGet(h.opts, "/movie/603/watch/providers"));
    expect(err).toBeInstanceOf(TmdbError);
    expect(err.status).toBe(503);
    expect(h.elapsed()).toBeLessThanOrEqual(TMDB_REQUEST_DEADLINE_MS);
    // 0, 0.5 s, 1.5 s; a third retry after a 2 s wait would leave less than a full attempt before 3.5 s.
    expect(h.callTimes).toEqual([0, 500, 1500]);
    expect(h.sleeps).toEqual([500, 1000]);
    expect(err.message).toContain("after 3 attempts");
  });

  test("a network error that never heals gives up within the deadline", async () => {
    const h = harness(["reset"]);
    const err = await failure(tmdbGet(h.opts, "/movie/603"));
    expect(err.status).toBe(0);
    expect(h.elapsed()).toBeLessThanOrEqual(TMDB_REQUEST_DEADLINE_MS);
    expect(h.callTimes).toHaveLength(3);
  });

  test("time spent waiting on slow failures counts toward the deadline", async () => {
    const h = harness([{ status: 502, latencyMs: 1200 }]);
    const err = await failure(tmdbGet(h.opts, "/movie/603"));
    expect(err.status).toBe(502);
    // 0 to 1.2 s, wait 0.5 s, 1.7 to 2.9 s; another 1 s wait plus an attempt would pass 3.5 s.
    expect(h.callTimes).toEqual([0, 1700]);
    expect(h.elapsed()).toBe(2900);
  });

  test("one transient failure still succeeds", async () => {
    const h = harness([{ status: 503 }, { status: 200, body: { id: 603 } }]);
    expect(await tmdbGet(h.opts, "/movie/603")).toEqual({ id: 603 });
    expect(h.sleeps).toEqual([500]);
  });

  test("two transient failures in a row still succeed", async () => {
    const h = harness(["reset", { status: 500 }, { status: 200, body: { id: 603 } }]);
    expect(await tmdbGet(h.opts, "/movie/603")).toEqual({ id: 603 });
    expect(h.callTimes).toEqual([0, 500, 1500]);
  });

  test("a 429 whose Retry-After fits inside the deadline waits it out and succeeds", async () => {
    const h = harness([{ status: 429, headers: { "retry-after": "2" } }, { status: 200, body: { ok: 1 } }]);
    expect(await tmdbGet(h.opts, "/search/multi?query=dune")).toEqual({ ok: 1 });
    expect(h.sleeps).toEqual([2000]);
  });

  test("a 429 whose Retry-After reaches past the deadline gives up at once, without waiting", async () => {
    const h = harness([{ status: 429, headers: { "retry-after": "5" } }, { status: 200, body: { ok: 1 } }]);
    const err = await failure(tmdbGet(h.opts, "/search/multi?query=dune"));
    expect(err.status).toBe(429);
    expect(h.callTimes).toHaveLength(1);
    expect(h.sleeps).toEqual([]);
  });

  test("a Retry-After that leaves less than one full attempt before the deadline is not waited out", async () => {
    // 3 s wait + 1 s attempt > 3.5 s.
    const h = harness([{ status: 429, headers: { "retry-after": "3" } }, { status: 200, body: { ok: 1 } }]);
    expect((await failure(tmdbGet(h.opts, "/movie/603"))).status).toBe(429);
    expect(h.sleeps).toEqual([]);
  });

  test("a 4xx about the request is not retried, and its message is unchanged", async () => {
    const h = harness([{ status: 401 }]);
    const err = await failure(tmdbGet(h.opts, "/movie/603"));
    expect(err.message.startsWith("TMDB 401 for /movie/603")).toBe(true);
    expect(err.message).not.toContain("attempts");
    expect(h.callTimes).toHaveLength(1);
  });
});

describe("tmdbGet deadline with a stalled TMDB (real timers, small numbers)", () => {
  // fetch never answers; it rejects only when the attempt's timeout signal aborts, as a stalled socket does.
  // The clock is real time plus the waits the fake sleep skips, so attempt timeouts really elapse.
  function stalled(answers: ("stall" | "ok")[]) {
    let skipped = 0;
    const realStart = performance.now();
    const now = () => performance.now() + skipped;
    const calls: number[] = [];
    const fetch: FetchFn = (_input, init) => {
      calls.push(now() - realStart);
      if (answers[Math.min(calls.length - 1, answers.length - 1)] === "ok") return Promise.resolve(Response.json({ ok: true }));
      return new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      });
    };
    const opts: TmdbHttpOptions = {
      token: "t",
      fetch,
      sleep: async (ms) => {
        skipped += ms;
      },
      now,
      // Scaled down so the test runs in about a second: 600 ms attempts, a 1.5 s deadline, 100 ms minimum attempt.
      // The retry is taken if the first abort lands by 900 ms (600 + 500 wait + 100 <= 1500), 300 ms of slack for a slow runner.
      timeoutMs: 600,
      deadlineMs: 1500,
      minAttemptMs: 100,
    };
    return { opts, calls, elapsed: () => now() - realStart };
  }

  test("a request TMDB never answers ends by the deadline", async () => {
    const s = stalled(["stall"]);
    const err = await failure(tmdbGet(s.opts, "/movie/603"));
    expect(err).toBeInstanceOf(TmdbError);
    expect(err.status).toBe(0);
    expect(err.message).toContain("timed out");
    // First attempt times out at 0.6 s, waits 0.5 s, the retry gets only the 0.4 s left, not a full 0.6 s.
    expect(s.calls).toHaveLength(2);
    expect(s.elapsed()).toBeLessThan(1500 + 200); // timer slack
  });

  test("one stalled attempt is retried and the retry succeeds", async () => {
    const s = stalled(["stall", "ok"]);
    expect(await tmdbGet(s.opts, "/movie/603")).toEqual({ ok: true });
    expect(s.calls).toHaveLength(2);
  });
});
