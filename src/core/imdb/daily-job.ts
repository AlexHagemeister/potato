// The nightly cron job behind /api/cron/imdb: the IMDb ratings load, then the
// tmdb_cache purge (issue 14), then the sweep of left-over photo blobs (issue
// 223: core/photos sweepLeftovers), then the title_facts upkeep (issue 284:
// core/title-facts maintainTitleFacts), then the warm-up of listed titles'
// cached details (issue 206: core/lists/warm-details). The route checks the cron secret and calls this
// with the real load and store; tests call it with fakes.
//
// The status code says only whether the ratings load worked. The purge and the
// sweep run after the load, whatever its outcome, so the load gets the time budget first,
// and it is bounded by the time left in the function's budget, so a slow purge
// cannot keep a good load's response from being sent.

import { runNightlyCachePurge, CACHE_PURGE_TIMEOUT_MS, type ExpiredEntryDeleter, type NightlyCachePurgeOutcome } from "../cache";
import { errorText } from "../error-text";
import { ImdbLoadGuardError, type LoadImdbRatingsResult } from "./loader";

/** Time kept back at the end of the budget for sending the response. */
export const DAILY_JOB_RESPONSE_MARGIN_MS = 10_000;
/** Below this much time left, the purge is skipped rather than started. The steps after it too. */
export const DAILY_JOB_MIN_PURGE_MS = 1_000;
/** The longest the photo sweep may take. */
export const PHOTO_SWEEP_TIMEOUT_MS = 30_000;

/**
 * The longest the title_facts upkeep may take, a hard cap (a timer, as for the photo sweep). It starts no TMDB
 * request after this less FACTS_UPKEEP_WRAP_UP_MS, which leaves time for requests in flight (3.5 s each at most)
 * and the final write.
 */
export const FACTS_UPKEEP_TIMEOUT_MS = 60_000;
export const FACTS_UPKEEP_WRAP_UP_MS = 10_000;

/**
 * The longest the warm-up of listed titles' details may take, a hard cap. It starts no TMDB request after this less
 * FACTS_UPKEEP_WRAP_UP_MS, as the title_facts upkeep does. It runs last, so it only ever gets time the rest left.
 */
export const DETAILS_WARM_TIMEOUT_MS = 60_000;

/** What the title_facts upkeep or the details warm-up did, or why it failed. */
export type FactsUpkeepResult = ({ ok: true } & Record<string, number | boolean>) | { ok: false; error: string };

/** What the photo sweep did: how many left-over blobs it deleted, or why it failed. */
export type PhotoSweepOutcome = { ok: true; deleted: number } | { ok: false; error: string };

export interface DailyJobDeps {
  loadRatings: () => Promise<LoadImdbRatingsResult>;
  cacheStore: ExpiredEntryDeleter;
  /** Deletes photo blobs no row names and returns how many (core/photos sweepLeftoverPhotos). Left out: no sweep. */
  sweepPhotos?: () => Promise<number>;
  /**
   * The title_facts upkeep (core/title-facts maintainAppTitleFacts), given how long it may keep starting TMDB
   * requests. The job stops waiting for it at its hard cap. Left out: no upkeep.
   */
  maintainFacts?: (stopStartingAfterMs: number) => Promise<Record<string, number>>;
  /**
   * The warm-up of listed titles' cached details (core/lists/warm-details warmAppListedDetails), given how long it may
   * keep starting TMDB requests. The job stops waiting for it at its hard cap. Left out: no warm-up.
   */
  warmDetails?: (stopStartingAfterMs: number) => Promise<Record<string, number>>;
  /** The function's whole time budget (the route's maxDuration), in ms. */
  budgetMs: number;
  now?: () => number;
}

export interface DailyJobResponse {
  status: 200 | 500;
  body: Record<string, unknown> & { tmdbCachePurge: NightlyCachePurgeOutcome; photoSweep?: PhotoSweepOutcome; titleFacts?: FactsUpkeepResult; titleDetails?: FactsUpkeepResult };
}

async function runPhotoSweep(sweep: () => Promise<number>, timeoutMs: number): Promise<PhotoSweepOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs);
  });
  try {
    const deleted = await Promise.race([sweep(), timeout]);
    console.log("photo sweep", { deleted });
    return { ok: true, deleted };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.error(`PHOTO SWEEP FAILED: ${error}`, err);
    return { ok: false, error };
  } finally {
    clearTimeout(timer);
  }
}

