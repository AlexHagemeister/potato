import { describe, expect, test } from "bun:test";
import { MemoryCacheStore } from "../cache/cache-store";
import { createTmdbClient, type FetchBudget } from "./client";
import { FACTS_MAX_AGE_MS, TMDB_TTL_MS } from "./constants";
import { PROFILE_CAST } from "../for-you";
import { compactFacts, discoverByPath, FACTS_CAST_KEPT, FACTS_KEYWORDS_MAX, personCreditsResults } from "./facts";
import { MemoryTitleFactsStore } from "./facts-store";
import { json, notFound, scriptedFetch, status } from "./test-fixtures";

const DAY = 24 * 60 * 60 * 1000;
const WIDE: FetchBudget = { limit: 100, concurrency: 4 };

async function quietly<T>(fn: () => Promise<T>): Promise<T> {
  const warn = console.warn;
  console.warn = () => {};
  try {
    return await fn();
  } finally {
    console.warn = warn;
  }
}

const movieRaw = (id: number) => ({
  id,
  original_language: "en",
  genres: [{ id: 878, name: "Science Fiction" }],
  production_countries: [{ iso_3166_1: "US" }],
  production_companies: [{ id: 79 }],
  belongs_to_collection: { id: 2344 },
  imdb_id: `tt${id}`,
  credits: {
    cast: Array.from({ length: 12 }, (_, i) => ({ id: 100 + i })),
    crew: [
      { id: 9339, job: "Director" },
      { id: 9340, job: "Screenplay" },
      { id: 9341, job: "Producer" },
    ],
  },
  keywords: { keywords: Array.from({ length: 70 }, (_, i) => ({ id: 1000 + i })) },
});

const tvRaw = {
  id: 1396,
  original_language: "en",
  genres: [{ id: 18 }],
  origin_country: ["US"],
  networks: [{ id: 174 }],
  production_companies: [{ id: 11073 }],
  created_by: [{ id: 66633 }],
  external_ids: { imdb_id: "tt0903747" },
  aggregate_credits: { cast: [{ id: 17419 }], crew: [{ id: 66633, jobs: [{ job: "Writer" }] }] },
  keywords: { results: [{ id: 15483 }] },
};

const page = (results: unknown[]) => ({ page: 1, total_pages: 1, total_results: results.length, results });
const rawTitle = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Movie ${id}`,
  release_date: "2001-01-01",
  genre_ids: [18],
  popularity: 10,
  vote_average: 7,
  vote_count: 100,
  ...extra,
});

function setup(routes: Parameters<typeof scriptedFetch>[0]) {
  const scripted = scriptedFetch(routes);
  const clock = { now: new Date("2026-12-04T12:00:00Z") };
  const facts = new MemoryTitleFactsStore();
  const cache = new MemoryCacheStore();
  const client = createTmdbClient({ token: "t", cache, facts, fetch: scripted.fetch, now: () => clock.now, sleep: async () => {} });
  return { client, calls: scripted.calls, facts, cache, advance: (ms: number) => (clock.now = new Date(clock.now.getTime() + ms)) };
}

describe("compactFacts", () => {
  test("keeps at least the cast the ranker's profile reads", () => {
    expect(FACTS_CAST_KEPT).toBeGreaterThanOrEqual(PROFILE_CAST);
  });

  test("a movie: directors from the crew, writers by job, capped cast and keywords, collection and IMDb id", () => {
    const f = compactFacts({ mediaType: "movie", tmdbId: 603 }, movieRaw(603));
    expect(f.directors).toEqual([9339]);
    expect(f.writers).toEqual([9340]);
    expect(f.cast).toHaveLength(8);
    expect(f.keywords).toHaveLength(FACTS_KEYWORDS_MAX);
    expect(f.collection).toBe(2344);
    expect(f.imdbId).toBe("tt603");
    expect(f.countries).toEqual(["US"]);
    expect(f.networks).toEqual([]);
  });

  test("a series: creators, aggregate credits, networks, and the IMDb id from external ids", () => {
    const f = compactFacts({ mediaType: "tv", tmdbId: 1396 }, tvRaw);
    expect(f.directors).toEqual([66633]);
    expect(f.writers).toEqual([66633]);
    expect(f.cast).toEqual([17419]);
    expect(f.keywords).toEqual([15483]);
    expect(f.networks).toEqual([174]);
    expect(f.collection).toBeNull();
    expect(f.imdbId).toBe("tt0903747");
  });

  test("bad values are dropped, not stored", () => {
    const f = compactFacts({ mediaType: "movie", tmdbId: 1 }, { original_language: "English!", imdb_id: "nm123", genres: [{ id: -1 }, { id: "x" }] });
    expect(f.language).toBeNull();
    expect(f.imdbId).toBeNull();
    expect(f.genres).toEqual([]);
  });
});

describe("discover lookups", () => {
  test("discover by a cast member, most voted first, never adult", () => {
    const url = new URL(`https://x${discoverByPath({ mediaType: "movie", kind: "cast", id: 6384 })}`);
    expect(url.pathname).toBe("/discover/movie");
    expect(url.searchParams.get("with_cast")).toBe("6384");
    expect(url.searchParams.get("sort_by")).toBe("vote_count.desc");
    expect(url.searchParams.get("include_adult")).toBe("false");
  });

  test("a bad id or language code throws before any request", () => {
    expect(() => discoverByPath({ mediaType: "movie", kind: "keyword", id: 0 })).toThrow();
    expect(() => discoverByPath({ mediaType: "tv", kind: "language", code: "EN" })).toThrow();
  });

  test("a person's credits: movies and series, cast then crew, each once", () => {
    const out = personCreditsResults({
      cast: [rawTitle(1, { media_type: "movie" }), { id: 2, name: "Show", media_type: "tv", first_air_date: "2010-01-01" }],
      crew: [rawTitle(1, { media_type: "movie" }), { id: 3, media_type: "person" }],
    });
    expect(out.map((t) => `${t.mediaType}:${t.tmdbId}`)).toEqual(["movie:1", "tv:2"]);
  });
});

