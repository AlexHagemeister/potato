import { describe, expect, test } from "bun:test";
import { headOf, type BenchUser } from "./data";
import { topRatedSeen } from "./deck";
import { compactRecord } from "./tmdb";

const user = (input: BenchUser["input"]): BenchUser => ({ id: "t1", bucket: "10-20", group: "tune", input, targets: [], against: [] });

describe("topRatedSeen (today's For You seeds)", () => {
  test("highest rating first, newest first among equals, Watchlist rows and other media types left out", () => {
    const u = user([
      { k: "movie:1", s: "seen", r: 7, t: 10 },
      { k: "movie:2", s: "seen", r: 9, t: 5 },
      { k: "movie:3", s: "seen", r: 9, t: 8 },
      { k: "movie:4", s: "watchlist", t: 99 },
      { k: "tv:5", s: "seen", r: 10, t: 1 },
    ]);
    expect(topRatedSeen(u, ["movie"], 5, 0).map((x) => x.tmdbId)).toEqual([3, 2, 1]);
    expect(topRatedSeen(u, ["movie", "tv"], 2, 0).map((x) => `${x.mediaType}:${x.tmdbId}`)).toEqual(["tv:5", "movie:3"]);
  });

  test("without times, ties are broken by the deal's seed: stable for a seed, different across seeds", () => {
    const u = user(Array.from({ length: 30 }, (_, i) => ({ k: `movie:${i + 1}`, s: "seen" as const, r: 10 })));
    const a = topRatedSeen(u, ["movie"], 5, 1).map((x) => x.tmdbId);
    expect(topRatedSeen(u, ["movie"], 5, 1).map((x) => x.tmdbId)).toEqual(a);
    expect(topRatedSeen(u, ["movie"], 5, 2).map((x) => x.tmdbId)).not.toEqual(a);
  });
});

test("headOf takes the top share by count, ties by key", () => {
  const counts = new Map([["movie:1", 5], ["movie:2", 9], ["movie:3", 5], ["movie:4", 1]]);
  expect([...headOf(counts, 0.5)]).toEqual(["movie:2", "movie:1"]);
});

describe("compactRecord", () => {
  test("a movie keeps its collection, directors, top cast and keywords", () => {
    const r = compactRecord(
      { mediaType: "movie", tmdbId: 603 },
      {
        title: "The Matrix",
        release_date: "1999-03-31",
        genres: [{ id: 28 }, { id: 878 }],
        belongs_to_collection: { id: 2344 },
        popularity: 80,
        original_language: "en",
        production_countries: [{ iso_3166_1: "US" }],
        production_companies: [{ id: 79 }],
        credits: { cast: [{ id: 6384 }, { id: 2975 }], crew: [{ id: 9339, job: "Director" }, { id: 1, job: "Editor" }] },
        keywords: { keywords: [{ id: 310 }] },
      },
    );
    expect(r).toMatchObject({ year: 1999, genres: [28, 878], collection: 2344, directors: [9339], cast: [6384, 2975], keywords: [310], companies: [79], countries: ["US"] });
  });

  test("a series takes creators, networks, aggregate credits and keyword results", () => {
    const r = compactRecord(
      { mediaType: "tv", tmdbId: 1396 },
      {
        name: "Breaking Bad",
        first_air_date: "2008-01-20",
        created_by: [{ id: 66633 }],
        networks: [{ id: 174 }],
        origin_country: ["US"],
        aggregate_credits: { cast: [{ id: 17419 }], crew: [{ id: 5, jobs: [{ job: "Writer" }] }] },
        keywords: { results: [{ id: 15484 }] },
      },
    );
    expect(r).toMatchObject({ year: 2008, collection: null, directors: [66633], networks: [174], cast: [17419], writers: [5], keywords: [15484] });
  });
});
