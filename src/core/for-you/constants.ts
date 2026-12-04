// Every For You ranker setting (issue 284). FOR_YOU_PARAMS holds the values
// tuned on the offline bench (bench/README.md), rounded to coarse steps; the
// rest are hand-set, each with its reason.

/** The settings the bench tunes, plus the hand-set signal weights the tuner leaves alone. */
export interface ForYouParams {
  // How much each kind of detail counts in the taste profile.
  /** Director or creator, and writers. */
  creator: number;
  cast: number;
  keyword: number;
  genre: number;
  /** Original language and country. */
  language: number;
  /** Network or studio. */
  studio: number;
  /** 0: TMDB votes only. 1: the taste profile only. Between, the weight of the profile's rank in the fusion. */
  balance: number;
  /** How much a vote keeps per place down a recommendation list: place p counts decay^p. */
  decay: number;
  /** Weight of the quality term (IMDb in the app, TMDB's vote average offline). */
  quality: number;
  /** The fame penalty: weight of a title's popularity against the shortlist's average. Never negative. */
  fame: number;
  /** MMR near-repeat penalty: score lost per unit of likeness to a title already dealt. */
  nearRepeat: number;
  /** The rating curve: a Seen rating r of 5 or more counts ((r - 5) / 5) ^ curve. Higher leans on top ratings. */
  curve: number;
  /** Scale of a Seen rating under 5: it counts -against * (5 - r) / 4.5, so 0.5 is -against. */
  against: number;
  // Hand-set until the sort log supplies real Watchlist, Pass and Skip data (issue 284).
  watchlist: number;
  passed: number;
  skipped: number;
  /** 1: hard caps (one per collection, a genre share, a per-person count). 0: the near-repeat penalty alone. */
  hardCaps: number;
  /**
   * The deal's draw: each score gets seeded Gumbel noise of this scale, so each deal is fresh but strong titles lead.
   * Hand-set, not tuned: the tuner, scored on recall, would always choose 0 (the same deal every time).
   */
  draw: number;
}

/**
 * The tuned settings. Tuned with Optuna TPE (150 trials) on Letterboxd's tuning users, checked on MovieLens and
 * Trakt tuning users, then rounded to coarse steps; held-out users were scored once, after this was frozen. The PR
 * that introduced this file has the trials and the held-out results. Notes on the calls:
 * - balance: the tuner chose 1 (votes only pick the shortlist); 0.9 scored the same on all three datasets and keeps
 *   the votes in the order.
 * - fame: the tuner chose 0, its floor. The penalty stays, at 0, as a knob for the product call on how popular a
 *   deal should lean.
 * - watchlist: hand-set. Trakt's tuning users (the one dataset with watchlists) scored best at 0 and worst at 1, by a
 *   small margin, so it is halved from 0.6 to 0.3 rather than dropped.
 * - against, passed, skipped, hardCaps: hand-set, as before tuning.
 * - draw: hand-set after tuning, for freshness (architecture rule 5). At 0.03 two deals shared 87% of their first 20
 *   cards; at 0.2 they share about 48% (19% of the first 5), for about 2.5 points of recall on Letterboxd's tuning
 *   users (15.8% to 13.4%). 0.3 shares 39% for 3.9 points.
 */
export const FOR_YOU_PARAMS: ForYouParams = {
  creator: 0.75,
  cast: 1.75,
  keyword: 0.75,
  genre: 0.5,
  language: 0.25,
  studio: 0.25,
  balance: 0.9,
  decay: 0.7,
  quality: 0.35,
  fame: 0,
  nearRepeat: 0.1,
  curve: 1,
  against: 1,
  watchlist: 0.3,
  passed: -0.6,
  skipped: -0.15,
  hardCaps: 1,
  draw: 0.2,
};

/**
 * The fixed weights that decide what to fetch: which titles vote, which discover lookups run, and which candidates
 * get a details lookup. They are written out, never taken from FOR_YOU_PARAMS, so tuning never changes what a deal
 * asks TMDB for (and the bench's recorded tape stays complete).
 */
export const PLAN_PARAMS: ForYouParams = {
  creator: 1,
  cast: 0.5,
  keyword: 0.5,
  genre: 0.3,
  language: 0.3,
  studio: 0.3,
  balance: 0.5,
  decay: 0.9,
  quality: 0.1,
  fame: 0.05,
  nearRepeat: 0.1,
  curve: 1,
  against: 1,
  watchlist: 0.6,
  passed: -0.6,
  skipped: -0.15,
  hardCaps: 1,
  draw: 0.03,
};

/**
 * At most this many sorted titles vote with their recommendation list, the strongest signals first. A heavy
 * Letterboxd profile holds thousands of titles; reading thousands of cached lists per deal is too slow, and past a
 * few hundred voters the sum is dominated by titles on many lists, which is popularity again.
 */
export const MAX_VOTERS = 300;

/** Discover and person-credits lookups one deal may make fresh. Today's For You reads up to 15 list pages (5 seeds, 3 pages); the deck service's bound is 33 per call. */
export const FRESH_LOOKUPS = 8;

/** Candidates that get a details lookup (credits and keywords) and are ranked in full. The deck service already makes one per dealt card. */
export const DETAILS_CAP = 80;

/** A candidate needs this many TMDB votes: below it a title is unreleased or too obscure to deal. */
export const MIN_VOTES = 10;

/** Reciprocal rank fusion constant (Cormack et al. 2009's usual 60). */
export const RRF_K = 60;

/** A quality rating is shrunk toward QUALITY_PRIOR with this many pseudo-votes, so a 9 from 12 votes is not a 9. */
export const QUALITY_PRIOR_VOTES = 50;
export const QUALITY_PRIOR = 6.5;

/** Cast members per title the profile reads (top-billed). */
export const PROFILE_CAST = 8;

/** A lift is clamped to this range, so one rare value cannot swamp the profile. */
export const MAX_LIFT = 4;

/** Hard caps, per window of DEAL_WINDOW dealt titles. */
export const DEAL_WINDOW = 20;
export const CAPS = {
  /** Titles from one collection (franchise). */
  collection: 1,
  /** Titles sharing one genre. The bench's variety check fails a deck at more than 80% (16 of 20). */
  genre: 12,
  /** Titles sharing one director or one of the top 3 cast. */
  person: 2,
} as const;
