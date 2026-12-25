import { describe, expect, test } from "bun:test";
import type { Candidate } from "../types";
import {
  applyListFilters,
  decodeCursor,
  encodeCursor,
  filtersNeedDetails,
  keyFromFields,
  pageRows,
  parseListQuery,
  sortKey,
  sortNeedsDetails,
  sortNeedsImdbRatings,
  titleSortText,
  withDetails,
} from "./list";
import { LIST_SORTS, MAX_LIST_LIMIT, type TitleRecord } from "./types";

function rec(tmdbId: number, over: Partial<TitleRecord> = {}): TitleRecord {
  return {
    mediaType: "movie",
    tmdbId,
    status: "watchlist",
    rating: null,
    review: null,
    reviewVisibility: "private",
    skipUntil: null,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, tmdbId)),
    updatedAt: new Date(Date.UTC(2026, 0, 2, 0, 0, tmdbId)),
    ...over,
  };
}

function cand(tmdbId: number, over: Partial<Candidate> = {}): Candidate {
  return {
    mediaType: "movie",
    tmdbId,
    title: `T${tmdbId}`,
    year: 2020,
    genreIds: [],
    popularity: 1,
    tmdbVoteAverage: 7,
    tmdbVoteCount: 100,
    ...over,
  };
}

const ids = (rows: readonly TitleRecord[]) => rows.map((r) => `${r.mediaType}:${r.tmdbId}`);

describe("parseListQuery", () => {
  test("defaults: newest change first, 50 per page", () => {
    expect(parseListQuery("watchlist")).toEqual({
      ok: true,
      value: { status: "watchlist", filters: {}, sort: "updated_desc", cursor: null, limit: 50 },
    });
  });

  test("skipped is not a list", () => {
    expect(parseListQuery("skipped")).toMatchObject({ ok: false, error: { code: "invalid_list_query" } });
  });

  test("rating sorts only on the seen list", () => {
    expect(parseListQuery("seen", { sort: "rating_desc" }).ok).toBe(true);
    expect(parseListQuery("watchlist", { sort: "rating_desc" }).ok).toBe(false);
  });

  test.each([0, -1, 1.5, MAX_LIST_LIMIT + 1])("rejects limit %p", (limit) => {
    expect(parseListQuery("seen", { limit }).ok).toBe(false);
  });

  test("rejects an unknown sort, a junk cursor, and a cursor from another sort", () => {
    expect(parseListQuery("seen", { sort: "title" as never }).ok).toBe(false);
    expect(parseListQuery("seen", { cursor: "junk" }).ok).toBe(false);
    const cursor = encodeCursor({ sort: "created_desc", values: [1, "movie", 1] });
    expect(parseListQuery("seen", { sort: "updated_desc", cursor }).ok).toBe(false);
    expect(parseListQuery("seen", { sort: "created_desc", cursor }).ok).toBe(true);
  });

  test("null options mean the defaults", () => {
    expect(parseListQuery("watchlist", null).ok).toBe(true);
  });

  test.each([
    "x",
    5,
    { filters: "x" },
    { filters: { mediaTypes: "movie" } },
    { filters: { mediaTypes: ["film"] } },
    { filters: { genreIds: ["18"] } },
    { filters: { genreIds: [0] } },
    { filters: { era: 2020 } },
    { filters: { era: { fromYear: "2020" } } },
    { filters: { era: { toYear: 1.5 } } },
    { filters: { onMyServices: "yes" } },
    { filters: { minImdbRating: "7.5" } },
    { filters: { minImdbRating: 11 } },
    { filters: { minImdbRating: -0.5 } },
    { filters: { minImdbRating: Number.NaN } },
    { lookupDetails: "not a function" },
  ])("malformed options %p are invalid_list_query, not a throw", (options) => {
    expect(parseListQuery("watchlist", options as never)).toMatchObject({ ok: false, error: { code: "invalid_list_query" } });
  });

  test("well-formed filters pass through, with era bounds normalized", () => {
    const result = parseListQuery("watchlist", {
      filters: { mediaTypes: ["tv"], genreIds: [18], era: { fromYear: 2000 }, onMyServices: false, minImdbRating: 7.5 },
    });
    expect(result).toMatchObject({
      ok: true,
      value: {
        filters: { mediaTypes: ["tv"], genreIds: [18], era: { fromYear: 2000, toYear: null }, onMyServices: false, minImdbRating: 7.5 },
      },
    });
  });

  test("a minimum IMDb rating of 0 means no minimum, so unrated titles are not hidden", () => {
    const result = parseListQuery("watchlist", { filters: { minImdbRating: 0 } });
    if (!result.ok) throw new Error("expected ok");
    expect("minImdbRating" in result.value.filters).toBe(false);
    expect(filtersNeedDetails(result.value.filters)).toBe(false);
  });
});

