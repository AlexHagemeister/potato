// The deck service: the layer the Discover screen, Search, and a future MCP
// call for cards. It gathers what the pure deck engine needs (the user's
// states, settings, and candidate pools from TMDB), runs the engine, and turns
// its output into full cards.
//
// Dependencies are injected, so tests run with a fake TMDB client and fake
// repositories. index.ts wires the real ones.
//
// Each new deck (a call without a cursor) gets a shuffle seed, carried in the
// cursor: the caller's (DeckRequest.shuffleSeed), or else a fresh random one.
// A caller that holds its seed gets the same deal again, which is how the
// Discover screen keeps its cards through a settings refresh or a retry. The
// seed sets the order each stream reads its first pages in
// (Stream) and the order the engine deals each page's titles, so choosing the
// same mode and filters again deals a different run of cards.
//
// The bound on TMDB work per getDeck call (Vercel Hobby, a fast first card,
// and politeness to TMDB, which publishes no fixed rate limit):
// - List lookups: at most MAX_PAGES_PER_STREAM per stream. Streams are one per
//   discover pool and media type (at most 3 * 2) plus one per "for you" seed
//   (at most FOR_YOU_SEED_COUNT), so at most 3 * 11 = 33. Usually one per
//   stream, and discover pages are shared across users in the cache. A new
//   deck's first shuffled page can lie past the end of a short list: TMDB
//   answers with no titles and the list's real length, and the stream moves
//   to a page that exists. That costs a short list one extra lookup per deck,
//   inside the same per-stream budget.
// - Details lookups: one per title taken, at most POOL_QUOTA per pool (times
//   the pool's blend weight in the blend), so 20 for a single mode and 32 for
//   the blend at even weights. With a minimum IMDb rating a thin page takes up
//   to MIN_RATING_TAKE_ROUNDS rounds, so at most 3 times that (60 and 96).
//   They run DETAILS_CONCURRENCY at a time. The details cache is shared, and
//   getCard reads the same entries. When most of a page of one or two fail, one
//   more small request asks whether TMDB answers at all (./outage.ts).
// - One IMDb ratings query per round, plus a one-row probe of the ratings
//   table when a query finds nothing (see lookupRatings).
// - Time: each TMDB request gives up by TMDB_REQUEST_DEADLINE_MS (3.5 s), so a
//   TMDB outage costs about one deadline per wave of DETAILS_CONCURRENCY
//   lookups, plus the list reads (issue 108). At the worst (96 details in 12
//   waves, 3 sequential list pages) that is under a minute.

import { randomBytes } from "node:crypto";
import { MEDIA_TYPES } from "@/db/constants";
import { activePools, buildDeck, createFilterMatcher, createVisibilityCheck, dealsForYou, forYouLock, gatesOnVotes, isForYouUnlocked } from "../deck/build-deck";
import { isShuffleSeed, seededFrontWeightedOrder } from "../deck/shuffle";
import { getRatings, type RatingsDatasetProbe, type RatingsStore } from "../imdb/ratings";
import { parseFilters } from "../library/list";
import { fail, ok, validateUserId, type Result } from "../result";
import { DISCOVER_POOLS, type DiscoverPool, type TmdbClient } from "../tmdb/client";
import { TMDB_MAX_PAGE, TMDB_YEAR_RANGE } from "../tmdb/constants";
import { isPermanentTmdbFailure } from "../tmdb/http";
import type { DiscoverFilters, ResultPage, TitleDetails, TitleSummary } from "../tmdb/types";
import { formatTitleKey, titleIdError, toTitleId, tryFormatTitleKey } from "../title-id";
import {
  DISCOVERY_MODES,
  type Candidate,
  type DeckFilters,
  type DiscoveryMode,
  type ImdbRating,
  type MediaType,
  type PoolName,
  type TitleId,
  type UserTitleState,
} from "../types";
import { buildCard, imdbState, toCandidate } from "./card";
import {
  DETAILS_CONCURRENCY,
  FOR_YOU_SEED_COUNT,
  FOR_YOU_V2,
  MAX_HIDDEN_CHECK,
  MAX_PAGES_PER_STREAM,
  MIN_RATING_PAGE_TARGET,
  MIN_RATING_TAKE_ROUNDS,
  POOL_QUOTA,
  RATINGS_PROBE_TTL_MS,
  SHUFFLE_FRONT_BIAS,
  FOR_YOU_SHUFFLE_WINDOW_PAGES,
  SHUFFLE_WINDOW_PAGES,
} from "./constants";
import {
  canonicalFilters,
  decodeCursor,
  encodeCursor,
  dealtHash,
  passedHash,
  fingerprint,
  seedStreamHash,
  streamId,
  type CursorState,
  type StreamPosition,
  type StreamSpec,
} from "./cursor";
import type { Card, CardUserState, DeckPage, DeckPageCard, DeckRequest, DeckStats } from "./types";
import { cardUserState } from "./user-state";
import { outageCheck } from "./outage";
import { dealRanked, hasSignal, type ForYouTmdb } from "./for-you";
import type { TasteRow } from "../library/queries";

