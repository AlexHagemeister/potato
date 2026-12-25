import { describe, expect, test } from "bun:test";
import { AsyncResource } from "node:async_hooks";
import { MemoryCacheStore, type CacheStore } from "../cache/cache-store";
import { CACHE_PURGE_GRACE_MS } from "../cache/purge";
import type { Candidate } from "../types";
import { currentRefreshDeferrer, withDeferredRefresh } from "./app-client";
import { createTmdbClient, type DeferWrite } from "./client";
import { DETAILS_WARM_EXPIRED_MS, LISTS_PROVIDERS_MAX_AGE_MS, TMDB_FANOUT_CONCURRENCY, TMDB_MAX_BACKOFF_MS, TMDB_TTL_MS } from "./constants";
import { isPermanentTmdbFailure, retryDelayMs, TmdbError } from "./http";
import { posterUrl, logoUrl } from "./images";
import { breakingBadDetails, json, matrixDetails, notFound, scriptedFetch, status } from "./test-fixtures";

const HOUR = 60 * 60 * 1000;

/** Runs fn with console.warn muted (expected failure paths log a warning). */
async function quietly<T>(fn: () => Promise<T>): Promise<T> {
  const warn = console.warn;
  console.warn = () => {};
  try {
    return await fn();
  } finally {
    console.warn = warn;
  }
}

const timeout = () => {
  throw new DOMException("The operation timed out.", "TimeoutError");
};

/** What fetch throws in Node and Bun when the socket is reset. */
const reset = () => {
  throw new TypeError("fetch failed", { cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) });
};

