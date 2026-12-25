// The nightly warm-up of listed titles' cached details (issue 206). An IMDb, year or title sort, and most filters, read
// the details of every title on a list, and a title with no cached copy is fetched while the user waits. So the daily
// cron fetches, for the titles on anyone's Watchlist, Passed or Seen, the copies that are missing or close to the
// purge. Where a title streams is not kept warm: that copy is good for 12 hours, or three days for
// the "on my services" filter on Lists.
// Nothing here is about a user: it reads which titles are listed, never by whom.

import { inArray, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { titleStatus } from "@/db/schema";
import { getTmdb, type DetailsWarmUp, type TmdbClient } from "../tmdb";
import { LIST_STATUSES, type TitleId } from "../types";

/**
 * Titles fetched per night, and TMDB requests in flight at once. A copy is fetched again about every 22 days
 * (DETAILS_WARM_EXPIRED_MS), so this keeps up with about 8,800 different listed titles. How long it may run is the
 * daily job's DETAILS_WARM_TIMEOUT_MS.
 */
export const DETAILS_WARM = { perNight: 400, concurrency: 4 } as const;

/** Every title on some account's list, once each, the most recently changed first. */
export async function listedTitles(): Promise<TitleId[]> {
  return getDb()
    .select({ mediaType: titleStatus.mediaType, tmdbId: titleStatus.tmdbId })
    .from(titleStatus)
    .where(inArray(titleStatus.status, [...LIST_STATUSES]))
    .groupBy(titleStatus.mediaType, titleStatus.tmdbId)
    .orderBy(sql`max(${titleStatus.updatedAt}) desc`, titleStatus.mediaType, titleStatus.tmdbId);
}

export interface WarmDetailsDeps {
  listed: () => Promise<TitleId[]>;
  tmdb: Pick<TmdbClient, "refreshOldDetails">;
  /** The longest the fetches may run: none starts after it. */
  timeoutMs: number;
  /** Titles fetched at most. */
  limit?: number;
  clock?: () => number;
}

export async function warmListedDetails({
  listed,
  tmdb,
  timeoutMs,
  limit = DETAILS_WARM.perNight,
  clock = Date.now,
}: WarmDetailsDeps): Promise<DetailsWarmUp> {
  const deadlineAt = clock() + timeoutMs;
  return tmdb.refreshOldDetails(await listed(), { limit, concurrency: DETAILS_WARM.concurrency, deadlineAt, clock });
}

/** The warm-up with the app's tables and TMDB client. */
export function warmAppListedDetails(timeoutMs: number): Promise<DetailsWarmUp> {
  return warmListedDetails({ listed: listedTitles, tmdb: getTmdb(), timeoutMs });
}
