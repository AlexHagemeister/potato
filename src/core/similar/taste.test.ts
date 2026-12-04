// The For You taste profile on the "You might also like" row (for-you-v2, issue 284).

import { describe, expect, test } from "bun:test";
import { queryKey, type DiscoverQuery } from "../for-you";
import { detailsFor, NOW, summary } from "../deck-service/test-fakes";
import { MemoryRatingsStore } from "../imdb/ratings";
import type { TasteRow } from "../library/queries";
import { ok } from "../result";
import type { StoredFacts } from "../tmdb/facts";
import type { DetailsCore } from "../tmdb/normalize";
import type { ResultPage, TitleSummary } from "../tmdb/types";
import { formatTitleKey } from "../title-id";
import type { TitleId } from "../types";
import { createSimilarService } from "./service";

const USER = "user-1";
const VIEWED: TitleId = { mediaType: "movie", tmdbId: 1 };

const facts = (o: Partial<StoredFacts> = {}): StoredFacts => ({
  mediaType: "movie",
  genres: [18],
  directors: [],
  cast: [],
  writers: [],
  keywords: [],
  language: "en",
  countries: [],
  networks: [],
  companies: [],
  collection: null,
  imdbId: null,
  ...o,
});

const row = (tmdbId: number, rating: number): TasteRow => ({
  mediaType: "movie",
  tmdbId,
  status: "seen",
  rating,
  skipUntil: null,
  updatedAt: NOW,
});

interface TasteWorld {
  on: boolean;
  /** TMDB's recommendations for the viewed title, closest first. */
  recs: TitleSummary[];
  facts: Record<string, StoredFacts>;
  rows: TasteRow[];
  discover?: Record<string, TitleSummary[]>;
  rowsThrow?: boolean;
}

function service(w: TasteWorld) {
  const calls = { facts: 0, discover: [] as string[] };
  const all = [...w.recs, ...Object.values(w.discover ?? {}).flat()];
  const ratings = new Map(all.map((t) => [detailsFor(t).imdbId!, { rating: 7.5, votes: 20_000 }]));
  const svc = createSimilarService({
    now: () => NOW,
    ratings: new MemoryRatingsStore(ratings),
    tmdb: {
      async recommendations(seed, _f, page = 1): Promise<ResultPage<TitleSummary>> {
        const results = formatTitleKey(seed) === "movie:1" && page === 1 ? w.recs : [];
        return { results, page, totalPages: 1 };
      },
      async lookupTitles(ids) {
        const out = new Map<string, DetailsCore>();
        for (const id of ids) {
          const t = all.find((x) => formatTitleKey(x) === formatTitleKey(id)) ?? summary(id.mediaType, id.tmdbId);
          out.set(formatTitleKey(id), detailsFor(t));
        }
        return out;
      },
    },
    library: {
      getUserTitleStates: async () => ok(w.rows),
      getTopRatedSeen: async () => ok([]),
    },
    taste: {
      isOn: async () => w.on,
      getUserTasteRows: async () => {
        if (w.rowsThrow) throw new Error("db down");
        return ok(w.rows);
      },
      tmdb: {
        titleFacts: async (ids) => {
          calls.facts++;
          const found = new Map<string, StoredFacts>();
          for (const id of ids) if (w.facts[formatTitleKey(id)]) found.set(formatTitleKey(id), w.facts[formatTitleKey(id)]);
          return { found, fetched: 0 };
        },
        discoverLists: async (queries: readonly DiscoverQuery[]) => {
          calls.discover.push(...queries.map(queryKey));
          return { found: new Map(queries.map((q) => [queryKey(q), w.discover?.[queryKey(q)] ?? []])), fetched: 0 };
        },
      },
    },
  });
  return { svc, calls };
}

async function row_(w: TasteWorld): Promise<string[]> {
  const r = await service(w).svc.similarTitles(USER, VIEWED);
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.value.map(formatTitleKey);
}

/** Loves director 500 (titles 2 to 6), dislikes director 600 (7 to 9). TMDB lists the 600 title first. */
function base(on: boolean): TasteWorld {
  const f: Record<string, StoredFacts> = { "movie:1": facts({ directors: [500, 600], keywords: [900] }) };
  for (const id of [2, 3, 4, 5, 6]) f[`movie:${id}`] = facts({ directors: [500], keywords: [900] });
  for (const id of [7, 8, 9]) f[`movie:${id}`] = facts({ directors: [600] });
  f["movie:20"] = facts({ directors: [600] });
  f["movie:21"] = facts({ directors: [500], keywords: [900] });
  return {
    on,
    recs: [summary("movie", 20, { tmdbVoteCount: 500 }), summary("movie", 21, { tmdbVoteCount: 500 })],
    facts: f,
    rows: [...[2, 3, 4, 5, 6].map((id) => row(id, 9)), ...[7, 8, 9].map((id) => row(id, 2))],
  };
}

describe("similarTitles with the taste profile", () => {
  test("flag on: a title by a loved director outranks a closer one by a disliked director", async () => {
    expect(await row_(base(true))).toEqual(["movie:21", "movie:20"]);
  });

  test("flag off: the row is as before, and no taste lookup is made", async () => {
    const w = base(false);
    const { svc, calls } = service(w);
    const r = await svc.similarTitles(USER, VIEWED);
    expect(r.ok && r.value.map(formatTitleKey)).toEqual(["movie:20", "movie:21"]);
    expect(calls.facts).toBe(0);
    expect(calls.discover).toEqual([]);
  });

  test("widened by the viewed title's director the user loves most and a keyword they like", async () => {
    const w = base(true);
    w.discover = { "movie:crew:500": [summary("movie", 30, { tmdbVoteCount: 500 })], "movie:keyword:900": [] };
    const { svc, calls } = service(w);
    const r = await svc.similarTitles(USER, VIEWED);
    expect(calls.discover).toEqual(["movie:crew:500", "movie:keyword:900"]);
    expect(r.ok && r.value.map(formatTitleKey)).toContain("movie:30");
  });

  test("a failing taste read leaves the row as it is without it", async () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      expect(await row_({ ...base(true), rowsThrow: true })).toEqual(["movie:20", "movie:21"]);
    } finally {
      console.warn = warn;
    }
  });
});