function setup(routes: Parameters<typeof scriptedFetch>[0], cache: CacheStore = new MemoryCacheStore()) {
  const scripted = scriptedFetch(routes);
  const clock = { now: new Date("2026-11-06T12:00:00Z") };
  const sleeps: number[] = [];
  const client = createTmdbClient({
    token: "test-token",
    cache,
    fetch: scripted.fetch,
    now: () => clock.now,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  const advance = (ms: number) => {
    clock.now = new Date(clock.now.getTime() + ms);
  };
  return { client, calls: scripted.calls, sleeps, cache, advance };
}

describe("getTitleDetails", () => {
  test("fetches with appends, sends the bearer token, and normalizes", async () => {
    const { client, calls } = setup({ "/movie/603": json(matrixDetails) });
    const d = await client.getTitleDetails("movie", 603);
    expect(calls).toHaveLength(1);
    expect(calls[0].authorization).toBe("Bearer test-token");
    expect(calls[0].params.get("append_to_response")).toBe("external_ids,videos,watch/providers");
    expect(d?.title).toBe("The Matrix");
    expect(d?.imdbId).toBe("tt0133093");
    expect(d?.trailerYouTubeKey).toBe("anniv1");
    expect(d?.providersByCountry?.US.flatrate[0].name).toBe("YouTube TV");
  });

  test("series use the tv path", async () => {
    const { client, calls } = setup({ "/tv/1396": json(breakingBadDetails) });
    const d = await client.getTitleDetails("tv", 1396);
    expect(calls[0].path).toBe("/tv/1396");
    expect(d?.numberOfSeasons).toBe(5);
  });

  test("404 resolves to null and is not cached", async () => {
    const { client, calls, cache } = setup({ "/movie/999999": notFound });
    expect(await client.getTitleDetails("movie", 999999)).toBeNull();
    expect((cache as MemoryCacheStore).size).toBe(0);
    expect(await client.getTitleDetails("movie", 999999)).toBeNull();
    expect(calls).toHaveLength(2);
  });

  test("cache hit: a second call inside both TTLs makes no request", async () => {
    const { client, calls, advance } = setup({ "/movie/603": json(matrixDetails) });
    const first = await client.getTitleDetails("movie", 603);
    advance(11 * HOUR);
    const second = await client.getTitleDetails("movie", 603);
    expect(calls).toHaveLength(1);
    expect(second).toEqual(first);
  });

  test("stale providers alone: only the providers endpoint is refetched", async () => {
    const changed = { results: { US: { flatrate: [{ provider_id: 8, provider_name: "Netflix", display_priority: 0 }] } } };
    const { client, calls, advance } = setup({
      "/movie/603": json(matrixDetails),
      "/movie/603/watch/providers": json(changed),
    });
    await client.getTitleDetails("movie", 603);
    advance(TMDB_TTL_MS.titleProviders + 1);
    const d = await client.getTitleDetails("movie", 603);
    expect(calls.map((c) => c.path)).toEqual(["/movie/603", "/movie/603/watch/providers"]);
    expect(d?.title).toBe("The Matrix");
    expect(d?.providersByCountry?.US.flatrate.map((p) => p.id)).toEqual([8]);
  });

  test("stale providers whose refresh fails: the card still shows, with the stale providers", async () => {
    for (const failure of [status(503), notFound]) {
      const { client, advance } = setup({
        "/movie/603": json(matrixDetails),
        "/movie/603/watch/providers": failure,
      });
      const first = await client.getTitleDetails("movie", 603);
      advance(TMDB_TTL_MS.titleProviders + 1);
      const d = await quietly(() => client.getTitleDetails("movie", 603));
      expect(d?.title).toBe("The Matrix");
      expect(d?.providersByCountry).toEqual(first!.providersByCountry);
    }
  });

  test("providers refresh fails with nothing cached: availability is unknown (null), never {} (issue 30)", async () => {
    for (const failure of [status(503), reset, timeout, notFound]) {
      // Details are cached; the providers entry is gone (never kept), as when it was evicted.
      const inner = new MemoryCacheStore();
      const noProviders: CacheStore = {
        get: (key) => inner.get(key),
        set: async (key, data, expiresAt) => {
          if (!key.includes(":providers:")) await inner.set(key, data, expiresAt);
        },
      };
      const { client, calls } = setup({ "/movie/603": json(matrixDetails), "/movie/603/watch/providers": failure }, noProviders);
      await client.getTitleDetails("movie", 603);
      const d = await quietly(() => client.getTitleDetails("movie", 603));
      expect(calls.map((c) => c.path).slice(0, 2)).toEqual(["/movie/603", "/movie/603/watch/providers"]);
      expect(d?.title).toBe("The Matrix");
      expect(d?.providersByCountry).toBeNull();
    }
  });

  test("a title TMDB lists nowhere is known: {} (streams nowhere), not null", async () => {
    const { client } = setup({ "/movie/603": json({ ...matrixDetails, "watch/providers": { results: {} } }) });
    const d = await client.getTitleDetails("movie", 603);
    expect(d?.providersByCountry).toEqual({});
  });

  test("cache miss after the details TTL refetches everything", async () => {
    const { client, calls, advance } = setup({ "/movie/603": json(matrixDetails) });
    await client.getTitleDetails("movie", 603);
    advance(TMDB_TTL_MS.details + 1);
    await client.getTitleDetails("movie", 603);
    expect(calls.map((c) => c.path)).toEqual(["/movie/603", "/movie/603"]);
  });

  test("a failing cache does not break lookups", async () => {
    const broken: CacheStore = {
      get: async () => {
        throw new Error("db down");
      },
      set: async () => {
        throw new Error("db down");
      },
    };
    const { client } = setup({ "/movie/603": json(matrixDetails) }, broken);
    const warn = console.warn;
    console.warn = () => {};
    try {
      expect((await client.getTitleDetails("movie", 603))?.title).toBe("The Matrix");
    } finally {
      console.warn = warn;
    }
  });

  test("rejects an invalid title identity before any request", async () => {
    const { client, calls } = setup({});
    // Messages come from titleIdError in src/core/title-id.ts.
    await expect(client.getTitleDetails("movie", 0)).rejects.toThrow("invalid TMDB ID");
    // @ts-expect-error: invalid media type on purpose
    await expect(client.getTitleDetails("person", 1)).rejects.toThrow("invalid media type");
    expect(calls).toHaveLength(0);
  });
});

describe("cache writes (issue 291)", () => {
  /** A cache whose writes wait until release() is called. `entered` resolves when the first write starts. */
  function slowCache(failWrites = false) {
    const store = new MemoryCacheStore();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let entered!: () => void;
    const started = new Promise<void>((resolve) => (entered = resolve));
    const cache: CacheStore = {
      get: (key) => store.get(key),
      set: async (key, data, expiresAt) => {
        entered();
        await gate;
        if (failWrites) throw new Error("db down");
        await store.set(key, data, expiresAt);
      },
    };
    return { store, cache, release, started };
  }

  test("with a deferrer, a miss answers before its write lands, and the write lands when the deferred work runs", async () => {
    const { store, cache, release } = slowCache();
    const scripted = scriptedFetch({ "/movie/603": json(matrixDetails) });
    const deferred: (() => Promise<void>)[] = [];
    const client = createTmdbClient({ token: "t", cache, fetch: scripted.fetch, defer: (write) => void deferred.push(write) });
    const d = await client.getTitleDetails("movie", 603);
    expect(d?.title).toBe("The Matrix");
    expect(store.size).toBe(0);
    expect(deferred).toHaveLength(2); // details and providers
    const running = Promise.all(deferred.map((write) => write()));
    release();
    await running;
    expect(store.size).toBe(2);
    await client.getTitleDetails("movie", 603);
    expect(scripted.calls).toHaveLength(1); // the second read is a hit
  });

  test("without a deferrer, a miss waits for its write (scripts, crons, tests)", async () => {
    const { store, cache, release, started } = slowCache();
    const scripted = scriptedFetch({ "/movie/603": json(matrixDetails) });
    const client = createTmdbClient({ token: "t", cache, fetch: scripted.fetch });
    let answered = false;
    const read = client.getTitleDetails("movie", 603).then(() => (answered = true));
    await started;
    await Bun.sleep(10);
    expect(answered).toBe(false);
    release();
    await read;
    expect(store.size).toBe(2);
  });

  test("a deferred write that fails is only a warning: it resolves, never rejects", async () => {
    const { cache, release } = slowCache(true);
    const scripted = scriptedFetch({ "/movie/603": json(matrixDetails) });
    const deferred: (() => Promise<void>)[] = [];
    const client = createTmdbClient({ token: "t", cache, fetch: scripted.fetch, defer: (write) => void deferred.push(write) });
    await client.getTitleDetails("movie", 603);
    release();
    await quietly(() => Promise.all(deferred.map((write) => write())));
  });
});

describe("HTTP 429 and errors", () => {
  test("only a 4xx about the request itself is a permanent failure", () => {
    const at = (code: number) => isPermanentTmdbFailure(new TmdbError("x", code, "/p"));
    expect([400, 422].map(at)).toEqual([true, true]);
    expect([0, 401, 403, 408, 429, 500, 503].map(at)).toEqual([false, false, false, false, false, false, false]);
    expect(isPermanentTmdbFailure(new Error("x"))).toBe(false);
  });

  test("isAnswering: any answer but a server error or a refused token counts, asked once and never cached (issue 36)", async () => {
    const ask = async (route: Parameters<typeof setup>[0][string]) => {
      const { client, calls, sleeps } = setup({ "/configuration": route });
      const answers = [await client.isAnswering(), await client.isAnswering()];
      expect(calls).toHaveLength(2);
      expect(sleeps).toEqual([]);
      expect(answers[0]).toBe(answers[1]);
      return answers[0];
    };
    for (const up of [json({}), notFound, status(429, { "retry-after": "2" }), status(400)]) expect(await ask(up)).toBe(true);
    for (const down of [status(500), status(503), status(401), timeout, reset]) expect(await ask(down)).toBe(false);
  });

  test("honors Retry-After, then succeeds", async () => {
    const { client, calls, sleeps } = setup({
      "/movie/603": [status(429, { "retry-after": "2" }), json(matrixDetails)],
    });
    expect((await client.getTitleDetails("movie", 603))?.title).toBe("The Matrix");
    expect(calls).toHaveLength(2);
    expect(sleeps).toEqual([2000]);
  });

  test("backs off exponentially without Retry-After, and gives up after the retry bound", async () => {
    const { client, calls, sleeps } = setup({ "/movie/603": status(429) });
    const err = await client.getTitleDetails("movie", 603).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TmdbError);
    expect((err as TmdbError).status).toBe(429);
    expect(calls).toHaveLength(4); // first try plus 3 retries (this clock never moves, so the deadline never ends it; see http.test.ts)
    expect(sleeps).toEqual([500, 1000, 2000]);
  });

  test("retries 5xx too, but not other 4xx", async () => {
    const a = setup({ "/movie/603": [status(503), json(matrixDetails)] });
    expect((await a.client.getTitleDetails("movie", 603))?.title).toBe("The Matrix");
    const b = setup({ "/movie/603": status(401) });
    await expect(b.client.getTitleDetails("movie", 603)).rejects.toThrow("TMDB 401");
    expect(b.calls).toHaveLength(1);
  });

  test("each attempt carries a timeout signal, and a timeout is retried", async () => {
    let signal: AbortSignal | null | undefined;
    const scripted = scriptedFetch({ "/movie/603": [timeout, json(matrixDetails)] });
    const client = createTmdbClient({
      token: "t",
      cache: new MemoryCacheStore(),
      fetch: (input, init) => {
        signal = init?.signal;
        return scripted.fetch(input, init);
      },
      sleep: async () => {},
    });
    expect((await client.getTitleDetails("movie", 603))?.title).toBe("The Matrix");
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(scripted.calls).toHaveLength(2);
  });

  test("a connection reset is retried, then succeeds", async () => {
    const { client, calls, sleeps } = setup({ "/movie/603": [reset, json(matrixDetails)] });
    expect((await client.getTitleDetails("movie", 603))?.title).toBe("The Matrix");
    expect(calls).toHaveLength(2);
    expect(sleeps).toEqual([500]);
  });

  test("a persistent connection reset ends in TmdbError after the retry bound", async () => {
    const { client, calls } = setup({ "/discover/movie": reset });
    const err = await client.discover("popular", { mediaType: "movie" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TmdbError);
    expect((err as TmdbError).status).toBe(0);
    expect((err as TmdbError).message).toContain("ECONNRESET");
    expect(calls).toHaveLength(4);
  });

  test("a 200 whose body is not JSON throws TmdbError at once", async () => {
    const { client, calls } = setup({ "/movie/603": () => new Response("<html>oops", { status: 200 }) });
    const err = await client.getTitleDetails("movie", 603).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TmdbError);
    expect((err as TmdbError).message).toContain("not JSON");
    expect(calls).toHaveLength(1);
  });

  test("gives up after the retry bound when every attempt times out", async () => {
    const { client, calls } = setup({ "/movie/603": timeout });
    const err = await client.getTitleDetails("movie", 603).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TmdbError);
    expect((err as TmdbError).message).toContain("timed out");
    expect(calls).toHaveLength(4);
  });

  test("retryDelayMs reads seconds or an HTTP date, and caps the wait", () => {
    const now = Date.parse("2026-11-06T12:00:00Z");
    expect(retryDelayMs("3", 0, now)).toBe(3000);
    expect(retryDelayMs("Fri, 06 Nov 2026 12:00:05 GMT", 0, now)).toBe(5000);
    expect(retryDelayMs("600", 0, now)).toBe(TMDB_MAX_BACKOFF_MS);
    expect(retryDelayMs(null, 2, now)).toBe(2000);
    expect(retryDelayMs("garbage", 1, now)).toBe(1000);
  });
});

