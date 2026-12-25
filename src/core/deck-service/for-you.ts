// The For You deck dealt by the ranker (src/core/for-you, issue 284). getDeck
// calls it in place of the recommendation streams when the mode is For You.
//
// Every call rebuilds the deal from the user's rows as they are now, so a sort
// shapes the next page: the voters' cached recommendation lists, the profile's
// discover lookups, and the titles' facts (title_facts) are read from shared
// stores, and only what is missing is fetched, within FOR_YOU_V2's budgets and
// its time limit. Then the ranker scores the pool and deals it with the deck's
// seed, and this takes the first FOR_YOU_V2.batch titles the deck has not
// dealt yet and can show.
//
// The bound on TMDB work per call (on a cold cache; a warm one sends none):
// - facts of sorted titles: FOR_YOU_V2.sortedFacts
// - voters' recommendation lists: FOR_YOU_V2.voterLists (cached a week)
// - discover and person-credits lookups: FRESH_LOOKUPS (cached three days)
// - shortlist facts: FOR_YOU_V2.shortlistFacts
// - card details: FOR_YOU_V2.cardLookups at most, plus one outage check when most of one or two fail (./outage.ts)
// So at most 16 + 16 + 8 + 80 + 15 = 135, none of the pool's started after
// FOR_YOU_V2.gatherMs. Plus one IMDb ratings query for the shortlist and one
// for the cards.

import { createFilterMatcher, createVisibilityCheck } from "../deck/build-deck";
import {
  DETAILS_CAP,
  FOR_YOU_PARAMS,
  planDiscover,
  queryKey,
  rankForYou,
  shortlistFor,
  signalWeight,
  chooseVoters,
  type Discovered,
  type ForYouInput,
  type PoolTitle,
  type QualityLookup,
  type SortedTitle,
} from "../for-you";
import type { TasteRow } from "../library/queries";
import type { FetchBudget, TmdbClient } from "../tmdb/client";
import { isPermanentTmdbFailure } from "../tmdb/http";
import type { StoredFacts } from "../tmdb/facts";
import type { ListTitle, TitleDetails, TitleSummary } from "../tmdb/types";
import { formatTitleKey, parseTitleKey } from "../title-id";
import type { DeckFilters, ImdbRating, MediaType, TitleId } from "../types";
import { buildCard, imdbState, toCandidate } from "./card";
import { DETAILS_CONCURRENCY, FOR_YOU_V2 } from "./constants";
import { outageCheck } from "./outage";
import type { DeckPageCard, DeckStats } from "./types";

/** The TMDB calls the ranked deck makes. */
export type ForYouTmdb = Pick<TmdbClient, "titleFacts" | "recommendationLists" | "discoverLists" | "getTitleDetailsMany" | "isAnswering">;

export interface RankedDealInput {
  rows: readonly TasteRow[];
  mediaTypes: readonly MediaType[];
  filters: DeckFilters;
  providerIds: readonly number[];
  country: string;
  now: Date;
  /** The deck's shuffle seed, or null for the ranked order with no draw (tests). */
  shuffleSeed: string | null;
  /** Whether this deck has already dealt the title, or passed it over (by key). */
  dealtBefore: (key: string) => boolean;
  stats: DeckStats;
}

export interface RankedDeal {
  cards: DeckPageCard[];
  /** Keys of the titles this page dealt as cards, in order. */
  dealt: string[];
  /** Keys of the titles this page passed over (details failed, or a filter only details can check refused them). */
  passed: string[];
  /** As on DeckPage: the page is empty, and without the minimum IMDb rating it would not be. */
  emptiedByMinimum: boolean;
  /** True when the deal has no title left to deal after this page. */
  done: boolean;
}

export interface RankedDealDeps {
  tmdb: ForYouTmdb;
  /** IMDb ratings by IMDb ID, or "unavailable" when they can't be trusted (the deck service's lookupRatings). */
  lookupRatings(imdbIds: readonly string[]): Promise<ReadonlyMap<string, ImdbRating> | "unavailable">;
  /** Milliseconds, for the time limit. */
  clock?: () => number;
}

/** The user's rows as the ranker's signals. */
export function toSorted(rows: readonly TasteRow[]): SortedTitle[] {
  return rows.flatMap((r) => {
    const key = formatTitleKey(r);
    const at = r.updatedAt instanceof Date ? r.updatedAt.getTime() : new Date(r.updatedAt).getTime();
    return [{ key, status: r.status, rating: r.status === "seen" ? r.rating : null, at: Number.isFinite(at) ? at : 0 }];
  });
}