describe("cursors", () => {
  test("round-trip", () => {
    const key = { sort: "rating_asc" as const, values: [4.5, -123, "tv", 9] };
    expect(decodeCursor(encodeCursor(key))).toEqual(key);
  });

  test("reject wrong shapes", () => {
    const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
    expect(decodeCursor(enc(["updated_desc", 1, "movie"]))).toBeNull(); // too short
    expect(decodeCursor(enc(["rating_desc", 1, "movie", 1]))).toBeNull(); // rating sort needs four values
    expect(decodeCursor(enc(["nope", 1, "movie", 1]))).toBeNull();
    expect(decodeCursor(enc({ sort: "updated_desc" }))).toBeNull();
    expect(decodeCursor(enc(["updated_desc", null, "movie", 1]))).toBeNull();
    expect(decodeCursor("")).toBeNull();
  });

  test("every cursor a page can hand out reads back, in every sort, rated or not", () => {
    const rows = [rec(7), rec(8, { mediaType: "tv", status: "seen", rating: 9.5 }), rec(2_147_483_647, { rating: 0.5 })];
    for (const sort of LIST_SORTS) {
      for (const row of rows) {
        const key = { sort, values: sortKey(row, sort) };
        expect(decodeCursor(encodeCursor(key))).toEqual(key);
      }
    }
  });

  test("reject a value of the wrong kind in any position (issue 22 item 5)", () => {
    const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const t = 1_767_312_000_000;
    // The time, or the rating and negated time, must be numbers.
    expect(decodeCursor(enc(["updated_desc", "x", "movie", 1]))).toBeNull();
    expect(decodeCursor(enc(["created_asc", "1", "movie", 1]))).toBeNull();
    expect(decodeCursor(enc(["rating_desc", "9", -t, "movie", 1]))).toBeNull();
    expect(decodeCursor(enc(["rating_desc", 9, "tv", "movie", 1]))).toBeNull();
    // The identity must be a real one: a media type, then a TMDB ID.
    expect(decodeCursor(enc(["updated_desc", t, 1, "movie"]))).toBeNull();
    expect(decodeCursor(enc(["updated_desc", t, "person", 1]))).toBeNull();
    expect(decodeCursor(enc(["updated_desc", t, "movie", "1"]))).toBeNull();
    expect(decodeCursor(enc(["updated_desc", t, "movie", 0]))).toBeNull();
    expect(decodeCursor(enc(["updated_desc", t, "movie", 1.5]))).toBeNull();
    expect(decodeCursor(enc(["updated_desc", t, "movie", 2_147_483_648]))).toBeNull();
    expect(decodeCursor(enc(["rating_asc", 9, -t, "tv", -3]))).toBeNull();
    // The same shapes with the right kinds read.
    expect(decodeCursor(enc(["updated_desc", t, "movie", 1]))).toEqual({ sort: "updated_desc", values: [t, "movie", 1] });
    expect(decodeCursor(enc(["rating_asc", 0, -t, "tv", 3]))).toEqual({ sort: "rating_asc", values: [0, -t, "tv", 3] });
  });
});