describe("discover", () => {
  const page = (results: object[]) => json({ page: 1, total_pages: 3, results });

  test("popular: sort, vote floor, filters, and provider params", async () => {
    const { client, calls } = setup({
      "/discover/tv": page([{ id: 1396, name: "Breaking Bad", first_air_date: "2008-01-20", genre_ids: [18], popularity: 60, vote_average: 8.9, vote_count: 16000 }]),
    });
    const result = await client.discover("popular", {
      mediaType: "tv",
      genreIds: [10765, 18, 18],
      era: { fromYear: 2015, toYear: 2025 },
      providerIds: [9, 8],
      watchRegion: "US",
    });
    const p = calls[0].params;
    expect(p.get("sort_by")).toBe("popularity.desc");
    expect(p.get("vote_count.gte")).toBe("50");
    expect(p.get("vote_average.gte")).toBe("5.5");
    expect(p.get("with_genres")).toBe("18|10765");
    expect(p.get("first_air_date.gte")).toBe("2015-01-01");
    expect(p.get("first_air_date.lte")).toBe("2025-12-31");
    expect(p.get("with_watch_providers")).toBe("8|9");
    expect(p.get("watch_region")).toBe("US");
    expect(p.get("with_watch_monetization_types")).toBe("flatrate|free|ads");
    expect(p.get("include_adult")).toBe("false");
    expect(result.totalPages).toBe(3);
    expect(result.results[0]).toMatchObject({ mediaType: "tv", tmdbId: 1396, year: 2008, tmdbVoteCount: 16000 });
  });

  test("popular movies have their own minimum average (issue 131)", async () => {
    const { client, calls } = setup({ "/discover/movie": page([]) });
    await client.discover("popular", { mediaType: "movie" });
    expect([calls[0].params.get("vote_count.gte"), calls[0].params.get("vote_average.gte")]).toEqual(["50", "6"]);
  });

  test("movies filter on primary release date", async () => {
    const { client, calls } = setup({ "/discover/movie": page([]) });
    await client.discover("top_rated", { mediaType: "movie", era: { fromYear: 2020 } });
    expect(calls[0].params.get("primary_release_date.gte")).toBe("2020-01-01");
    expect(calls[0].params.get("sort_by")).toBe("vote_average.desc");
    expect(calls[0].params.get("vote_count.gte")).toBe("1000");
  });

  test("deep cuts ask for a band of vote counts with a minimum average", async () => {
    const { client, calls } = setup({ "/discover/movie": page([]) });
    await client.discover("deep_cuts", { mediaType: "movie" });
    const p = calls[0].params;
    expect([p.get("vote_count.gte"), p.get("vote_count.lte"), p.get("vote_average.gte")]).toEqual(["100", "999", "7"]);
  });

  test("providers without a region is a caller error", async () => {
    const { client } = setup({});
    await expect(client.discover("popular", { mediaType: "movie", providerIds: [8] })).rejects.toThrow("watchRegion");
  });

  test("discover pages are cached for 12 hours", async () => {
    const { client, calls, advance } = setup({ "/discover/movie": page([]) });
    await client.discover("popular", { mediaType: "movie" });
    await client.discover("popular", { mediaType: "movie" });
    expect(calls).toHaveLength(1);
    advance(TMDB_TTL_MS.discover + 1);
    await client.discover("popular", { mediaType: "movie" });
    expect(calls).toHaveLength(2);
  });
});

describe("recommendations", () => {
  test("applies genre and era filters locally", async () => {
    const { client, calls } = setup({
      "/movie/603/recommendations": json({
        page: 1,
        total_pages: 1,
        results: [
          { id: 1, media_type: "movie", title: "Old sci-fi", release_date: "1990-01-01", genre_ids: [878] },
          { id: 2, media_type: "movie", title: "New sci-fi", release_date: "2021-01-01", genre_ids: [878] },
          { id: 3, media_type: "movie", title: "New drama", release_date: "2021-01-01", genre_ids: [18] },
        ],
      }),
    });
    const r = await client.recommendations({ mediaType: "movie", tmdbId: 603 }, { genreIds: [878], era: { fromYear: 2000 } });
    expect(calls[0].path).toBe("/movie/603/recommendations");
    expect(r.results.map((t) => t.tmdbId)).toEqual([2]);
  });

  test("an unknown seed gives an empty page", async () => {
    const { client } = setup({ "/tv/5/recommendations": notFound });
    expect((await client.recommendations({ mediaType: "tv", tmdbId: 5 })).results).toEqual([]);
  });
});

