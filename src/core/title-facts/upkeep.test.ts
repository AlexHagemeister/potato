import { describe, expect, test } from "bun:test";
import { FACTS_MAX_AGE_MS, FACTS_REFRESH_AGE_MS } from "../tmdb/constants";
import type { TitleId } from "../types";
import { FACTS_UPKEEP, maintainTitleFacts, type FactsUpkeepStore } from "./index";

const NOW = new Date("2026-12-04T03:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const ids = (n: number, from = 1): TitleId[] => Array.from({ length: n }, (_, i) => ({ mediaType: "movie", tmdbId: from + i }));

function store(stale: TitleId[], missing: TitleId[]) {
  const calls: string[] = [];
  const s: FactsUpkeepStore = {
    deleteFetchedBefore: async (cutoff) => {
      calls.push(`expire<${NOW.getTime() - cutoff.getTime()}`);
      return 2;
    },
    deleteUnsortedFetchedBefore: async (cutoff) => {
      calls.push(`unsorted<${NOW.getTime() - cutoff.getTime()}`);
      return 3;
    },
    fetchedBefore: async (_c, limit) => stale.slice(0, limit),
    sortedWithoutFacts: async (limit) => {
      calls.push(`missing:${limit}`);
      return missing.slice(0, limit);
    },
  };
  return { s, calls };
}

describe("maintainTitleFacts", () => {
  test("deletes past the six-month cap and unsorted rows past the refresh age, refreshes, then backfills", async () => {
    const { s, calls } = store(ids(3), ids(2, 100));
    const fetched: TitleId[][] = [];
    const out = await maintainTitleFacts({
      store: s,
      tmdb: { refreshTitleFacts: async (list) => (fetched.push([...list]), list.length) },
      timeoutMs: 1000,
      now: () => NOW,
    });
    expect(out).toEqual({ expired: 2, unsorted: 3, refreshed: 3, backfilled: 2 });
    expect(calls).toEqual([`expire<${FACTS_MAX_AGE_MS}`, `unsorted<${FACTS_REFRESH_AGE_MS}`, `missing:${FACTS_UPKEEP.perNight - 3}`]);
    expect(fetched.map((l) => l.length)).toEqual([3, 2]);
    // TMDB's cap is six months: rows are dropped before it, and refreshed well before.
    expect(FACTS_MAX_AGE_MS).toBeLessThan(183 * DAY);
    expect(FACTS_REFRESH_AGE_MS).toBeLessThan(FACTS_MAX_AGE_MS);
  });

  test("a night's refreshes fill its bound, leaving no room for backfill", async () => {
    const { s, calls } = store(ids(FACTS_UPKEEP.perNight + 50), ids(5, 9000));
    const out = await maintainTitleFacts({ store: s, tmdb: { refreshTitleFacts: async (l) => l.length }, timeoutMs: 1000, now: () => NOW });
    expect(out.refreshed).toBe(FACTS_UPKEEP.perNight);
    expect(out.backfilled).toBe(0);
    expect(calls.some((c) => c.startsWith("missing"))).toBe(false);
  });

  test("the budget it hands the client stops at its deadline", async () => {
    const { s } = store(ids(1), []);
    let budget: { deadlineAt?: number; concurrency: number } | undefined;
    await maintainTitleFacts({
      store: s,
      tmdb: { refreshTitleFacts: async (_l, b) => ((budget = b), 0) },
      timeoutMs: 500,
      now: () => NOW,
      clock: () => 1000,
    });
    expect(budget?.deadlineAt).toBe(1500);
    expect(budget?.concurrency).toBe(FACTS_UPKEEP.concurrency);
  });
});