/** The TMDB calls the service makes. The app passes getTmdb(). */
export type DeckTmdb = Pick<TmdbClient, "discover" | "recommendations" | "getTitleDetails" | "getTitleDetailsMany" | "isAnswering">;

/** The library reads the service makes. index.ts wires them to the library core. */
export interface DeckLibrary {
  /** Every row the user has. The rated count that gates "for you" is its Seen rows (a Seen row always carries a rating). */
  getUserTitleStates(userId: string): Promise<Result<UserTitleState[]>>;
  getUserSettings(userId: string): Promise<Result<{ country: string; providerIds: number[] }>>;
  /** The user's row for one title, or null. */
  getTitleState(userId: string, ref: TitleId): Promise<Result<CardUserState | null>>;
  /** The user's Seen titles of these media types, each once, highest rating first (ties: most recently changed first), at most `limit`. */
  getTopRatedSeen(userId: string, mediaTypes: readonly MediaType[], limit: number): Promise<Result<TitleId[]>>;
  /** The user's rows for these titles only. Titles with no row are absent. */
  getTitleStatesFor(userId: string, refs: readonly TitleId[]): Promise<Result<UserTitleState[]>>;
}

export interface DeckServiceDeps {
  tmdb: DeckTmdb;
  ratings: RatingsStore & RatingsDatasetProbe;
  library: DeckLibrary;
  now?: () => Date;
  /**
   * The shuffle seed for a new deck (a getDeck call without a cursor) when the
   * caller passes none. By
   * default a random one, so every new deck is a fresh deal. Null deals the
   * deck in ranked order, with every list read from its first page (tests and
   * tuning).
   */
  newShuffleSeed?: () => string | null;
  /** Called with each getDeck call's counts. For the smoke test and tuning. */
  onStats?: (stats: DeckStats) => void;
  /**
   * The For You deck dealt by the ranker (./for-you.ts, issue 284). The app always passes it. Absent (tests): For You
   * is dealt from the recommendation streams.
   */
  ranked?: {
    tmdb: ForYouTmdb;
    getUserTasteRows(userId: string): Promise<Result<TasteRow[]>>;
  };
}

export type DeckService = ReturnType<typeof createDeckService>;

interface ParsedRequest {
  mode: DiscoveryMode;
  filters: DeckFilters;
  cursor: CursorState | null;
  /** The caller's shuffle seed for a new deck, or null to let the service make one. */
  shuffleSeed: string | null;
}

