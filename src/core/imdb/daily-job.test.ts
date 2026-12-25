import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { CACHE_PURGE_GRACE_MS, CACHE_PURGE_TIMEOUT_MS } from "../cache";
import { DAILY_JOB_RESPONSE_MARGIN_MS, DETAILS_WARM_TIMEOUT_MS, FACTS_UPKEEP_TIMEOUT_MS, FACTS_UPKEEP_WRAP_UP_MS, PHOTO_SWEEP_TIMEOUT_MS, runDailyJob } from "./daily-job";
import { ImdbLoadGuardError, type LoadImdbRatingsResult } from "./loader";

const LOAD = { linesRead: 5, rowsKept: 4, belowMinVotes: 1, malformed: 0, rowsWritten: 4, durationMs: 12 } as LoadImdbRatingsResult;
const BUDGET = 300_000;

let errors: string[];
const original = { log: console.log, error: console.error };
beforeEach(() => {
  errors = [];
  console.log = () => {};
  console.error = (...a: unknown[]) => void errors.push(String(a[0]));
});
afterEach(() => {
  console.log = original.log;
  console.error = original.error;
});

/** A store that records each call and answers with `answer`. */
function recordingStore(answer: () => Promise<number>) {
  const calls: [Date, number][] = [];
  return {
    calls,
    deleteExpiredBefore: (cutoff: Date, limit: number) => {
      calls.push([cutoff, limit]);
      return answer();
    },
  };
}

