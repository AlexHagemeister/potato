// The For You deck dealt by the ranker (issue 284), through
// the deck service with fakes.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { TasteRow } from "../library/queries";
import type { StoredFacts } from "../tmdb/facts";
import type { TitleSummary } from "../tmdb/types";
import { formatTitleKey } from "../title-id";
import type { DeckFilters, DiscoveryMode } from "../types";
import { FOR_YOU_V2 } from "./constants";
import { decodeCursor } from "./cursor";
import { NOW, detailsFor, fakeService, range, summary, world, type FakeWorld, type RankedWorld } from "./test-fakes";
import type { DeckPage, DeckPageCard } from "./types";

const USER = "user-1";

function muteWarnings() {
  const warn = console.warn;
  beforeAll(() => {
    console.warn = () => {};
  });
  afterAll(() => {
    console.warn = warn;
  });
}

const cardsOf = (page: DeckPage): DeckPageCard[] => {
  if (page.kind !== "cards") throw new Error(`expected cards, got ${page.kind}`);
  return page.cards;
};
const keysOf = (cards: readonly { mediaType: string; tmdbId: number }[]) => cards.map((c) => `${c.mediaType}:${c.tmdbId}`);

function facts(mediaType: "movie" | "tv", o: Partial<StoredFacts> = {}): StoredFacts {
  return {
    mediaType,
    genres: [18],
    directors: [],
    cast: [],
    writers: [],
    keywords: [],
    language: "en",
    countries: ["US"],
    networks: [],
    companies: [],
    collection: null,
    imdbId: null,
    ...o,
  };
}

const row = (tmdbId: number, status: TasteRow["status"], rating: number | null = null, o: Partial<TasteRow> = {}): TasteRow => ({
  mediaType: "movie",
  tmdbId,
  status,
  rating,
  skipUntil: null,
  updatedAt: new Date(NOW.getTime() - tmdbId * 1000),
  ...o,
});

/**
 * Twelve Seen movies: 1 to 6 loved (director 500), 7 and 8 disliked (director 600), 9 to 12 middling. The loved
 * ones recommend 101 to 140 (director 500 too); the disliked ones recommend 201 to 240 (director 600).
 */
function rankedWorld(o: Partial<RankedWorld> = {}): RankedWorld {
  const rows = [
    ...[1, 2, 3, 4, 5, 6].map((id) => row(id, "seen", 9)),
    row(7, "seen", 2),
    row(8, "seen", 2),
    ...[9, 10, 11, 12].map((id) => row(id, "seen", 6)),
  ];
  const f: Record<string, StoredFacts> = {};
  for (const id of [1, 2, 3, 4, 5, 6]) f[`movie:${id}`] = facts("movie", { directors: [500], keywords: [900] });
  for (const id of [7, 8]) f[`movie:${id}`] = facts("movie", { directors: [600], keywords: [901] });
  for (const id of [9, 10, 11, 12]) f[`movie:${id}`] = facts("movie", { genres: [35] });
  const loved = range("movie", 101, 40);
  const hated = range("movie", 201, 40);
  for (const s of loved) f[formatTitleKey(s)] = facts("movie", { directors: [500], keywords: [900], imdbId: `tt${s.tmdbId}` });
  for (const s of hated) f[formatTitleKey(s)] = facts("movie", { directors: [600], keywords: [901], imdbId: `tt${s.tmdbId}` });
  const recs: Record<string, TitleSummary[]> = {};
  for (const id of [1, 2, 3, 4, 5, 6]) recs[`movie:${id}`] = loved;
  for (const id of [7, 8]) recs[`movie:${id}`] = hated;
  return { rows, facts: f, recs, ...o };
}

async function rankedDeck(w: FakeWorld, request: { mode?: DiscoveryMode; filters?: DeckFilters; cursor?: string | null; shuffleSeed?: string } = {}) {
  const { service, calls } = fakeService(w);
  const result = await service.getDeck(USER, { mode: "for_you", ...request });
  return { result, calls, service };
}

async function page(w: FakeWorld, request: Parameters<typeof rankedDeck>[1] = {}) {
  const { result, calls } = await rankedDeck(w, request);
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
  return { page: result.value, calls };
}