describe("searchTitles", () => {
  test("keeps movies and series, drops people", async () => {
    const { client, calls } = setup({
      "/search/multi": json({
        page: 1,
        total_pages: 1,
        results: [
          { id: 603, media_type: "movie", title: "The Matrix", release_date: "1999-03-31" },
          { id: 6384, media_type: "person", name: "Keanu Reeves" },
          { id: 711, media_type: "tv", name: "Threat Matrix", first_air_date: "2003-09-18" },
        ],
      }),
    });
    const r = await client.searchTitles("  The   Matrix ");
    expect(calls[0].params.get("query")).toBe("the matrix");
    expect(r.results.map((t) => [t.mediaType, t.tmdbId])).toEqual([
      ["movie", 603],
      ["tv", 711],
    ]);
  });

  test("a blank query makes no request", async () => {
    const { client, calls } = setup({});
    expect((await client.searchTitles("   ")).results).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  test("a 429 on search is retried after Retry-After, then cached", async () => {
    const { client, calls, sleeps } = setup({
      "/search/multi": [
        status(429, { "retry-after": "1" }),
        json({ page: 1, total_pages: 1, results: [{ id: 438631, media_type: "movie", title: "Dune", release_date: "2021-09-15" }] }),
      ],
    });
    const r = await client.searchTitles("dune");
    expect(r.results.map((t) => t.tmdbId)).toEqual([438631]);
    expect(sleeps).toEqual([1000]);
    await client.searchTitles("dune");
    expect(calls).toHaveLength(2);
  });

  test("search is cached for an hour", async () => {
    const { client, calls, advance } = setup({ "/search/multi": json({ page: 1, total_pages: 0, results: [] }) });
    await client.searchTitles("dune");
    await client.searchTitles("Dune");
    expect(calls).toHaveLength(1);
    advance(TMDB_TTL_MS.search + 1);
    await client.searchTitles("dune");
    expect(calls).toHaveLength(2);
  });
});

describe("lists", () => {
  test("getGenres", async () => {
    const { client } = setup({ "/genre/tv/list": json({ genres: [{ id: 18, name: "Drama" }, { id: "bad" }] }) });
    expect(await client.getGenres("tv")).toEqual([{ id: 18, name: "Drama" }]);
  });

  test("getProviderList merges movie and tv lists, ordered for the country", async () => {
    const { client, calls } = setup({
      "/watch/providers/movie": json({
        results: [
          { provider_id: 8, provider_name: "Netflix", logo_path: "/n.png", display_priorities: { US: 0, GB: 3 } },
          { provider_id: 2, provider_name: "Apple TV Store", logo_path: "/a.png", display_priorities: { US: 5 } },
        ],
      }),
      "/watch/providers/tv": json({
        results: [
          { provider_id: 8, provider_name: "Netflix", logo_path: "/n.png", display_priorities: { US: 0 } },
          { provider_id: 15, provider_name: "Hulu", logo_path: "/h.png", display_priorities: { US: 2 } },
        ],
      }),
    });
    const list = await client.getProviderList("US");
    expect(calls.every((c) => c.params.get("watch_region") === "US")).toBe(true);
    expect(list.map((p) => [p.id, p.mediaTypes])).toEqual([
      [8, ["movie", "tv"]],
      [15, ["tv"]],
      [2, ["movie"]],
    ]);
  });

  test("rejects a bad country code", async () => {
    const { client } = setup({});
    await expect(client.getProviderList("usa")).rejects.toThrow("country");
  });
});

describe("fan-out helpers", () => {
  test("resolveImdbIds reads details once per title, through the cache", async () => {
    const { client, calls } = setup({
      "/movie/603": json(matrixDetails),
      "/tv/1396": json(breakingBadDetails),
      "/movie/404": notFound,
    });
    const ids = [
      { mediaType: "movie" as const, tmdbId: 603 },
      { mediaType: "tv" as const, tmdbId: 1396 },
      { mediaType: "movie" as const, tmdbId: 603 },
      { mediaType: "movie" as const, tmdbId: 404 },
    ];
    const map = await client.resolveImdbIds(ids);
    expect(Object.fromEntries(map)).toEqual({ "movie:603": "tt0133093", "tv:1396": "tt0903747", "movie:404": null });
    expect(calls).toHaveLength(3);
    await client.resolveImdbIds(ids.slice(0, 2));
    expect(calls).toHaveLength(3); // both found titles are cached
  });

  test("resolveImdbIds: a title that fails gets null, the rest still resolve", async () => {
    const { client } = setup({
      "/movie/603": json(matrixDetails),
      "/tv/1396": status(500),
    });
    const map = await quietly(() =>
      client.resolveImdbIds([
        { mediaType: "movie", tmdbId: 603 },
        { mediaType: "tv", tmdbId: 1396 },
      ]),
    );
    expect(Object.fromEntries(map)).toEqual({ "movie:603": "tt0133093", "tv:1396": null });
  });

  test("lookupTitles returns display details once per title, through the cache, without provider refreshes", async () => {
    const { client, calls, advance } = setup({
      "/movie/603": json(matrixDetails),
      "/tv/1396": json(breakingBadDetails),
      "/movie/404": notFound,
    });
    const ids = [
      { mediaType: "movie" as const, tmdbId: 603 },
      { mediaType: "tv" as const, tmdbId: 1396 },
      { mediaType: "movie" as const, tmdbId: 603 },
      { mediaType: "movie" as const, tmdbId: 404 },
    ];
    const map = await client.lookupTitles(ids);
    expect([...map.keys()].sort()).toEqual(["movie:603", "tv:1396"]); // unknown titles are left out
    expect(map.get("movie:603")?.title).toBe("The Matrix");
    expect(map.get("movie:603")?.posterPath).toBe(matrixDetails.poster_path);
    expect(map.get("tv:1396")?.mediaType).toBe("tv");
    expect(calls).toHaveLength(3);
    // Past the providers' TTL but inside the details' TTL: still no requests.
    advance(TMDB_TTL_MS.titleProviders + HOUR);
    await client.lookupTitles(ids.slice(0, 2));
    expect(calls).toHaveLength(3);
  });

  test("lookupTitles reads a warm cache in one batch, and refetches only expired titles", async () => {
    const store = new MemoryCacheStore();
    const reads = { get: 0, getMany: 0 };
    const counting: CacheStore = {
      get: (key) => (reads.get++, store.get(key)),
      getMany: (keys) => (reads.getMany++, store.getMany(keys)),
      set: (key, data, expiresAt) => store.set(key, data, expiresAt),
    };
    const { client, calls, advance } = setup({ "/movie/603": json(matrixDetails), "/tv/1396": json(breakingBadDetails) }, counting);
    const ids = [
      { mediaType: "movie" as const, tmdbId: 603 },
      { mediaType: "tv" as const, tmdbId: 1396 },
    ];
    await client.lookupTitles(ids); // cold: fills the cache
    // The batch read already said nothing is cached, so no title is read again.
    expect(reads).toEqual({ get: 0, getMany: 1 });
    reads.get = 0;
    reads.getMany = 0;
    const warm = await client.lookupTitles(ids);
    expect([...warm.keys()].sort()).toEqual(["movie:603", "tv:1396"]);
    expect(reads).toEqual({ get: 0, getMany: 1 });
    expect(calls).toHaveLength(2);
    // Expired details are refetched through the usual path.
    advance(TMDB_TTL_MS.details + HOUR);
    const refreshed = await client.lookupTitles(ids);
    expect(refreshed.get("movie:603")?.title).toBe("The Matrix");
    expect(calls).toHaveLength(4);
  });

  test("lookupTitles falls back to one read per title when the batch read fails", async () => {
    const store = new MemoryCacheStore();
    const broken: CacheStore = {
      get: (key) => store.get(key),
      getMany: () => Promise.reject(new Error("db down")),
      set: (key, data, expiresAt) => store.set(key, data, expiresAt),
    };
    const { client, calls } = setup({ "/movie/603": json(matrixDetails) }, broken);
    await quietly(() => client.lookupTitles([{ mediaType: "movie", tmdbId: 603 }]));
    const again = await quietly(() => client.lookupTitles([{ mediaType: "movie", tmdbId: 603 }]));
    expect(again.get("movie:603")?.title).toBe("The Matrix");
    expect(calls).toHaveLength(1); // the per-title read found the cached entry
  });

  test("lookupTitles: a title that fails is left out, the rest still resolve", async () => {
    const { client } = setup({
      "/movie/603": json(matrixDetails),
      "/tv/1396": status(500),
    });
    const map = await quietly(() =>
      client.lookupTitles([
        { mediaType: "movie", tmdbId: 603 },
        { mediaType: "tv", tmdbId: 1396 },
      ]),
    );
    expect([...map.keys()]).toEqual(["movie:603"]);
  });

  test("lookupTitles on a cold cache of 300 titles (a whole-list sort): bounded fan-out, 429s retried, a failure left out", async () => {
    let inFlight = 0;
    let peak = 0;
    const calls = new Map<number, number>();
    const fetchFn = async (input: string): Promise<Response> => {
      const id = Number(new URL(input).pathname.split("/").pop());
      const n = (calls.get(id) ?? 0) + 1;
      calls.set(id, n);
      inFlight++;
      peak = Math.max(peak, inFlight);
      try {
        await new Promise((resolve) => setTimeout(resolve, 1));
        if (id === 77) return status(500)();
        if (id % 50 === 0 && n === 1) return status(429, { "retry-after": "1" })();
        return json({ ...matrixDetails, id, title: `T${id}` })();
      } finally {
        inFlight--;
      }
    };
    const client = createTmdbClient({
      token: "test-token",
      cache: new MemoryCacheStore(),
      fetch: fetchFn,
      now: () => new Date("2026-11-06T12:00:00Z"),
      sleep: async () => {},
    });
    const ids = Array.from({ length: 300 }, (_, i) => ({ mediaType: "movie" as const, tmdbId: i + 1 }));
    const map = await quietly(() => client.lookupTitles(ids));
    expect(peak).toBe(TMDB_FANOUT_CONCURRENCY);
    expect(map.size).toBe(299);
    expect(map.has("movie:77")).toBe(false);
    expect(map.get("movie:150")?.title).toBe("T150");
    for (const id of [50, 100, 150, 200, 250, 300]) expect(calls.get(id)).toBe(2); // the 429, then the answer
    expect(calls.get(1)).toBe(1);
  });

  test("attachProviderIds counts free and ad-supported services, not rent or buy", async () => {
    const provider = (id: number) => ({ provider_id: id, provider_name: `p${id}`, logo_path: null, display_priority: id });
    const { client } = setup({
      "/movie/603": json({
        ...matrixDetails,
        "watch/providers": {
          results: { US: { flatrate: [provider(8)], free: [provider(191)], ads: [provider(73), provider(8)], rent: [provider(2)], buy: [provider(10)] } },
        },
      }),
      "/tv/1396": status(500),
    });
    const base = { title: "x", year: 2000, genreIds: [], popularity: 1, tmdbVoteAverage: 7, tmdbVoteCount: 10 };
    const out = await quietly(() =>
      client.attachProviderIds<Candidate>(
        [
          { ...base, mediaType: "movie", tmdbId: 603 },
          { ...base, mediaType: "tv", tmdbId: 1396 },
        ],
        "US",
      ),
    );
    // A failed lookup leaves providerIds unknown instead of failing the batch.
    expect(out.map((c) => c.providerIds)).toEqual([[8, 191, 73], undefined]);
  });

  test("attachProviderIds sets streaming providers for the country", async () => {
    const { client } = setup({
      "/movie/603": json(matrixDetails),
      "/tv/1396": json({ ...breakingBadDetails, "watch/providers": { results: {} } }),
      "/movie/404": notFound,
    });
    const base = { title: "x", year: 2000, genreIds: [], popularity: 1, tmdbVoteAverage: 7, tmdbVoteCount: 10 };
    const out = await client.attachProviderIds<Candidate>(
      [
        { ...base, mediaType: "movie", tmdbId: 603 },
        { ...base, mediaType: "tv", tmdbId: 1396 },
        { ...base, mediaType: "movie", tmdbId: 404 },
      ],
      "US",
    );
    expect(out.map((c) => c.providerIds)).toEqual([[2528], [], undefined]);
  });

  test("attachProviderIds and resolveImdbIds in parallel on a cold cache share one request per title", async () => {
    const { client, calls } = setup({ "/movie/603": json(matrixDetails), "/tv/1396": json(breakingBadDetails) });
    const base = { title: "x", year: 2000, genreIds: [], popularity: 1, tmdbVoteAverage: 7, tmdbVoteCount: 10 };
    const candidates: Candidate[] = [
      { ...base, mediaType: "movie", tmdbId: 603 },
      { ...base, mediaType: "tv", tmdbId: 1396 },
    ];
    const [withProviders, imdbIds] = await Promise.all([client.attachProviderIds(candidates, "US"), client.resolveImdbIds(candidates)]);
    expect(calls.map((c) => c.path).sort()).toEqual(["/movie/603", "/tv/1396"]);
    expect(withProviders.map((c) => c.providerIds)).toEqual([[2528], [8]]);
    expect(Object.fromEntries(imdbIds)).toEqual({ "movie:603": "tt0133093", "tv:1396": "tt0903747" });
  });

  test("attachProviderIds reads the cache once for the whole batch", async () => {
    const store = new MemoryCacheStore();
    const reads = { get: 0, getMany: 0 };
    const counting: CacheStore = {
      get: (key) => (reads.get++, store.get(key)),
      getMany: (keys, pick) => (reads.getMany++, store.getMany(keys, pick)),
      set: (key, data, expiresAt) => store.set(key, data, expiresAt),
    };
    const { client, calls } = setup({ "/movie/603": json(matrixDetails), "/tv/1396": json(breakingBadDetails) }, counting);
    const found = await client.lookupTitles([
      { mediaType: "movie", tmdbId: 603 },
      { mediaType: "tv", tmdbId: 1396 },
    ]);
    reads.getMany = 0;
    const out = await client.attachProviderIds([...found.values()], "US");
    expect(out.map((c) => c.providerIds)).toEqual([[2528], [8]]);
    expect(reads).toEqual({ get: 0, getMany: 1 });
    expect(calls).toHaveLength(2);
  });

  test("attachProviderIds serves expired providers when their refresh fails", async () => {
    const { client, advance } = setup({
      "/movie/603": json(matrixDetails),
      "/movie/603/watch/providers": status(503),
    });
    const base = { title: "x", year: 2000, genreIds: [], popularity: 1, tmdbVoteAverage: 7, tmdbVoteCount: 10 };
    const candidates: Candidate[] = [{ ...base, mediaType: "movie", tmdbId: 603 }];
    await client.attachProviderIds(candidates, "US");
    advance(TMDB_TTL_MS.titleProviders + 1);
    const out = await quietly(() => client.attachProviderIds(candidates, "US"));
    expect(out[0].providerIds).toEqual([2528]);
  });
});

describe("expired details", () => {
  test("served when the refetch fails, so the card and its IMDb ID survive an outage", async () => {
    const { client, calls, advance } = setup({ "/movie/603": [json(matrixDetails), status(503)] });
    await client.getTitleDetails("movie", 603);
    advance(TMDB_TTL_MS.details + 1);
    const d = await quietly(() => client.getTitleDetails("movie", 603));
    expect(d?.title).toBe("The Matrix");
    expect(d?.providersByCountry?.US.flatrate.map((p) => p.id)).toEqual([2528]);
    const ids = await quietly(() => client.resolveImdbIds([{ mediaType: "movie", tmdbId: 603 }]));
    expect(ids.get("movie:603")).toBe("tt0133093");
    expect(calls.length).toBeGreaterThan(1); // the refetch was attempted
  });

  test("a failed fetch with nothing cached still throws", async () => {
    const { client } = setup({ "/movie/603": status(503) });
    await expect(client.getTitleDetails("movie", 603)).rejects.toBeInstanceOf(TmdbError);
  });
});

test("image URL helpers", () => {
  expect(posterUrl("/abc.jpg")).toBe("https://image.tmdb.org/t/p/w500/abc.jpg");
  expect(posterUrl("/abc.jpg", "w342")).toBe("https://image.tmdb.org/t/p/w342/abc.jpg");
  expect(posterUrl(null)).toBeNull();
  expect(logoUrl("/n.png")).toBe("https://image.tmdb.org/t/p/w92/n.png");
});

describe("lookupTitles with a refresh deferrer (issue 359, the Lists reads)", () => {
  const movies = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ mediaType: "movie" as const, tmdbId: from + i }));
  const titleOf = (map: Map<string, { title: string }>, id: number) => map.get(`movie:${id}`)?.title;

  /**
   * A client inside withDeferredRefresh, as a Lists read is. TMDB answers "v1", then "v2" once `tmdb.version` says so;
   * while `tmdb.down` it never answers, and while `tmdb.failing` it answers 500. Deferred work waits in `deferred`.
   */
  function listsSetup(defer?: DeferWrite) {
    const tmdb = { version: 1, down: false, failing: false };
    const calls: string[] = [];
    let inFlight = 0;
    const peak = { requests: 0 };
    const clock = { now: new Date("2026-11-06T12:00:00Z") };
    const client = createTmdbClient({
      token: "t",
      cache: new MemoryCacheStore(),
      fetch: async (input) => {
        const path = new URL(input).pathname.replace("/3", "");
        calls.push(path);
        if (tmdb.down) return new Promise<Response>(() => {});
        if (tmdb.failing) return status(500)();
        peak.requests = Math.max(peak.requests, ++inFlight);
        await Bun.sleep(1);
        inFlight--;
        const id = Number(path.split("/")[2]);
        return json({ ...matrixDetails, id, title: `T${id} v${tmdb.version}` })();
      },
      now: () => clock.now,
      sleep: async () => {},
      defer,
      deferRefresh: currentRefreshDeferrer,
    });
    const deferred: (() => Promise<void>)[] = [];
    /** One request's work on Lists. Next runs an after() callback in the async context it was made in, hence the bind. */
    const onLists = <T>(work: () => Promise<T>) =>
      withDeferredRefresh((refresh) => void deferred.push(AsyncResource.bind(refresh)), work);
    /** Runs what was deferred all at once, as Next's after() does. */
    const afterResponse = () => Promise.all(deferred.splice(0).map((run) => run()));
    const expire = () => {
      clock.now = new Date(clock.now.getTime() + TMDB_TTL_MS.details + 24 * HOUR);
      tmdb.version++;
    };
    return { client, tmdb, calls, peak, deferred, onLists, afterResponse, expire };
  }

  test("answers from expired copies while TMDB never answers, and refreshes them in the deferred work", async () => {
    const { client, tmdb, calls, deferred, onLists, afterResponse, expire } = listsSetup();
    const ids = movies(1, 3);
    await client.lookupTitles(ids);
    expire();
    calls.length = 0;
    tmdb.down = true;
    const shown = await Promise.race([onLists(() => client.lookupTitles(ids)), Bun.sleep(500).then(() => "still waiting on TMDB" as const)]);
    if (typeof shown === "string") throw new Error(shown);
    expect(ids.map((id) => titleOf(shown, id.tmdbId))).toEqual(["T1 v1", "T2 v1", "T3 v1"]);
    expect(calls).toHaveLength(0);

    tmdb.down = false;
    await afterResponse();
    expect(calls).toHaveLength(3);
    const next = await onLists(() => client.lookupTitles(ids));
    expect(ids.map((id) => titleOf(next, id.tmdbId))).toEqual(["T1 v2", "T2 v2", "T3 v2"]);
    expect(calls).toHaveLength(3); // all fresh: no request,
    expect(deferred).toHaveLength(0); // and nothing more deferred
  });

  test("a title with no copy is still awaited, its write included, so the services filter's read right after is a hit", async () => {
    const { client, calls, onLists, afterResponse, expire } = listsSetup();
    await client.lookupTitles(movies(1, 1));
    expire();
    calls.length = 0;
    await onLists(async () => {
      const found = await client.lookupTitles(movies(1, 2));
      expect([titleOf(found, 1), titleOf(found, 2)]).toEqual(["T1 v1", "T2 v2"]);
      expect(calls).toEqual(["/movie/2"]);
      // Where title 1 streams has expired too, and this scope doesn't cover it, so this waits for it, and refreshes its details on the way.
      await client.attachProviderIds([...found.values()], "US");
      expect(calls).toEqual(["/movie/2", "/movie/1"]);
    });
    await afterResponse();
    expect(calls).toHaveLength(2); // the refresh finds title 1 fresh already
  });

  test("the three lists of one request share one fan-out, though after() runs its callbacks at once", async () => {
    const { client, calls, peak, deferred, onLists, afterResponse, expire } = listsSetup();
    const lists = [movies(1, 30), movies(101, 30), movies(201, 30)];
    for (const ids of lists) await client.lookupTitles(ids);
    expire();
    calls.length = 0;
    peak.requests = 0;
    await onLists(() => Promise.all(lists.map((ids) => client.lookupTitles(ids))));
    expect(deferred).toHaveLength(3); // one per lookup, never one per title
    await afterResponse();
    expect(calls).toHaveLength(90);
    expect(peak.requests).toBe(TMDB_FANOUT_CONCURRENCY);
  });

  test("a refresh that fails is only a warning, and the copy still shows next time", async () => {
    const { client, tmdb, onLists, afterResponse, expire } = listsSetup();
    await client.lookupTitles(movies(1, 2));
    expire();
    tmdb.failing = true;
    await onLists(() => client.lookupTitles(movies(1, 2)));
    await quietly(afterResponse); // resolves
    const again = await onLists(() => client.lookupTitles(movies(1, 2)));
    expect([titleOf(again, 1), titleOf(again, 2)]).toEqual(["T1 v1", "T2 v1"]);
  });

  test("under a write deferrer too, the refresh's writes are handed on and land", async () => {
    const writes: (() => Promise<void>)[] = [];
    const { client, calls, onLists, afterResponse, expire } = listsSetup((write) => void writes.push(write));
    const land = () => Promise.all(writes.splice(0).map((write) => write()));
    await client.lookupTitles(movies(1, 2));
    await land();
    expire();
    await onLists(() => client.lookupTitles(movies(1, 2)));
    await afterResponse();
    await land();
    calls.length = 0;
    expect(titleOf(await client.lookupTitles(movies(1, 2)), 1)).toBe("T1 v2");
    expect(calls).toHaveLength(0);
  });
});

