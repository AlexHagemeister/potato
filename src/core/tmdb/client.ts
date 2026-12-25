// The TMDB client: the only code that talks to TMDB (CLAUDE.md architecture
// rule 4). Every response goes through the cache store. A title is always
// addressed by (media type, TMDB ID) (rule 1).

import type { CachePick, CacheStore } from "../cache/cache-store";
import { mapWithConcurrency } from "../concurrency";
import { errorText } from "../error-text";
import type { DiscoverQuery } from "../for-you/types";
import { formatTitleKey } from "../title-id";
import type { Candidate, MediaType, TitleId } from "../types";
import {
  DETAILS_WARM_EXPIRED_MS,
  DISCOVER_VOTE_FLOORS,
  FACTS_MAX_AGE_MS,
  LISTS_PROVIDERS_MAX_AGE_MS,
  TMDB_ANSWERING_TIMEOUT_MS,
  TMDB_CACHE_VERSION,
  TMDB_FANOUT_CONCURRENCY,
  TMDB_LANGUAGE,
  TMDB_MAX_PAGE,
  TMDB_TTL_MS,
  TMDB_YEAR_RANGE,
} from "./constants";
import { compactFacts, discoverByPath, discoverResults, factsPath, personCreditsPath, personCreditsResults, type StoredFacts, queryKey } from "./facts";
import { MemoryTitleFactsStore, type TitleFactsStore } from "./facts-store";
import { buildPath, isPermanentTmdbFailure, tmdbGet, TmdbError, type FetchFn, type Params, type SleepFn } from "./http";
import {
  normalizeDetailsCore,
  normalizeListProvider,
  normalizeProviders,
  normalizeRegions,
  normalizeSummary,
  type DetailsCore,
  type RawProvider,
  type RawTitle,
  type RawWatchProviders,
} from "./normalize";
import type {
  CountryProviders,
  DiscoverFilters,
  Genre,
  ListTitle,
  ProviderListEntry,
  ProvidersByCountry,
  ResultPage,
  TitleDetails,
  TitleSummary,
  WatchProvider,
  WatchRegion,
} from "./types";

/** The discover-backed pools. "for you" comes from recommendations instead. */
export type DiscoverPool = "popular" | "top_rated" | "deep_cuts";
export const DISCOVER_POOLS: readonly DiscoverPool[] = ["popular", "top_rated", "deep_cuts"];

/** Filters TMDB recommendations cannot apply server-side. They are applied to each page after the fetch. */
export type RecommendationFilters = Pick<DiscoverFilters, "genreIds" | "era">;

export interface TmdbClientOptions {
  /** TMDB API read access token (v4 bearer token). */
  token: string;
  cache: CacheStore;
  fetch?: FetchFn;
  sleep?: SleepFn;
  now?: () => Date;
  maxRetries?: number;
  /** Where titles' facts are kept (title_facts in the app). Defaults to memory. */
  facts?: TitleFactsStore;
  /**
   * How a cache write is run (issue 291). Given the write, it may put it off until after the response, as long as the
   * write still runs. Defaults to awaiting the write where it happens (scripts, crons, tests).
   */
  defer?: DeferWrite;
  /**
   * Asked once per lookupTitles call ("details", issue 359) and once per attachProviderIds call ("providers", issue
   * 206): the deferrer for refreshing expired copies, when the work in progress may use them meanwhile. Undefined, or
   * no option, means expired copies are refetched before the call answers.
   */
  deferRefresh?: (kind: RefreshKind) => DeferWrite | undefined;
}

/** What a read may answer with from an expired copy: a title's details, or where it streams. */
export type RefreshKind = "details" | "providers";

/**
 * Runs a cache write, or a refresh that ends in some, now and resolves when it is done, or hands it on to run later and
 * resolves at once.
 */
export type DeferWrite = (write: () => Promise<void>) => void | Promise<void>;

export type TmdbClient = ReturnType<typeof createTmdbClient>;

/**
 * How much fresh TMDB work one batch read may do (the For You lookups, issue 284): at most `limit` requests,
 * `concurrency` at a time, and none started once `deadlineAt` has passed (ms on `clock`, Date.now by default).
 * A request already started runs to its own deadline (TMDB_REQUEST_DEADLINE_MS). What is not fetched is left out,
 * or served from an expired copy when one is cached.
 */
export interface FetchBudget {
  limit: number;
  concurrency: number;
  deadlineAt?: number;
  clock?: () => number;
}

/** What one night's warm-up of titles' details did (refreshOldDetails). Counts of titles. */
export interface DetailsWarmUp {
  /** Had no cached copy, and has one now. */
  filled: number;
  /** Had a copy close to its purge, and has a fresh one now. */
  refreshed: number;
  /** TMDB has no such title, or sent nothing usable for it. */
  gone: number;
  /** Still waiting for a later night: over the bound, past the deadline, or their fetch failed. */
  left: number;
}

/** What a batch read found, and how many TMDB requests it sent (cache hits not counted). */
export interface BatchRead<T> {
  found: Map<string, T>;
  fetched: number;
}


/**
 * The ways of watching that count as "on my streaming services": by
 * subscription, free, or free with ads. Rent and buy do not count.
 */
export const STREAMING_MONETIZATION = ["flatrate", "free", "ads"] as const;

/** IDs of the services that stream a title in one country, in TMDB's display order, without duplicates. */
export function streamingProviderIds(country: CountryProviders | undefined): number[] {
  if (!country) return [];
  return [...new Set(STREAMING_MONETIZATION.flatMap((kind) => country[kind].map((p) => p.id)))];
}

