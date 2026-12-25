import { beforeAll, describe, expect, test } from "bun:test";
import { titleStatus, users } from "@/db/schema";
import { emptyDatabase } from "@/db/test-database";
import { PostgresCacheStore } from "../cache/postgres-cache-store";
import { createTmdbClient } from "../tmdb/client";
import { FACTS_MAX_AGE_MS, FACTS_REFRESH_AGE_MS } from "../tmdb/constants";
import { PostgresTitleFactsStore } from "../tmdb/postgres-facts-store";
import { json, notFound, scriptedFetch } from "../tmdb/test-fixtures";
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

beforeAll(emptyDatabase, 60_000);

describe("maintainTitleFacts", () => {
  test("deletes past the six-month cap and unsorted rows past the refresh age, refreshes, then backfills", async () => {
    const { s, calls } = store(ids(3), ids(2, 100));
    const fetched: [number, number][] = [];
    const out = await maintainTitleFacts({
      store: s,
      tmdb: { refreshTitleFacts: async (list, { limit }) => (fetched.push([list.length, limit]), list.length) },
      timeoutMs: 1000,
      now: () => NOW,
    });
    expect(out).toEqual({ expired: 2, unsorted: 3, refreshed: 3, backfilled: 2 });
    expect(calls).toEqual([`expire<${FACTS_MAX_AGE_MS}`, `unsorted<${FACTS_REFRESH_AGE_MS}`, `missing:${FACTS_UPKEEP.backfillRead}`]);
    // The backfill gets the places the refreshes left.
    expect(fetched).toEqual([[3, 3], [2, FACTS_UPKEEP.perNight - 3]]);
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

  test("titles TMDB has removed leave their places to the rest, and are asked for again after a week", async () => {
    const db = await emptyDatabase();
    await db.insert(users).values({ id: "u", name: "u", email: "u@example.com" });
    // A whole night's places of removed titles, sorted after the one real title, so they come first.
    const removed = ids(FACTS_UPKEEP.perNight, 1000);
    const row = (t: TitleId, updatedAt: string) => ({ userId: "u", ...t, status: "watchlist" as const, updatedAt: new Date(updatedAt) });
    await db.insert(titleStatus).values([...removed.map((t) => row(t, "2026-12-02T00:00:00Z")), row(ids(1)[0], "2026-12-01T00:00:00Z")]);
    const { fetch, calls } = scriptedFetch({
      "/movie/1": json({ id: 1, credits: { cast: [], crew: [] }, keywords: { keywords: [] } }),
      ...Object.fromEntries(removed.map((t) => [`/movie/${t.tmdbId}`, notFound])),
    });
    let now = NOW;
    const facts = new PostgresTitleFactsStore(() => db);
    const tmdb = createTmdbClient({ token: "t", cache: new PostgresCacheStore(() => db), facts, fetch, now: () => now, sleep: async () => {} });
    // How many requests each night sent, and how many titles it filled.
    const nights: [number, number][] = [];
    for (let night = 0; night < 8; night++) {
      now = new Date(NOW.getTime() + night * DAY);
      const before = calls.length;
      const { backfilled } = await maintainTitleFacts({ store: facts, tmdb, timeoutMs: 60_000, now: () => now });
      nights.push([calls.length - before, backfilled]);
    }
    expect(nights).toEqual([[400, 0], [1, 1], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [400, 0]]);
  }, 30_000);
});