export function createDeckService(deps: DeckServiceDeps) {
  const { tmdb, ratings, library } = deps;
  const clock = deps.now ?? (() => new Date());
  const newShuffleSeed = deps.newShuffleSeed ?? randomShuffleSeed;
  /** Until when "the ratings table has rows" is trusted without asking again. */
  let datasetLoadedUntil = 0;

  /**
   * IMDb ratings for these IDs, or "unavailable" when they cannot be trusted
   * to mean what they say, so one bad query never sinks a deck that can do
   * without them (getDeck says which can) and a card
   * never claims "no rating" on IMDb's behalf (VISION invariant 5):
   * - the lookup failed, or
   * - it found nothing and the ratings table turns out to be empty (the first
   *   daily load has not landed), so a missing row says nothing about IMDb.
   * A lookup that finds any rating proves the table is loaded, so the probe
   * runs only when it finds none.
   */
  async function lookupRatings(imdbIds: readonly string[]): Promise<ReadonlyMap<string, ImdbRating> | "unavailable"> {
    try {
      const found = await getRatings(ratings, imdbIds);
      if (found.size === 0 && imdbIds.length > 0 && !(await datasetLoaded())) {
        console.warn("deck: the IMDb ratings table is empty");
        return "unavailable";
      }
      return found;
    } catch (err) {
      console.warn("deck: IMDb ratings lookup failed:", err);
      return "unavailable";
    }
  }

  async function datasetLoaded(): Promise<boolean> {
    const now = clock().getTime();
    if (now < datasetLoadedUntil) return true;
    const loaded = await ratings.hasAnyRatings();
    if (loaded) datasetLoadedUntil = now + RATINGS_PROBE_TTL_MS;
    return loaded;
  }

  /**
   * One page of the deck for the user. See DeckPage for how paging works.
   * Bad input (mode, filters, cursor) returns a typed error, and so does a
   * cursor from another user or from before a change to the settings its
   * lists depend on. A TMDB outage throws, so a caller never loops on a cursor
   * that cannot move and never reads an outage as the end of the deck: every
   * list lookup failing, most of a page's details lookups failing, or, under
   * "on my services", most of a page's titles having unknown availability or
   * failed details (see DETAILS_OUTAGE_MIN_FAILURES). A single title whose
   * details fail, or whose availability is unknown, is skipped. With a minimum
   * IMDb rating, ratings that can't be read are an outage too. Without one, they
   * hold back only the pools gated on votes (gatesOnVotes), whose titles TMDB's
   * numbers would misjudge: the other pools deal on, those keep their place in
   * the cursor, and the call throws when no other pool can move (issue 36). An outage in a
   * later take round ends the page instead of throwing: the cards already
   * found are dealt, and the cursor stays where that round began, so the next
   * call reads its titles again (issue 70).
   */
  async function getDeck(userId: string, request: DeckRequest = {}): Promise<Result<DeckPage>> {
    const u = validateUserId(userId);
    if (!u.ok) return u;
    const parsed = parseRequest(request);
    if (!parsed.ok) return parsed;
    const { mode, filters, cursor, shuffleSeed: askedSeed } = parsed.value;
    const now = clock();
    const mediaTypes: MediaType[] = filters.mediaTypes?.length
      ? MEDIA_TYPES.filter((m) => filters.mediaTypes!.includes(m))
      : [...MEDIA_TYPES];
    if (mode === "for_you" && deps.ranked) {
      return rankedDeck(u.value, deps.ranked, parsed.value, mediaTypes, now);
    }
    // A ranked deck's cursor reads no streams, so another mode, or a service without the ranker, refuses it.
    if (cursor?.ranked) return invalid("cursor belongs to a different deal, start again without a cursor");

    // Independent reads, in parallel. The seeds are read on every call, so the cursor never carries titles.
    // They are wasted if "for you" turns out locked, but they cost one small query.
    const [states, settings, seedRead] = await Promise.all([
      library.getUserTitleStates(u.value),
      library.getUserSettings(u.value),
      dealsForYou(mode) ? library.getTopRatedSeen(u.value, mediaTypes, FOR_YOU_SEED_COUNT) : ok<TitleId[]>([]),
    ]);
    if (!states.ok) return states;
    if (!settings.ok) return settings;
    if (!seedRead.ok) return seedRead;
    const ratedCount = states.value.filter((s) => s.status === "seen").length;

    const { country, providerIds } = settings.value;
    // Country and services shape the lists only through "on my services", so only then do they bind the cursor.
    const context = fingerprint(
      filters.onMyServices ? [u.value, country, ...[...new Set(providerIds)].sort((a, b) => a - b)] : [u.value],
    );
    if (cursor && cursor.context !== context) {
      return invalid("cursor belongs to another user or to changed country or services, start again without a cursor");
    }

    if (mode === "for_you" && !isForYouUnlocked(ratedCount)) return ok(forYouLock(ratedCount));

    const seeds = seedRead.value;
    if (mode === "for_you" && seeds.length === 0) return ok({ kind: "no_seeds", mode, mediaTypes: [...mediaTypes] });

    // With no services, "on my services" matches nothing. An empty provider list would also drop TMDB's server-side filter.
    if (filters.onMyServices && providerIds.length === 0) return ok({ kind: "cards", cards: [], nextCursor: null });

    // A cursor continues the deal it came from. A new deck takes the caller's seed, or else a new deal.
    const shuffleSeed = cursor ? cursor.shuffleSeed : (askedSeed ?? newShuffleSeed());
    if (shuffleSeed !== null && !isShuffleSeed(shuffleSeed)) throw new Error("getDeck: newShuffleSeed returned a bad shuffle seed");

    const active = activePools(mode, ratedCount);
    const pools = active.map((p) => p.pool);
    // The streams this request reads, each resumed from its place in the cursor if it has one. Anything else in the
    // cursor is ignored, never fetched. A seed title's stream is named by its title, so it keeps its place when the seed
    // titles reorder, and one new to the top 5 starts at its stream's first step.
    const specs = requestStreams(pools, mediaTypes, seeds, u.value).map((spec) => ({
      spec,
      position: cursor?.positions.get(streamId(spec)) ?? { page: 1, offset: 0 },
    }));

    const stats: DeckStats = { listLookups: 0, detailLookups: 0, pools: {} };
    const discoverFilters = toDiscoverFilters(filters, providerIds, country);
    const streams = specs.map(
      ({ spec, position }) =>
        new Stream(spec, position, pageOrder(shuffleSeed, spec), (page) => {
          stats.listLookups++;
          return spec.pool === "for_you"
            ? tmdb.recommendations(spec.seed, { genreIds: discoverFilters.genreIds, era: discoverFilters.era }, page)
            : tmdb.discover(spec.pool, { ...discoverFilters, mediaType: spec.mediaType }, page);
        }),
    );

    // Read every stream's current page in parallel, then take titles pool by pool.
    await Promise.all(streams.map((s) => s.load()));
    const visible = createVisibilityCheck(states.value, now);
    // "On my services" needs availability, and a minimum IMDb rating needs the IMDb ID, both of which the details
    // bring. The engine checks them after enrichment. A list summary has neither, so checking them here would take nothing.
    const matches = createFilterMatcher({ ...filters, onMyServices: false, minImdbRating: undefined }, []);
    const quotas = active.map(({ weight }) => (mode === "blend" ? Math.ceil(POOL_QUOTA.blend * weight) : POOL_QUOTA.single));
    // A minimum IMDb rating drops titles only after their details, so a thin page takes more rounds, within a fixed
    // bound (MIN_RATING_TAKE_ROUNDS). Without a minimum one round is the whole call, as before.
    const maxRounds = typeof filters.minImdbRating === "number" ? MIN_RATING_TAKE_ROUNDS : 1;
    const taken: TitleSummary[][] = active.map(() => []);
    const takenKeys = active.map(() => new Set<string>());
    const details = new Map<string, TitleDetails>();
    const lookedUp = new Set<string>();
    let ratingMap: ReadonlyMap<string, ImdbRating> | "unavailable" = new Map();
    // Round 0 always sets this or throws: maxRounds is at least 1, and only a later round can break early.
    let dealt!: Extract<ReturnType<typeof buildDeck>, { kind: "cards" }>;
    let emptiedByMinimum = false;
    const isOutage = outageCheck(tmdb);
    /** Where the cursor resumes when an outage held titles back, so they are read again. Null: where the streams stopped. */
    let resumeAt: StreamPosition[] | null = null;

    for (let round = 0; round < maxRounds; round++) {
      const roundStart = streams.map((s) => s.position);
      // Round 0 has no cards to keep, so its outage fails the call. A later round's ends the page (break after this).
      const outage = (message: string) => {
        if (round === 0) throw new Error(message);
        console.warn(`${message}. Dealing the ${dealt.cards.length} cards found before it.`);
        resumeAt = roundStart;
      };
      const fresh = await Promise.all(
        active.map(({ pool }, i) =>
          takeFromPool(
            streams.filter((s) => s.spec.pool === pool),
            quotas[i],
            (c) => visible(c) && matches(c),
            takenKeys[i],
          ),
        ),
      );
      if (round === 0) {
        const live = streams.filter((s) => !s.exhaustedAtStart);
        if (live.length > 0 && !live.some((s) => s.progressed)) {
          throw new Error("getDeck: every TMDB list lookup failed, so the deck cannot move forward");
        }
      } else if (fresh.every((list) => list.length === 0)) {
        break;
      }
      fresh.forEach((list, i) => taken[i].push(...list));

      // Enrich each new title once, even when two pools took it.
      const unique = new Map<string, TitleSummary>();
      for (const list of fresh) for (const s of list) {
        const key = tryFormatTitleKey(s)!;
        if (!lookedUp.has(key)) unique.set(key, s);
      }
      for (const key of unique.keys()) lookedUp.add(key);
      const before = new Set(details.keys());
      let detailFailures = 0;
      // One cache read for the whole page's titles (their providers in the user's country only), then TMDB for the misses
      // only, DETAILS_CONCURRENCY at a time.
      stats.detailLookups += unique.size;
      const looked = await tmdb.getTitleDetailsMany([...unique.values()], country, DETAILS_CONCURRENCY);
      for (const key of unique.keys()) {
        const result = looked.get(key);
        if (result?.ok) {
          if (result.value) details.set(key, result.value);
          continue;
        }
        const err = result ? result.error : new Error("no details result");
        // A request TMDB will always refuse is a title it cannot serve, like a 404: skip it, never count it as an outage.
        if (!isPermanentTmdbFailure(err)) detailFailures++;
        console.warn(`deck: details lookup failed for ${key}, leaving it out of this page:`, err);
      }
      // Most lookups failing is an outage: an empty or thin page with a cursor past these titles would lose them, and
      // could end the deck. Stop before the cursor moves past them. A few failures are titles TMDB cannot serve right
      // now: skip them, so one title that always fails never blocks the deck.
      if (await isOutage(detailFailures, unique.size)) {
        outage(`getDeck: ${detailFailures} of ${unique.size} TMDB details lookups failed, so the deck cannot move forward`);
        break;
      }
      // "On my services" leaves out a title whose availability is unknown (its providers lookup failed with nothing
      // cached), failing closed. When that is most of the page, together with details failures, it is a providers
      // outage: the same empty or thin page with a moved cursor would lose these titles (issue 104). Stop before the
      // cursor moves past them, as for a details outage. A few unknown titles are skipped, so the rest of the page is
      // dealt.
      if (filters.onMyServices) {
        let unknownProviders = 0;
        for (const key of unique.keys()) if (details.get(key)?.providersByCountry === null) unknownProviders++;
        const unplaceable = detailFailures + unknownProviders;
        if (unknownProviders > 0 && (await isOutage(unplaceable, unique.size))) {
          outage(
            `getDeck: streaming availability is unknown for ${unknownProviders} of ${unique.size} titles and ${detailFailures} details lookups failed, so "on my services" can't be applied`,
          );
          break;
        }
      }
      const imdbIds = [...details].flatMap(([key, d]) => (!before.has(key) && d.imdbId !== null ? [d.imdbId] : []));
      const found = await lookupRatings(imdbIds);
      if (found === "unavailable") {
        // With a minimum IMDb rating, ratings that can't be read would drop every title while the cursor moves past
        // them, and the deck would read as empty. That is an outage: stop before the cursor moves past them, as for TMDB.
        if (typeof filters.minImdbRating === "number") {
          outage("getDeck: IMDb ratings are unavailable, so a minimum IMDb rating can't be applied");
          break;
        }
        console.warn("deck: IMDb ratings are unavailable, cards show the rating as unavailable");
        ratingMap = "unavailable";
        // Without a minimum this is the only round. Hold the gated pools' titles back, unless that leaves the cursor
        // where it was: then the page would be empty for as long as the outage lasts.
        if (pools.some(gatesOnVotes)) {
          if (!streams.some((s) => s.progressed && !gatesOnVotes(s.spec.pool))) {
            outage("getDeck: IMDb ratings are unavailable, so top rated and deep cuts can't be dealt");
            break;
          }
          pools.forEach((pool, i) => gatesOnVotes(pool) && (taken[i] = []));
          resumeAt = streams.map((s, i) => (gatesOnVotes(s.spec.pool) ? roundStart[i] : s.position));
        }
      } else if (ratingMap !== "unavailable") {
        ratingMap = new Map([...ratingMap, ...found]);
      }

      const candidatePools: Partial<Record<PoolName, Candidate[]>> = {};
      pools.forEach((pool, i) => {
        candidatePools[pool] = taken[i].flatMap((s) => {
          const d = details.get(tryFormatTitleKey(s)!);
          return d ? [toCandidate(s, d, ratingMap, country)] : [];
        });
      });
      const deal = (f: DeckFilters) => {
        const built = buildDeck({
          states: states.value,
          userProviderIds: providerIds,
          filters: f,
          mode,
          now,
          ratedCount,
          pools: candidatePools,
          imdbRatings: ratingMap === "unavailable" ? "unavailable" : "loaded",
          shuffleSeed,
        });
        if (built.kind !== "cards") throw new Error("getDeck: the engine locked a deck the service had unlocked");
        return built;
      };
      dealt = deal(filters);
      // Still no card: would the same titles have dealt one without the minimum?
      emptiedByMinimum =
        dealt.cards.length === 0 &&
        typeof filters.minImdbRating === "number" &&
        deal({ ...filters, minImdbRating: undefined }).cards.length > 0;
      if (dealt.cards.length >= MIN_RATING_PAGE_TARGET) break;
    }
    pools.forEach((pool, i) => {
      const enriched = taken[i].filter((s) => details.has(tryFormatTitleKey(s)!)).length;
      stats.pools[pool] = { taken: taken[i].length, enriched, dealt: 0 };
    });

    const cards = dealt.cards.map((c): DeckPageCard => {
      const key = tryFormatTitleKey(c)!;
      const d = details.get(key)!;
      stats.pools[c.source]!.dealt++;
      const card = buildCard({
        details: d,
        imdb: imdbState(d.imdbId, ratingMap),
        country,
        userProviderIds: providerIds,
        // A dealt title is unsorted or a Skip that has run out, and both show as untouched (shownStatus).
        userState: null,
      });
      return { ...card, source: c.source };
    });

    const reached = resumeAt ?? streams.map((s) => s.position);
    const positions = specs.map(({ spec }, i) => ({ spec, position: reached[i] }));
    const nextCursor = positions.every((p) => p.position.page === 0)
      ? null
      : encodeCursor({
          mode,
          filters: canonicalFilters(filters),
          context,
          shuffleSeed,
          positions: new Map(positions.map(({ spec, position }) => [streamId(spec), position])),
        });

    deps.onStats?.(stats);
    return ok({ kind: "cards", cards, nextCursor, emptiedByMinimum });
  }

  /**
   * One page of the For You deck dealt by the new ranker (see ./for-you.ts). The same rules as getDeck's: the
   * unlock at FOR_YOU_MIN_RATINGS Seen titles, "no_seeds" when no row of the filtered media types says anything
   * about the user's taste, the cursor bound to the user (and their services under "on my services"), and the seed
   * rule (a new deck takes the caller's seed or a fresh one; a cursor carries it). A TMDB outage throws.
   */
  async function rankedDeck(
    userId: string,
    ranked: NonNullable<DeckServiceDeps["ranked"]>,
    { mode, filters, cursor, shuffleSeed: askedSeed }: ParsedRequest,
    mediaTypes: MediaType[],
    now: Date,
  ): Promise<Result<DeckPage>> {
    if (cursor && !cursor.ranked) return invalid("cursor belongs to a different deal, start again without a cursor");
    const [rows, settings] = await Promise.all([ranked.getUserTasteRows(userId), library.getUserSettings(userId)]);
    if (!rows.ok) return rows;
    if (!settings.ok) return settings;
    const { country, providerIds } = settings.value;
    const context = fingerprint(
      filters.onMyServices ? [userId, country, ...[...new Set(providerIds)].sort((a, b) => a - b)] : [userId],
    );
    if (cursor && cursor.context !== context) {
      return invalid("cursor belongs to another user or to changed country or services, start again without a cursor");
    }
    const ratedCount = rows.value.filter((s) => s.status === "seen").length;
    if (!isForYouUnlocked(ratedCount)) return ok(forYouLock(ratedCount));
    if (!hasSignal(rows.value, mediaTypes)) return ok({ kind: "no_seeds", mode: "for_you", mediaTypes: [...mediaTypes] });
    if (filters.onMyServices && providerIds.length === 0) return ok({ kind: "cards", cards: [], nextCursor: null });

    const shuffleSeed = cursor ? cursor.shuffleSeed : (askedSeed ?? newShuffleSeed());
    if (shuffleSeed !== null && !isShuffleSeed(shuffleSeed)) throw new Error("getDeck: newShuffleSeed returned a bad shuffle seed");
    const before = cursor?.ranked ?? { dealt: [], passed: [] };
    const dealtSet = new Set(before.dealt);
    const passedSet = new Set(before.passed);
    const stats: DeckStats = { listLookups: 0, detailLookups: 0, pools: {} };
    const deal = await dealRanked(
      { tmdb: ranked.tmdb, lookupRatings },
      {
        rows: rows.value,
        mediaTypes,
        filters,
        providerIds,
        country,
        now,
        shuffleSeed,
        dealtBefore: (key) => dealtSet.has(dealtHash(userId, key)) || passedSet.has(passedHash(userId, key)),
        stats,
      },
    );
    const nextCursor = deal.done
      ? null
      : encodeCursor({
          mode,
          filters: canonicalFilters(filters),
          context,
          shuffleSeed,
          positions: new Map(),
          ranked: {
            dealt: [...before.dealt, ...deal.dealt.map((key) => dealtHash(userId, key))].slice(-FOR_YOU_V2.dealtMemory),
            passed: [...before.passed, ...deal.passed.map((key) => passedHash(userId, key))].slice(-FOR_YOU_V2.passedMemory),
          },
        });
    deps.onStats?.(stats);
    return ok({ kind: "cards", cards: deal.cards, nextCursor, emptiedByMinimum: deal.emptiedByMinimum });
  }

  /**
   * The full card for one title, the same card the deck shows. For Search,
   * and for any screen that opens a title by its (media type, TMDB ID).
   */
  async function getCard(userId: string, ref: TitleId): Promise<Result<Card>> {
    const u = validateUserId(userId);
    if (!u.ok) return u;
    const error = titleIdError(ref);
    if (error) return fail({ code: "invalid_title", message: error });
    const id = toTitleId(ref);

    const [settings, state, details] = await Promise.all([
      library.getUserSettings(u.value),
      library.getTitleState(u.value, id),
      tmdb.getTitleDetails(id.mediaType, id.tmdbId),
    ]);
    if (!settings.ok) return settings;
    if (!state.ok) return state;
    if (!details) return fail({ code: "unknown_title" });

    const ratingMap = details.imdbId ? await lookupRatings([details.imdbId]) : new Map<string, ImdbRating>();
    return ok(
      buildCard({
        details,
        imdb: imdbState(details.imdbId, ratingMap),
        country: settings.value.country,
        userProviderIds: settings.value.providerIds,
        // An expired skip shows as untouched, as in Search (one rule, in cardUserState).
        userState: cardUserState(id, state.value, clock()),
      }),
    );
  }

  /**
   * Which of these titles the deck must no longer show, by the deck's own
   * hiding rule (on a list, or skipped until later). The Discover screen keeps
   * its queued cards across tab switches, and a title in that queue may have
   * been sorted elsewhere since (Search, Lists, another device): it sends the
   * queued titles here when it comes back, and drops the ones returned (VISION
   * invariant 3). One database read, no TMDB call. `refs` comes from the
   * client, so it is checked: a list of at most MAX_HIDDEN_CHECK titles.
   */
  async function hiddenTitles(userId: string, refs: unknown): Promise<Result<TitleId[]>> {
    const u = validateUserId(userId);
    if (!u.ok) return u;
    if (!Array.isArray(refs)) return fail({ code: "invalid_title", message: "expected a list of titles" });
    if (refs.length > MAX_HIDDEN_CHECK) {
      return fail({ code: "invalid_title", message: `at most ${MAX_HIDDEN_CHECK} titles per check` });
    }
    const ids = new Map<string, TitleId>();
    for (const ref of refs) {
      const error = titleIdError(ref);
      if (error) return fail({ code: "invalid_title", message: error });
      const id = toTitleId(ref as TitleId);
      ids.set(formatTitleKey(id), id);
    }
    if (ids.size === 0) return ok([]);
    const states = await library.getTitleStatesFor(u.value, [...ids.values()]);
    if (!states.ok) return states;
    const visible = createVisibilityCheck(states.value, clock());
    return ok([...ids.values()].filter((id) => !visible(id)));
  }

  return { getDeck, getCard, hiddenTitles };
}

