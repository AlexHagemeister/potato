// The similar-titles service: the "You might also like" row on a title's
// card, for the title screen and a future MCP. It reads TMDB's
// recommendations for the title, ranks them against the user's own library
// (./rank.ts), and returns rows ready to show.
//
// The bound on TMDB work per call, most of it served from the shared cache:
// - SIMILAR_REC_PAGES recommendation pages for the viewed title.
// - For each of up to FAVORITE_COUNT liked titles, one recommendations page
//   (the same cache entry the For you deck reads) and one details lookup for
//   its name.
// - One details lookup per shortlisted title, at most DETAILS_CAP.
// Details go through lookupTitles: the 7-day details cache, read in one batch,
// with no streaming refresh, since the row shows no streaming.
// So at most 2 + 2 * 5 + 40 = 52 lookups, plus one IMDb ratings query (and a
// one-row probe of the ratings table when it finds nothing).
//
// For accounts with the for-you-v2 flag (issue 284), the For You taste profile
// re-ranks the row (TASTE_WEIGHT), and widens it with up to two lookups by what
// the viewed title shares with the user's taste (anchorQueries): within
// TASTE_BUDGET, so at most 8 + 1 + 2 + 40 = 51 more on a cold cache, none
// started after TASTE_BUDGET.gatherMs.
//
// Dependencies are injected, so tests run with fakes. index.ts wires the real ones.

import { createVisibilityCheck } from "../deck/build-deck";
import { toSorted } from "../deck-service/for-you";
import { anchorQueries, buildProfile, chooseVoters, FOR_YOU_PARAMS, tasteScores, type SortedTitle } from "../for-you";
import type { TasteRow } from "../library/queries";
import { getRatingsForFilter, type RatingsDatasetProbe, type RatingsStore } from "../imdb/ratings";
import { fail, ok, validateUserId, type Result } from "../result";
import type { FetchBudget, TmdbClient } from "../tmdb/client";
import type { StoredFacts } from "../tmdb/facts";
import type { TitleSummary } from "../tmdb/types";
import { formatTitleKey, parseTitleKey, titleIdError, type MediaType } from "../title-id";
import type { ImdbRating, TitleId, UserTitleState } from "../types";
import { FAVORITE_COUNT, FAVORITE_MIN_RATING, SIMILAR_REC_PAGES, TASTE_BUDGET, TASTE_WEIGHT } from "./constants";
import { finalize, shortlist, type Favorite, type FoundDetails, type Shortlisted } from "./rank";
import type { SimilarTitle } from "./types";

/** The TMDB calls the service makes. The app passes getTmdb(). */
export type SimilarTmdb = Pick<TmdbClient, "recommendations" | "lookupTitles">;

/** The library reads the service makes. index.ts wires them to the library core. */
export interface SimilarLibrary {
  /** Every row the user has (the deck's hiding rule reads them). */
  getUserTitleStates(userId: string): Promise<Result<UserTitleState[]>>;
  /** Seen titles of these media types rated at least minRating, highest first, at most limit. */
  getTopRatedSeen(userId: string, mediaTypes: readonly MediaType[], limit: number, minRating: number): Promise<Result<TitleId[]>>;
}

export interface SimilarServiceDeps {
  tmdb: SimilarTmdb;
  ratings: RatingsStore & RatingsDatasetProbe;
  library: SimilarLibrary;
  now?: () => Date;
  /**
   * The For You taste profile on the row (issue 284), for the accounts `isOn` says yes to (the for-you-v2 flag in
   * the app). Absent: every account gets the row as before.
   */
  taste?: {
    isOn(userId: string): Promise<boolean>;
    tmdb: Pick<TmdbClient, "titleFacts" | "discoverLists">;
    getUserTasteRows(userId: string): Promise<Result<TasteRow[]>>;
    /** Milliseconds, for the time limit. */
    clock?: () => number;
  };
}

export type SimilarService = ReturnType<typeof createSimilarService>;

/** Favorites come from both movies and series, whatever the title on screen is. */
const BOTH: readonly MediaType[] = ["movie", "tv"];