export function createTmdbClient(options: TmdbClientOptions) {
  const now = options.now ?? (() => new Date());
  const http = {
    token: options.token,
    fetch: options.fetch ?? ((input: string, init?: RequestInit) => fetch(input, init)),
    sleep: options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))),
    now: () => now().getTime(),
    maxRetries: options.maxRetries,
  };
  const cache = options.cache;
  const defer: DeferWrite = options.defer ?? ((write) => write());

  const cacheKey = (kind: string, pathWithQuery: string) => `tmdb:v${TMDB_CACHE_VERSION}:${kind}:${pathWithQuery}`;

  /** The cached entry, fresh or expired, or undefined. A failing cache is treated as a miss, so TMDB still answers. */
  async function readCacheEntry<T>(key: string): Promise<CachedEntry<T> | undefined> {
    try {
      const entry = await cache.get(key);
      if (entry) return { data: entry.data as T, fresh: entry.expiresAt.getTime() > now().getTime(), expiresAt: entry.expiresAt };
    } catch (err) {
      console.warn(`tmdb cache read failed for ${key}:`, err);
    }
    return undefined;
  }

  /** A cache entry as a reader sees it: the stored value and whether it is still fresh. */
  type CachedEntry<T> = { data: T; fresh: boolean; expiresAt: Date };

  /**
   * Many entries in one read when the store supports it, keyed by cache key. Missing keys are absent. Null when the
   * store has no batch read or the batch read failed, so the caller reads one key at a time as before.
   */
  async function readCacheEntries(keys: readonly string[], pick?: CachePick): Promise<Map<string, CachedEntry<unknown>> | null> {
    if (!cache.getMany || keys.length === 0) return null;
    try {
      const rows = await cache.getMany(keys, pick);
      const at = now().getTime();
      return new Map([...rows].map(([key, { data, expiresAt }]) => [key, { data, fresh: expiresAt.getTime() > at, expiresAt }]));
    } catch (err) {
      console.warn(`tmdb cache batch read failed: ${errorText(err)}`);
      return null;
    }
  }

  /** The fresh cached value, or undefined. */
  async function readCache<T>(key: string): Promise<T | undefined> {
    const entry = await readCacheEntry<T>(key);
    return entry?.fresh ? entry.data : undefined;
  }

  /** Stores an entry through `defer`, so it may land after the response. A failed write is only a warning. */
  async function writeCache(key: string, data: unknown, ttlMs: number): Promise<void> {
    const expiresAt = new Date(now().getTime() + ttlMs);
    await defer(async () => {
      try {
        await cache.set(key, data, expiresAt);
      } catch (err) {
        console.warn(`tmdb cache write failed for ${key}:`, err);
      }
    });
  }

  /** Cache-through GET. A 404 resolves to null and is not cached. */
  async function cached<T>(kind: string, ttlMs: number, path: string, params: Params, map: (raw: unknown) => T): Promise<T | null> {
    const pathWithQuery = buildPath(path, params);
    const key = cacheKey(kind, pathWithQuery);
    const hit = await readCache<T>(key);
    if (hit !== undefined) return hit;
    const raw = await tmdbGet(http, pathWithQuery);
    if (raw === null) return null;
    const value = map(raw);
    await writeCache(key, value, ttlMs);
    return value;
  }

  /**
   * Whether TMDB answers at all: one small uncached request, tried once. The deck asks it to tell an outage from a
   * title TMDB always fails on (issue 36). A 429 is an answer (TMDB is up and slowing us down). A 401 or 403 is not:
   * it is about our token, so every other request fails too.
   */
  async function isAnswering(): Promise<boolean> {
    try {
      await tmdbGet({ ...http, maxRetries: 0, timeoutMs: TMDB_ANSWERING_TIMEOUT_MS }, "/configuration");
      return true;
    } catch (err) {
      return isPermanentTmdbFailure(err) || (err instanceof TmdbError && err.status === 429);
    }
  }

  const titlePath = (id: TitleId) => {
    formatTitleKey(id); // validates the pair, throws on a bad media type or ID
    return `/${id.mediaType}/${id.tmdbId}`;
  };
  const detailsKey = (id: TitleId) => cacheKey("details", buildPath(titlePath(id), { language: TMDB_LANGUAGE }));
  const providersKey = (id: TitleId) => cacheKey("providers", `${titlePath(id)}/watch/providers`);

  /** Full-details fetches in flight, by title key, so parallel callers on a cold cache share one request. */
  const inflight = new Map<string, Promise<{ core: DetailsCore; providers: ProvidersByCountry } | null>>();

  /**
   * Details and providers come from one request (append_to_response) but are
   * cached apart: details for 7 days, providers for 12 hours. When only the
   * providers have gone stale, only they are refetched.
   *
   * Expired entries are a fallback (judgment call 16): if a refetch fails,
   * the expired copy is served instead of failing the card. `providers` is
   * undefined when availability is unknown (needProviders false, or a failed
   * refresh with nothing cached).
   */
  async function loadDetails(
    id: TitleId,
    needProviders: boolean,
    preread?: { core: CachedEntry<DetailsCore> | undefined; providers: CachedEntry<ProvidersByCountry> | undefined },
  ): Promise<{ core: DetailsCore; providers?: ProvidersByCountry } | null> {
    const [core, providers] = preread
      ? [preread.core, needProviders ? preread.providers : undefined]
      : await Promise.all([
          readCacheEntry<DetailsCore>(detailsKey(id)),
          needProviders ? readCacheEntry<ProvidersByCountry>(providersKey(id)) : Promise.resolve(undefined),
        ]);

    if (core?.fresh) {
      if (!needProviders || providers?.fresh) return { core: core.data, providers: providers?.data };
      let fresh: ProvidersByCountry | null = null;
      try {
        fresh = await refreshProviders(id, providers?.data);
      } catch (err) {
        console.warn(`tmdb providers refresh failed for ${formatTitleKey(id)}, availability unknown:`, err);
      }
      return { core: core.data, providers: fresh ?? providers?.data };
    }

    const key = formatTitleKey(id);
    let pending = inflight.get(key);
    if (!pending) {
      pending = fetchDetails(id).finally(() => inflight.delete(key));
      inflight.set(key, pending);
    }
    try {
      return await pending;
    } catch (err) {
      if (core === undefined) throw err;
      console.warn(`tmdb details refetch failed for ${key}, serving stale:`, err);
      return { core: core.data, providers: providers?.data };
    }
  }

  /** One request for a title's details and providers, both written to the cache. Null when TMDB has no such title. */
  async function fetchDetails(id: TitleId): Promise<{ core: DetailsCore; providers: ProvidersByCountry } | null> {
    const raw = (await tmdbGet(
      http,
      buildPath(titlePath(id), {
        language: TMDB_LANGUAGE,
        append_to_response: "external_ids,videos,watch/providers",
        // Trailers in English plus those with no language set.
        include_video_language: "en,null",
      }),
    )) as RawTitle | null;
    if (raw === null) return null;
    const normalized = normalizeDetailsCore(raw, id.mediaType);
    if (normalized === null) return null;
    const freshProviders = normalizeProviders(raw["watch/providers"]);
    await Promise.all([
      writeCache(detailsKey(id), normalized, TMDB_TTL_MS.details),
      writeCache(providersKey(id), freshProviders, TMDB_TTL_MS.titleProviders),
    ]);
    return { core: normalized, providers: freshProviders };
  }

  /**
   * Everything a card shows. Null when TMDB has no such title. Its
   * providersByCountry is null when availability is unknown (a failed
   * refresh with nothing cached), never `{}`, which means it streams nowhere.
   */
  async function getTitleDetails(mediaType: MediaType, tmdbId: number): Promise<TitleDetails | null> {
    const loaded = await loadDetails({ mediaType, tmdbId }, true);
    if (!loaded) return null;
    return { ...loaded.core, providersByCountry: loaded.providers ?? null };
  }

  /**
   * Everything a card shows in one country, for many titles at once, keyed by formatTitleKey. Each value is what
   * getTitleDetails would give for that title, except that providersByCountry is only sure to hold `country` (a
   * title's providers in every country average about 26 KB, and a deck page reads dozens): its details, null when
   * TMDB has no such title, or the error its lookup threw, so the caller can tell a title TMDB will never serve from
   * an outage. The cache is read in one round trip for the whole batch, not two per title, with only `country` of
   * each providers entry. Misses and stale entries then take the same path as getTitleDetails (a refetch, or the
   * stale copy when TMDB fails), `concurrency` at a time.
   */
  async function getTitleDetailsMany(
    ids: readonly TitleId[],
    country: string,
    concurrency: number,
  ): Promise<Map<string, { ok: true; value: TitleDetails | null } | { ok: false; error: unknown }>> {
    const region = checkCountry(country);
    const unique = [...new Map(ids.map((id) => [formatTitleKey(id), id])).values()];
    const providerKeys = unique.map(providersKey);
    const prefetched = await readCacheEntries([...unique.map(detailsKey), ...providerKeys], { keys: providerKeys, field: region });
    const out = new Map<string, { ok: true; value: TitleDetails | null } | { ok: false; error: unknown }>();
    await mapWithConcurrency(unique, concurrency, async (id) => {
      try {
        const preread = prefetched
          ? {
              core: prefetched.get(detailsKey(id)) as CachedEntry<DetailsCore> | undefined,
              providers: prefetched.get(providersKey(id)) as CachedEntry<ProvidersByCountry> | undefined,
            }
          : undefined;
        const loaded = await loadDetails(id, true, preread);
        out.set(formatTitleKey(id), { ok: true, value: loaded ? { ...loaded.core, providersByCountry: loaded.providers ?? null } : null });
      } catch (error) {
        out.set(formatTitleKey(id), { ok: false, error });
      }
    });
    return out;
  }

  /**
   * Where a title streams, all countries. Null when TMDB has no such title.
   * An expired entry is served if the refresh fails.
   */
  async function getTitleProviders(id: TitleId): Promise<ProvidersByCountry | null> {
    const entry = await readCacheEntry<ProvidersByCountry>(providersKey(id));
    if (entry?.fresh) return entry.data;
    return refreshProviders(id, entry?.data);
  }

  /**
   * Fetches a title's providers and caches them. If the fetch throws and an
   * expired copy exists, returns that instead. A 404 resolves to null.
   */
  async function refreshProviders(id: TitleId, stale: ProvidersByCountry | undefined): Promise<ProvidersByCountry | null> {
    let raw: RawWatchProviders | null;
    try {
      raw = (await tmdbGet(http, `${titlePath(id)}/watch/providers`)) as RawWatchProviders | null;
    } catch (err) {
      if (stale === undefined) throw err;
      console.warn(`tmdb providers refresh failed for ${formatTitleKey(id)}, serving stale:`, err);
      return stale;
    }
    if (raw === null) return null;
    const providers = normalizeProviders(raw);
    await writeCache(providersKey(id), providers, TMDB_TTL_MS.titleProviders);
    return providers;
  }

  /** One discover page for a pool, filtered server-side by TMDB. */
  async function discover(pool: DiscoverPool, filters: DiscoverFilters, page = 1): Promise<ResultPage<TitleSummary>> {
    const { mediaType } = filters;
    formatTitleKey({ mediaType, tmdbId: 1 }); // validates the media type
    const params: Params = {
      language: TMDB_LANGUAGE,
      page: clampPage(page),
      include_adult: false,
      ...poolParams(pool, mediaType),
      ...filterParams(filters),
    };
    const result = await cached("discover", TMDB_TTL_MS.discover, `/discover/${mediaType}`, params, (raw) =>
      toPage(raw, () => mediaType),
    );
    return result ?? emptyPage(page);
  }

  /**
   * Titles TMDB recommends from a seed title, for the "for you" pool. TMDB
   * applies no filters to recommendations, so genre and era are applied here.
   * Availability is not known from this endpoint (see attachProviderIds).
   * An unknown seed gives an empty page.
   */
  async function recommendations(seed: TitleId, filters: RecommendationFilters = {}, page = 1): Promise<ResultPage<TitleSummary>> {
    const result = await cached(
      "recommendations",
      TMDB_TTL_MS.discover,
      `${titlePath(seed)}/recommendations`,
      { language: TMDB_LANGUAGE, page: clampPage(page) },
      (raw) => toPage(raw, (r) => mediaTypeOf(r.media_type) ?? seed.mediaType),
    );
    const base = result ?? emptyPage(page);
    return { ...base, results: base.results.filter((t) => matchesLocalFilters(t, filters)) };
  }

  /** Movies and series matching a free-text query. People and other result kinds are dropped. */
  async function searchTitles(query: string, page = 1): Promise<ResultPage<TitleSummary>> {
    const q = query.trim().replace(/\s+/g, " ");
    if (q === "") return emptyPage(1);
    const result = await cached(
      "search",
      TMDB_TTL_MS.search,
      "/search/multi",
      { query: q.toLowerCase(), language: TMDB_LANGUAGE, page: clampPage(page), include_adult: false },
      (raw) => toPage(raw, (r) => mediaTypeOf(r.media_type)),
    );
    return result ?? emptyPage(page);
  }

  async function getGenres(mediaType: MediaType): Promise<Genre[]> {
    formatTitleKey({ mediaType, tmdbId: 1 });
    const genres = await cached("genres", TMDB_TTL_MS.genres, `/genre/${mediaType}/list`, { language: TMDB_LANGUAGE }, (raw) =>
      ((raw as { genres?: { id?: number; name?: string }[] }).genres ?? [])
        .filter((g): g is Genre => Number.isSafeInteger(g.id) && typeof g.name === "string")
        .map((g) => ({ id: g.id, name: g.name })),
    );
    return genres ?? [];
  }

  /**
   * The streaming services available in a country, for movies and series
   * together, in TMDB's display order for that country.
   */
  async function getProviderList(country: string): Promise<ProviderListEntry[]> {
    const region = checkCountry(country);
    const lists = await Promise.all(
      (["movie", "tv"] as const).map(async (mediaType) => {
        const list = await cached(
          "provider-list",
          TMDB_TTL_MS.providerList,
          `/watch/providers/${mediaType}`,
          { language: TMDB_LANGUAGE, watch_region: region },
          (raw) =>
            ((raw as { results?: RawProvider[] }).results ?? [])
              .map((p) => normalizeListProvider(p, region))
              .filter((p): p is WatchProvider => p !== null),
        );
        return { mediaType, list: list ?? [] };
      }),
    );
    const merged = new Map<number, ProviderListEntry>();
    for (const { mediaType, list } of lists) {
      for (const p of list) {
        const existing = merged.get(p.id);
        if (existing) {
          existing.mediaTypes.push(mediaType);
          existing.displayPriority = Math.min(existing.displayPriority, p.displayPriority);
        } else {
          merged.set(p.id, { ...p, mediaTypes: [mediaType] });
        }
      }
    }
    return [...merged.values()].sort((a, b) => a.displayPriority - b.displayPriority || a.name.localeCompare(b.name));
  }

  /**
   * The countries TMDB has streaming data for, sorted by English name. Never
   * empty: TMDB always lists some, so a 404 or an empty list means the lookup
   * failed. That throws and is not cached, because settings code reads an
   * empty list as "no country is valid". If the refetch fails and an expired
   * list is cached, that list is served.
   */
  async function getWatchRegions(): Promise<WatchRegion[]> {
    const pathWithQuery = buildPath("/watch/providers/regions", { language: TMDB_LANGUAGE });
    const key = cacheKey("watch-regions", pathWithQuery);
    const entry = await readCacheEntry<WatchRegion[]>(key);
    const usable = entry && entry.data.length > 0 ? entry : undefined;
    if (usable?.fresh) return usable.data;
    try {
      const raw = await tmdbGet(http, pathWithQuery);
      const regions = raw === null ? [] : normalizeRegions(raw);
      if (regions.length === 0) throw new Error("TMDB returned no watch regions");
      await writeCache(key, regions, TMDB_TTL_MS.watchRegions);
      return regions;
    } catch (err) {
      if (!usable) throw err;
      console.warn("tmdb watch regions refetch failed, serving stale:", err);
      return usable.data;
    }
  }

  /**
   * IMDb IDs for many titles, keyed by formatTitleKey. Discover and search
   * results carry no IMDb ID, so this reads each title's details (cached for
   * 7 days, and needed anyway when the card shows). Null when TMDB has no
   * mapping or no such title. A title whose lookup fails also gets null, so
   * one bad title does not sink the batch.
   */
  async function resolveImdbIds(ids: readonly TitleId[]): Promise<Map<string, string | null>> {
    const unique = [...new Map(ids.map((id) => [formatTitleKey(id), id])).values()];
    const out = new Map<string, string | null>();
    await mapWithConcurrency(unique, TMDB_FANOUT_CONCURRENCY, async (id) => {
      try {
        const loaded = await loadDetails(id, false);
        out.set(formatTitleKey(id), loaded?.core.imdbId ?? null);
      } catch (err) {
        console.warn(`tmdb imdb id lookup failed for ${formatTitleKey(id)}:`, err);
        out.set(formatTitleKey(id), null);
      }
    });
    return out;
  }

  /**
   * Display details (title, year, poster, genres) for many titles, keyed by
   * formatTitleKey. For the Lists tab, which shows a row per title. It reads
   * each title's details through the cache (7 days) and skips streaming
   * availability, so a list never triggers provider refreshes. A title TMDB
   * does not know, or whose lookup fails with nothing cached, is left out of
   * the map, so one bad title does not sink the batch.
   *
   * Expired titles are refetched before it answers, except where a deferrer
   * is in scope (the deferRefresh option: Lists, a friend's lists, Watch
   * together): there it answers from their expired copies and refreshes them
   * in one deferred run.
   */
  function lookupTitles(ids: readonly TitleId[]): Promise<Map<string, DetailsCore>> {
    return readTitles(ids, options.deferRefresh?.("details"));
  }

  async function readTitles(ids: readonly TitleId[], deferRefresh?: DeferWrite): Promise<Map<string, DetailsCore>> {
    const unique = [...new Map(ids.map((id) => [formatTitleKey(id), id])).values()];
    const out = new Map<string, DetailsCore>();
    // One cache read for the whole batch when the store supports it: a list
    // of fifty titles is then one round trip, not fifty. Fresh hits are done.
    const prefetched = await readCacheEntries(unique.map(detailsKey));
    const expired: TitleId[] = [];
    const misses = unique.filter((id) => {
      const entry = prefetched?.get(detailsKey(id));
      if (!entry) return true;
      if (!entry.fresh) {
        if (!deferRefresh) return true;
        expired.push(id);
      }
      out.set(formatTitleKey(id), entry.data as DetailsCore);
      return false;
    });
    // The refresh is this same read with no deferrer. It reads the cache again first, so a title refetched since
    // (by attachProviderIds, say) costs no second request.
    if (deferRefresh && expired.length > 0) await deferRefresh(async () => void (await readTitles(expired)));
    // Misses, and expired entries with no deferrer, take the usual path: refetch, or serve stale if TMDB fails. The
    // batch read already said what the cache holds, so it isn't asked again.
    await mapWithConcurrency(misses, TMDB_FANOUT_CONCURRENCY, async (id) => {
      try {
        const core = prefetched?.get(detailsKey(id)) as CachedEntry<DetailsCore> | undefined;
        const loaded = await loadDetails(id, false, prefetched ? { core, providers: undefined } : undefined);
        if (loaded) out.set(formatTitleKey(id), loaded.core);
      } catch (err) {
        console.warn(`tmdb details lookup failed for ${formatTitleKey(id)}:`, err);
      }
    });
    return out;
  }

  /**
   * Keeps these titles' cached details from running out, for the daily cron (issue 206): fetches those with no copy
   * first, in the order given, then those whose copy expired over DETAILS_WARM_EXPIRED_MS ago, oldest first, within
   * `budget`. A failed fetch leaves the old copy as it was. A title TMDB answered 404 for, or sent no usable title
   * for, is left out for TMDB_TTL_MS.detailsMissing. Throws when the cache can't be read, since every title would look like a missing one.
   */
  async function refreshOldDetails(ids: readonly TitleId[], budget: FetchBudget): Promise<DetailsWarmUp> {
    const out: DetailsWarmUp = { filled: 0, refreshed: 0, gone: 0, left: 0 };
    const unique = [...new Map(ids.map((id) => [formatTitleKey(id), id])).values()];
    if (unique.length === 0) return out;
    if (!cache.getMany) throw new Error("refreshOldDetails needs a cache with a batch read");
    // Only the expiry is wanted, so the read brings back one small field of each copy.
    const keys = unique.map(detailsKey);
    const copies = await cache.getMany(keys, { keys, field: "imdbId" });
    const expiredAt = (id: TitleId) => copies.get(detailsKey(id))?.expiresAt.getTime();
    const cutoff = now().getTime() - DETAILS_WARM_EXPIRED_MS;
    const missing = unique.filter((id) => expiredAt(id) === undefined);
    const old = unique.filter((id) => expiredAt(id)! < cutoff).sort((a, b) => expiredAt(a)! - expiredAt(b)!);
    const candidates = [...missing, ...old];
    const unknown = await knownMissing(candidates, detailsMissingKey);
    const due = candidates.filter((id) => !unknown.has(formatTitleKey(id)));
    await withinBudget(due, budget, async (id) => {
      try {
        if (!(await fetchDetails(id))) {
          await writeCache(detailsMissingKey(id), true, TMDB_TTL_MS.detailsMissing);
          out.gone++;
        } else if (expiredAt(id) === undefined) out.filled++;
        else out.refreshed++;
      } catch (err) {
        console.warn(`tmdb details warm-up failed for ${formatTitleKey(id)}:`, err);
      }
    });
    out.left = due.length - out.filled - out.refreshed - out.gone;
    return out;
  }

  /**
   * Returns copies of the candidates with providerIds set to the services
   * that stream each title in `country` (subscription, free, or with ads;
   * not rent or buy), the field the deck's "on my services" filter reads.
   * A title TMDB does not know, or whose lookup fails with nothing cached,
   * keeps providerIds undefined (unknown). A title with no listing in the
   * country gets [] (known, streaming nowhere).
   *
   * It reads through the same details path as resolveImdbIds, so on a cold
   * cache one request per title serves both helpers, in either order or in
   * parallel.
   *
   * Expired copies are refetched before it answers, except where a deferrer
   * for providers is in scope (the deferRefresh option: the Lists tab only).
   * There a copy fetched at most LISTS_PROVIDERS_MAX_AGE_MS ago answers, and
   * is refreshed in one deferred run. An older copy, or none, is still fetched
   * first.
   */
  function attachProviderIds<T extends Candidate>(candidates: readonly T[], country: string): Promise<T[]> {
    return readProviderIds(candidates, country, options.deferRefresh?.("providers"));
  }

  /** Titles whose providers a deferred run is refreshing now, by title key, so two reads close together don't both ask. */
  const refreshingProviders = new Set<string>();

  /** The deferred run: the same read with no deferrer. It reads the cache again first, so a title refetched since costs nothing. */
  async function refreshProviderIds(candidates: readonly Candidate[], country: string): Promise<void> {
    const due = candidates.filter((c) => !refreshingProviders.has(formatTitleKey(c)));
    for (const c of due) refreshingProviders.add(formatTitleKey(c));
    try {
      await readProviderIds(due, country);
    } finally {
      for (const c of due) refreshingProviders.delete(formatTitleKey(c));
    }
  }

  async function readProviderIds<T extends Candidate>(candidates: readonly T[], country: string, deferRefresh?: DeferWrite): Promise<T[]> {
    const region = checkCountry(country);
    // One cache read for the batch, as in getTitleDetailsMany: the lists ask about every title they hold.
    const providerKeys = candidates.map(providersKey);
    const prefetched = await readCacheEntries([...candidates.map(detailsKey), ...providerKeys], { keys: providerKeys, field: region });
    // The saved copies that may answer: every one fetched recently enough. An entry's fetch time is its expiry less its TTL.
    const oldestExpiry = now().getTime() - LISTS_PROVIDERS_MAX_AGE_MS + TMDB_TTL_MS.titleProviders;
    const saved = (c: T) => {
      const entry = deferRefresh && prefetched?.get(providersKey(c));
      return entry && entry.expiresAt.getTime() >= oldestExpiry ? (entry as CachedEntry<ProvidersByCountry>) : undefined;
    };
    const expired = candidates.filter((c) => saved(c)?.fresh === false);
    if (deferRefresh && expired.length > 0) await deferRefresh(() => refreshProviderIds(expired, region));
    return mapWithConcurrency(candidates, TMDB_FANOUT_CONCURRENCY, async (c) => {
      // Not through loadDetails, which would wait for the title's details when those have expired too.
      let providers = saved(c)?.data;
      if (providers) return { ...c, providerIds: streamingProviderIds(providers[region]) };
      try {
        const preread = prefetched
          ? {
              core: prefetched.get(detailsKey(c)) as CachedEntry<DetailsCore> | undefined,
              providers: prefetched.get(providersKey(c)) as CachedEntry<ProvidersByCountry> | undefined,
            }
          : undefined;
        providers = (await loadDetails(c, true, preread))?.providers;
      } catch (err) {
        console.warn(`tmdb providers lookup failed for ${formatTitleKey(c)}:`, err);
      }
      if (providers === undefined) return { ...c };
      return { ...c, providerIds: streamingProviderIds(providers[region]) };
    });
  }

  const factsStore = options.facts ?? new MemoryTitleFactsStore();

  /** Runs `fn` over the first `budget.limit` items, `budget.concurrency` at a time, starting none past the deadline. */
  async function withinBudget<T>(items: readonly T[], budget: FetchBudget, fn: (item: T) => Promise<void>): Promise<number> {
    const clock = budget.clock ?? Date.now;
    let started = 0;
    await mapWithConcurrency(items.slice(0, Math.max(0, budget.limit)), budget.concurrency, async (item) => {
      if (budget.deadlineAt !== undefined && clock() >= budget.deadlineAt) return;
      started++;
      await fn(item);
    });
    return started;
  }

  /** Fetches one title's facts from TMDB. Null when TMDB has no such title. */
  async function fetchFacts(id: TitleId): Promise<StoredFacts | null> {
    const raw = (await tmdbGet(http, factsPath(id))) as Record<string, unknown> | null;
    return raw === null ? null : compactFacts(id, raw);
  }

  /**
   * Titles' facts (the For You ranker's raw details, issue 284), keyed by formatTitleKey: the stored row when it is
   * younger than FACTS_MAX_AGE_MS (TMDB's six-month cap), else fetched within `budget`, in the order given (put the
   * titles that matter most first), and stored. A title TMDB doesn't know, or whose lookup failed or was not
   * reached, is absent. One TMDB answered 404 for is remembered for TMDB_TTL_MS.factsMissing and not asked again
   * until then. A failing store is a miss: TMDB still answers, and nothing is stored.
   */
  async function titleFacts(ids: readonly TitleId[], budget: FetchBudget): Promise<BatchRead<StoredFacts>> {
    const unique = [...new Map(ids.map((id) => [formatTitleKey(id), id])).values()];
    const found = new Map<string, StoredFacts>();
    if (unique.length === 0) return { found, fetched: 0 };
    let rows = new Map<string, { facts: StoredFacts; fetchedAt: Date }>();
    try {
      rows = await factsStore.getMany(unique);
    } catch (err) {
      console.warn("tmdb facts read failed, fetching instead:", err);
    }
    const oldest = now().getTime() - FACTS_MAX_AGE_MS;
    const misses: TitleId[] = [];
    for (const id of unique) {
      const row = rows.get(formatTitleKey(id));
      if (row && row.fetchedAt.getTime() > oldest) found.set(formatTitleKey(id), row.facts);
      else misses.push(id);
    }
    const unknown = await knownMissing(misses, missingKey);
    const fetched = await fetchAndStoreFacts(
      misses.filter((id) => !unknown.has(formatTitleKey(id))),
      budget,
      found,
    );
    return { found, fetched };
  }

  const missingKey = (id: TitleId) => cacheKey("facts-missing", factsPath(id));
  const detailsMissingKey = (id: TitleId) => cacheKey("details-missing", titlePath(id));

  /**
   * Which of these titles TMDB answered 404 for lately, by title key. `keyOf` names the note: missingKey for facts
   * (TMDB_TTL_MS.factsMissing), detailsMissingKey for the warm-up of details (TMDB_TTL_MS.detailsMissing). When the
   * batch read fails, none: asking TMDB again costs less than reading thousands of notes one at a time.
   */
  async function knownMissing(ids: readonly TitleId[], keyOf: (id: TitleId) => string): Promise<Set<string>> {
    const out = new Set<string>();
    if (ids.length === 0) return out;
    const keys = ids.map(keyOf);
    const many = await readCacheEntries(keys);
    for (const [i, id] of ids.entries()) {
      if (many?.get(keys[i])?.fresh) out.add(formatTitleKey(id));
    }
    return out;
  }

  /** Fetches and stores these titles' facts within `budget`, adding each to `into`. Returns how many requests it sent. */
  async function fetchAndStoreFacts(ids: readonly TitleId[], budget: FetchBudget, into: Map<string, StoredFacts>): Promise<number> {
    const fresh: { id: TitleId; row: { facts: StoredFacts; fetchedAt: Date } }[] = [];
    const sent = await withinBudget(ids, budget, async (id) => {
      try {
        const facts = await fetchFacts(id);
        if (!facts) {
          await writeCache(missingKey(id), true, TMDB_TTL_MS.factsMissing);
          return;
        }
        into.set(formatTitleKey(id), facts);
        fresh.push({ id, row: { facts, fetchedAt: now() } });
      } catch (err) {
        console.warn(`tmdb facts lookup failed for ${formatTitleKey(id)}:`, err);
      }
    });
    if (fresh.length > 0) {
      try {
        await factsStore.putMany(fresh);
      } catch (err) {
        console.warn(`tmdb facts write failed: ${errorText(err)}`);
      }
    }
    return sent;
  }

  /**
   * Fetches these titles' facts again and stores them, whatever the store holds (the daily cron's backfill and
   * refresh), leaving out those TMDB answered 404 for in the last TMDB_TTL_MS.factsMissing. Returns how many were stored.
   */
  async function refreshTitleFacts(ids: readonly TitleId[], budget: FetchBudget): Promise<number> {
    const into = new Map<string, StoredFacts>();
    const unknown = await knownMissing(ids, missingKey);
    await fetchAndStoreFacts(ids.filter((id) => !unknown.has(formatTitleKey(id))), budget, into);
    return into.size;
  }

  /**
   * Reads many cached lists in one round trip, then fetches the missing and expired ones within `budget`, in the
   * order given: missing ones first, then expired ones, which are served as they are when the budget runs out or
   * their refetch fails. A fetch resolving to null (TMDB has no such title or person) is cached as an empty list.
   */
  async function cachedLists<Q, T>(
    kind: string,
    ttlMs: number,
    queries: readonly Q[],
    keyOf: (q: Q) => string,
    pathOf: (q: Q) => string,
    parse: (raw: unknown, q: Q) => T[],
    budget: FetchBudget,
  ): Promise<BatchRead<T[]>> {
    const unique = [...new Map(queries.map((q) => [keyOf(q), q])).values()];
    const found = new Map<string, T[]>();
    if (unique.length === 0) return { found, fetched: 0 };
    const cacheKeys = unique.map((q) => cacheKey(kind, pathOf(q)));
    let entries = await readCacheEntries(cacheKeys);
    if (entries === null) {
      entries = new Map();
      for (const key of cacheKeys) {
        const entry = await readCacheEntry<T[]>(key);
        if (entry) entries.set(key, entry);
      }
    }
    const missing: number[] = [];
    const expired: number[] = [];
    unique.forEach((q, i) => {
      const entry = entries.get(cacheKeys[i]);
      if (!entry) {
        missing.push(i);
        return;
      }
      found.set(keyOf(q), entry.data as T[]);
      if (!entry.fresh) expired.push(i);
    });
    const fetched = await withinBudget([...missing, ...expired], budget, async (i) => {
      const q = unique[i];
      try {
        const raw = await tmdbGet(http, pathOf(q));
        const list = raw === null ? [] : parse(raw, q);
        found.set(keyOf(q), list);
        await writeCache(cacheKeys[i], list, ttlMs);
      } catch (err) {
        console.warn(`tmdb ${kind} lookup failed for ${keyOf(q)}${found.has(keyOf(q)) ? ", serving the expired copy" : ""}:`, err);
      }
    });
    return { found, fetched };
  }

  const toListTitle = (t: TitleSummary): ListTitle => ({
    mediaType: t.mediaType,
    tmdbId: t.tmdbId,
    genreIds: t.genreIds,
    popularity: t.popularity,
    voteAverage: t.tmdbVoteAverage,
    voteCount: t.tmdbVoteCount,
    year: t.year,
  });

  /**
   * Page 1 of TMDB's recommendations for each title, compacted (ListTitle), keyed by formatTitleKey: the For You
   * ranker's votes (issue 284). Cached for TMDB_TTL_MS.recommendationLists apart from the full pages the other decks
   * read, so a deal's few hundred lists stay a small read. No filters are applied.
   */
  function recommendationLists(ids: readonly TitleId[], budget: FetchBudget): Promise<BatchRead<ListTitle[]>> {
    return cachedLists(
      "recommendation-lists",
      TMDB_TTL_MS.recommendationLists,
      ids,
      formatTitleKey,
      (id) => buildPath(`${titlePath(id)}/recommendations`, { language: TMDB_LANGUAGE, page: 1 }),
      (raw, id) => toPage(raw, (r) => mediaTypeOf(r.media_type) ?? id.mediaType).results.map(toListTitle),
      budget,
    );
  }

  /**
   * The For You ranker's discover lookups (issue 284), keyed by queryKey: discover by one detail value (page 1, most
   * voted first) or a person's combined credits, in TMDB's order. Full summaries, so the similar row can show them.
   * Cached for TMDB_TTL_MS.discoverBy.
   */
  function discoverLists(queries: readonly DiscoverQuery[], budget: FetchBudget): Promise<BatchRead<TitleSummary[]>> {
    return cachedLists(
      "discover-by",
      TMDB_TTL_MS.discoverBy,
      queries,
      queryKey,
      (q) => (q.kind === "credits" ? personCreditsPath(q.person) : discoverByPath(q)),
      (raw, q) => (q.kind === "credits" ? personCreditsResults(raw) : discoverResults(raw, q.mediaType)),
      budget,
    );
  }

  return {
    isAnswering,
    titleFacts,
    refreshTitleFacts,
    recommendationLists,
    discoverLists,
    getTitleDetails,
    getTitleDetailsMany,
    getTitleProviders,
    discover,
    recommendations,
    searchTitles,
    getGenres,
    getProviderList,
    getWatchRegions,
    resolveImdbIds,
    lookupTitles,
    refreshOldDetails,
    attachProviderIds,
  };
}