describe("filters", () => {
  test("media type alone needs no details", () => {
    expect(filtersNeedDetails({ mediaTypes: ["tv"] })).toBe(false);
    expect(filtersNeedDetails({ era: { fromYear: null, toYear: null } })).toBe(false);
    expect(filtersNeedDetails({ genreIds: [878] })).toBe(true);
    expect(filtersNeedDetails({ era: { fromYear: 2020 } })).toBe(true);
    expect(filtersNeedDetails({ onMyServices: true })).toBe(true);
    // The IMDb rating needs the IMDb ID, which comes with the details.
    expect(filtersNeedDetails({ minImdbRating: 7.5 })).toBe(true);
  });

  test("a minimum IMDb rating keeps rows rated at or above it, and drops rows with no IMDb rating", () => {
    const rows = [rec(1), rec(2), rec(3), rec(4)];
    const details = new Map([
      ["movie:1", cand(1, { imdb: { rating: 8, votes: 1_000 } })],
      ["movie:2", cand(2, { imdb: { rating: 7.4, votes: 1_000 } })],
      ["movie:3", cand(3, { tmdbVoteAverage: 9 })],
      // movie:4 has no details at all.
    ]);
    expect(ids(applyListFilters(rows, { minImdbRating: 7.5 }, details, []))).toEqual(["movie:1"]);
    expect(ids(applyListFilters(rows, { minImdbRating: 7 }, details, []))).toEqual(["movie:1", "movie:2"]);
  });

  test("media type filters on the row itself", () => {
    const rows = [rec(1), rec(2, { mediaType: "tv" })];
    expect(ids(applyListFilters(rows, { mediaTypes: ["tv"] }, null, []))).toEqual(["tv:2"]);
  });

  test("genre, era, and services use the deck's matchesFilters on looked-up details", () => {
    const rows = [rec(1), rec(2), rec(3), rec(4)];
    const details = new Map([
      ["movie:1", cand(1, { genreIds: [878], year: 2022, providerIds: [8] })],
      ["movie:2", cand(2, { genreIds: [878], year: 1999, providerIds: [8] })],
      ["movie:3", cand(3, { genreIds: [18], year: 2022, providerIds: [8] })],
      // movie:4 has no details, so it fails any metadata filter.
    ]);
    const filters = { genreIds: [878], era: { fromYear: 2020 }, onMyServices: true };
    expect(ids(applyListFilters(rows, filters, details, [8]))).toEqual(["movie:1"]);
    expect(ids(applyListFilters(rows, filters, details, [337]))).toEqual([]);
  });

  test("a lookup answer for another title cannot change which row matches", () => {
    const rows = [rec(1)];
    const details = new Map([["movie:1", cand(99, { mediaType: "tv", genreIds: [878] })]]);
    expect(ids(applyListFilters(rows, { genreIds: [878], mediaTypes: ["movie"] }, details, []))).toEqual(["movie:1"]);
  });
});

describe("pageRows", () => {
  const rows = [rec(3), rec(1), rec(2), rec(5), rec(4)];

  test("sorts by updatedAt, newest first by default", () => {
    expect(ids(pageRows(rows, "updated_desc", null, 10).rows)).toEqual(["movie:5", "movie:4", "movie:3", "movie:2", "movie:1"]);
    expect(ids(pageRows(rows, "created_asc", null, 10).rows)).toEqual(["movie:1", "movie:2", "movie:3", "movie:4", "movie:5"]);
  });

  test("pages without repeats or gaps, and the last page has no cursor", () => {
    const seen: string[] = [];
    let cursor = null;
    for (let i = 0; i < 10; i++) {
      const page = pageRows(rows, "updated_desc", cursor, 2);
      seen.push(...ids(page.rows));
      if (!page.nextCursor) break;
      cursor = decodeCursor(page.nextCursor);
    }
    expect(seen).toEqual(["movie:5", "movie:4", "movie:3", "movie:2", "movie:1"]);
  });

  test("a row removed between pages does not shift the next page", () => {
    const first = pageRows(rows, "updated_desc", null, 2);
    const remaining = rows.filter((r) => r.tmdbId !== 5); // the first row on page one is removed
    const second = pageRows(remaining, "updated_desc", decodeCursor(first.nextCursor), 2);
    expect(ids(second.rows)).toEqual(["movie:3", "movie:2"]);
  });

  test("ties break on identity, so the order is total", () => {
    const same = new Date("2026-01-01T00:00:00Z");
    const tied = [rec(2, { updatedAt: same, mediaType: "tv" }), rec(2, { updatedAt: same }), rec(1, { updatedAt: same })];
    expect(ids(pageRows(tied, "updated_desc", null, 10).rows)).toEqual(["movie:1", "movie:2", "tv:2"]);
  });

  test("rating sorts break ties by most recent change", () => {
    const seen = [
      rec(1, { status: "seen", rating: 4 }),
      rec(2, { status: "seen", rating: 5 }),
      rec(3, { status: "seen", rating: 4 }),
      rec(4, { status: "seen", rating: 0.5 }),
    ];
    expect(ids(pageRows(seen, "rating_desc", null, 10).rows)).toEqual(["movie:2", "movie:3", "movie:1", "movie:4"]);
    expect(ids(pageRows(seen, "rating_asc", null, 10).rows)).toEqual(["movie:4", "movie:3", "movie:1", "movie:2"]);
  });

  test("an empty list is one empty page", () => {
    expect(pageRows([], "updated_desc", null, 10)).toEqual({ rows: [], nextCursor: null, through: 0 });
  });
});

