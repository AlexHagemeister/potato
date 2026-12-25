// Every TMDB tuning value lives here.

export const TMDB_API_BASE = "https://api.themoviedb.org/3";
export const TMDB_IMAGE_BASE = "https://image.tmdb.org/t/p/";

/** TMDB serves at most 500 pages of any list. */
export const TMDB_MAX_PAGE = 500;

/** Release years discover accepts in an era filter. Outside this range the client throws. */
export const TMDB_YEAR_RANGE = { min: 1800, max: 9999 } as const;

/** Language for titles, synopses, and genre names. */
export const TMDB_LANGUAGE = "en-US";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** How long each kind of response stays fresh in the cache. */
export const TMDB_TTL_MS = {
  /** Title details (metadata, IMDb ID, trailer). These rarely change. */
  details: 7 * DAY_MS,
  /** Streaming availability for one title. Catalogs change often. */
  titleProviders: 12 * HOUR_MS,
  /** Discover and recommendation pages. */
  discover: 12 * HOUR_MS,
  /** The provider list for a country. */
  providerList: 12 * HOUR_MS,
  /** The countries TMDB has streaming data for. */
  watchRegions: 12 * HOUR_MS,
  /** Genre lists. These almost never change. */
  genres: 7 * DAY_MS,
  search: 1 * HOUR_MS,
  /**
   * Page 1 of a title's recommendations, compacted, for the For You ranker's votes (issue 284). Kept for days: a
   * deal reads one per voter, up to 300, so they must be cached reads, and a title's recommendations move slowly.
   */
  recommendationLists: 7 * DAY_MS,
  /** Discover by one detail value and a person's combined credits, for the For You ranker and the similar row. */
  discoverBy: 3 * DAY_MS,
  /**
   * A title TMDB answered 404 for when its facts were asked (issue 284): remembered, so a deal or a row does not ask
   * again on every call, and it does not take a place in every night's upkeep. A week, as for detailsMissing: a title
   * TMDB has removed rarely comes back.
   */
  factsMissing: 7 * DAY_MS,
  /**
   * A title TMDB answered 404 for in the nightly warm-up of listed titles' details (issue 206): remembered, so it does
   * not take a place in every night's bound. Only the warm-up reads this. A card or a list still asks TMDB.
   * Under half of the 15 nights DETAILS_WARM_EXPIRED_MS leaves, so a title TMDB wrongly answers 404 for, even twice
   * running, is asked for again while its old copy is still there.
   */
  detailsMissing: 7 * DAY_MS,
} as const;

/**
 * The nightly warm-up (issue 206, refreshOldDetails in client.ts) fetches a listed title's details again once its
 * cached copy expired this long ago, about 22 days after it was fetched. Lists shows an expired copy until the nightly
 * purge deletes it, CACHE_PURGE_GRACE_MS (30 days) after it expired, so this leaves 15 nights to get to it.
 */
export const DETAILS_WARM_EXPIRED_MS = 15 * DAY_MS;

/**
 * How old a saved copy of where a title streams may be and still answer the "on my services" filter on Lists, which
 * refreshes it after the response (Alex's call, issue 206). Everywhere else, TMDB_TTL_MS.titleProviders is the limit.
 */
export const LISTS_PROVIDERS_MAX_AGE_MS = 3 * DAY_MS;

/**
 * A title's facts (title_facts, src/core/tmdb/facts.ts) older than this are never read: TMDB's terms cap caching at
 * six months, so a row this old is treated as missing and fetched again. The daily cron refreshes or deletes rows
 * well before (FACTS_REFRESH_AGE_MS) and deletes any row this old.
 */
export const FACTS_MAX_AGE_MS = 175 * DAY_MS;
/** The daily cron refreshes a sorted title's facts once they are this old, and deletes any other title's. */
export const FACTS_REFRESH_AGE_MS = 150 * DAY_MS;

/** Bumped when a cached value's shape changes, so old entries are ignored rather than misread. */
export const TMDB_CACHE_VERSION = 1;

/**
 * One TMDB request, retries and waits included, gives up this long after it
 * started (issue 108). A deck page waits on its lookups in waves of
 * DETAILS_CONCURRENCY, so this bounds how long Discover takes to show its
 * outage error, and how long a title read takes to fall back to a stale cached
 * copy. Healthy TMDB answers in well under a second.
 */
export const TMDB_REQUEST_DEADLINE_MS = 3500;
/**
 * One attempt (response and body) gives up after this long and counts as
 * retryable. Shorter than the deadline, so one stalled attempt still gets a
 * retry. Never longer than the time left before the deadline.
 */
export const TMDB_REQUEST_TIMEOUT_MS = 2000;
/** isAnswering's one attempt gives up after this long. Short, since a deck page waits on it after its lookups failed. */
export const TMDB_ANSWERING_TIMEOUT_MS = 1500;
/** A retry starts only if at least this long is left before the deadline once its wait is over. */
export const TMDB_MIN_ATTEMPT_MS = 1000;
/** Retries after an HTTP 429 or 5xx response, a network error, or a timeout. The deadline usually ends retrying first. */
export const TMDB_MAX_RETRIES = 3;
/** First backoff when the response carries no Retry-After header. Doubles each retry. */
export const TMDB_BASE_BACKOFF_MS = 500;
/** No single wait is longer than this, whatever Retry-After says. In practice the deadline refuses a long wait first. */
export const TMDB_MAX_BACKOFF_MS = 10_000;

/** Parallel TMDB calls when a helper fans out over many titles. */
export const TMDB_FANOUT_CONCURRENCY = 8;

/**
 * TMDB-side vote floors for the discover queries behind each pool. They keep
 * junk out of the pools. The deck engine re-filters and orders each pool by
 * its own thresholds (IMDb votes when known), so these only shape what TMDB
 * returns.
 */
export const DISCOVER_VOTE_FLOORS = {
  /** Popular: enough votes that the title is real, not a placeholder entry, and that its average means something. */
  popularMin: 50,
  /**
   * Popular's lowest TMDB average, per media type, so a shuffled deck does not open on clearly weak titles (issue
   * 131). Set by what each value removed on 2026-12-24, judged by IMDb. Movies: under 6 nearly all sit under 6 on IMDb
   * too (War of the Worlds 2025, Batman & Robin). Series: under 5.5 are mostly soaps and reality shows, but from 5.5
   * to 6 sit shows IMDb rates 6.5 or higher (The Tonight Show Starring Jimmy Fallon, Real Time with Bill Maher). 0 turns
   * a floor off. TMDB applies it, so a narrow deck spends no page reads on the titles it leaves out.
   */
  popularMinAverage: { movie: 6, tv: 5.5 },
  /** Top rated: well-known titles only. */
  topRatedMin: 1000,
  /** Deep cuts: a band of fewer votes, with a minimum average. */
  deepCutsMin: 100,
  deepCutsMax: 999,
  deepCutsMinAverage: 7.0,
} as const;