function invalid<T>(message: string): Result<T> {
  return fail({ code: "invalid_deck_query", message });
}

/** A fresh shuffle seed: 12 random URL-safe characters. */
function randomShuffleSeed(): string {
  return randomBytes(9).toString("base64url");
}

/**
 * The order a stream reads its first pages in, for this deck's shuffle seed:
 * a shuffle that leans toward the front, different for each stream. The
 * window is SHUFFLE_WINDOW_PAGES for a discover list and the narrower
 * FOR_YOU_SHUFFLE_WINDOW_PAGES for a recommendations list. Empty for a deck
 * with no shuffle seed, which reads every list in TMDB's order.
 */
function pageOrder(shuffleSeed: string | null, spec: StreamSpec): number[] {
  if (shuffleSeed === null) return [];
  const window = spec.pool === "for_you" ? FOR_YOU_SHUFFLE_WINDOW_PAGES : SHUFFLE_WINDOW_PAGES;
  return seededFrontWeightedOrder(window, shuffleSeed, `pages|${streamId(spec)}`, SHUFFLE_FRONT_BIAS);
}

/** Checks a request that may have come from JSON (the API, an MCP call). */
function parseRequest(request: unknown): Result<ParsedRequest> {
  const raw = request ?? {};
  if (typeof raw !== "object" || Array.isArray(raw)) return invalid("request must be an object");
  const { mode = "blend", filters, cursor, shuffleSeed = null } = raw as Record<string, unknown>;
  if (shuffleSeed !== null && !isShuffleSeed(shuffleSeed)) return invalid("shuffleSeed must be 1 to 32 URL-safe characters");
  if (!(DISCOVERY_MODES as readonly unknown[]).includes(mode)) return invalid(`unknown discovery mode ${JSON.stringify(mode)}`);
  const f = parseFilters(filters);
  if (!f.ok) return invalid(f.error.code === "invalid_list_query" ? f.error.message : "filters are invalid");
  for (const year of [f.value.era?.fromYear, f.value.era?.toYear]) {
    if (typeof year === "number" && (year < TMDB_YEAR_RANGE.min || year > TMDB_YEAR_RANGE.max)) {
      return invalid(`era years must be from ${TMDB_YEAR_RANGE.min} to ${TMDB_YEAR_RANGE.max}, got ${year}`);
    }
  }
  const { fromYear, toYear } = f.value.era ?? {};
  if (typeof fromYear === "number" && typeof toYear === "number" && fromYear > toYear) {
    return invalid(`era fromYear ${fromYear} is after toYear ${toYear}`);
  }
  let state: CursorState | null = null;
  if (cursor !== undefined && cursor !== null) {
    const decoded = decodeCursor(cursor);
    if (typeof decoded === "string") return invalid(decoded);
    if (decoded.mode !== mode || decoded.filters !== canonicalFilters(f.value)) {
      return invalid("cursor belongs to a different mode or filters");
    }
    state = decoded;
  }
  return ok({ mode: mode as DiscoveryMode, filters: f.value, cursor: state, shuffleSeed });
}