describe("runDailyJob", () => {
  test("load ok, purge ok: 200 with the load's fields and the purge result", async () => {
    const store = recordingStore(async () => 3);
    const before = Date.now();
    const { status, body } = await runDailyJob({ loadRatings: async () => LOAD, cacheStore: store, budgetMs: BUDGET });
    expect(status).toBe(200);
    expect(body).toMatchObject({ ...LOAD, tmdbCachePurge: { ok: true, deleted: 3, hitLimit: false } });
    expect(store.calls.length).toBe(1);
    expect(store.calls[0][0].getTime()).toBeGreaterThanOrEqual(before - CACHE_PURGE_GRACE_MS);
    expect(errors).toEqual([]);
  });

  test("load ok, purge fails: still 200, the load's fields unchanged, the failure reported and logged", async () => {
    const store = recordingStore(async () => {
      throw new Error("connection reset");
    });
    const { status, body } = await runDailyJob({ loadRatings: async () => LOAD, cacheStore: store, budgetMs: BUDGET });
    expect(status).toBe(200);
    expect(body).toEqual({ ...LOAD, tmdbCachePurge: { ok: false, error: "connection reset" } });
    expect(errors).toEqual(["TMDB CACHE PURGE FAILED: connection reset"]);
  });

  test("load throws: 500 with the load's error, and the purge still runs once", async () => {
    const store = recordingStore(async () => 2);
    const { status, body } = await runDailyJob({
      loadRatings: async () => {
        throw new Error("download failed");
      },
      cacheStore: store,
      budgetMs: BUDGET,
    });
    expect(status).toBe(500);
    expect(body).toEqual({
      ok: false,
      guard: false,
      error: "download failed",
      tmdbCachePurge: expect.objectContaining({ ok: true, deleted: 2 }),
    });
    expect(store.calls.length).toBe(1);
    expect(errors).toEqual(["IMDB RATINGS LOAD FAILED: download failed"]);
  });

  test("the load's guard stops the swap: 500 with guard true, purge still runs", async () => {
    const store = recordingStore(async () => 0);
    const { status, body } = await runDailyJob({
      loadRatings: async () => {
        throw new ImdbLoadGuardError("too few rows");
      },
      cacheStore: store,
      budgetMs: BUDGET,
    });
    expect(status).toBe(500);
    expect(body).toMatchObject({ ok: false, guard: true, tmdbCachePurge: { ok: true } });
    expect(store.calls.length).toBe(1);
  });

  test("a purge that stalls is cut off at the time left, and the load's 200 is still sent", async () => {
    const store = recordingStore(() => new Promise<number>(() => {})); // never settles
    // The load "took" all but 200 ms over the response margin, so the purge gets 1200 ms.
    let t = 0;
    const now = () => (t++ === 0 ? 0 : BUDGET - DAILY_JOB_RESPONSE_MARGIN_MS - 1_200);
    const start = Date.now();
    const { status, body } = await runDailyJob({ loadRatings: async () => LOAD, cacheStore: store, budgetMs: BUDGET, now });
    expect(Date.now() - start).toBeLessThan(5_000);
    expect(status).toBe(200);
    expect(body.tmdbCachePurge).toEqual({ ok: false, error: "timed out after 1200 ms" });
    expect(errors).toEqual(["TMDB CACHE PURGE FAILED: timed out after 1200 ms"]);
  });

  test("too little time left after the load: the purge is skipped, not started", async () => {
    const store = recordingStore(async () => 1);
    let t = 0;
    const now = () => (t++ === 0 ? 0 : BUDGET - DAILY_JOB_RESPONSE_MARGIN_MS - 500);
    const { status, body } = await runDailyJob({ loadRatings: async () => LOAD, cacheStore: store, budgetMs: BUDGET, now });
    expect(status).toBe(200);
    expect(body.tmdbCachePurge).toEqual({ ok: false, error: "skipped: only 500 ms left in the budget" });
    expect(store.calls.length).toBe(0);
  });
  test("the photo sweep runs after the purge, and its failure changes nothing else (issue 223)", async () => {
    const store = recordingStore(async () => 0);
    const ran = await runDailyJob({ loadRatings: async () => LOAD, cacheStore: store, sweepPhotos: async () => 2, budgetMs: BUDGET });
    expect(ran.status).toBe(200);
    expect(ran.body.photoSweep).toEqual({ ok: true, deleted: 2 });

    const failed = await runDailyJob({
      loadRatings: async () => LOAD,
      cacheStore: store,
      sweepPhotos: async () => {
        throw new Error("blob store down");
      },
      budgetMs: BUDGET,
    });
    expect(failed.status).toBe(200);
    expect(failed.body.tmdbCachePurge).toMatchObject({ ok: true, deleted: 0, hitLimit: false });
    expect(failed.body.photoSweep).toEqual({ ok: false, error: "blob store down" });
    expect(errors).toEqual(["PHOTO SWEEP FAILED: blob store down"]);
  });

  test("the title facts upkeep runs last, gets its time, and its failure changes nothing else (issue 284)", async () => {
    const store = recordingStore(async () => 0);
    let given = 0;
    const ran = await runDailyJob({
      loadRatings: async () => LOAD,
      cacheStore: store,
      maintainFacts: async (timeoutMs) => {
        given = timeoutMs;
        return { expired: 1, unsorted: 0, refreshed: 4, backfilled: 2 };
      },
      budgetMs: BUDGET,
    });
    expect(ran.status).toBe(200);
    expect(ran.body.titleFacts).toEqual({ ok: true, expired: 1, unsorted: 0, refreshed: 4, backfilled: 2 });
    expect(given).toBe(FACTS_UPKEEP_TIMEOUT_MS - FACTS_UPKEEP_WRAP_UP_MS);

    const failed = await runDailyJob({
      loadRatings: async () => LOAD,
      cacheStore: store,
      maintainFacts: async () => {
        throw new Error("tmdb down");
      },
      budgetMs: BUDGET,
    });
    expect(failed.status).toBe(200);
    expect(failed.body.titleFacts).toEqual({ ok: false, error: "tmdb down" });
    expect(errors).toEqual(["TITLE FACTS UPKEEP FAILED: tmdb down"]);
  });

  test("a title facts upkeep that stalls is cut off at its cap (here the time left), and the 200 is still sent", async () => {
    const store = recordingStore(async () => 0);
    // Every step after the load "starts" 1200 ms over the response margin, so the upkeep gets 1200 ms.
    let t = 0;
    const now = () => (t++ === 0 ? 0 : BUDGET - DAILY_JOB_RESPONSE_MARGIN_MS - 1_200);
    const start = Date.now();
    const ran = await runDailyJob({
      loadRatings: async () => LOAD,
      cacheStore: store,
      maintainFacts: () => new Promise(() => {}), // never settles
      budgetMs: BUDGET,
      now,
    });
    expect(Date.now() - start).toBeLessThan(5_000);
    expect(ran.status).toBe(200);
    expect(ran.body.titleFacts).toEqual({ ok: false, error: "timed out after 1200 ms" });
  });

  test("the details warm-up runs last under its own cap, and its failure changes nothing else", async () => {
    const order: string[] = [];
    const deps = {
      loadRatings: async () => (order.push("load"), LOAD),
      cacheStore: { deleteExpiredBefore: async () => (order.push("purge"), 0) },
      sweepPhotos: async () => (order.push("sweep"), 0),
      maintainFacts: async () => (order.push("facts"), { refreshed: 1 }),
      budgetMs: BUDGET,
    };
    let given = 0;
    const warmDetails = async (ms: number) => ((given = ms), order.push("details"), { filled: 3, refreshed: 1, gone: 0, left: 0 });
    const ran = await runDailyJob({ ...deps, warmDetails });
    expect(order).toEqual(["load", "purge", "sweep", "facts", "details"]);
    expect(ran.body.titleDetails).toEqual({ ok: true, filled: 3, refreshed: 1, gone: 0, left: 0 });
    expect(given).toBe(DETAILS_WARM_TIMEOUT_MS - FACTS_UPKEEP_WRAP_UP_MS);

    const failed = await runDailyJob({
      ...deps,
      warmDetails: async () => {
        throw new Error("db down");
      },
    });
    expect(failed.status).toBe(200);
    expect(failed.body.titleDetails).toEqual({ ok: false, error: "db down" });
    expect(failed.body.titleFacts).toEqual(ran.body.titleFacts);
    expect(errors).toEqual(["TITLE DETAILS WARM-UP FAILED: db down"]);
  });

  test("an upkeep's failed query is logged and answered in a few hundred characters", async () => {
    const huge = async () => {
      throw new Error(`Failed query: select 1\nparams: ${"tmdb:v1:details:/movie/1,".repeat(6000)}`, { cause: new Error("connection refused") });
    };
    const ran = await runDailyJob({
      loadRatings: async () => LOAD,
      cacheStore: recordingStore(async () => 0),
      maintainFacts: huge,
      warmDetails: huge,
      budgetMs: BUDGET,
    });
    expect(JSON.stringify(ran.body).length).toBeLessThan(2_000);
    expect(ran.body.titleDetails).toEqual({ ok: false, error: expect.stringContaining("(cause: connection refused)") });
    expect(errors.length).toBe(2);
    for (const line of errors) expect(line.length).toBeLessThan(800);
  });

  test("a details warm-up that stalls is cut off, and one with no time left is not started", async () => {
    const run = async (left: number) => {
      let started = false;
      let t = 0;
      const ran = await runDailyJob({
        loadRatings: async () => LOAD,
        cacheStore: recordingStore(async () => 0),
        warmDetails: () => ((started = true), new Promise(() => {})), // never settles
        budgetMs: BUDGET,
        now: () => (t++ === 0 ? 0 : BUDGET - DAILY_JOB_RESPONSE_MARGIN_MS - left),
      });
      expect(ran.status).toBe(200);
      return { started, result: ran.body.titleDetails };
    };
    expect(await run(1_200)).toEqual({ started: true, result: { ok: false, error: "timed out after 1200 ms" } });
    expect(await run(999)).toEqual({ started: false, result: { ok: false, error: "skipped: only 999 ms left in the budget" } });
  });

  test("every step after the load at its longest still leaves the load two minutes", () => {
    const rest = CACHE_PURGE_TIMEOUT_MS + PHOTO_SWEEP_TIMEOUT_MS + FACTS_UPKEEP_TIMEOUT_MS + DETAILS_WARM_TIMEOUT_MS + DAILY_JOB_RESPONSE_MARGIN_MS;
    expect(BUDGET - rest).toBeGreaterThanOrEqual(120_000);
  });
});