describe("attachProviderIds on the Lists tab (issue 206, the \"on my services\" filter)", () => {
  const DAY = 24 * HOUR;
  const base = { title: "x", year: 2000, genreIds: [], popularity: 1, tmdbVoteAverage: 7, tmdbVoteCount: 10 };
  const movies = (from: number, n: number): Candidate[] =>
    Array.from({ length: n }, (_, i) => ({ ...base, mediaType: "movie" as const, tmdbId: from + i }));
  const idsOf = (out: Candidate[]) => out.map((c) => c.providerIds);

  /** TMDB streams every title on `tmdb.service` in the US and on 99 in France. Each fetch is counted as it is sent. */
  function servicesSetup() {
    const tmdb = { service: 1, failing: false as false | 429 | 503 };
    const calls: string[] = [];
    let inFlight = 0;
    const peak = { requests: 0 };
    const clock = { now: new Date("2026-11-06T12:00:00Z") };
    const cache = new MemoryCacheStore();
    const on = (id: number) => ({ flatrate: [{ provider_id: id, provider_name: `p${id}`, display_priority: 0 }] });
    const client = createTmdbClient({
      token: "t",
      cache,
      fetch: async (input) => {
        const path = new URL(input).pathname.replace("/3", "");
        calls.push(path);
        peak.requests = Math.max(peak.requests, ++inFlight);
        await Bun.sleep(1);
        inFlight--;
        if (tmdb.failing) return status(tmdb.failing)();
        const providers = { results: { US: on(tmdb.service), FR: on(99) } };
        return json(path.endsWith("/watch/providers") ? providers : { ...matrixDetails, id: Number(path.split("/")[2]), "watch/providers": providers })();
      },
      now: () => clock.now,
      sleep: async () => {},
      deferRefresh: currentRefreshDeferrer,
    });
    const deferred: (() => Promise<void>)[] = [];
    const defer: DeferWrite = (refresh) => void deferred.push(AsyncResource.bind(refresh));
    const onLists = <T>(work: () => Promise<T>) => withDeferredRefresh(defer, work, ["details", "providers"]);
    const onFriends = <T>(work: () => Promise<T>) => withDeferredRefresh(defer, work);
    const afterResponse = () => Promise.all(deferred.splice(0).map((run) => run()));
    /** Every title fetched, then `age` later, when TMDB lists them on service 2. */
    const savedFor = async (titles: Candidate[], age: number) => {
      await client.attachProviderIds(titles, "US");
      clock.now = new Date(clock.now.getTime() + age);
      tmdb.service = 2;
      calls.length = 0;
      peak.requests = 0;
    };
    const advance = (ms: number) => void (clock.now = new Date(clock.now.getTime() + ms));
    return { client, tmdb, cache, calls, peak, deferred, onLists, onFriends, afterResponse, savedFor, advance };
  }

  for (const [name, age, answer, before, after] of [
    ["under 12 hours old: used, and not refreshed", 12 * HOUR - 1, 1, 0, 0],
    ["12 hours old: used, then refreshed", 12 * HOUR, 1, 0, 1],
    ["a day old: used, then refreshed", DAY, 1, 0, 1],
    ["exactly 3 days old: used, then refreshed", 3 * DAY, 1, 0, 1],
    ["over 3 days old: fetched first", 3 * DAY + 1, 2, 1, 0],
  ] as const) {
    test(`a saved answer ${name}`, async () => {
      const { client, calls, onLists, afterResponse, savedFor } = servicesSetup();
      await savedFor(movies(1, 1), age);
      expect(idsOf(await onLists(() => client.attachProviderIds(movies(1, 1), "US")))).toEqual([[answer]]);
      expect(calls).toHaveLength(before);
      await afterResponse();
      expect(calls).toHaveLength(before + after);
      // The refresh was saved: the next read has the new answer and asks nothing.
      expect(idsOf(await onLists(() => client.attachProviderIds(movies(1, 1), "US")))).toEqual([[before + after > 0 ? 2 : 1]]);
      expect(calls).toHaveLength(before + after);
    });
  }

  test("a title with nothing saved is fetched first, beside one that is answered from its saved copy", async () => {
    const { client, calls, onLists, savedFor } = servicesSetup();
    await savedFor(movies(1, 1), DAY);
    expect(idsOf(await onLists(() => client.attachProviderIds(movies(1, 2), "US")))).toEqual([[1], [2]]);
    expect(calls).toEqual(["/movie/2"]);
  });

  test("40 titles saved a day ago: no request before the answer, on the Lists tab only", async () => {
    const { client, calls, peak, onLists, onFriends, afterResponse, savedFor } = servicesSetup();
    const titles = movies(1, 40);
    await savedFor(titles, DAY);
    await onLists(async () => client.attachProviderIds([...(await client.lookupTitles(titles)).values()], "US"));
    expect(calls).toHaveLength(0);
    await afterResponse();
    expect(calls).toHaveLength(40);
    expect(peak.requests).toBe(TMDB_FANOUT_CONCURRENCY);

    // Friends' lists, and any read outside withDeferredRefresh, still wait for each title.
    for (const read of [onFriends, <T>(work: () => Promise<T>) => work()]) {
      await savedFor(titles, DAY);
      expect(idsOf(await read(() => client.attachProviderIds(titles, "US")))).toEqual(titles.map(() => [2]));
      expect(calls).toHaveLength(40);
    }
  });

  test("the card and the deck, even inside the Lists scope, still wait past 12 hours", async () => {
    const { client, calls, deferred, onLists, savedFor } = servicesSetup();
    await savedFor(movies(1, 3), 12 * HOUR);
    const [card, deck, own] = await onLists(() =>
      Promise.all([client.getTitleDetails("movie", 1), client.getTitleDetailsMany(movies(2, 1), "US", 1), client.getTitleProviders(movies(3, 1)[0])]),
    );
    const many = deck.get("movie:2");
    expect(card?.providersByCountry?.US.flatrate[0].id).toBe(2);
    expect(many?.ok && many.value?.providersByCountry?.US.flatrate[0].id).toBe(2);
    expect(own?.US.flatrate[0].id).toBe(2);
    expect(calls).toHaveLength(3);
    expect(deferred).toHaveLength(0);
  });

  test("details that have run out too don't hold the answer up, and one request refreshes both", async () => {
    const { client, calls, onLists, afterResponse, savedFor, advance } = servicesSetup();
    await savedFor(movies(1, 1), 6 * DAY);
    await client.attachProviderIds(movies(1, 1), "US"); // providers alone are fetched again
    advance(2 * DAY);
    calls.length = 0;
    const out = await onLists(async () => client.attachProviderIds([...(await client.lookupTitles(movies(1, 1))).values()], "US"));
    expect(idsOf(out)).toEqual([[2]]);
    expect(calls).toHaveLength(0);
    await afterResponse();
    expect(calls).toEqual(["/movie/1"]);
  });

  test("another country is answered from the same saved copy at once, one with no listing as streaming nowhere", async () => {
    const { client, calls, onLists, savedFor } = servicesSetup();
    await savedFor(movies(1, 1), DAY);
    expect(idsOf(await onLists(() => client.attachProviderIds(movies(1, 1), "FR")))).toEqual([[99]]);
    expect(idsOf(await onLists(() => client.attachProviderIds(movies(1, 1), "JP")))).toEqual([[]]);
    expect(calls).toHaveLength(0);
  });

  test("two reads close together ask for each title once", async () => {
    const { client, calls, onLists, afterResponse, savedFor } = servicesSetup();
    await savedFor(movies(1, 20), DAY);
    for (let i = 0; i < 2; i++) await onLists(() => client.attachProviderIds(movies(1, 20), "US"));
    await afterResponse();
    expect(calls).toHaveLength(20);
  });

  for (const failure of [429, 503] as const) {
    test(`a refresh TMDB answers ${failure} leaves the saved copy answering until it is 3 days old`, async () => {
      const { client, tmdb, cache, calls, onLists, afterResponse, savedFor, advance } = servicesSetup();
      await savedFor(movies(1, 1), DAY);
      const key = "tmdb:v1:providers:/movie/1/watch/providers";
      const before = await cache.get(key);
      const read = () => onLists(() => client.attachProviderIds(movies(1, 1), "US"));
      tmdb.failing = failure;
      expect(idsOf(await read())).toEqual([[1]]);
      await quietly(afterResponse);
      expect(calls.length).toBeGreaterThan(0);
      expect(await cache.get(key)).toEqual(before);

      tmdb.failing = false;
      advance(LISTS_PROVIDERS_MAX_AGE_MS - DAY);
      expect(idsOf(await read())).toEqual([[1]]);
      advance(1);
      expect(idsOf(await read())).toEqual([[2]]);
    });
  }
});

