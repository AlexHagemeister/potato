// Keeping the title_facts table filled and fresh (issue 284). The For You
// ranker reads titles' facts (people, keywords, genres, language, studios)
// from it, through the TMDB module (src/core/tmdb/facts.ts). Two ways in:
// - noteSortedTitle: when an account sorts a title, its
//   facts are fetched after the response, so the next deal already reads them.
// - maintainTitleFacts: the daily cron's upkeep. TMDB's terms allow cached data
//   for at most six months, so it deletes rows older than FACTS_MAX_AGE_MS,
//   deletes rows for titles nobody has sorted once older than
//   FACTS_REFRESH_AGE_MS (a deal fetches them again when it shortlists them),
//   fetches again the sorted titles' rows older than that, oldest first, and
//   backfills sorted titles with no row, most recently sorted first, except
//   those TMDB answered 404 for in the last week. Bounded per night by
//   FACTS_UPKEEP.
// Nothing here is about a user: a row is a title's public TMDB data.

import { getTmdb } from "../tmdb/app-client";
import type { TmdbClient } from "../tmdb/client";
import { FACTS_MAX_AGE_MS, FACTS_REFRESH_AGE_MS } from "../tmdb/constants";
import { PostgresTitleFactsStore } from "../tmdb/postgres-facts-store";
import type { TitleId } from "../types";

/**
 * The nightly upkeep's bounds: titles fetched per night (refreshes first, then backfill) and requests in flight at
 * once (gentle on TMDB, which publishes no rate limit). How long it may run is the daily job's
 * FACTS_UPKEEP_TIMEOUT_MS. The backfill reads up to `backfillRead` titles with no facts, far over `perNight`, since the
 * client then leaves out the ones TMDB has removed: with no more read than fetched, those would hold their places.
 */
export const FACTS_UPKEEP = { perNight: 400, concurrency: 4, backfillRead: 10_000 } as const;

/** Fetches this title's facts when none are stored. Never throws. */
export async function noteSortedTitle(ref: TitleId): Promise<void> {
  try {
    await getTmdb().titleFacts([{ mediaType: ref.mediaType, tmdbId: ref.tmdbId }], { limit: 1, concurrency: 1 });
  } catch (err) {
    console.warn("title facts: fetching a sorted title's facts failed:", err);
  }
}

/** The table reads and deletes the upkeep needs (PostgresTitleFactsStore in the app). */
export interface FactsUpkeepStore {
  deleteFetchedBefore(cutoff: Date): Promise<number>;
  deleteUnsortedFetchedBefore(cutoff: Date): Promise<number>;
  fetchedBefore(cutoff: Date, limit: number): Promise<TitleId[]>;
  sortedWithoutFacts(limit: number): Promise<TitleId[]>;
}

export interface FactsUpkeepOutcome {
  /** Rows deleted for being older than FACTS_MAX_AGE_MS. */
  expired: number;
  /** Rows deleted for unsorted titles older than FACTS_REFRESH_AGE_MS. */
  unsorted: number;
  /** Sorted titles fetched again. */
  refreshed: number;
  /** Sorted titles fetched for the first time. */
  backfilled: number;
}

export interface FactsUpkeepDeps {
  store: FactsUpkeepStore;
  tmdb: Pick<TmdbClient, "refreshTitleFacts">;
  /** The longest the fetches may run: none starts after it. */
  timeoutMs: number;
  now?: () => Date;
  clock?: () => number;
}

export async function maintainTitleFacts({
  store,
  tmdb,
  timeoutMs,
  now = () => new Date(),
  clock = Date.now,
}: FactsUpkeepDeps): Promise<FactsUpkeepOutcome> {
  const deadlineAt = clock() + timeoutMs;
  const at = now().getTime();
  const expired = await store.deleteFetchedBefore(new Date(at - FACTS_MAX_AGE_MS));
  const refreshCutoff = new Date(at - FACTS_REFRESH_AGE_MS);
  const unsorted = await store.deleteUnsortedFetchedBefore(refreshCutoff);
  const budget = (limit: number) => ({ limit, concurrency: FACTS_UPKEEP.concurrency, deadlineAt, clock });
  const stale = await store.fetchedBefore(refreshCutoff, FACTS_UPKEEP.perNight);
  const refreshed = stale.length > 0 ? await tmdb.refreshTitleFacts(stale, budget(stale.length)) : 0;
  const left = FACTS_UPKEEP.perNight - stale.length;
  const missing = left > 0 ? await store.sortedWithoutFacts(FACTS_UPKEEP.backfillRead) : [];
  const backfilled = missing.length > 0 ? await tmdb.refreshTitleFacts(missing, budget(left)) : 0;
  return { expired, unsorted, refreshed, backfilled };
}

/** The upkeep with the app's table and TMDB client. */
export function maintainAppTitleFacts(timeoutMs: number): Promise<FactsUpkeepOutcome> {
  return maintainTitleFacts({ store: new PostgresTitleFactsStore(), tmdb: getTmdb(), timeoutMs });
}