/** Every page of a deck until it ends (or `limit` pages), with how many pages in a row came back empty at most. */
async function drain(make: () => FakeWorld, request: Parameters<typeof rankedDeck>[1] = {}, limit = 40) {
  const keys: string[] = [];
  let cursor: string | null | undefined = undefined;
  let emptyRun = 0;
  let longestEmptyRun = 0;
  let pages = 0;
  do {
    const next = await page(make(), { ...request, ...(cursor ? { cursor } : {}) });
    const p = next.page as Extract<DeckPage, { kind: "cards" }>;
    const cards = cardsOf(p);
    keys.push(...keysOf(cards));
    emptyRun = cards.length === 0 ? emptyRun + 1 : 0;
    longestEmptyRun = Math.max(longestEmptyRun, emptyRun);
    cursor = p.nextCursor;
  } while (cursor && ++pages < limit);
  return { keys, longestEmptyRun, ended: !cursor };
}

describe("getDeck, For You by the new ranker", () => {
  test("deals a small batch of For You cards, led by titles like the ones the user loved", async () => {
    const { page: p, calls } = await page(world({ ranked: rankedWorld() }));
    const cards = cardsOf(p);
    expect(cards).toHaveLength(FOR_YOU_V2.batch);
    expect(cards.every((c) => c.source === "for_you")).toBe(true);
    expect(cards.every((c) => c.tmdbId >= 101 && c.tmdbId <= 140)).toBe(true);
    // The stream path's recommendation lookups are never made.
    expect(calls.lists).toHaveLength(0);
    expect(calls.stats).toHaveLength(1);
    expect(calls.stats[0].pools.for_you?.dealt).toBe(FOR_YOU_V2.batch);
  });

  test("the voters include the disliked titles, so their lists count against", async () => {
    const { calls } = await page(world({ ranked: rankedWorld() }));
    expect(calls.ranked.recs[0]).toContain("movie:7");
  });

  test("other modes never take the ranked path", async () => {
    const w = world({ ranked: rankedWorld(), lists: { "popular:movie": [range("movie", 301, 3)], "popular:tv": [[]] } });
    const { page: p, calls } = await page(w, { mode: "popular" });
    expect(calls.ranked.recs).toHaveLength(0);
    expect(cardsOf(p).map((c) => c.source)).toEqual(["popular", "popular", "popular"]);
  });

  test("locked under the unlock count, and no_seeds when no row of the filtered media types says anything", async () => {
    const few = rankedWorld();
    few.rows = few.rows.slice(0, 9);
    const locked = await page(world({ ranked: few }));
    expect(locked.page.kind).toBe("locked");
    const tvOnly = await page(world({ ranked: rankedWorld() }), { filters: { mediaTypes: ["tv"] } });
    expect(tvOnly.page).toEqual({ kind: "no_seeds", mode: "for_you", mediaTypes: ["tv"] });
  });

  test("the same seed deals the same cards; another seed deals others", async () => {
    const w = () => world({ ranked: rankedWorld() });
    const a = await page(w(), { shuffleSeed: "seedA" });
    const b = await page(w(), { shuffleSeed: "seedA" });
    expect(keysOf(cardsOf(a.page))).toEqual(keysOf(cardsOf(b.page)));
    const others = await Promise.all(["s1", "s2", "s3", "s4"].map((seed) => page(w(), { shuffleSeed: seed })));
    expect(others.some((o) => keysOf(cardsOf(o.page)).join() !== keysOf(cardsOf(a.page)).join())).toBe(true);
  });

  test("the next page never repeats a card, and its cursor names no title", async () => {
    const w = world({ ranked: rankedWorld(), shuffleSeed: "seedA" });
    const first = await page(w);
    const p1 = first.page as Extract<DeckPage, { kind: "cards" }>;
    expect(p1.nextCursor).not.toBeNull();
    const decoded = decodeCursor(p1.nextCursor);
    if (typeof decoded === "string") throw new Error(decoded);
    expect(decoded.ranked?.dealt).toHaveLength(FOR_YOU_V2.batch);
    expect(Buffer.from(p1.nextCursor!, "base64url").toString()).not.toContain("101");
    const seen = new Set(keysOf(p1.cards));
    let cursor = p1.nextCursor;
    for (let i = 0; i < 4; i++) {
      const next = await page(w, { cursor });
      const cards = cardsOf(next.page);
      for (const k of keysOf(cards)) {
        expect(seen.has(k)).toBe(false);
        seen.add(k);
      }
      cursor = (next.page as Extract<DeckPage, { kind: "cards" }>).nextCursor;
    }
    expect(seen.size).toBe(5 * FOR_YOU_V2.batch);
  });

  test("a sort shapes the next page: a title sorted since leaves the deal", async () => {
    const rw = rankedWorld();
    const w = world({ ranked: rw, shuffleSeed: "seedA" });
    const first = cardsOf((await page(w)).page);
    // The user passes on every card of the first page.
    for (const c of first) rw.rows.push(row(c.tmdbId, "passed", null, { updatedAt: NOW }));
    const again = cardsOf((await page(world({ ranked: rw, shuffleSeed: "seedA" }))).page);
    for (const k of keysOf(first)) expect(keysOf(again)).not.toContain(k);
  });

  test("filters: the genre filter applies to the deal, and a hidden title is never dealt", async () => {
    const rw = rankedWorld();
    rw.recs["movie:1"] = [...range("movie", 101, 40), summary("movie", 150, { genreIds: [27] })];
    rw.facts["movie:150"] = facts("movie", { directors: [500], keywords: [900], genres: [27] });
    const { page: p } = await page(world({ ranked: rw }), { filters: { genreIds: [27] } });
    expect(keysOf(cardsOf(p))).toEqual(["movie:150"]);
  });

  test("a minimum IMDb rating looks further down the deal for cards that pass", async () => {
    const rw = rankedWorld();
    const ratings = new Map([["tt9999999", { rating: 5, votes: 10 }]]);
    const w = world({ ranked: rw });
    // Only the titles from 130 up have an IMDb rating of 8.
    for (const s of range("movie", 101, 40)) {
      w.details[formatTitleKey(s)] = detailsFor(s, { imdbId: `tt${s.tmdbId}` });
      if (s.tmdbId >= 130) ratings.set(`tt${s.tmdbId}`, { rating: 8, votes: 5000 });
    }
    w.ratings = ratings;
    const { page: p, calls } = await page(w, { filters: { minImdbRating: 7.5 } });
    expect(cardsOf(p).length).toBeGreaterThan(0);
    for (const c of cardsOf(p)) expect(c.tmdbId).toBeGreaterThanOrEqual(130);
    expect(calls.stats[0].detailLookups).toBeLessThanOrEqual(FOR_YOU_V2.cardLookups);
  });

  test("an empty page says whether the minimum IMDb rating emptied it (issue 70)", async () => {
    const make = () => {
      const w = world({ ranked: rankedWorld() });
      for (const s of [...range("movie", 101, 40), ...range("movie", 201, 40)]) {
        w.details[formatTitleKey(s)] = detailsFor(s, { imdbId: `tt${s.tmdbId}` });
        w.ratings.set(`tt${s.tmdbId}`, { rating: 6, votes: 5000 });
      }
      return w;
    };
    const filters = { minImdbRating: 7.5 };
    expect((await page(make(), { filters })).page).toMatchObject({ cards: [], emptiedByMinimum: true });
    expect((await page(make())).page).toMatchObject({ emptiedByMinimum: false });
    // None streams on the user's service, so a lower minimum would deal nothing either.
    const w = make();
    w.settings = { country: "US", providerIds: [8] };
    expect((await page(w, { filters: { ...filters, onMyServices: true } })).page).toMatchObject({ cards: [], emptiedByMinimum: false });
  });

  test("an expired Skip comes back into the deal; one not yet expired stays hidden", async () => {
    const make = (skipUntil: Date) => () => {
      const rw = rankedWorld();
      rw.rows.push(row(101, "skipped", null, { skipUntil, updatedAt: NOW }));
      return world({ ranked: rw, shuffleSeed: "seedA" });
    };
    const expired = await drain(make(new Date(NOW.getTime() - 24 * 60 * 60 * 1000)));
    expect(expired.ended).toBe(true);
    expect(expired.keys).toContain("movie:101");
    const active = await drain(make(new Date(NOW.getTime() + 24 * 60 * 60 * 1000)));
    expect(active.ended).toBe(true);
    expect(active.keys.length).toBeGreaterThan(0);
    expect(active.keys).not.toContain("movie:101");
  });

  test("a sparse filter only details can check reaches every match across many pages, never stalling or repeating", async () => {
    // 200 titles the user would like; only every twelfth has an IMDb rating over the minimum.
    const titles = range("movie", 1001, 200);
    const make = () => {
      const rw = rankedWorld();
      for (const id of [1, 2, 3, 4, 5, 6]) rw.recs[`movie:${id}`] = titles;
      for (const t of titles) rw.facts[formatTitleKey(t)] = facts("movie", { directors: [500], keywords: [900], imdbId: `tt${t.tmdbId}` });
      const w = world({ ranked: rw, shuffleSeed: "seedA" });
      const ratings = new Map([["tt9999999", { rating: 5, votes: 10 }]]);
      for (const t of titles) {
        w.details[formatTitleKey(t)] = detailsFor(t, { imdbId: `tt${t.tmdbId}` });
        ratings.set(`tt${t.tmdbId}`, { rating: t.tmdbId % 12 === 0 ? 8 : 6, votes: 5000 });
      }
      w.ratings = ratings;
      return w;
    };
    const matches = titles.filter((t) => t.tmdbId % 12 === 0).map(formatTitleKey);
    const { keys, longestEmptyRun } = await drain(make, { filters: { minImdbRating: 7.5 } });
    expect(new Set(keys).size).toBe(keys.length);
    for (const k of keys) expect(matches).toContain(k);
    expect([...keys].sort()).toEqual([...matches].sort());
    // The Discover screen gives up after six empty pages in a row (MAX_EMPTY_PAGES).
    expect(longestEmptyRun).toBeLessThan(6);
  });

  describe("failures", () => {
    muteWarnings();

    test("every list lookup failing throws, so the client retries instead of reading an empty deck", async () => {
      const { service } = fakeService(world({ ranked: rankedWorld({ listsDown: true }) }));
      await expect(service.getDeck(USER, { mode: "for_you" })).rejects.toThrow("every For You list lookup failed");
    });

    test("on my services, availability unknown for most of a page throws, so the client retries", async () => {
      const w = world({ ranked: rankedWorld(), settings: { country: "US", providerIds: [8] } });
      for (const t of range("movie", 101, 40)) w.details[formatTitleKey(t)] = detailsFor(t, { providersByCountry: null });
      const { service } = fakeService(w);
      await expect(service.getDeck(USER, { mode: "for_you", filters: { onMyServices: true } })).rejects.toThrow("streaming availability is unknown");
    });

    test("a pool of two whose details fail: an outage throws, and titles that always fail are passed over (issue 36)", async () => {
      const two = () => {
        const r = rankedWorld();
        for (const key of Object.keys(r.recs)) r.recs[key] = key === "movie:1" ? range("movie", 101, 2) : [];
        return world({ ranked: r });
      };
      await expect(rankedDeck({ ...two(), tmdbDown: true })).rejects.toThrow(/2 of 2 TMDB details lookups failed/);
      const { result, calls } = await rankedDeck({ ...two(), failingDetails: new Set(["movie:101", "movie:102"]) });
      expect(result.ok && result.value).toMatchObject({ kind: "cards", cards: [], nextCursor: null });
      expect(calls.answering).toBe(1);
    });

    test("a cursor from the other path is refused", async () => {
      const on = await page(world({ ranked: rankedWorld(), shuffleSeed: "seedA" }));
      const rankedCursor = (on.page as Extract<DeckPage, { kind: "cards" }>).nextCursor;
      const off = await rankedDeck(world({ ratedCount: 12, seeds: [{ mediaType: "movie", tmdbId: 1 }] }), { cursor: rankedCursor });
      expect(off.result.ok).toBe(false);

      const streamWorld = world({ ratedCount: 12, seeds: [{ mediaType: "movie", tmdbId: 1 }], lists: { "for_you:movie:1": [range("movie", 101, 30), range("movie", 131, 30)] } });
      const streamPage = await page(streamWorld);
      const streamCursor = (streamPage.page as Extract<DeckPage, { kind: "cards" }>).nextCursor;
      expect(streamCursor).not.toBeNull();
      const flipped = await rankedDeck(world({ ranked: rankedWorld() }), { cursor: streamCursor });
      expect(flipped.result.ok).toBe(false);
      if (!flipped.result.ok) expect(flipped.result.error.code).toBe("invalid_deck_query");
    });

    test("a tampered dealt or passed-over list is refused", async () => {
      const cursor = (o: object) => Buffer.from(JSON.stringify({ v: 3, m: "for_you", f: "{}", c: "abc", s: [], d: [], p: "", ...o })).toString("base64url");
      expect(typeof decodeCursor(cursor({}))).toBe("object");
      const bad = cursor({ d: ["not a hash!"] });
      expect(typeof decodeCursor(bad)).toBe("string");
      const tooMany = cursor({ d: Array.from({ length: FOR_YOU_V2.dealtMemory + 1 }, () => "abcdefghij") });
      expect(typeof decodeCursor(tooMany)).toBe("string");
      expect(typeof decodeCursor(cursor({ p: "abcde" }))).toBe("string");
      expect(typeof decodeCursor(cursor({ p: "abc!ef" }))).toBe("string");
      expect(typeof decodeCursor(cursor({ p: "abcdef".repeat(FOR_YOU_V2.passedMemory + 1) }))).toBe("string");
      expect(typeof decodeCursor(cursor({ p: undefined }))).toBe("string");
    });
  });
});