/** The streams a request reads: each discover pool per media type, then one per "for you" seed, in seed order. */
function requestStreams(
  pools: readonly PoolName[],
  mediaTypes: readonly MediaType[],
  seeds: readonly TitleId[],
  userId: string,
): StreamSpec[] {
  const specs: StreamSpec[] = [];
  for (const pool of pools) {
    if (pool === "for_you") for (const seed of seeds) specs.push({ pool, seedHash: seedStreamHash(userId, seed), seed });
    else if ((DISCOVER_POOLS as readonly string[]).includes(pool)) {
      for (const mediaType of mediaTypes) specs.push({ pool: pool as DiscoverPool, mediaType });
    }
  }
  return specs;
}

/** The deck's filters in TMDB discover's terms. "On my services" becomes the user's providers in their country. */
function toDiscoverFilters(filters: DeckFilters, providerIds: readonly number[], country: string): Omit<DiscoverFilters, "mediaType"> {
  const out: Omit<DiscoverFilters, "mediaType"> = {};
  if (filters.genreIds?.length) out.genreIds = [...filters.genreIds];
  const fromYear = filters.era?.fromYear ?? undefined;
  const toYear = filters.era?.toYear ?? undefined;
  if (fromYear !== undefined || toYear !== undefined) out.era = { fromYear, toYear };
  if (filters.onMyServices) {
    out.providerIds = [...providerIds];
    out.watchRegion = country;
  }
  return out;
}