/** Whether any row of these media types says something about the user's taste: For You has something to go on. */
export function hasSignal(rows: readonly TasteRow[], mediaTypes: readonly MediaType[]): boolean {
  return toSorted(rows).some((s) => mediaTypes.includes(parseTitleKey(s.key)!.mediaType) && signalWeight(s, FOR_YOU_PARAMS) !== 0);
}

const toPoolTitle = (t: ListTitle | TitleSummary): PoolTitle => ({
  key: formatTitleKey(t),
  mediaType: t.mediaType,
  genreIds: t.genreIds,
  popularity: t.popularity,
  voteAverage: "voteAverage" in t ? t.voteAverage : t.tmdbVoteAverage,
  voteCount: "voteCount" in t ? t.voteCount : t.tmdbVoteCount,
  year: t.year,
});

const idOf = (key: string): TitleId => parseTitleKey(key)!;

export async function dealRanked(deps: RankedDealDeps, input: RankedDealInput): Promise<RankedDeal> {
  const { tmdb } = deps;
  const clock = deps.clock ?? Date.now;
  const { stats, filters, providerIds, country } = input;
  const deadlineAt = clock() + FOR_YOU_V2.gatherMs;
  const budget = (limit: number): FetchBudget => ({ limit, concurrency: FOR_YOU_V2.concurrency, deadlineAt, clock });

  const sorted = toSorted(input.rows);
  // The strongest signals first, so a cold cache fetches the facts and lists that matter most.
  const voters = chooseVoters(sorted);
  const byStrength = [
    ...voters,
    ...sorted.filter((s) => !voters.includes(s)),
  ].map((s) => idOf(s.key));

  const [sortedFacts, recs] = await Promise.all([
    tmdb.titleFacts(byStrength, budget(FOR_YOU_V2.sortedFacts)),
    tmdb.recommendationLists(voters.map((v) => idOf(v.key)), budget(FOR_YOU_V2.voterLists)),
  ]);
  stats.detailLookups += sortedFacts.fetched;
  stats.listLookups += recs.fetched;
  const facts = new Map<string, StoredFacts>(sortedFacts.found);

  const queries = planDiscover(sorted, facts, input.mediaTypes);
  const found = await tmdb.discoverLists(queries, budget(queries.length));
  stats.listLookups += found.fetched;
  const discovered: Discovered[] = queries.flatMap((query) => {
    const list = found.found.get(queryKey(query));
    return list ? [{ query, results: list.map(toPoolTitle) }] : [];
  });
  const recommendations = new Map<string, PoolTitle[]>();
  for (const [key, list] of recs.found) recommendations.set(key, list.map(toPoolTitle));

  // Nothing to deal from because every lookup failed is a TMDB outage, not the end of the deck: throw, as the
  // stream path does when every list lookup fails, so the client retries rather than showing an empty deck.
  if (voters.length > 0 && recs.found.size === 0 && discovered.length === 0) {
    throw new Error("getDeck: every For You list lookup failed, so the deck cannot be dealt");
  }

  // Which candidates may be dealt, besides the ranker's own rules: the deck's genre and era filters (from the list
  // summary; services and the IMDb minimum need the details, so they are checked on the cards), the deck's hiding
  // rule, and not dealt before in this deck.
  const visible = createVisibilityCheck(input.rows, input.now);
  const listMatch = createFilterMatcher({ ...filters, onMyServices: false, minImdbRating: undefined }, []);
  const dealable = (t: PoolTitle): boolean => {
    if (input.dealtBefore(t.key)) return false;
    const id = idOf(t.key);
    return (
      visible(id) &&
      listMatch({ ...id, title: "", year: t.year ?? null, genreIds: [...t.genreIds], popularity: t.popularity, tmdbVoteAverage: t.voteAverage, tmdbVoteCount: t.voteCount })
    );
  };

  const base: Omit<ForYouInput, "facts" | "quality"> = { sorted, recommendations, discovered, mediaTypes: input.mediaTypes, dealable };
  const shortlist = shortlistFor(base);
  const shortlistFacts = await tmdb.titleFacts(shortlist.map(idOf), budget(FOR_YOU_V2.shortlistFacts));
  stats.detailLookups += shortlistFacts.fetched;
  for (const [key, f] of shortlistFacts.found) facts.set(key, f);

  // Quality from IMDb, through the IMDb ids the facts carry. A title with none scores as average. When the ratings
  // can't be read, TMDB's vote average stands in (the ranker's default).
  const imdbIds = shortlist.flatMap((key) => {
    const id = facts.get(key)?.imdbId;
    return id ? [id] : [];
  });
  const rated = imdbIds.length > 0 ? await deps.lookupRatings(imdbIds) : new Map<string, ImdbRating>();
  const quality: QualityLookup | undefined =
    rated === "unavailable"
      ? undefined
      : (key) => {
          const id = facts.get(key)?.imdbId;
          const r = id ? rated.get(id) : undefined;
          return r ? { rating: r.rating, votes: r.votes } : null;
        };

  const params = input.shuffleSeed === null ? { ...FOR_YOU_PARAMS, draw: 0 } : FOR_YOU_PARAMS;
  const { order } = rankForYou({ ...base, facts, quality }, params, input.shuffleSeed ?? "");

  // The cards: the first titles of the deal that pass the filters only details can check. Without those filters,
  // take a few spares for titles whose details fail; with them, look further down the deal.
  const needsDetails = filters.onMyServices === true || typeof filters.minImdbRating === "number";
  const lookups = needsDetails ? FOR_YOU_V2.cardLookups : FOR_YOU_V2.batch + 2;
  const tried = order.slice(0, lookups);
  stats.detailLookups += tried.length;
  const looked = await tmdb.getTitleDetailsMany(tried.map(idOf), country, DETAILS_CONCURRENCY);
  let failures = 0;
  const details = new Map<string, TitleDetails>();
  for (const key of tried) {
    const r = looked.get(key);
    if (r?.ok) {
      if (r.value) details.set(key, r.value);
      continue;
    }
    const err = r ? r.error : new Error("no details result");
    if (!isPermanentTmdbFailure(err)) failures++;
    console.warn(`deck: details lookup failed for ${key}, leaving it out of this page:`, err);
  }
  const isOutage = outageCheck(tmdb);
  if (await isOutage(failures, tried.length)) {
    throw new Error(`getDeck: ${failures} of ${tried.length} TMDB details lookups failed, so the deck cannot move forward`);
  }
  // "On my services" leaves out a title whose availability is unknown (its providers lookup failed with nothing
  // cached). When that is most of the page, together with details failures, it is a providers outage: throw before
  // the cursor moves, as the stream path does, so the client retries rather than passing over titles that are fine.
  if (filters.onMyServices) {
    let unknownProviders = 0;
    for (const d of details.values()) if (d.providersByCountry === null) unknownProviders++;
    const unplaceable = failures + unknownProviders;
    if (unknownProviders > 0 && (await isOutage(unplaceable, tried.length))) {
      throw new Error(
        `getDeck: streaming availability is unknown for ${unknownProviders} of ${tried.length} titles and ${failures} details lookups failed, so "on my services" can't be applied`,
      );
    }
  }
  const cardImdbIds = [...details.values()].flatMap((d) => (d.imdbId ? [d.imdbId] : []));
  const ratingMap = cardImdbIds.length > 0 ? await deps.lookupRatings(cardImdbIds) : new Map<string, ImdbRating>();
  if (ratingMap === "unavailable" && typeof filters.minImdbRating === "number") {
    throw new Error("getDeck: IMDb ratings are unavailable, so a minimum IMDb rating can't be applied");
  }
  const fullMatch = createFilterMatcher(filters, providerIds);
  const cards: DeckPageCard[] = [];
  const dealt: string[] = [];
  const passed: string[] = [];
  let used = 0;
  for (const key of tried) {
    if (cards.length === FOR_YOU_V2.batch) break;
    used++;
    const d = details.get(key);
    // Passed over on this page (failed details or a filter): remembered apart from the cards, so later pages look
    // further down the deal.
    if (!d || !fullMatch(toCandidate(d, d, ratingMap, country))) {
      passed.push(key);
      continue;
    }
    dealt.push(key);
    const card = buildCard({ details: d, imdb: imdbState(d.imdbId, ratingMap), country, userProviderIds: providerIds, userState: null });
    cards.push({ ...card, source: "for_you" });
  }
  const withoutMinimum = createFilterMatcher({ ...filters, minImdbRating: undefined }, providerIds);
  const emptiedByMinimum =
    cards.length === 0 && [...details.values()].some((d) => withoutMinimum(toCandidate(d, d, ratingMap, country)));
  stats.pools.for_you = { taken: shortlist.length, enriched: details.size, dealt: cards.length };
  // The shortlist is the best DETAILS_CAP of the pool. When it was full, the next call's holds the next titles.
  return { cards, dealt, passed, emptiedByMinimum, done: used >= order.length && shortlist.length < DETAILS_CAP };
}