describe("titleFacts", () => {
  test("fetches missing titles, stores them, and serves the stored row next time", async () => {
    const { client, calls, facts } = setup({ "/movie/603": json(movieRaw(603)), "/tv/1396": json(tvRaw) });
    const ids = [{ mediaType: "movie" as const, tmdbId: 603 }, { mediaType: "tv" as const, tmdbId: 1396 }];
    const first = await client.titleFacts(ids, WIDE);
    expect(first.fetched).toBe(2);
    expect(first.found.get("movie:603")?.directors).toEqual([9339]);
    expect(calls[0].params.get("append_to_response")).toBe("credits,keywords");
    expect(facts.rows.size).toBe(2);
    const second = await client.titleFacts(ids, WIDE);
    expect(second.fetched).toBe(0);
    expect(second.found.size).toBe(2);
    expect(calls).toHaveLength(2);
  });

  test("a row older than six months is fetched again (TMDB's cap on cached data)", async () => {
    const { client, calls, advance } = setup({ "/movie/603": json(movieRaw(603)) });
    const id = [{ mediaType: "movie" as const, tmdbId: 603 }];
    await client.titleFacts(id, WIDE);
    advance(FACTS_MAX_AGE_MS + DAY);
    const again = await client.titleFacts(id, WIDE);
    expect(again.fetched).toBe(1);
    expect(calls).toHaveLength(2);
  });

  test("the budget: at most `limit` requests, in the order given, none past the deadline", async () => {
    const routes = Object.fromEntries([1, 2, 3].map((id) => [`/movie/${id}`, json(movieRaw(id))]));
    const { client, calls } = setup(routes);
    const ids = [3, 1, 2].map((tmdbId) => ({ mediaType: "movie" as const, tmdbId }));
    const read = await client.titleFacts(ids, { limit: 2, concurrency: 1 });
    expect(read.fetched).toBe(2);
    expect(calls.map((c) => c.path)).toEqual(["/movie/3", "/movie/1"]);
    const late = await client.titleFacts([{ mediaType: "movie", tmdbId: 2 }], { limit: 5, concurrency: 1, deadlineAt: 0, clock: () => 1 });
    expect(late.fetched).toBe(0);
    expect(late.found.size).toBe(0);
  });

  test("an unknown title is absent and a failed one is skipped, not thrown", async () => {
    const { client } = setup({ "/movie/1": notFound, "/movie/2": status(500) });
    const read = await quietly(() => client.titleFacts([{ mediaType: "movie", tmdbId: 1 }, { mediaType: "movie", tmdbId: 2 }], WIDE));
    expect(read.found.size).toBe(0);
  });

  test("a title TMDB answered 404 for is not asked again for a week, by a deal or by the nightly upkeep", async () => {
    const { client, calls, advance } = setup({ "/movie/1": notFound });
    const id = [{ mediaType: "movie" as const, tmdbId: 1 }];
    await client.titleFacts(id, WIDE);
    const again = await client.titleFacts(id, WIDE);
    expect(again.fetched).toBe(0);
    expect(calls).toHaveLength(1);
    advance(7 * DAY - 1);
    expect(await client.refreshTitleFacts(id, WIDE)).toBe(0);
    expect(calls).toHaveLength(1);
    advance(1);
    expect(await client.refreshTitleFacts(id, WIDE)).toBe(0);
    expect((await client.titleFacts(id, WIDE)).fetched).toBe(0);
    expect(calls).toHaveLength(2);
  });

  test("when the notes can't be read in one go, the upkeep asks TMDB and reads none one at a time", async () => {
    const { client, calls, cache } = setup({ "/movie/1": notFound, "/movie/2": notFound });
    let single = 0;
    cache.getMany = () => Promise.reject(new Error("db down"));
    cache.get = async () => (single++, null);
    const ids = [1, 2].map((tmdbId) => ({ mediaType: "movie" as const, tmdbId }));
    await quietly(() => client.refreshTitleFacts(ids, WIDE));
    expect(calls).toHaveLength(2);
    expect(single).toBe(0);
  });

  test("refreshTitleFacts fetches again whatever is stored", async () => {
    const { client, calls } = setup({ "/movie/603": json(movieRaw(603)) });
    const id = [{ mediaType: "movie" as const, tmdbId: 603 }];
    await client.titleFacts(id, WIDE);
    expect(await client.refreshTitleFacts(id, WIDE)).toBe(1);
    expect(calls).toHaveLength(2);
  });
});