/**
 * One TMDB list, read forward from a position. It reads at most
 * MAX_PAGES_PER_STREAM pages per call. A failed read leaves the position
 * where it was, so the next call retries it. That holds for a 4xx TMDB will
 * not change on a retry (isPermanentTmdbFailure) too: it is a bug in our
 * request or a TMDB incident, and ending the stream on it would read as the
 * end of the deck (issue 36). A list that has truly run out ends the stream
 * on its own: TMDB answers a page past the end or a deleted seed title with
 * a 404, which the client reads as an empty page.
 *
 * The stream walks the list in steps. Step n reads page `order[n - 1]` while
 * the order lasts (the deck's shuffled window of first pages), and page n
 * after it, so every page is read exactly once: the window first, shuffled,
 * then the rest in TMDB's order. An empty order reads the list front to back.
 * The stream learns the list's last page from its first read, and from then
 * on steps over window pages that lie past it. A step that turns out to lie
 * past the end (the first read of a short list, or a list that shrank) reads
 * as an empty page and is stepped over the same way. Handing out a page's
 * last title moves the position to the next step at once, so a call that
 * stops at a page's end never leaves the next call a used-up page to read.
 */
class Stream {
  private step: number;
  private offset: number;
  private exhausted: boolean;
  private failed = false;
  private fetches = 0;
  private results: TitleSummary[] | null = null;
  /** The list's last page, once a read has told us. */
  private lastPage = 0;
  /** True once the position has moved (or the stream ran out) during this call. */
  progressed = false;
  readonly exhaustedAtStart: boolean;