describe("refreshOldDetails (issue 206, the nightly warm-up of listed titles)", () => {
  const DAY = 24 * HOUR;
  const movie = (tmdbId: number) => ({ mediaType: "movie" as const, tmdbId });
  const BUDGET = { limit: 100, concurrency: 1 };
  /** Movies 1 to 9, each answering with its own title. */
  const routes = () =>
    Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`/movie/${i + 1}`, json({ ...matrixDetails, id: i + 1, title: `T${i + 1}` })]));
  const fetched = (calls: { path: string }[]) => calls.map((c) => Number(c.path.split("/")[2]));

  test("fetches titles with no copy first, in the order given, then the longest-expired copies, and no others", async () => {
    const { client, calls, advance } = setup(routes());
    await client.lookupTitles([movie(1)]);
    advance(2 * DAY);
    await client.lookupTitles([movie(2)]);
    advance(3 * DAY);
    await client.lookupTitles([movie(3)]); // at the cutoff below: not yet
    advance(TMDB_TTL_MS.details + DETAILS_WARM_EXPIRED_MS);
    await client.lookupTitles([movie(4)]); // fresh
    calls.length = 0;

    const out = await client.refreshOldDetails([4, 3, 2, 6, 1, 5, 6].map(movie), BUDGET);
    expect(fetched(calls)).toEqual([6, 5, 1, 2]);
    expect(out).toEqual({ filled: 2, refreshed: 2, gone: 0, left: 0 });

    // Nothing is left to do, and a list of them all is answered with no request.
    calls.length = 0;
    expect(await client.refreshOldDetails([1, 2, 3, 4, 5, 6].map(movie), BUDGET)).toEqual({ filled: 0, refreshed: 0, gone: 0, left: 0 });
    expect(calls).toEqual([]);
    expect((await client.refreshOldDetails([], BUDGET)).left).toBe(0);
  });

  test("the same number under the other media type is another title", async () => {
    const { client, calls } = setup({ ...routes(), "/tv/1": json({ ...breakingBadDetails, id: 1 }) });
    await client.lookupTitles([movie(1)]);
    calls.length = 0;
    expect((await client.refreshOldDetails([movie(1), { mediaType: "tv", tmdbId: 1 }], BUDGET)).filled).toBe(1);
    expect(calls.map((c) => c.path)).toEqual(["/tv/1"]);
  });

  test("a copy is due well before the purge would take it", () => {
    // Ten nights at least: a backlog of 3,000 titles takes eight at 400 a night.
    expect(CACHE_PURGE_GRACE_MS - DETAILS_WARM_EXPIRED_MS).toBeGreaterThanOrEqual(10 * DAY);
  });

  test("the note about a missing title runs out twice over before the purge would take the old copy", () => {
    expect(2 * TMDB_TTL_MS.detailsMissing).toBeLessThan(CACHE_PURGE_GRACE_MS - DETAILS_WARM_EXPIRED_MS);
  });

  for (const [name, wrong] of [
    ["a 404", notFound],
    ["a 200 with no title in it", json({})],
  ] as const) {
    test(`${name}, wrongly, two times running never costs a listed title its copy`, async () => {
      const cache = new MemoryCacheStore();
      const good = json({ ...matrixDetails, id: 1 });
      const { client, calls, advance } = setup({ "/movie/1": [good, wrong, wrong, good] }, cache);
      await client.lookupTitles([movie(1)]);
      const start = new Date("2026-11-06T12:00:00Z").getTime();
      for (let night = 1; night <= 60; night++) {
        advance(DAY);
        // The purge runs before the warm-up, as in the daily job.
        await cache.deleteExpiredBefore(new Date(start + night * DAY - CACHE_PURGE_GRACE_MS), 100);
        await client.refreshOldDetails([movie(1)], BUDGET);
        expect(await cache.get("tmdb:v1:details:/movie/1?language=en-US"), `night ${night}`).not.toBeNull();
      }
      expect(calls.length).toBeGreaterThanOrEqual(4); // both wrong answers were given, then a good one
    });
  }

  test("stops at its limit and at its deadline, and says how many are left", async () => {
    const { client, calls } = setup(routes());
    const all = [1, 2, 3, 4, 5].map(movie);
    expect(await client.refreshOldDetails(all, { limit: 2, concurrency: 1 })).toEqual({ filled: 2, refreshed: 0, gone: 0, left: 3 });
    expect(fetched(calls)).toEqual([1, 2]);

    let t = 0;
    // The clock is read before each fetch: one starts at 0 ms, and the next would start at the deadline.
    const out = await client.refreshOldDetails(all, { limit: 100, concurrency: 1, deadlineAt: 10, clock: () => (t += 10) - 10 });
    expect(out).toEqual({ filled: 1, refreshed: 0, gone: 0, left: 2 });
    expect(fetched(calls)).toEqual([1, 2, 3]);
  });

  for (const [name, answer] of [
    ["an outage", status(503)],
    ["a rate limit", status(429)],
    ["no answer", timeout],
  ] as const) {
    test(`${name} leaves the old copies in place and does not throw`, async () => {
      const { client, cache, advance } = setup({ "/movie/1": [json({ ...matrixDetails, id: 1 }), answer], "/movie/2": answer });
      await client.lookupTitles([movie(1)]);
      const key = "tmdb:v1:details:/movie/1?language=en-US";
      const before = await cache.get(key);
      expect(before).not.toBeNull();
      advance(TMDB_TTL_MS.details + DETAILS_WARM_EXPIRED_MS + 1);
      const out = await quietly(() => client.refreshOldDetails([movie(1), movie(2)], BUDGET));
      expect(out).toEqual({ filled: 0, refreshed: 0, gone: 0, left: 2 });
      expect(await cache.get(key)).toEqual(before);
    });
  }

  test("a title TMDB no longer has is asked once, not every night, with an old copy or with none", async () => {
    const { client, calls, advance } = setup({ ...routes(), "/movie/1": [json({ ...matrixDetails, id: 1, title: "Kept" }), notFound], "/movie/404": notFound });
    await client.lookupTitles([movie(1)]);
    advance(TMDB_TTL_MS.details + DETAILS_WARM_EXPIRED_MS + 1);
    calls.length = 0;
    const listed = [movie(404), movie(1), movie(2)];
    expect(await client.refreshOldDetails(listed, { limit: 2, concurrency: 1 })).toEqual({ filled: 1, refreshed: 0, gone: 1, left: 1 });
    advance(DAY);
    expect(await client.refreshOldDetails(listed, { limit: 2, concurrency: 1 })).toEqual({ filled: 0, refreshed: 0, gone: 1, left: 0 });
    calls.length = 0;
    for (let night = 0; night < 5; night++) {
      advance(DAY);
      await client.refreshOldDetails(listed, BUDGET);
    }
    expect(calls).toEqual([]);
    // Asked again once the note runs out, in case TMDB has it back.
    advance(TMDB_TTL_MS.detailsMissing);
    expect((await client.refreshOldDetails([movie(404)], BUDGET)).gone).toBe(1);
  });

  test("a cache that can't be read stops it before any request, rather than every title looking missing", async () => {
    const cache = new MemoryCacheStore();
    cache.getMany = async () => {
      throw new Error("db down");
    };
    const { client, calls } = setup(routes(), cache);
    await expect(client.refreshOldDetails([movie(1)], BUDGET)).rejects.toThrow("db down");
    expect(calls).toEqual([]);
  });
});

