// The shapes the For You ranker reads and returns (issue 284). Plain data: the
// service that fills them (TMDB lists, the raw-details table, IMDb ratings)
// comes in a later PR, and the bench fills them from its recording.

import type { MediaType } from "../title-id";

/** One of the user's rows: every sorted title is a signal. */
export interface SortedTitle {
  /** Title key, "movie:603". */
  key: string;
  status: "seen" | "watchlist" | "passed" | "skipped";
  /** Seen rows carry a rating, 0.5 to 10. */
  rating: number | null;
  /** When the row last changed (epoch ms). Breaks ties among equally strong voters, newest first. */
  at?: number;
}

/**
 * A title's raw details: what the taste profile reads. The app keeps these in the title_facts table (the TMDB
 * module's src/core/tmdb/facts.ts), filled when a title is sorted or shortlisted and refreshed by the daily cron.
 * Person, keyword, network and company values are TMDB ids.
 */
export interface TitleFacts {
  mediaType: MediaType;
  genres: readonly number[];
  /** Directors (movie) or creators (series). */
  directors: readonly number[];
  /** Top-billed cast, billing order. */
  cast: readonly number[];
  writers: readonly number[];
  keywords: readonly number[];
  /** Original language, ISO 639-1. */
  language: string | null;
  /** Production (movie) or origin (series) countries, ISO 3166-1. */
  countries: readonly string[];
  networks: readonly number[];
  companies: readonly number[];
  /** TMDB collection (franchise), movies only. */
  collection: number | null;
  // Not read by the ranker (a candidate's popularity and votes come from its list entry). The bench keeps them in
  // its records; the app's table does not store them.
  popularity?: number;
  voteAverage?: number;
  voteCount?: number;
}

/** A candidate as a TMDB list gives it (recommendations, discover): no people or keywords. */
export interface PoolTitle {
  key: string;
  mediaType: MediaType;
  genreIds: readonly number[];
  popularity: number;
  voteAverage: number;
  voteCount: number;
  /** Release (movie) or first air (series) year, when the list gives one. Not read by the ranker; filters read it. */
  year?: number | null;
}

/** A TMDB lookup the profile asks for: discover by one detail value, or a person's combined credits (series). */
export type DiscoverQuery =
  | { mediaType: MediaType; kind: "cast" | "crew" | "keyword" | "network" | "company"; id: number }
  | { mediaType: MediaType; kind: "language"; code: string }
  | { kind: "credits"; person: number };

export interface Discovered {
  query: DiscoverQuery;
  /** In TMDB's order. */
  results: readonly PoolTitle[];
}

/**
 * A quality rating for a title: IMDb in the app, TMDB's vote average offline (the bench has no IMDb data). Null
 * when unknown, which scores as average.
 */
export type QualityLookup = (key: string) => { rating: number; votes: number } | null;

/** Everything one deal reads. */
export interface ForYouInput {
  sorted: readonly SortedTitle[];
  /** Raw details of the user's sorted titles and of the shortlisted candidates. A missing title is skipped. */
  facts: ReadonlyMap<string, TitleFacts>;
  /** TMDB's recommendations for each voter (see chooseVoters), page 1, in TMDB's order. Keyed by the voter's key. */
  recommendations: ReadonlyMap<string, readonly PoolTitle[]>;
  /** Results of the profile's discover lookups (see planDiscover). */
  discovered: readonly Discovered[];
  /** The media types the deck deals. */
  mediaTypes: readonly MediaType[];
  /** Defaults to each candidate's own TMDB vote average and count. */
  quality?: QualityLookup;
  /**
   * Which candidates may be dealt, besides "not sorted, of a dealt media type, MIN_VOTES or more". The app passes
   * the deck's filters (genre, era) and the titles already dealt in this deck, so the shortlist fills with titles
   * that can be dealt. Defaults to every candidate. When set, it also decides whether a skipped title comes back
   * (without it, every sorted title is left out).
   */
  dealable?: (t: PoolTitle) => boolean;
}

/** One dealt title, with the parts of its score (for tests, the bench, and later a "because" line). */
export interface ScoredTitle {
  key: string;
  score: number;
  parts: { votes: number; profile: number; quality: number; fame: number };
}