  constructor(
    readonly spec: StreamSpec,
    start: StreamPosition,
    private readonly order: readonly number[],
    private readonly fetchPage: (page: number) => Promise<ResultPage<TitleSummary>>,
  ) {
    this.step = start.page;
    this.offset = start.offset;
    this.exhausted = start.page === 0;
    this.exhaustedAtStart = this.exhausted;
  }

  get position(): StreamPosition {
    return this.exhausted ? { page: 0, offset: 0 } : { page: this.step, offset: this.offset };
  }

  /** The TMDB page a step reads. */
  private pageAt(step: number): number {
    return step <= this.order.length ? this.order[step - 1] : step;
  }

  /** Makes sure the current page is loaded. False when the stream is out, failed, or over its page budget. */
  async load(): Promise<boolean> {
    if (this.results !== null) return true;
    if (this.exhausted || this.failed || this.fetches >= MAX_PAGES_PER_STREAM) return false;
    this.fetches++;
    const pageNumber = this.pageAt(this.step);
    try {
      const page = await this.fetchPage(pageNumber);
      this.results = page.results;
      this.lastPage = Math.min(page.totalPages, TMDB_MAX_PAGE);
      return true;
    } catch (err) {
      this.failed = true;
      const what = isPermanentTmdbFailure(err) ? "TMDB refused the list lookup" : "TMDB list lookup failed";
      console.warn(`deck: ${what} for ${streamId(this.spec)} page ${pageNumber}, keeping its place:`, err);
      return false;
    }
  }

