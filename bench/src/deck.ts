// Today's decks, run through the app's own deck service (src/core/deck-service)
// with bench dependencies: TMDB answers from the tape, the user's rows from the
// prepared dataset, and no IMDb ratings (no pool the bench scores reads them).
//
// What differs from the app, and why it does not change which titles are dealt:
// - Title details are built from the list summary (plus the TMDB collection
//   from the bench's title records) instead of a details lookup. For You and
//   Popular never read details to choose or order titles; the app only drops a
//   title whose details fail, which is rare.
// - Settings are country US with no services; no filter but the media type.

import { MemoryRatingsStore } from "../../src/core/imdb/ratings";
import { createDeckService, type DeckLibrary, type DeckTmdb } from "../../src/core/deck-service/service";
import type { TmdbClient } from "../../src/core/tmdb/client";
import type { TitleDetails, TitleSummary } from "../../src/core/tmdb/types";
import { formatTitleKey } from "../../src/core/title-id";
import { ok } from "../../src/core/result";
import { FOR_YOU_SEED_COUNT } from "../../src/core/deck-service/constants";
import type { MediaType, TitleId, UserTitleState } from "../../src/core/types";
import { idOf, type RankerUser } from "./data";
import { rng } from "./metrics";

export const BENCH_NOW = new Date("2026-12-04T12:00:00Z");
/** Deals per user for a shuffled deck: the expected hits are averaged over these shuffle seeds. */
export const DEALS = 4;
/** Seed titles today's For You reads (the app's own constant). */
export const FOR_YOU_SEEDS = FOR_YOU_SEED_COUNT;
/** getDeck calls one catalogue-restricted deck may page through, looking for 20 titles the dataset knows. */
export const MAX_CATALOGUE_CALLS = 6;

export interface Deal {
  /** The first page, exactly as the app deals it. */
  dealt: string[];
  /** The first 20 dealt titles the dataset knows, paging on through the deck (at most MAX_CATALOGUE_CALLS calls). */
  inCatalogue: string[];
}

/** The collection lookup the synthesized details carry, for the variety check. */
export type CollectionOf = (key: string) => number | null | undefined;

export function createBenchDeck(client: TmdbClient, collectionOf: CollectionOf) {
  const users = new Map<string, { user: RankerUser; tieSeed: number }>();

  const tmdb: DeckTmdb = {
    discover: client.discover,
    recommendations: client.recommendations,
    getTitleDetails: client.getTitleDetails,
    isAnswering: client.isAnswering,
    async getTitleDetailsMany(ids) {
      const out = new Map<string, { ok: true; value: TitleDetails | null }>();
      for (const id of ids) out.set(formatTitleKey(id), { ok: true, value: synthesize(id as TitleSummary, collectionOf) });
      return out;
    },
  };

  // A skip is taken as still away from the deck (most are: a skip lasts two weeks).
  const stateOf = (s: RankerUser["input"][number]): UserTitleState => ({
    ...idOf(s.k),
    status: s.s,
    skipUntil: s.s === "skipped" ? new Date(BENCH_NOW.getTime() + 86_400_000) : null,
  });

  const library: DeckLibrary = {
    async getUserTitleStates(userId) {
      return ok(must(userId).user.input.map(stateOf));
    },
    async getUserSettings() {
      return ok({ country: "US", providerIds: [] });
    },
    async getTitleState() {
      return ok(null);
    },
    async getTopRatedSeen(userId, mediaTypes, limit) {
      const { user, tieSeed } = must(userId);
      return ok(topRatedSeen(user, mediaTypes, limit, tieSeed));
    },
    async getTitleStatesFor(userId, refs) {
      const want = new Set(refs.map(formatTitleKey));
      return ok(must(userId).user.input.filter((s) => want.has(s.k)).map(stateOf));
    },
  };

  function must(userId: string) {
    const u = users.get(userId);
    if (!u) throw new Error(`bench deck: unknown user ${userId}`);
    return u;
  }

  // One rating row, so the service reads the (empty) ratings lookups as "loaded" and does not warn on each page.
  const ratings = new MemoryRatingsStore(new Map([["tt0000000", { rating: 5, votes: 1 }]]));
  const service = createDeckService({ tmdb, ratings, library, now: () => BENCH_NOW });

  /**
   * Deal `user` a deck in `mode` with shuffle seed number `deal`. The seed also breaks ties among equally rated
   * seed titles (the app breaks them by most recently changed, which a dataset without times does not have).
   */
  async function dealDeck(
    user: RankerUser,
    mode: "for_you" | "popular",
    mediaTypes: MediaType[],
    deal: number,
    inCatalogue: (key: string) => boolean,
  ): Promise<Deal> {
    users.set(user.id, { user, tieSeed: deal });
    // Each user gets their own deal, as in the app (a fresh seed per new deck), reproducible from (user, deal).
    const shuffleSeed = `${user.id}d${deal}`;
    const out: Deal = { dealt: [], inCatalogue: [] };
    let cursor: string | null = null;
    for (let call = 0; call < MAX_CATALOGUE_CALLS; call++) {
      const res = await service.getDeck(user.id, { mode, filters: { mediaTypes }, shuffleSeed, ...(cursor ? { cursor } : {}) });
      if (!res.ok) throw new Error(`getDeck failed for ${user.id}: ${JSON.stringify(res.error)}`);
      const page = res.value;
      if (page.kind !== "cards") throw new Error(`getDeck gave ${page.kind} for ${user.id}`);
      const keys = page.cards.map((c) => formatTitleKey(c));
      if (call === 0) out.dealt = keys;
      for (const k of keys) if (inCatalogue(k) && out.inCatalogue.length < 20) out.inCatalogue.push(k);
      if (out.inCatalogue.length >= 20 || page.nextCursor === null) break;
      cursor = page.nextCursor;
    }
    return out;
  }

  return { dealDeck };
}

/** The user's Seen titles, highest rating first, ties by most recent then by a seeded random order. */
export function topRatedSeen(user: RankerUser, mediaTypes: readonly MediaType[], limit: number, tieSeed: number): TitleId[] {
  const r = rng(tieSeed * 7919 + 17);
  const rows = user.input
    .filter((s) => s.s === "seen" && typeof s.r === "number" && mediaTypes.includes(idOf(s.k).mediaType))
    .map((s) => ({ s, tie: r() }));
  rows.sort((a, b) => b.s.r! - a.s.r! || (b.s.t ?? 0) - (a.s.t ?? 0) || a.tie - b.tie);
  return rows.slice(0, limit).map(({ s }) => idOf(s.k));
}

function synthesize(s: TitleSummary, collectionOf: CollectionOf): TitleDetails {
  const key = formatTitleKey(s);
  return {
    ...s,
    genres: s.genreIds.map((id) => ({ id, name: String(id) })),
    runtimeMinutes: null,
    numberOfSeasons: null,
    posterUrl: null,
    imdbId: null,
    trailerYouTubeKey: null,
    collectionId: s.mediaType === "movie" ? (collectionOf(key) ?? null) : null,
    providersByCountry: {},
  };
}