describe("recommendationLists and discoverLists", () => {
  test("cached for a week, compact, and an unknown title caches an empty list", async () => {
    const { client, calls, advance } = setup({
      "/movie/603/recommendations": json(page([rawTitle(604), rawTitle(605)])),
      "/movie/1/recommendations": notFound,
    });
    const ids = [{ mediaType: "movie" as const, tmdbId: 603 }, { mediaType: "movie" as const, tmdbId: 1 }];
    const first = await client.recommendationLists(ids, WIDE);
    expect(first.found.get("movie:603")).toEqual([
      { mediaType: "movie", tmdbId: 604, genreIds: [18], popularity: 10, voteAverage: 7, voteCount: 100, year: 2001 },
      { mediaType: "movie", tmdbId: 605, genreIds: [18], popularity: 10, voteAverage: 7, voteCount: 100, year: 2001 },
    ]);
    expect(first.found.get("movie:1")).toEqual([]);
    advance(TMDB_TTL_MS.recommendationLists - DAY);
    expect((await client.recommendationLists(ids, WIDE)).fetched).toBe(0);
    expect(calls).toHaveLength(2);
  });

  test("an expired list is served as it is when its refetch fails or the budget is spent", async () => {
    const { client, advance } = setup({
      "/movie/603/recommendations": [json(page([rawTitle(604)])), status(500)],
    });
    const ids = [{ mediaType: "movie" as const, tmdbId: 603 }];
    await client.recommendationLists(ids, WIDE);
    advance(TMDB_TTL_MS.recommendationLists + DAY);
    const failed = await quietly(() => client.recommendationLists(ids, WIDE));
    expect(failed.found.get("movie:603")).toHaveLength(1);
    const spent = await client.recommendationLists(ids, { limit: 0, concurrency: 1 });
    expect(spent.found.get("movie:603")).toHaveLength(1);
    expect(spent.fetched).toBe(0);
  });

  test("discoverLists keys each result by its query", async () => {
    const { client, calls } = setup({
      "/discover/movie": json(page([rawTitle(7)])),
      "/person/31/combined_credits": json({ cast: [rawTitle(8, { media_type: "movie" })], crew: [] }),
    });
    const read = await client.discoverLists(
      [
        { mediaType: "movie", kind: "keyword", id: 9715 },
        { kind: "credits", person: 31 },
      ],
      WIDE,
    );
    expect(read.found.get("movie:keyword:9715")?.[0].tmdbId).toBe(7);
    expect(read.found.get("credits:31")?.[0].tmdbId).toBe(8);
    expect(calls).toHaveLength(2);
  });
});