describe("withDetails", () => {
  test("attaches details where known", () => {
    const entries = withDetails([rec(1), rec(2)], new Map([["movie:1", cand(1)]]));
    expect(entries[0]!.details?.title).toBe("T1");
    expect("details" in entries[1]!).toBe(false);
  });
});

describe("the IMDb, year, and title sorts", () => {
  const imdb = (rating: number) => ({ rating, votes: 1000 });
  // Two pairs tied on every value, one title with no value under any metadata sort, and one whose lookup failed.
  const rows = [rec(1), rec(2), rec(3), rec(4), rec(5), rec(6, { mediaType: "tv" })];
  const details = new Map<string, Candidate>([
    ["movie:1", cand(1, { title: "Brazil", year: 1985, imdb: imdb(7.9) })],
    ["movie:2", cand(2, { title: "alien", year: 1979, imdb: imdb(8.5) })],
    ["movie:3", cand(3, { title: "Élan", year: 1985, imdb: imdb(7.9) })],
    // Known to TMDB, but IMDb has no rating and TMDB no date.
    ["movie:4", cand(4, { title: "Zardoz", year: null })],
    // movie:5 is missing: its lookup failed, so its title, year, and rating are unknown.
    ["tv:6", cand(6, { mediaType: "tv", title: "Alien", year: 1979, imdb: imdb(8.5) })],
  ]);
  type Sort = (typeof LIST_SORTS)[number];
  const order = (sort: Sort) => ids(pageRows(rows, sort, null, 50, details).rows);
  const detailSorts = LIST_SORTS.filter(sortNeedsDetails);

  test("they need the whole list's details; the time and rating sorts don't", () => {
    for (const sort of LIST_SORTS) {
      expect(sortNeedsDetails(sort)).toBe(/^(imdb|year|title)_/.test(sort));
      expect(sortNeedsImdbRatings(sort)).toBe(sort.startsWith("imdb_"));
    }
  });

  test("IMDb rating: highest first, ties on identity, no rating last in both directions", () => {
    expect(order("imdb_desc")).toEqual(["movie:2", "tv:6", "movie:1", "movie:3", "movie:4", "movie:5"]);
    expect(order("imdb_asc")).toEqual(["movie:1", "movie:3", "movie:2", "tv:6", "movie:4", "movie:5"]);
  });

  test("release year: newest first, no year last in both directions", () => {
    expect(order("year_desc")).toEqual(["movie:1", "movie:3", "movie:2", "tv:6", "movie:4", "movie:5"]);
    expect(order("year_asc")).toEqual(["movie:2", "tv:6", "movie:1", "movie:3", "movie:4", "movie:5"]);
  });

  test("title: A to Z ignoring case and accents, unknown title last in both directions", () => {
    expect(order("title_asc")).toEqual(["movie:2", "tv:6", "movie:1", "movie:3", "movie:4", "movie:5"]);
    expect(order("title_desc")).toEqual(["movie:4", "movie:3", "movie:1", "movie:2", "tv:6", "movie:5"]);
    expect(titleSortText("  Élan ")).toBe("elan");
    expect(titleSortText("ÅNGEL")).toBe("angel");
    expect(titleSortText("   ")).toBeNull();
    expect(titleSortText(null)).toBeNull();
  });

  test("a sort never drops a row, even with no details at all", () => {
    for (const sort of detailSorts) {
      expect(pageRows(rows, sort, null, 50, null).rows).toHaveLength(rows.length);
      expect(pageRows(rows, sort, null, 50, details).rows).toHaveLength(rows.length);
    }
  });

  test("ties don't depend on the time: the same order whatever the rows' times", () => {
    const retimed = rows.map((r, i) => ({ ...r, updatedAt: new Date(Date.UTC(2027, 0, 1, 0, 0, 60 - i)) }));
    for (const sort of detailSorts) {
      expect(ids(pageRows(retimed, sort, null, 50, details).rows)).toEqual(order(sort));
    }
  });

  test("Show more across every boundary (tied values, a value to none) neither repeats nor loses a row", () => {
    for (const sort of LIST_SORTS) {
      const all = ids(pageRows(rows, sort, null, 50, details).rows);
      for (const limit of [1, 2, 3, 4]) {
        const got: string[] = [];
        let cursor = null;
        for (let i = 0; i < 20; i++) {
          const page = pageRows(rows, sort, cursor, limit, details);
          got.push(...ids(page.rows));
          if (!page.nextCursor) break;
          cursor = decodeCursor(page.nextCursor);
          expect(cursor?.sort).toBe(sort);
        }
        expect(got).toEqual(all);
      }
    }
  });

  test("a row whose lookup failed on one page read and not the next is missed, and `through` counts it (issue 205)", () => {
    const missing = new Map(details);
    missing.delete("movie:1");
    for (const sort of detailSorts) {
      const at = order(sort).indexOf("movie:1");
      // movie:1 belongs on page 1, but sorts last on that read.
      const limit = at + 1;
      const first = pageRows(rows, sort, null, limit, missing);
      expect(ids(first.rows)).not.toContain("movie:1");
      expect(first.through).toBe(limit);
      const rest = pageRows(rows, sort, decodeCursor(first.nextCursor), 50, details);
      expect(ids(rest.rows)).not.toContain("movie:1");
      expect(first.rows.length + rest.rows.length).toBeLessThan(rest.through);
      // Read alike both times, even with the title unknown (TMDB has no such title), nothing is missed.
      for (const same of [details, missing]) {
        const one = pageRows(rows, sort, null, limit, same);
        const two = pageRows(rows, sort, decodeCursor(one.nextCursor), 50, same);
        expect(one.rows.length + two.rows.length).toBe(two.through);
      }
    }
  });

  test("every cursor these sorts hand out reads back, with a value or without", () => {
    for (const sort of detailSorts) {
      for (const row of rows) {
        const key = { sort, values: sortKey(row, sort, details.get(`${row.mediaType}:${row.tmdbId}`)) };
        expect(decodeCursor(encodeCursor(key))).toEqual(key);
      }
    }
  });

  test("a cursor for one sort is refused under another, and these sorts work on every list", () => {
    const cursor = encodeCursor({ sort: "imdb_desc", values: [0, 7.9, "movie", 1] });
    expect(parseListQuery("watchlist", { sort: "imdb_desc", cursor }).ok).toBe(true);
    expect(parseListQuery("watchlist", { sort: "imdb_asc", cursor })).toMatchObject({
      ok: false,
      error: { code: "invalid_list_query", message: "cursor belongs to a different sort" },
    });
    expect(parseListQuery("passed", { sort: "year_desc", cursor }).ok).toBe(false);
    for (const status of ["watchlist", "seen", "passed"]) {
      for (const sort of detailSorts) expect(parseListQuery(status, { sort }).ok).toBe(true);
    }
  });

  test("a malformed cursor for these sorts is a typed refusal, never a throw", () => {
    const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const bad = [
      ["imdb_desc", 2, 7.9, "movie", 1], // the flag is 0 or 1
      ["imdb_desc", 0, "7.9", "movie", 1], // the rating is a number
      ["imdb_desc", 7.9, "movie", 1], // the flag is missing
      ["year_asc", 0, null, "movie", 1],
      ["title_asc", 0, 5, "movie", 1], // the title is text
      ["title_asc", "0", "alien", "movie", 1],
      ["title_desc", 0, "alien", "person", 1],
      ["title_desc", 0, "alien", -1, 1, "movie", 1],
      ["imdb_desc", 1, 7.9, "movie", 1], // "no value", yet a value
      ["year_asc", 1, 1999, "movie", 1],
      ["title_asc", 1, "alien", "movie", 1],
    ];
    for (const values of bad) {
      expect(decodeCursor(enc(values))).toBeNull();
      expect(parseListQuery("watchlist", { sort: values[0] as Sort, cursor: enc(values) })).toMatchObject({
        ok: false,
        error: { code: "invalid_list_query", message: "cursor is malformed" },
      });
    }
    expect(decodeCursor(enc(["title_asc", 1, "", "tv", 6]))).toEqual({ sort: "title_asc", values: [1, "", "tv", 6] });
  });

  test("keyFromFields has no key when a field the sort reads was not given", () => {
    const f = { mediaType: "movie" as const, tmdbId: 1, updatedAt: new Date(0), rating: null, title: "A", year: 2000 };
    expect(keyFromFields(f, "imdb_desc")).toBeNull(); // IMDb ratings were not read
    expect(keyFromFields({ ...f, imdbRating: null }, "imdb_desc")).toEqual([1, 0, "movie", 1]);
    expect(keyFromFields({ ...f, imdbRating: 6.1 }, "imdb_asc")).toEqual([0, 6.1, "movie", 1]);
    expect(keyFromFields(f, "created_desc")).toBeNull();
    expect(keyFromFields(f, "updated_desc")).toEqual([0, "movie", 1]);
    expect(keyFromFields({ ...f, year: null, title: null }, "year_desc")).toEqual([1, 0, "movie", 1]);
  });
});