/** A client using TMDB_API_READ_TOKEN from the environment. */
export function createTmdbClientFromEnv(
  cache: CacheStore,
  fetchFn?: FetchFn,
  facts?: TitleFactsStore,
  defer?: DeferWrite,
  deferRefresh?: (kind: RefreshKind) => DeferWrite | undefined,
): TmdbClient {
  const token = process.env.TMDB_API_READ_TOKEN;
  if (!token) throw new Error("TMDB_API_READ_TOKEN is not set");
  return createTmdbClient({ token, cache, fetch: fetchFn, facts, defer, deferRefresh });
}

function poolParams(pool: DiscoverPool, mediaType: MediaType): Params {
  switch (pool) {
    case "popular":
      return {
        sort_by: "popularity.desc",
        "vote_count.gte": DISCOVER_VOTE_FLOORS.popularMin,
        "vote_average.gte": DISCOVER_VOTE_FLOORS.popularMinAverage[mediaType],
      };
    case "top_rated":
      return { sort_by: "vote_average.desc", "vote_count.gte": DISCOVER_VOTE_FLOORS.topRatedMin };
    case "deep_cuts":
      return {
        sort_by: "vote_average.desc",
        "vote_count.gte": DISCOVER_VOTE_FLOORS.deepCutsMin,
        "vote_count.lte": DISCOVER_VOTE_FLOORS.deepCutsMax,
        "vote_average.gte": DISCOVER_VOTE_FLOORS.deepCutsMinAverage,
      };
  }
}