describe("getWatchRegions", () => {
  test("fetches once, then answers from the cache until it expires", async () => {
    const payload = { results: [{ iso_3166_1: "US", english_name: "United States" }] };
    const { client, calls, advance } = setup({ "/watch/providers/regions": json(payload) });
    expect(await client.getWatchRegions()).toEqual([{ code: "US", name: "United States" }]);
    await client.getWatchRegions();
    expect(calls).toHaveLength(1);
    expect(calls[0].params.get("language")).toBe("en-US");
    advance(TMDB_TTL_MS.watchRegions + 1);
    await client.getWatchRegions();
    expect(calls).toHaveLength(2);
  });

  test("an empty list or a 404 throws and is not cached", async () => {
    for (const empty of [json({ results: [] }), notFound]) {
      const { client, calls } = setup({ "/watch/providers/regions": empty });
      await expect(client.getWatchRegions()).rejects.toThrow();
      await expect(client.getWatchRegions()).rejects.toThrow();
      expect(calls).toHaveLength(2);
    }
  });

  test("serves the expired list when a refetch fails or comes back empty", async () => {
    const payload = { results: [{ iso_3166_1: "US", english_name: "United States" }] };
    for (const failure of [status(503), json({ results: [] })]) {
      const { client, advance } = setup({ "/watch/providers/regions": [json(payload), failure] });
      await client.getWatchRegions();
      advance(TMDB_TTL_MS.watchRegions + 1);
      expect(await client.getWatchRegions()).toEqual([{ code: "US", name: "United States" }]);
    }
  });
});