export function createSimilarService(deps: SimilarServiceDeps) {
  const { tmdb, ratings, library } = deps;
  const clock = deps.now ?? (() => new Date());

  /**
   * Titles to show under this title's card, best first, at most SIMILAR_LIMIT.
   * Empty when TMDB has no recommendations for it, or every one is filtered
   * out. Bad input returns a typed error. TMDB failing on the viewed title's
   * first recommendations page throws, so a caller can tell "nothing to
   * suggest" from "TMDB is down". Any other single lookup failing only drops
   * what it would have added.
   */
  async function similarTitles(userId: string, ref: TitleId): Promise<Result<SimilarTitle[]>> {
    const u = validateUserId(userId);
    if (!u.ok) return u;
    const error = titleIdError(ref);
    if (error) return fail({ code: "invalid_title", message: error });
    const viewed: TitleId = { mediaType: ref.mediaType, tmdbId: ref.tmdbId };
    const viewedKey = formatTitleKey(viewed);

    const pages = Array.from({ length: SIMILAR_REC_PAGES }, (_, i) => i + 1);
    // Read alongside the rest. Failing only leaves the row as it is without the taste profile.
    const tasteRead = (deps.taste ? readTaste(deps.taste, u.value, viewed) : Promise.resolve(null)).catch((err: unknown) => {
      console.warn("similar: the taste profile failed, ranking without it:", err);
      return null;
    });
    const [recPages, states, liked] = await Promise.all([
      Promise.all(
        // Only the first page decides "TMDB is down". A later page failing just leaves fewer candidates.
        pages.map((page) =>
          page === 1 ? tmdb.recommendations(viewed, {}, page) : tmdb.recommendations(viewed, {}, page).catch(() => null),
        ),
      ),
      library.getUserTitleStates(u.value),
      // One extra, since the viewed title may be among them.
      library.getTopRatedSeen(u.value, BOTH, FAVORITE_COUNT + 1, FAVORITE_MIN_RATING),
    ]);
    if (!states.ok) return states;
    if (!liked.ok) return liked;

    const first = recPages[0]!;
    const fromTmdb: TitleSummary[] = recPages
      .slice(0, Math.max(1, first.totalPages))
      .flatMap((p) => p?.results ?? []);
    if (fromTmdb.length === 0) return ok([]);
    const taste = await tasteRead;
    // The taste lookups' titles follow TMDB's own, so they count as less close.
    const recommendations = taste ? [...fromTmdb, ...taste.widened] : fromTmdb;

    const favoriteRefs = liked.value.filter((f) => formatTitleKey(f) !== viewedKey).slice(0, FAVORITE_COUNT);
    // Details through lookupTitles, which reads the 7-day details cache and never refreshes streaming
    // availability the row doesn't show. A title it can't read is left out of the map, and drops only itself.
    const [favoriteDetails, favoriteRecs] = await Promise.all([
      tmdb.lookupTitles(favoriteRefs),
      Promise.all(
        favoriteRefs.map((f) =>
          tmdb.recommendations(f, {}, 1).catch((err: unknown) => {
            console.warn(`similar: liked title ${formatTitleKey(f)} failed:`, err);
            return null;
          }),
        ),
      ),
    ]);
    const favorites = favoriteRefs.flatMap((f, i): Favorite[] => {
      const name = favoriteDetails.get(formatTitleKey(f))?.title;
      const recs = favoriteRecs[i];
      return name && recs ? [{ title: name, recommendations: recs.results }] : [];
    });

    let candidates = shortlist({ viewed, recommendations, favorites, visible: createVisibilityCheck(states.value, clock()) });
    if (taste) candidates = await taste.rerank(candidates);

    const found = await tmdb.lookupTitles(candidates.map((c) => c.summary));
    const details = new Map<string, FoundDetails>();
    for (const [key, d] of found) details.set(key, { imdbId: d.imdbId, collectionId: d.collectionId });

    const imdbIds = [...details.values()].flatMap((d) => (d.imdbId ? [d.imdbId] : []));
    let rated: ReadonlyMap<string, ImdbRating> | "unavailable";
    try {
      // Throws when the ratings table is empty (the first daily load has not landed): then the floor is skipped.
      rated = await getRatingsForFilter(ratings, imdbIds);
    } catch (err) {
      console.warn("similar: IMDb ratings unavailable:", err);
      rated = "unavailable";
    }
    return ok(finalize(candidates, details, rated));
  }

  /**
   * The taste profile for this row, or null when the flag is off or the user has no rows: the titles that widen the
   * row, and a re-rank of its shortlist. Any lookup failing only leaves out what it would have added.
   */
  async function readTaste(taste: NonNullable<SimilarServiceDeps["taste"]>, userId: string, viewed: TitleId) {
    if (!(await taste.isOn(userId))) return null;
    const rows = await taste.getUserTasteRows(userId);
    if (!rows.ok || rows.value.length === 0) return null;
    const clockMs = taste.clock ?? Date.now;
    const deadlineAt = clockMs() + TASTE_BUDGET.gatherMs;
    const budget = (limit: number): FetchBudget => ({ limit, concurrency: TASTE_BUDGET.concurrency, deadlineAt, clock: clockMs });
    const sorted: SortedTitle[] = toSorted(rows.value);
    const viewedKey = formatTitleKey(viewed);
    // The viewed title first, then the strongest signals.
    const strongest = chooseVoters(sorted).map((s) => parseTitleKey(s.key)!);
    const read = await taste.tmdb.titleFacts([viewed, ...strongest], budget(1 + TASTE_BUDGET.sortedFacts));
    const facts = new Map<string, StoredFacts>(read.found);
    const profile = buildProfile(sorted, facts, FOR_YOU_PARAMS);
    const viewedFacts = facts.get(viewedKey);
    const queries = viewedFacts ? anchorQueries(viewedKey, viewedFacts, profile).slice(0, TASTE_BUDGET.anchorLookups) : [];
    const lists = queries.length > 0 ? await taste.tmdb.discoverLists(queries, budget(queries.length)) : null;
    const widened = lists ? [...lists.found.values()].flat() : [];
    return {
      widened,
      rerank: async (candidates: Shortlisted[]): Promise<Shortlisted[]> => {
        const more = await taste.tmdb.titleFacts(candidates.map((c) => c.summary), budget(TASTE_BUDGET.shortlistFacts));
        for (const [key, f] of more.found) facts.set(key, f);
        const scores = tasteScores(
          candidates.map((c) => ({ key: formatTitleKey(c.summary), genreIds: c.summary.genreIds })),
          sorted,
          facts,
          FOR_YOU_PARAMS,
          profile,
        );
        return candidates.map((c) => ({ ...c, score: c.score + TASTE_WEIGHT * (scores.get(formatTitleKey(c.summary)) ?? 0) }));
      },
    };
  }

  return { similarTitles };
}