function filterParams(filters: DiscoverFilters): Params {
  const params: Params = {};
  if (filters.genreIds?.length) {
    // "|" is OR in TMDB discover: a title in any of the genres matches, like the deck filter.
    params.with_genres = uniqueSorted(filters.genreIds).join("|");
  }
  const dateField = filters.mediaType === "movie" ? "primary_release_date" : "first_air_date";
  const { fromYear, toYear } = filters.era ?? {};
  if (fromYear !== undefined) params[`${dateField}.gte`] = `${checkYear(fromYear)}-01-01`;
  if (toYear !== undefined) params[`${dateField}.lte`] = `${checkYear(toYear)}-12-31`;
  if (filters.providerIds?.length) {
    if (!filters.watchRegion) throw new Error("discover: watchRegion is required with providerIds");
    params.with_watch_providers = uniqueSorted(filters.providerIds).join("|");
    params.watch_region = checkCountry(filters.watchRegion);
    params.with_watch_monetization_types = STREAMING_MONETIZATION.join("|");
  } else if (filters.watchRegion) {
    params.watch_region = checkCountry(filters.watchRegion);
  }
  return params;
}

function matchesLocalFilters(t: TitleSummary, filters: RecommendationFilters): boolean {
  if (filters.genreIds?.length && !filters.genreIds.some((g) => t.genreIds.includes(g))) return false;
  const { fromYear, toYear } = filters.era ?? {};
  if (fromYear !== undefined || toYear !== undefined) {
    if (t.year === null) return false;
    if (fromYear !== undefined && t.year < fromYear) return false;
    if (toYear !== undefined && t.year > toYear) return false;
  }
  return true;
}