describe("getTitleDetailsMany", () => {
  const ids = [
    { mediaType: "movie" as const, tmdbId: 603 },
    { mediaType: "tv" as const, tmdbId: 1396 },
    { mediaType: "movie" as const, tmdbId: 603 },
    { mediaType: "movie" as const, tmdbId: 404 },
  ];

  function counting() {
    const store = new MemoryCacheStore();
    const reads = { get: 0, getMany: 0 };
    const cache: CacheStore = {
      get: (key) => (reads.get++, store.get(key)),
      getMany: (keys) => (reads.getMany++, store.getMany(keys)),
      set: (key, data, expiresAt) => store.set(key, data, expiresAt),
    };
    return { cache, reads };
  }

  test("gives what getTitleDetails gives, once per title, with null for a title TMDB does not know", async () => {
    const { client, calls } = setup({ "/movie/603": json(matrixDetails), "/tv/1396": json(breakingBadDetails), "/movie/404": notFound });
    const map = await client.getTitleDetailsMany(ids, "US", 8);
    expect([...map.keys()].sort()).toEqual(["movie:404", "movie:603", "tv:1396"]);
    expect(map.get("movie:404")).toEqual({ ok: true, value: null });
    const matrix = map.get("movie:603");
    expect(matrix?.ok && matrix.value).toEqual((await client.getTitleDetails("movie", 603))!);
    expect(matrix?.ok && matrix.value?.providersByCountry).toBeTruthy();
    expect(calls).toHaveLength(3); // one request per title; the getTitleDetails above was a cache hit
  });

  test("reads a warm cache in one batch, with no per-title reads and no requests", async () => {
    const { cache, reads } = counting();
    const { client, calls } = setup({ "/movie/603": json(matrixDetails), "/tv/1396": json(breakingBadDetails) }, cache);
    await client.getTitleDetailsMany(ids.slice(0, 2), "US", 8); // cold: fills the cache
    reads.get = 0;
    reads.getMany = 0;
    const warm = await client.getTitleDetailsMany(ids.slice(0, 2), "US", 8);
    expect(warm.get("tv:1396")?.ok).toBe(true);
    expect(reads).toEqual({ get: 0, getMany: 1 });
    expect(calls).toHaveLength(2);
  });

  test("a warm read gives the providers of the asked country only, and {} where the title streams nowhere there", async () => {
    const { client } = setup({ "/movie/603": json(matrixDetails), "/tv/1396": json(breakingBadDetails) });
    await client.getTitleDetailsMany(ids.slice(0, 2), "US", 8); // cold: fills the cache with every country
    const us = await client.getTitleDetailsMany(ids.slice(0, 2), "US", 8);
    const bb = us.get("tv:1396");
    expect(bb?.ok && bb.value?.providersByCountry && Object.keys(bb.value.providersByCountry)).toEqual(["US"]);
    const gb = await client.getTitleDetailsMany(ids.slice(1, 2), "GB", 8);
    const known = gb.get("tv:1396");
    expect(known?.ok && known.value?.providersByCountry).toEqual({}); // known, streams nowhere in GB: not null
    await expect(client.getTitleDetailsMany(ids, "us", 8)).rejects.toThrow("Invalid country code");
  });

  test("refreshes only stale providers, and serves stale details when the refetch fails", async () => {
    const { cache } = counting();
    const routes: Parameters<typeof setup>[0] = { "/movie/603": json(matrixDetails) };
    const { client, calls, advance } = setup(routes, cache);
    await client.getTitleDetailsMany([ids[0]], "US", 8);
    advance(TMDB_TTL_MS.titleProviders + HOUR);
    routes["/movie/603/watch/providers"] = json(matrixDetails["watch/providers"]);
    const providersOnly = await client.getTitleDetailsMany([ids[0]], "US", 8);
    expect(providersOnly.get("movie:603")?.ok).toBe(true);
    expect(calls.at(-1)?.path).toBe("/movie/603/watch/providers");
    advance(TMDB_TTL_MS.details + HOUR);
    routes["/movie/603"] = status(500);
    routes["/movie/603/watch/providers"] = status(500);
    const stale = await quietly(() => client.getTitleDetailsMany([ids[0]], "US", 8));
    const got = stale.get("movie:603");
    expect(got?.ok && got.value?.title).toBe("The Matrix");
  });

  test("gives a title's error in its own entry, and the other titles still resolve", async () => {
    const { client } = setup({ "/movie/603": json(matrixDetails), "/tv/1396": status(400) });
    const map = await quietly(() => client.getTitleDetailsMany(ids.slice(0, 2), "US", 8));
    expect(map.get("movie:603")?.ok).toBe(true);
    const failed = map.get("tv:1396");
    expect(failed?.ok).toBe(false);
    expect(!failed?.ok && isPermanentTmdbFailure(failed!.error)).toBe(true);
  });

  test("falls back to one read per title when the batch read fails", async () => {
    const store = new MemoryCacheStore();
    const broken: CacheStore = {
      get: (key) => store.get(key),
      getMany: () => Promise.reject(new Error("db down")),
      set: (key, data, expiresAt) => store.set(key, data, expiresAt),
    };
    const { client, calls } = setup({ "/movie/603": json(matrixDetails) }, broken);
    await client.getTitleDetails("movie", 603);
    const map = await quietly(() => client.getTitleDetailsMany([ids[0]], "US", 8));
    expect(map.get("movie:603")?.ok).toBe(true);
    expect(calls).toHaveLength(1); // served from the per-title reads
  });
});