/** Runs one TMDB upkeep under its hard cap. `name` is how the logs call it. Never throws. */
async function runUpkeep(
  name: string,
  maintain: (stopStartingAfterMs: number) => Promise<Record<string, number>>,
  timeoutMs: number,
): Promise<FactsUpkeepResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs);
  });
  try {
    const outcome = await Promise.race([maintain(Math.max(0, timeoutMs - FACTS_UPKEEP_WRAP_UP_MS)), timeout]);
    console.log(name, outcome);
    return { ok: true, ...outcome };
  } catch (err) {
    // The text, not the error itself: a failed query's error holds every parameter (errorText).
    const error = errorText(err);
    console.error(`${name.toUpperCase()} FAILED: ${error}`);
    return { ok: false, error };
  } finally {
    clearTimeout(timer);
  }
}

export async function runDailyJob({ loadRatings, cacheStore, sweepPhotos, maintainFacts, warmDetails, budgetMs, now = Date.now }: DailyJobDeps): Promise<DailyJobResponse> {
  const started = now();
  let status: 200 | 500;
  let body: Record<string, unknown>;
  try {
    const result = await loadRatings();
    console.log("imdb ratings load", result);
    status = 200;
    body = { ...result };
  } catch (err) {
    // A failed run keeps yesterday's ratings (the load rolls back). The 500
    // marks the run as failed in Vercel's cron log, and the message says why.
    const guard = err instanceof ImdbLoadGuardError;
    const message = err instanceof Error ? err.message : String(err);
    console.error(`IMDB RATINGS LOAD FAILED${guard ? " (guard stopped the swap)" : ""}: ${message}`, err);
    status = 500;
    body = { ok: false, guard, error: message };
  }

  const left = budgetMs - (now() - started) - DAILY_JOB_RESPONSE_MARGIN_MS;
  let tmdbCachePurge: NightlyCachePurgeOutcome;
  if (left < DAILY_JOB_MIN_PURGE_MS) {
    tmdbCachePurge = { ok: false, error: `skipped: only ${Math.max(0, left)} ms left in the budget` };
    console.error(`TMDB CACHE PURGE FAILED: ${tmdbCachePurge.error}`);
  } else {
    tmdbCachePurge = await runNightlyCachePurge(cacheStore, { timeoutMs: Math.min(CACHE_PURGE_TIMEOUT_MS, left) });
  }
  const out: DailyJobResponse["body"] = { ...body, tmdbCachePurge };
  if (sweepPhotos) {
    const leftForSweep = budgetMs - (now() - started) - DAILY_JOB_RESPONSE_MARGIN_MS;
    if (leftForSweep < DAILY_JOB_MIN_PURGE_MS) {
      out.photoSweep = { ok: false, error: `skipped: only ${Math.max(0, leftForSweep)} ms left in the budget` };
      console.error(`PHOTO SWEEP FAILED: ${out.photoSweep.error}`);
    } else {
      out.photoSweep = await runPhotoSweep(sweepPhotos, Math.min(PHOTO_SWEEP_TIMEOUT_MS, leftForSweep));
    }
  }
  if (maintainFacts) {
    const leftForFacts = budgetMs - (now() - started) - DAILY_JOB_RESPONSE_MARGIN_MS;
    if (leftForFacts < DAILY_JOB_MIN_PURGE_MS) {
      out.titleFacts = { ok: false, error: `skipped: only ${Math.max(0, leftForFacts)} ms left in the budget` };
      console.error(`TITLE FACTS UPKEEP FAILED: ${out.titleFacts.error}`);
    } else {
      // A hard cap: the upkeep stops starting requests FACTS_UPKEEP_WRAP_UP_MS before it, and the job stops waiting at it.
      out.titleFacts = await runUpkeep("title facts upkeep", maintainFacts, Math.min(FACTS_UPKEEP_TIMEOUT_MS, leftForFacts));
    }
  }
  if (warmDetails) {
    const leftForDetails = budgetMs - (now() - started) - DAILY_JOB_RESPONSE_MARGIN_MS;
    if (leftForDetails < DAILY_JOB_MIN_PURGE_MS) {
      out.titleDetails = { ok: false, error: `skipped: only ${Math.max(0, leftForDetails)} ms left in the budget` };
      console.error(`TITLE DETAILS WARM-UP FAILED: ${out.titleDetails.error}`);
    } else {
      out.titleDetails = await runUpkeep("title details warm-up", warmDetails, Math.min(DETAILS_WARM_TIMEOUT_MS, leftForDetails));
    }
  }
  return { status, body: out };
}