function toPage(raw: unknown, mediaTypeFor: (r: RawTitle) => MediaType | null): ResultPage<TitleSummary> {
  const body = raw as { page?: number; total_pages?: number; results?: RawTitle[] };
  const results: TitleSummary[] = [];
  for (const r of body.results ?? []) {
    const mediaType = mediaTypeFor(r);
    if (!mediaType) continue;
    const summary = normalizeSummary(r, mediaType);
    if (summary) results.push(summary);
  }
  return { results, page: body.page ?? 1, totalPages: Math.min(body.total_pages ?? 0, TMDB_MAX_PAGE) };
}

function mediaTypeOf(value: unknown): MediaType | null {
  return value === "movie" || value === "tv" ? value : null;
}

function emptyPage(page: number): ResultPage<TitleSummary> {
  return { results: [], page, totalPages: 0 };
}

function clampPage(page: number): number {
  if (!Number.isSafeInteger(page)) return 1;
  return Math.min(Math.max(page, 1), TMDB_MAX_PAGE);
}

function uniqueSorted(ids: readonly number[]): number[] {
  for (const id of ids) if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`Invalid TMDB ID: ${id}`);
  return [...new Set(ids)].sort((a, b) => a - b);
}

function checkCountry(country: string): string {
  if (!/^[A-Z]{2}$/.test(country)) throw new Error(`Invalid country code: ${country}`);
  return country;
}

function checkYear(year: number): number {
  if (!Number.isSafeInteger(year) || year < TMDB_YEAR_RANGE.min || year > TMDB_YEAR_RANGE.max) throw new Error(`Invalid year: ${year}`);
  return year;
}