  /** The next title in the list, or undefined when there is none to read in this call. */
  async next(): Promise<TitleSummary | undefined> {
    for (;;) {
      if (!(await this.load())) return undefined;
      const results = this.results!;
      this.progressed = true;
      if (this.offset < results.length) {
        const title = results[this.offset++];
        // Handing out a page's last title moves on at once, so a call that stops here saves the next step, not a
        // used-up page the next call would read again only to step past it (issue 36).
        if (this.offset === results.length) this.advance();
        return title;
      }
      // A page with nothing left to read: a step past the list's end, or a position saved at a page's end.
      this.advance();
      if (this.exhausted) return undefined;
    }
  }

  /** Moves to the first title of the next step whose page exists, or marks the stream exhausted when there is none. */
  private advance(): void {
    // The next step whose page exists. Inside the window that skips pages past the list's end.
    do this.step++;
    while (this.step <= this.order.length && this.pageAt(this.step) > this.lastPage);
    // Past the window a step is its own page number, so the list is done once the step passes its last page.
    if (this.step > this.order.length && this.step > this.lastPage) {
      this.exhausted = true;
    } else {
      this.offset = 0;
    }
    this.results = null;
  }
}

/**
 * Takes up to `quota` titles from a pool's streams, one per stream in turn,
 * skipping titles `admit` rejects and repeats within the pool. Keeping the
 * streams in turn mixes movies with series, and "for you" seeds with each
 * other, in the order they were given.
 *
 * Each round reads its streams in parallel, so a user who has sorted the
 * first pages of every stream waits for one round of page skips, not one per
 * stream. A round asks only as many streams as the quota has room for, so no
 * stream reads past a title it will not take. Titles land in stream order.
 */
async function takeFromPool(
  streams: readonly Stream[],
  quota: number,
  admit: (c: TitleSummary) => boolean,
  keys: Set<string> = new Set(),
): Promise<TitleSummary[]> {
  const out: TitleSummary[] = [];
  const nextAdmitted = async (s: Stream): Promise<TitleSummary | undefined> => {
    for (;;) {
      const c = await s.next();
      if (c === undefined) return undefined;
      const key = tryFormatTitleKey(c);
      if (key !== null && !keys.has(key) && admit(c)) {
        keys.add(key);
        return c;
      }
    }
  };
  let live = [...streams];
  while (out.length < quota && live.length > 0) {
    const round = live.slice(0, quota - out.length);
    // nextAdmitted checks and claims a key with no await in between, so parallel streams never take one title twice.
    const got = await Promise.all(round.map(nextAdmitted));
    const still: Stream[] = [];
    round.forEach((s, i) => {
      const c = got[i];
      if (c === undefined) return;
      out.push(c);
      still.push(s);
    });
    live = [...still, ...live.slice(round.length)];
  }
  return out;
}
