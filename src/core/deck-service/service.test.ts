import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { FOR_YOU_MIN_RATINGS } from "../deck/constants";
import { isShuffleSeed, seededFrontWeightedOrder } from "../deck/shuffle";
import { JUSTWATCH_ATTRIBUTION } from "../attribution";
import { formatTitleKey } from "../title-id";
import type { DeckFilters, UserTitleState } from "../types";
import type { CardStreaming, DeckPage, DeckPageCard, DeckRequest, KnownStreaming } from "./types";
import {
  FOR_YOU_SEED_COUNT,
  MAX_HIDDEN_CHECK,
  MAX_PAGES_PER_STREAM,
  MIN_RATING_PAGE_TARGET,
  MIN_RATING_TAKE_ROUNDS,
  POOL_QUOTA,
  SHUFFLE_FRONT_BIAS,
  FOR_YOU_SHUFFLE_WINDOW_PAGES,
  SHUFFLE_WINDOW_PAGES,
} from "./constants";
import { canonicalFilters, decodeCursor, encodeCursor } from "./cursor";
import { NOW, detailsFor, emptyCountry, fakeService, provider, range, summary, world, type FakeWorld } from "./test-fakes";

const USER = "user-1";
const TOP = { tmdbVoteCount: 5000 }; // passes the engine's TMDB top-rated gate

function cardsOf(page: DeckPage): DeckPageCard[] {
  if (page.kind !== "cards") throw new Error(`expected cards, got ${page.kind}`);
  return page.cards;
}

function known(s: CardStreaming): KnownStreaming {
  if (s.kind !== "known") throw new Error("expected known streaming");
  return s;
}

async function deck(w: FakeWorld, request: Parameters<ReturnType<typeof fakeService>["service"]["getDeck"]>[1] = {}) {
  const { service, calls } = fakeService(w);
  const result = await service.getDeck(USER, request);
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
  return { page: result.value, calls, service };
}

/** Mutes console.warn for a describe block: its failure paths log on purpose. */
function muteWarnings() {
  const warn = console.warn;
  beforeAll(() => {
    console.warn = () => {};
  });
  afterAll(() => {
    console.warn = warn;
  });
}

const keysOf = (cards: readonly { mediaType: string; tmdbId: number }[]) => cards.map((c) => `${c.mediaType}:${c.tmdbId}`);

describe("getDeck: a first page", () => {
  test("deals full cards from every pool, tagged with their source", async () => {
    const w = world({
      lists: {
        "popular:movie": [range("movie", 1, 3)],
        "popular:tv": [range("tv", 11, 3)],
        "deep_cuts:movie": [range("movie", 21, 2)],
        "top_rated:movie": [range("movie", 31, 2, TOP)],
      },
      ratings: new Map([["tt0000001", { rating: 8.1, votes: 50_000 }]]),
    });
    const { page } = await deck(w);
    const cards = cardsOf(page);
    expect(new Set(cards.map((c) => c.source))).toEqual(new Set(["popular", "deep_cuts", "top_rated"]));
    expect(cards[0]).toMatchObject({ source: "popular", mediaType: "movie", tmdbId: 1 });

    const first = cards.find((c) => c.tmdbId === 1)!;
    expect(first.imdb).toEqual({ kind: "rated", imdbId: "tt0000001", rating: 8.1, votes: 50_000 });
    expect(first.posterUrl).toBe("https://image.tmdb.org/t/p/w500/p1.jpg");
    expect(first.trailerYouTubeKey).toBe("yt1");
    expect(first.runtimeMinutes).toBe(120);
    expect(first.numberOfSeasons).toBeNull();
    expect(first.streaming.attribution).toEqual(JUSTWATCH_ATTRIBUTION);
    expect(first.userState).toBeNull();

    const series = cards.find((c) => c.mediaType === "tv")!;
    expect(series.runtimeMinutes).toBeNull();
    expect(series.numberOfSeasons).toBe(3);
    expect(series.imdb.kind).toBe("none");
  });

  test("defaults to the blend and reads each pool once per media type", async () => {
    const { calls } = await deck(world());
    expect(calls.lists.map((c) => c.stream).sort()).toEqual(
      ["deep_cuts:movie", "deep_cuts:tv", "popular:movie", "popular:tv", "top_rated:movie", "top_rated:tv"].sort(),
    );
  });

  test("a single mode reads only its own pool, for the chosen media type", async () => {
    const { calls } = await deck(world(), { mode: "top_rated", filters: { mediaTypes: ["tv"] } });
    expect(calls.lists.map((c) => c.stream)).toEqual(["top_rated:tv"]);
  });

  test("a movie and a series with the same TMDB ID stay two titles", async () => {
    const w = world({ lists: { "popular:movie": [[summary("movie", 603)]], "popular:tv": [[summary("tv", 603)]] } });
    const { page, calls } = await deck(w, { mode: "popular" });
    expect(keysOf(cardsOf(page)).sort()).toEqual(["movie:603", "tv:603"]);
    expect(calls.details.sort()).toEqual(["movie:603", "tv:603"]);
  });

  test("passes genre and era to TMDB discover", async () => {
    const { calls } = await deck(world(), { mode: "popular", filters: { genreIds: [878, 10765], era: { fromYear: 2015, toYear: null } } });
    expect(calls.lists[0].filters).toEqual({ mediaType: "movie", genreIds: [878, 10765], era: { fromYear: 2015, toYear: undefined } });
  });
});

describe("getDeck: hidden titles cost nothing", () => {
  test("listed titles and skips not yet due are dropped before any details lookup, and the pool refills from later titles", async () => {
    const w = world({
      lists: { "popular:movie": [range("movie", 1, 5)] },
      states: [
        { mediaType: "movie", tmdbId: 1, status: "seen" },
        { mediaType: "movie", tmdbId: 2, status: "passed" },
        { mediaType: "movie", tmdbId: 3, status: "skipped", skipUntil: new Date("2026-11-08T12:00:00Z") },
        { mediaType: "movie", tmdbId: 4, status: "skipped", skipUntil: new Date("2026-11-01T00:00:00Z") },
      ],
    });
    const { page, calls } = await deck(w, { mode: "popular", filters: { mediaTypes: ["movie"] } });
    expect(calls.details.sort()).toEqual(["movie:4", "movie:5"]);
    const cards = cardsOf(page);
    expect(keysOf(cards)).toEqual(["movie:4", "movie:5"]);
    expect(cards[0].userState).toBeNull(); // A Skip that has run out shows as untouched, as everywhere else.
  });

  test("a user who has sorted the first pages skips past them, up to the page budget", async () => {
    const pages = Array.from({ length: 6 }, (_, p) => range("movie", p * 20 + 1, 20));
    const states = pages.slice(0, 4).flat().map((s) => ({ mediaType: s.mediaType, tmdbId: s.tmdbId, status: "passed" as const }));
    const w = world({ lists: { "popular:movie": pages }, states });
    const { page, calls } = await deck(w, { mode: "popular", filters: { mediaTypes: ["movie"] } });
    // Pages 1 to 3 are all sorted. The budget stops the stream there, with nothing looked up.
    expect(calls.lists.map((c) => c.page)).toEqual([1, 2, 3].slice(0, MAX_PAGES_PER_STREAM));
    expect(calls.details).toEqual([]);
    expect(cardsOf(page)).toEqual([]);
    expect(page.kind === "cards" && page.nextCursor).not.toBeNull();

    // The next call moves on from page 4, and reaches page 5's titles.
    const { service, calls: calls2 } = fakeService(w);
    const next = await service.getDeck(USER, { mode: "popular", filters: { mediaTypes: ["movie"] }, cursor: (page as { nextCursor: string }).nextCursor });
    if (!next.ok) throw new Error("expected ok");
    expect(calls2.lists.map((c) => c.page)).toEqual([4, 5]);
    expect(cardsOf(next.value)[0].tmdbId).toBe(81);
  });
});

describe("getDeck: paging", () => {
  test("the cursor continues each stream where it stopped, never repeating a title, and ends null", async () => {
    const w = world({ lists: { "popular:movie": [range("movie", 1, 20), range("movie", 21, 15)] } });
    const request = { mode: "popular" as const, filters: { mediaTypes: ["movie" as const] } };
    const { service } = fakeService(w);
    const dealt: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const result = await service.getDeck(USER, { ...request, cursor });
      if (!result.ok) throw new Error("expected ok");
      const page = result.value;
      if (page.kind !== "cards") throw new Error("expected cards");
      dealt.push(...keysOf(page.cards));
      cursor = page.nextCursor;
      pages++;
    } while (cursor !== null && pages < 10);
    expect(pages).toBe(2);
    expect(dealt.length).toBe(35);
    expect(new Set(dealt).size).toBe(35);
    expect(dealt.slice(0, POOL_QUOTA.single)).toEqual(range("movie", 1, 20).map(formatTitleKey));
  });

  test("every call moves the cursor forward", async () => {
    const w = world({ lists: { "popular:movie": [range("movie", 1, 20), range("movie", 21, 20)] } });
    const { page } = await deck(w, { mode: "popular", filters: { mediaTypes: ["movie"] } });
    const state = decodeCursor((page as { nextCursor: string }).nextCursor);
    if (typeof state === "string") throw new Error(state);
    expect([...state.positions]).toEqual([["popular:movie", { page: 2, offset: 0 }]]);
  });

  /** Pages a deck to its end. Returns each call's cards and the list pages each call read. */
  async function pageThrough(w: FakeWorld, request: DeckRequest) {
    const { service, calls } = fakeService(w);
    const dealt: string[][] = [];
    const reads: number[][] = [];
    let cursor: string | null = null;
    do {
      const before = calls.lists.length;
      const result = await service.getDeck(USER, { ...request, cursor });
      if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
      const page = result.value;
      if (page.kind !== "cards") throw new Error("expected cards");
      dealt.push(keysOf(page.cards));
      reads.push(calls.lists.slice(before).map((c) => c.page));
      cursor = page.nextCursor;
    } while (cursor !== null && dealt.length < 100);
    expect(cursor).toBeNull();
    return { dealt, reads };
  }

  test("a call that ends at the end of a page moves the cursor to the next page, so the next call does not read it again (issue 36)", async () => {
    const w = world({ lists: { "popular:movie": [range("movie", 1, 20), range("movie", 21, 20), range("movie", 41, 20)] } });
    const request = { mode: "popular" as const, filters: { mediaTypes: ["movie" as const] } };
    const { page, calls } = await deck(w, request);
    expect(calls.lists.map((c) => c.page)).toEqual([1]);
    const cursor = (page as { nextCursor: string }).nextCursor;
    const { service, calls: calls2 } = fakeService(w);
    const next = await service.getDeck(USER, { ...request, cursor });
    if (!next.ok) throw new Error("expected ok");
    expect(calls2.lists.map((c) => c.page)).toEqual([2]);
    expect(keysOf(cardsOf(next.value))).toEqual(range("movie", 21, 20).map(formatTitleKey));
    const state = decodeCursor(cursor);
    if (typeof state === "string") throw new Error(state);
    expect([...state.positions]).toEqual([["popular:movie", { page: 2, offset: 0 }]]);
  });

  test("two streams that each end a page every second call never read a used-up page again (issue 36)", async () => {
    const list = (mediaType: "movie" | "tv") => Array.from({ length: 3 }, (_, i) => range(mediaType, i * 100 + 1, 20));
    const w = world({ lists: { "popular:movie": list("movie"), "popular:tv": list("tv") } });
    const { dealt, reads } = await pageThrough(w, { mode: "popular" });
    // Each stream takes 10 a call, so a page lasts two calls, and each page is read only by the calls that deal from it.
    expect(reads).toEqual([[1, 1], [1, 1], [2, 2], [2, 2], [3, 3], [3, 3]]);
    expect(dealt.flat()).toHaveLength(120);
    expect(new Set(dealt.flat()).size).toBe(120);
  });

  test("a cursor saved at the end of a page before issue 36's fix still moves on to the next page", async () => {
    const w = world({ lists: { "popular:movie": [range("movie", 1, 20), range("movie", 21, 20)] } });
    const request = { mode: "popular" as const, filters: { mediaTypes: ["movie" as const] } };
    const { page } = await deck(w, request);
    const state = decodeCursor((page as { nextCursor: string }).nextCursor);
    if (typeof state === "string") throw new Error(state);
    state.positions.set("popular:movie", { page: 1, offset: 20 });
    const { service, calls } = fakeService(w);
    const next = await service.getDeck(USER, { ...request, cursor: encodeCursor(state) });
    if (!next.ok) throw new Error("expected ok");
    expect(calls.lists.map((c) => c.page)).toEqual([1, 2]);
    expect(keysOf(cardsOf(next.value))).toEqual(range("movie", 21, 20).map(formatTitleKey));
    expect(next.value.kind === "cards" && next.value.nextCursor).toBeNull();
  });

  test("a cursor saved before a list got shorter (a new floor, issue 131) ends that list and repeats nothing", async () => {
    const request = { mode: "popular" as const, filters: { mediaTypes: ["movie" as const] } };
    const { page } = await deck(world({ lists: { "popular:movie": [range("movie", 1, 20), range("movie", 21, 20)] } }), request);
    const { service, calls } = fakeService(world({ lists: { "popular:movie": [range("movie", 1, 20)] } }));
    const next = await service.getDeck(USER, { ...request, cursor: (page as { nextCursor: string }).nextCursor });
    expect(next).toMatchObject({ ok: true, value: { kind: "cards", cards: [], nextCursor: null } });
    expect(calls.lists.map((c) => c.page)).toEqual([2]);
  });

  test("a call after one that ended at a page's end does not need that page again, so its failure costs nothing (issue 36)", async () => {
    const w = world({ lists: { "popular:movie": [range("movie", 1, 20), range("movie", 21, 20), range("movie", 41, 20)] } });
    const request = { mode: "popular" as const, filters: { mediaTypes: ["movie" as const] } };
    const { page } = await deck(w, request);
    w.refusedLists = new Set(["popular:movie#1"]);
    const { service } = fakeService(w);
    const next = await service.getDeck(USER, { ...request, cursor: (page as { nextCursor: string }).nextCursor });
    if (!next.ok) throw new Error(`expected ok, got ${JSON.stringify(next.error)}`);
    expect(keysOf(cardsOf(next.value))).toEqual(range("movie", 21, 20).map(formatTitleKey));
  });

  test("a deck whose last page runs out exactly at a call's end ends in that call, with every title once and in order (issue 36)", async () => {
    const list = [range("movie", 1, 20), range("movie", 21, 20)];
    const { dealt, reads } = await pageThrough(world({ lists: { "popular:movie": list } }), { mode: "popular", filters: { mediaTypes: ["movie"] } });
    expect(dealt).toEqual(list.map((p) => p.map(formatTitleKey)));
    expect(reads).toEqual([[1], [2]]);
  });

  test("a shuffled deck whose calls end at page ends reads each page once and needs no extra call to end (issue 36)", async () => {
    const total = SHUFFLE_WINDOW_PAGES + 2;
    const list = Array.from({ length: total }, (_, i) => range("movie", i * 100 + 1, 20));
    const order = seededFrontWeightedOrder(SHUFFLE_WINDOW_PAGES, "s1", "pages|popular:movie", SHUFFLE_FRONT_BIAS);
    const { dealt, reads } = await pageThrough(world({ lists: { "popular:movie": list }, shuffleSeed: "s1" }), {
      mode: "popular",
      filters: { mediaTypes: ["movie"] },
    });
    const expectedPages = [...order, total - 1, total];
    expect(reads).toEqual(expectedPages.map((p) => [p]));
    // Each call deals one page's titles (in the seed's order within the page), none skipped and none repeated.
    expect(dealt.map((cards) => [...cards].sort())).toEqual(expectedPages.map((p) => list[p - 1].map(formatTitleKey).sort()));
  });

  test("a shuffled deck over a list shorter than its window still reads each existing page once and ends with its last title (issue 36)", async () => {
    const list = [range("movie", 1, 20), range("movie", 101, 20), range("movie", 201, 20)];
    const { dealt, reads } = await pageThrough(world({ lists: { "popular:movie": list }, shuffleSeed: "s1" }), {
      mode: "popular",
      filters: { mediaTypes: ["movie"] },
    });
    const existing = reads.flat().filter((p) => p <= list.length);
    expect([...existing].sort()).toEqual([1, 2, 3]);
    // Only the first call, before it knows where the list ends, may read a page past it.
    expect(reads.slice(1).flat().every((p) => p <= list.length)).toBe(true);
    expect(dealt.every((cards) => cards.length > 0)).toBe(true);
    expect(dealt.flat().sort()).toEqual(list.flat().map(formatTitleKey).sort());
  });

  test("garbage, a tampered page, too many streams, a repeated stream, or an old cursor is a typed error", async () => {
    const { service } = fakeService(world());
    const forge = (s: unknown[], v = 3) =>
      Buffer.from(JSON.stringify({ v, m: "blend", f: canonicalFilters({}), c: "ctx", s })).toString("base64url");
    for (const cursor of [
      "not a cursor",
      "",
      forge([["popular:movie", 501, 0]]),
      forge([["popular:movie", 1, -1]]),
      forge([["popular:person", 1, 0]]),
      forge([["for_you:5", 1, 0]]),
      forge([["for_you:movie:603", 1, 0]]),
      forge([["for_you:abcdefghijklm", 1, 0]]),
      forge([["popular:movie", 1, 0], ["popular:movie", 2, 0]]),
      forge(Array.from({ length: 3 * 2 + FOR_YOU_SEED_COUNT + 1 }, (_, i) => [`for_you:${String(i).padStart(12, "a")}`, 1, 0])),
      forge([["popular:movie", 1, 0]], 2),
    ]) {
      const result = await service.getDeck(USER, { cursor });
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_deck_query" } });
    }
  });

  test("a cursor from another mode or other filters is a typed error", async () => {
    const w = world({ lists: { "popular:movie": [range("movie", 1, 30)] } });
    const { page, service } = await deck(w, { mode: "popular" });
    const cursor = (page as { nextCursor: string }).nextCursor;
    expect(await service.getDeck(USER, { mode: "top_rated", cursor })).toMatchObject({
      ok: false,
      error: { code: "invalid_deck_query", message: "cursor belongs to a different mode or filters" },
    });
    expect(await service.getDeck(USER, { mode: "popular", filters: { genreIds: [18] }, cursor })).toMatchObject({
      ok: false,
      error: { code: "invalid_deck_query" },
    });
  });

  test("a cursor stream the request would not make is ignored, never fetched", async () => {
    const w = world({ lists: { "popular:movie": [range("movie", 1, 30)] } });
    const request = { mode: "popular" as const, filters: { mediaTypes: ["movie" as const] } };
    const { page } = await deck(w, request);
    const state = decodeCursor((page as { nextCursor: string }).nextCursor);
    if (typeof state === "string") throw new Error(state);
    state.positions.set("top_rated:movie", { page: 1, offset: 0 });
    const { service, calls } = fakeService(w);
    expect((await service.getDeck(USER, { ...request, cursor: encodeCursor(state) })).ok).toBe(true);
    expect(calls.lists.map((c) => c.stream)).toEqual(["popular:movie"]);
  });

  const stale = { ok: false, error: { code: "invalid_deck_query", message: expect.stringContaining("start again without a cursor") } };

  test("a cursor is bound to its user, and names no titles", async () => {
    const w = world({
      ratedCount: FOR_YOU_MIN_RATINGS,
      seeds: [{ mediaType: "movie", tmdbId: 603 }],
      settings: { country: "US", providerIds: [8, 15] },
      lists: { "for_you:movie:603": [range("movie", 100, 30)] },
    });
    const { page, service } = await deck(w, { mode: "for_you" });
    const cursor = (page as { nextCursor: string }).nextCursor;
    const body = Buffer.from(cursor, "base64url").toString("utf8");
    expect(body).not.toContain("603");
    expect(body).not.toContain("US");
    expect(await service.getDeck("user-2", { mode: "for_you", cursor })).toMatchObject(stale);
    // Without "on my services" the lists do not depend on country or services, so changing them keeps the cursor.
    w.settings = { country: "GB", providerIds: [337] };
    expect((await service.getDeck(USER, { mode: "for_you", cursor })).ok).toBe(true);
  });

  test("with on my services, a cursor is also bound to the country and services", async () => {
    const w = world({ settings: { country: "US", providerIds: [8, 15] }, lists: { "popular:movie": [range("movie", 1, 30)] } });
    const request = { mode: "popular" as const, filters: { mediaTypes: ["movie" as const], onMyServices: true } };
    const { page, service } = await deck(w, request);
    const cursor = (page as { nextCursor: string }).nextCursor;
    expect(cursor).not.toBeNull();
    w.settings = { country: "US", providerIds: [15, 8] }; // the same services in another order: the same deck
    expect((await service.getDeck(USER, { ...request, cursor })).ok).toBe(true);
    w.settings = { country: "US", providerIds: [8] };
    expect(await service.getDeck(USER, { ...request, cursor })).toMatchObject(stale);
    w.settings = { country: "GB", providerIds: [8, 15] };
    expect(await service.getDeck(USER, { ...request, cursor })).toMatchObject(stale);
  });
});

describe("getDeck: for you", () => {
  test("locked: returns the lock state with no TMDB calls", async () => {
    const w = world({ ratedCount: FOR_YOU_MIN_RATINGS - 1, lists: { "popular:movie": [range("movie", 1, 3)] } });
    const { page, calls } = await deck(w, { mode: "for_you" });
    expect(page).toEqual({ kind: "locked", mode: "for_you", ratedCount: 9, required: FOR_YOU_MIN_RATINGS, remaining: 1 });
    expect(calls.lists).toEqual([]);
    expect(calls.details).toEqual([]);
  });

  test("locked in the blend: no for-you streams", async () => {
    const w = world({ ratedCount: 3, seeds: [{ mediaType: "movie", tmdbId: 603 }] });
    const { calls } = await deck(w);
    expect(calls.lists.some((c) => c.stream.startsWith("for_you"))).toBe(false);
  });

  test("unlocked: recommendations from the top-rated seeds, taken in turn, in seed order", async () => {
    const w = world({
      ratedCount: FOR_YOU_MIN_RATINGS,
      seeds: [
        { mediaType: "movie", tmdbId: 603 },
        { mediaType: "tv", tmdbId: 1396 },
      ],
      states: [
        { mediaType: "movie", tmdbId: 603, status: "seen" },
        { mediaType: "tv", tmdbId: 1396, status: "seen" },
      ],
      lists: {
        "for_you:movie:603": [range("movie", 100, 3)],
        "for_you:tv:1396": [range("tv", 200, 3)],
      },
    });
    const { page, calls } = await deck(w, { mode: "for_you" });
    expect(calls.seeds).toEqual([{ mediaTypes: ["movie", "tv"], limit: FOR_YOU_SEED_COUNT }]);
    expect(keysOf(cardsOf(page))).toEqual(["movie:100", "tv:200", "movie:101", "tv:201", "movie:102", "tv:202"]);
    expect(cardsOf(page).every((c) => c.source === "for_you")).toBe(true);
  });

  test("seeds follow the media type filter, and the next page continues their streams", async () => {
    const w = world({
      ratedCount: FOR_YOU_MIN_RATINGS,
      seeds: [
        { mediaType: "movie", tmdbId: 603 },
        { mediaType: "tv", tmdbId: 1396 },
      ],
      lists: { "for_you:tv:1396": [range("tv", 200, 20), range("tv", 300, 5)] },
    });
    const request = { mode: "for_you" as const, filters: { mediaTypes: ["tv" as const] } };
    const { page, calls, service } = await deck(w, request);
    expect(calls.seeds[0].mediaTypes).toEqual(["tv"]);
    expect(calls.lists.map((c) => c.stream)).toEqual(["for_you:tv:1396"]);
    const next = await service.getDeck(USER, { ...request, cursor: (page as { nextCursor: string }).nextCursor });
    if (!next.ok) throw new Error("expected ok");
    expect(calls.seeds.length).toBe(2); // seeds are read on every call, never carried in the cursor
    expect(keysOf(cardsOf(next.value))).toEqual(range("tv", 300, 5).map(formatTitleKey));
  });

  test("when the seeds change between pages, each seed keeps its place and a new seed starts at page 1", async () => {
    const w = world({
      ratedCount: FOR_YOU_MIN_RATINGS,
      seeds: [{ mediaType: "movie", tmdbId: 603 }],
      lists: {
        "popular:movie": [range("movie", 1, 30)],
        "for_you:movie:603": [range("movie", 100, 30)],
        "for_you:movie:550": [range("movie", 200, 30)],
      },
    });
    const request = { filters: { mediaTypes: ["movie" as const] } };
    const { page, service } = await deck(w, request);
    w.seeds = [
      { mediaType: "movie", tmdbId: 550 },
      { mediaType: "movie", tmdbId: 603 },
    ];
    const next = await service.getDeck(USER, { ...request, cursor: (page as { nextCursor: string }).nextCursor });
    if (!next.ok) throw new Error("expected ok");
    const from = (source: string) => keysOf(cardsOf(next.value).filter((c) => c.source === source));
    expect(from("popular")[0]).toBe(`movie:${POOL_QUOTA.blend + 1}`); // page 1 took the first 8
    expect(from("for_you")[0]).toBe("movie:200"); // the new top seed, from its start
    expect(from("for_you")).toContain(`movie:${100 + POOL_QUOTA.blend}`); // the old seed, now second, where it stopped
    expect(from("for_you")).not.toContain("movie:100");
  });

  test("unlocked with no seeds of the filtered type: a distinct state, not an empty finished deck", async () => {
    const w = world({ ratedCount: FOR_YOU_MIN_RATINGS, seeds: [{ mediaType: "movie", tmdbId: 603 }] });
    const { page, calls } = await deck(w, { mode: "for_you", filters: { mediaTypes: ["tv"] } });
    expect(page).toEqual({ kind: "no_seeds", mode: "for_you", mediaTypes: ["tv"] });
    expect(calls.lists).toEqual([]);
  });
});

describe("getDeck: on my services", () => {
  test("with no services: an empty, finished page and no TMDB calls", async () => {
    const w = world({ lists: { "popular:movie": [range("movie", 1, 3)] } });
    const { page, calls } = await deck(w, { filters: { onMyServices: true } });
    expect(page).toEqual({ kind: "cards", cards: [], nextCursor: null });
    expect(calls.lists).toEqual([]);
  });

  test("passes the user's services and country to discover, and drops titles that do not stream on them", async () => {
    const netflix = provider(8, "Netflix");
    const s1 = summary("tv", 1, { genreIds: [10765] });
    const s2 = summary("tv", 2, { genreIds: [10765] });
    const w = world({
      settings: { country: "GB", providerIds: [8] },
      lists: { "popular:tv": [[s1, s2]] },
      details: {
        "tv:1": detailsFor(s1, { providersByCountry: { GB: emptyCountry({ flatrate: [netflix] }) } }),
        // Streams on Netflix, but not in the user's country.
        "tv:2": detailsFor(s2, { providersByCountry: { US: emptyCountry({ flatrate: [netflix] }) } }),
      },
    });
    // The VISION test case: a modern sci-fi series on something I already pay for.
    const filters = { mediaTypes: ["tv" as const], genreIds: [10765], era: { fromYear: 2015 }, onMyServices: true };
    const { page, calls } = await deck(w, { mode: "popular", filters });
    expect(calls.lists[0].filters).toMatchObject({ mediaType: "tv", providerIds: [8], watchRegion: "GB", genreIds: [10765] });
    const cards = cardsOf(page);
    expect(keysOf(cards)).toEqual(["tv:1"]);
    expect(cards[0].streaming).toMatchObject({ kind: "known", country: "GB", onMyServices: true });
    expect(known(cards[0].streaming).providers[0]).toMatchObject({ id: 8, isMine: true, streams: true, offers: ["subscription"] });
  });

  test("unknown availability (issue 30): left out under the filter, dealt without it with its card saying unknown", async () => {
    const netflix = provider(8, "Netflix");
    const s1 = summary("tv", 1);
    const s2 = summary("tv", 2);
    const s3 = summary("tv", 3);
    const details = {
      "tv:1": detailsFor(s1, { providersByCountry: { GB: emptyCountry({ flatrate: [netflix] }) } }),
      "tv:2": detailsFor(s2, { providersByCountry: null }), // the providers lookup failed, nothing cached
      "tv:3": detailsFor(s3, { providersByCountry: {} }), // known: streams nowhere
    };
    const make = () => world({ settings: { country: "GB", providerIds: [8] }, lists: { "popular:tv": [[s1, s2, s3]] }, details });

    const filtered = cardsOf((await deck(make(), { mode: "popular", filters: { mediaTypes: ["tv"], onMyServices: true } })).page);
    expect(keysOf(filtered)).toEqual(["tv:1"]);

    const all = cardsOf((await deck(make(), { mode: "popular", filters: { mediaTypes: ["tv"] } })).page);
    const byKey = new Map(all.map((c) => [formatTitleKey(c), c.streaming]));
    expect(byKey.get("tv:2") as unknown).toEqual({ kind: "unknown", country: "GB", attribution: JUSTWATCH_ATTRIBUTION, providers: [] }); // providers: [] only for pre-#30 bundles
    expect(byKey.get("tv:3")).toMatchObject({ kind: "known", providers: [], onMyServices: false });
  });
});

describe("getDeck: on my services during a providers outage (issue 104)", () => {
  muteWarnings();

  const netflix = provider(8, "Netflix");
  const mine = { mode: "popular" as const, filters: { mediaTypes: ["movie" as const], onMyServices: true } };
  /** A filtered world whose titles all stream on the user's Netflix, until a test marks some unknown. */
  function onNetflix(pages: ReturnType<typeof range>[]): FakeWorld {
    const w = world({ settings: { country: "US", providerIds: [8] }, lists: { "popular:movie": pages } });
    for (const page of pages) for (const s of page) w.details[formatTitleKey(s)] = detailsFor(s, { providersByCountry: { US: emptyCountry({ flatrate: [netflix] }) } });
    return w;
  }
  function markUnknown(w: FakeWorld, titles: readonly ReturnType<typeof summary>[]) {
    for (const s of titles) w.details[formatTitleKey(s)] = detailsFor(s, { providersByCountry: null });
  }
  const cursorOf = (page: DeckPage) => (page as { nextCursor: string | null }).nextCursor;

  test("most of a page unknown is an outage: it throws, and the same cursor deals those titles once providers are back", async () => {
    const pages = [range("movie", 1, 20), range("movie", 21, 20), range("movie", 41, 20)];
    const w = onNetflix(pages);
    const { page, service } = await deck(w, mine);
    const cursor = cursorOf(page)!;
    // Page 2's details are cached but 15 of its providers lookups fail with nothing cached.
    const healthy = { ...w.details };
    markUnknown(w, pages[1].slice(5));
    await expect(service.getDeck(USER, { ...mine, cursor })).rejects.toThrow(/unknown for 15 of 20 titles/);
    w.details = healthy;
    const healed = await service.getDeck(USER, { ...mine, cursor });
    if (!healed.ok) throw new Error("expected ok");
    expect(keysOf(cardsOf(healed.value))).toEqual(pages[1].map(formatTitleKey));
  });

  test("a few unknown titles are skipped: the rest of the page is dealt, and the cursor moves on", async () => {
    const pages = [range("movie", 1, 20), range("movie", 21, 20)];
    const w = onNetflix(pages);
    markUnknown(w, [pages[0][2], pages[0][9]]);
    const { page } = await deck(w, mine);
    const cards = cardsOf(page);
    expect(cards.length).toBe(18);
    expect(keysOf(cards)).not.toContain("movie:3");
    expect(keysOf(cards)).not.toContain("movie:10");
    const state = decodeCursor(cursorOf(page)!);
    if (typeof state === "string") throw new Error(state);
    expect(state.positions.get("popular:movie")).toEqual({ page: 2, offset: 0 });
  });

  test("unknown titles and failed details count together: neither is most of the page alone, both are", async () => {
    const w = onNetflix([range("movie", 1, 20)]);
    markUnknown(w, range("movie", 1, 6));
    w.failingDetails = new Set(range("movie", 7, 5).map(formatTitleKey));
    const { service } = fakeService(w);
    await expect(service.getDeck(USER, mine)).rejects.toThrow(/unknown for 6 of 20 titles and 5 details lookups failed/);
  });

  test("a few unknown titles never block the deck, even as the last titles left", async () => {
    const pages = [range("movie", 1, 20), range("movie", 21, 2)];
    const w = onNetflix(pages);
    markUnknown(w, [pages[0][0], ...pages[1]]);
    const { service } = fakeService(w);
    const dealt: string[] = [];
    let cursor: string | null = null;
    let calls = 0;
    do {
      const result = await service.getDeck(USER, { ...mine, cursor });
      if (!result.ok) throw new Error("expected ok");
      dealt.push(...keysOf(cardsOf(result.value)));
      cursor = cursorOf(result.value);
    } while (cursor !== null && ++calls < 5);
    expect(cursor).toBeNull();
    expect(dealt).toEqual(range("movie", 2, 19).map(formatTitleKey));
  });

  test("without the filter, the same outage deals every title, each card saying its availability is unknown", async () => {
    const w = onNetflix([range("movie", 1, 20)]);
    markUnknown(w, range("movie", 1, 20));
    const { page } = await deck(w, { ...mine, filters: { mediaTypes: ["movie"] } });
    const cards = cardsOf(page);
    expect(cards.length).toBe(20);
    expect(cards.every((c) => c.streaming.kind === "unknown")).toBe(true);
  });
});

describe("getDeck: failures", () => {
  muteWarnings();

  test("the IMDb store failing still serves the deck, with the rating unavailable", async () => {
    const w = world({ lists: { "popular:movie": [range("movie", 1, 2)] }, ratingsThrow: true });
    const { page } = await deck(w, { mode: "popular", filters: { mediaTypes: ["movie"] } });
    const cards = cardsOf(page);
    expect(cards.length).toBe(2);
    expect(cards[0].imdb).toEqual({ kind: "unavailable", imdbId: "tt0000001" });
  });

  test("a title whose details fail is left out, and the rest of the page survives", async () => {
    const w = world({ lists: { "popular:movie": [range("movie", 1, 3)] }, failingDetails: new Set(["movie:2"]) });
    const { page } = await deck(w, { mode: "popular", filters: { mediaTypes: ["movie"] } });
    expect(keysOf(cardsOf(page))).toEqual(["movie:1", "movie:3"]);
  });

  test("one failing list: the page serves the others and the cursor keeps the failed stream's place", async () => {
    const w = world({
      lists: { "popular:movie": [range("movie", 1, 25)], "popular:tv": [range("tv", 1, 25)] },
      failingLists: new Set(["popular:tv"]),
    });
    const { page } = await deck(w, { mode: "popular" });
    expect(cardsOf(page).every((c) => c.mediaType === "movie")).toBe(true);
    const state = decodeCursor((page as { nextCursor: string }).nextCursor);
    if (typeof state === "string") throw new Error(state);
    expect(state.positions.get("popular:tv")).toEqual({ page: 1, offset: 0 });
  });

  const moviesOnly = { mode: "popular" as const, filters: { mediaTypes: ["movie" as const] } };

  test("most details lookups failing is an outage: it throws, and the same cursor deals those titles once TMDB is back", async () => {
    const pages = [range("movie", 1, 20), range("movie", 21, 20), range("movie", 41, 20)];
    const w = world({ lists: { "popular:movie": pages } });
    const { page, service } = await deck(w, moviesOnly);
    const cursor = (page as { nextCursor: string }).nextCursor;
    // 19 of page 2's 20 lookups throw, the shape of an outage where only cached details answer.
    w.failingDetails = new Set(pages[1].slice(1).map(formatTitleKey));
    await expect(service.getDeck(USER, { ...moviesOnly, cursor })).rejects.toThrow(/19 of 20 TMDB details lookups failed/);
    // 19 throwing and the other one unknown to TMDB (null) is an outage too.
    w.details["movie:21"] = null;
    await expect(service.getDeck(USER, { ...moviesOnly, cursor })).rejects.toThrow(/19 of 20/);
    delete w.details["movie:21"];
    w.failingDetails = new Set();
    const healed = await service.getDeck(USER, { ...moviesOnly, cursor });
    if (!healed.ok) throw new Error("expected ok");
    expect(keysOf(cardsOf(healed.value))).toEqual(pages[1].map(formatTitleKey));
  });

  test("one failed details lookup of 20 skips just that title: 19 cards, and the cursor moves on", async () => {
    const pages = [range("movie", 1, 20), range("movie", 21, 20)];
    const w = world({ lists: { "popular:movie": pages }, failingDetails: new Set(["movie:5"]) });
    const { page } = await deck(w, moviesOnly);
    const cards = cardsOf(page);
    expect(cards.length).toBe(19);
    expect(keysOf(cards)).not.toContain("movie:5");
    const state = decodeCursor((page as { nextCursor: string }).nextCursor);
    if (typeof state === "string") throw new Error(state);
    expect(state.positions.get("popular:movie")).toEqual({ page: 2, offset: 0 });
  });

  test("a title whose details always fail never blocks the deck, even as the last title left", async () => {
    const pages = [range("movie", 1, 20), range("movie", 21, 1)];
    const w = world({ lists: { "popular:movie": pages }, failingDetails: new Set(["movie:7", "movie:21"]) });
    const { service } = fakeService(w);
    const dealt: string[] = [];
    let cursor: string | null = null;
    let calls = 0;
    do {
      const result = await service.getDeck(USER, { ...moviesOnly, cursor });
      if (!result.ok) throw new Error("expected ok");
      if (result.value.kind !== "cards") throw new Error("expected cards");
      dealt.push(...keysOf(result.value.cards));
      cursor = result.value.nextCursor;
      calls++;
    } while (cursor !== null && calls < 10);
    expect(cursor).toBeNull();
    expect(dealt.length).toBe(19);
    expect(dealt).not.toContain("movie:7");
  });

  /** Pages through to the deck's end, or until a call throws. */
  async function drain(service: ReturnType<typeof fakeService>["service"], request: DeckRequest, cursor: string | null = null) {
    const cards: string[] = [];
    for (let calls = 0; calls < 60; calls++) {
      const result = await service.getDeck(USER, { ...request, cursor }).catch((error: Error) => ({ ok: false as const, error }));
      if (!result.ok) return { cards, cursor, error: result.error as Error };
      if (result.value.kind !== "cards") throw new Error("expected cards");
      cards.push(...keysOf(result.value.cards));
      if (result.value.nextCursor === null) return { cards, cursor: null, error: null };
      expect(result.value.nextCursor).not.toBe(cursor!);
      cursor = result.value.nextCursor;
    }
    throw new Error("the deck never ended");
  }

  test("TMDB down on a sparse deck is an outage, not the deck's end: it throws, and every title comes once TMDB is back (issue 36)", async () => {
    // Every other page is empty, so a call takes one or two titles, under the floor that marks an outage by itself.
    const titles = range("movie", 1, 6);
    const w = world({ lists: { "popular:movie": titles.flatMap((s) => [[s], []]) } });
    const { service, calls } = fakeService(w);
    const first = await service.getDeck(USER, moviesOnly);
    if (!first.ok || first.value.kind !== "cards") throw new Error("expected cards");
    expect(calls.answering).toBe(0);
    w.tmdbDown = true;
    const down = await drain(service, moviesOnly, first.value.nextCursor);
    expect(down.error?.message).toMatch(/TMDB details lookups failed/);
    expect(down.cursor).toBe(first.value.nextCursor);
    expect(calls.answering).toBe(1);
    w.tmdbDown = false;
    const healed = await drain(service, moviesOnly, down.cursor);
    expect([...keysOf(first.value.cards), ...healed.cards]).toEqual(titles.map(formatTitleKey));
  });

  test("on my services, TMDB down with only the availability of the last titles missing is an outage too (issue 36)", async () => {
    const w = world({ settings: { country: "US", providerIds: [8] }, lists: { "popular:movie": [range("movie", 1, 2)] } });
    for (const s of range("movie", 1, 2)) w.details[formatTitleKey(s)] = detailsFor(s, { providersByCountry: null });
    w.silent = true;
    const { service } = fakeService(w);
    const mine = { ...moviesOnly, filters: { ...moviesOnly.filters, onMyServices: true } };
    await expect(service.getDeck(USER, mine)).rejects.toThrow(/unknown for 2 of 2 titles/);
  });

  test("the outage check is asked at most once per call, and never when most lookups answered", async () => {
    const w = world({ lists: { "popular:movie": [range("movie", 1, 20), range("movie", 21, 20), range("movie", 41, 1)] } });
    w.failingDetails = new Set(["movie:1", "movie:2", "movie:41"]);
    const { service, calls } = fakeService(w);
    await drain(service, moviesOnly);
    expect(calls.answering).toBe(1); // For movie:41 alone.
  });

  describe("IMDb ratings unavailable: titles gated on votes are held back, not judged by TMDB's votes (issue 36)", () => {
    // Plenty of IMDb votes but few on TMDB: TMDB's own thresholds would refuse these.
    const top = range("movie", 101, 30, { tmdbVoteCount: 800, tmdbVoteAverage: 6 });
    const cuts = range("movie", 201, 30, { tmdbVoteCount: 5000 });
    const popular = range("movie", 1, 30);
    const split = (list: typeof top) => [list.slice(0, 20), list.slice(20)];
    function gatedWorld(): FakeWorld {
      const w = world({ lists: { "popular:movie": split(popular), "top_rated:movie": split(top), "deep_cuts:movie": split(cuts) } });
      for (const s of top) w.ratings.set(detailsFor(s).imdbId!, { rating: 8, votes: 30_000 });
      for (const s of cuts) w.ratings.set(detailsFor(s).imdbId!, { rating: 8, votes: 5_000 });
      return w;
    }

    for (const [mode, titles] of [["top_rated", top], ["deep_cuts", cuts]] as const) {
      test(`${mode}: it throws, and the same cursor deals every title once ratings are back`, async () => {
        const w = gatedWorld();
        const { service } = fakeService(w);
        const request = { mode, filters: { mediaTypes: ["movie" as const] } };
        const first = await service.getDeck(USER, request);
        if (!first.ok || first.value.kind !== "cards") throw new Error("expected cards");
        w.ratingsThrow = true;
        const down = await drain(service, request, first.value.nextCursor);
        expect(down.error?.message).toMatch(/IMDb ratings are unavailable/);
        w.ratingsThrow = false;
        const healed = await drain(service, request, down.cursor);
        expect([...keysOf(first.value.cards), ...healed.cards].sort()).toEqual(titles.map(formatTitleKey).sort());
      });
    }

    test("blend: the other pools deal on, then it throws, and the held titles all come once ratings are back", async () => {
      const w = { ...gatedWorld(), ratingsThrow: true };
      const { service } = fakeService(w);
      const request = { filters: { mediaTypes: ["movie" as const] } };
      const down = await drain(service, request);
      expect(down.cards.sort()).toEqual(popular.map(formatTitleKey).sort());
      expect(down.error?.message).toMatch(/IMDb ratings are unavailable/);
      w.ratingsThrow = false;
      const healed = await drain(service, request, down.cursor);
      expect(healed.error).toBeNull();
      expect(healed.cards.sort()).toEqual([...top, ...cuts].map(formatTitleKey).sort());
    });
  });

  describe("deep cuts and series with no IMDb rating (issue 31)", () => {
    const series = { mode: "deep_cuts" as const, filters: { mediaTypes: ["tv" as const] } };
    // The two entries the issue names, as TMDB had them on 2026-12-25. Neither is a show. The first links to an IMDb
    // title that has no rating, the second to none.
    const lyrics = summary("tv", 302696, { title: "KPop Demon Hunters Lyric Videos", tmdbVoteAverage: 9.156, tmdbVoteCount: 147 });
    const compilation = summary("tv", 299555, { title: "Chainsaw Man - The Compilation", tmdbVoteAverage: 9.299, tmdbVoteCount: 122 });
    const shows = range("tv", 1, 4);
    function seriesWorld(): FakeWorld {
      const w = world({ lists: { "deep_cuts:tv": [[lyrics, shows[0], shows[1]], [compilation], [shows[2], shows[3]]] } });
      w.details["tv:302696"] = detailsFor(lyrics, { imdbId: "tt39032987" });
      w.details["tv:299555"] = detailsFor(compilation, { imdbId: null });
      for (const s of shows) w.ratings.set(detailsFor(s).imdbId!, { rating: 8, votes: 5_000 });
      return w;
    }

    test("neither named entry is dealt, and the deck reads on to its end", async () => {
      const { service } = fakeService(seriesWorld());
      const all = await drain(service, series);
      expect(all.error).toBeNull();
      expect(all.cards.sort()).toEqual(shows.map(formatTitleKey).sort());
    });

    test("a page of nothing else is empty with a cursor that goes on, not the deck's end", async () => {
      const junk = range("tv", 101, POOL_QUOTA.single);
      const w = world({ lists: { "deep_cuts:tv": [junk, shows] } });
      for (const s of junk) w.details[formatTitleKey(s)] = detailsFor(s, { imdbId: null });
      for (const s of shows) w.ratings.set(detailsFor(s).imdbId!, { rating: 8, votes: 5_000 });
      const { page, service } = await deck(w, series);
      expect(cardsOf(page)).toEqual([]);
      const rest = await drain(service, series, (page as { nextCursor: string }).nextCursor);
      expect(rest.cards.sort()).toEqual(shows.map(formatTitleKey).sort());
    });

    test("blend: neither named entry comes from a deep cuts turn, and one that is popular too is dealt as popular", async () => {
      const w = seriesWorld();
      w.lists["popular:tv"] = [[...range("tv", 201, 3), lyrics]];
      const { page } = await deck(w, { filters: series.filters });
      const popular = [...range("tv", 201, 3), lyrics];
      expect(keysOf(cardsOf(page)).sort()).toEqual([...popular, ...shows].map(formatTitleKey).sort());
      expect(cardsOf(page).find((c) => c.tmdbId === lyrics.tmdbId)?.source).toBe("popular");
    });

    for (const [what, breakRatings] of [
      ["the ratings read fails", (w: FakeWorld) => void (w.ratingsThrow = true)],
      ["the ratings table is empty", (w: FakeWorld) => w.ratings.clear()],
    ] as const) {
      test(`${what}: an outage, so nothing is dropped or passed over`, async () => {
        const w = seriesWorld();
        const loaded = new Map(w.ratings);
        breakRatings(w);
        const { service } = fakeService(w);
        const down = await drain(service, series);
        expect(down.error?.message).toMatch(/IMDb ratings are unavailable/);
        expect(down.cards).toEqual([]);
        w.ratingsThrow = false;
        for (const [id, r] of loaded) w.ratings.set(id, r);
        const healed = await drain(service, series, down.cursor);
        expect(healed.cards.sort()).toEqual(shows.map(formatTitleKey).sort());
      });

      test(`${what}: the blend deals its other pools, unrated series included, and holds deep cuts back until ratings are read`, async () => {
        const w = seriesWorld();
        const popular = [...range("tv", 201, 3), lyrics];
        w.lists["popular:tv"] = [popular];
        const loaded = new Map(w.ratings);
        breakRatings(w);
        const { service } = fakeService(w);
        const request = { filters: series.filters };
        const down = await drain(service, request);
        expect(down.cards.sort()).toEqual(popular.map(formatTitleKey).sort());
        expect(down.error?.message).toMatch(/IMDb ratings are unavailable/);
        w.ratingsThrow = false;
        for (const [id, r] of loaded) w.ratings.set(id, r);
        const healed = await drain(service, request, down.cursor);
        expect(healed.error).toBeNull();
        expect(healed.cards.sort()).toEqual(shows.map(formatTitleKey).sort());
      });
    }
  });

  test("an empty IMDb ratings table (no daily load yet) reads as unavailable, never as no rating", async () => {
    const w = world({ lists: { "popular:movie": [range("movie", 1, 3)] }, ratings: new Map() });
    const { page } = await deck(w, { mode: "popular", filters: { mediaTypes: ["movie"] } });
    expect(cardsOf(page).map((c) => c.imdb.kind)).toEqual(["unavailable", "unavailable", "unavailable"]);
  });

  test("one list TMDB refuses for good: the page serves the others, and the cursor keeps the refused stream's place", async () => {
    const w = world({
      lists: { "popular:movie": [range("movie", 1, 5)], "popular:tv": [range("tv", 1, 5)] },
      refusedLists: new Set(["popular:tv"]),
    });
    const { page } = await deck(w, { mode: "popular" });
    expect(keysOf(cardsOf(page))).toEqual(range("movie", 1, 5).map(formatTitleKey));
    // Refused is not run out (issue 36): a 4xx is a request bug or a TMDB incident, so the stream keeps its place, as on an outage.
    const state = decodeCursor((page as { nextCursor: string }).nextCursor);
    if (typeof state === "string") throw new Error(state);
    expect(state.positions.get("popular:tv")).toEqual({ page: 1, offset: 0 });
  });

  test("a list refused for good at a page boundary keeps its place there, never reading as the end of the list", async () => {
    const w = world({
      lists: { "popular:movie": [range("movie", 1, 5), range("movie", 6, 5)] },
      refusedLists: new Set(["popular:movie#2"]),
    });
    const { page, service } = await deck(w, moviesOnly);
    expect(keysOf(cardsOf(page))).toEqual(range("movie", 1, 5).map(formatTitleKey));
    const cursor = (page as { nextCursor: string | null }).nextCursor;
    expect(cursor).not.toBeNull();
    const state = decodeCursor(cursor);
    if (typeof state === "string") throw new Error(state);
    expect(state.positions.get("popular:movie")).toEqual({ page: 2, offset: 0 });
    w.refusedLists = new Set();
    const next = await service.getDeck(USER, { ...moviesOnly, cursor });
    if (!next.ok) throw new Error("expected ok");
    expect(keysOf(cardsOf(next.value))).toEqual(range("movie", 6, 5).map(formatTitleKey));
  });

  test("titles TMDB refuses for good never count as an outage, even a final page of three", async () => {
    const w = world({ lists: { "popular:movie": [range("movie", 1, 3)] }, refusedDetails: new Set(["movie:1", "movie:2", "movie:3"]) });
    const { page } = await deck(w, moviesOnly);
    expect(cardsOf(page)).toEqual([]);
    expect((page as { nextCursor: string | null }).nextCursor).toBeNull();
  });

  test("every live list refused for good is an error, not the end of the deck (issue 36): it throws, and ends no stream", async () => {
    // A request bug (say a rejected watch_region) or a TMDB incident answering 4xx to every list.
    const w = world({
      lists: { "popular:movie": [range("movie", 1, 5)], "popular:tv": [range("tv", 1, 5)] },
      refusedLists: new Set(["popular:movie", "popular:tv"]),
    });
    await expect(fakeService(w).service.getDeck(USER, { mode: "popular" })).rejects.toThrow(/every TMDB list lookup failed/);
    // Refused and down together: still nothing moved, so still an error.
    w.refusedLists = new Set(["popular:movie"]);
    w.failingLists = new Set(["popular:tv"]);
    await expect(fakeService(w).service.getDeck(USER, { mode: "popular" })).rejects.toThrow(/every TMDB list lookup failed/);
    // Once TMDB answers again, the same request deals both lists from their start.
    w.refusedLists = new Set();
    w.failingLists = new Set();
    const { page } = await deck(w, { mode: "popular" });
    expect(new Set(keysOf(cardsOf(page)))).toEqual(new Set([...range("movie", 1, 5), ...range("tv", 1, 5)].map(formatTitleKey)));
  });

  test("a list refused for good as the last live stream is an error too, and its place in the cursor survives", async () => {
    const w = world({
      lists: { "popular:movie": [range("movie", 1, 5)], "popular:tv": [range("tv", 1, 25)] },
      failingLists: new Set(["popular:tv"]),
    });
    // Movies run out while TV is down, so the cursor holds TV at its start and movies as ended.
    const { page, service } = await deck(w, { mode: "popular" });
    const cursor = (page as { nextCursor: string }).nextCursor;
    const state = decodeCursor(cursor);
    if (typeof state === "string") throw new Error(state);
    expect(state.positions.get("popular:movie")).toEqual({ page: 0, offset: 0 });
    expect(state.positions.get("popular:tv")).toEqual({ page: 1, offset: 0 });
    w.failingLists = new Set();
    w.refusedLists = new Set(["popular:tv"]);
    await expect(service.getDeck(USER, { mode: "popular", cursor })).rejects.toThrow(/every TMDB list lookup failed/);
    w.refusedLists = new Set();
    const next = await service.getDeck(USER, { mode: "popular", cursor });
    if (!next.ok) throw new Error("expected ok");
    expect(keysOf(cardsOf(next.value))).toEqual(range("tv", 1, 20).map(formatTitleKey));
  });

  test("a deck that has truly run out still reads as finished: lists TMDB answers with a 404 end quietly", async () => {
    // The client resolves a 404 (a page past the end, a deleted seed title) to an empty page, as a list missing here does.
    const w = world({ lists: {} });
    const { page } = await deck(w, { mode: "popular" });
    expect(cardsOf(page)).toEqual([]);
    expect((page as { nextCursor: string | null }).nextCursor).toBeNull();
  });

  test("every list failing throws instead of returning a cursor that cannot move", async () => {
    const w = world({ failingLists: new Set(["popular:movie", "popular:tv"]) });
    const { service } = fakeService(w);
    await expect(service.getDeck(USER, { mode: "popular" })).rejects.toThrow(/every TMDB list lookup failed/);
  });

  test("bad mode, filters, or era is a typed error, with no calls", async () => {
    const { service, calls } = fakeService(world());
    for (const request of [
      { mode: "bogus" },
      { filters: { mediaTypes: "tv" } },
      { filters: { era: { fromYear: 1500 } } },
      { filters: { era: { toYear: 10_000 } } },
      { filters: { era: { fromYear: 2020, toYear: 2010 } } },
      "not an object",
    ]) {
      const result = await service.getDeck(USER, request as never);
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_deck_query" } });
    }
    expect(await service.getDeck("", {})).toMatchObject({ ok: false, error: { code: "invalid_user" } });
    expect(calls.lists).toEqual([]);
  });
});

describe("getDeck: minimum IMDb rating (issue 52)", () => {
  muteWarnings();
  const tt = (id: number) => `tt${String(id).padStart(7, "0")}`;
  const moviesAt = (min: number) => ({ mode: "popular" as const, filters: { mediaTypes: ["movie" as const], minImdbRating: min } });

  test("deals only titles IMDb rates at or above the minimum, and still looks up every title it reads", async () => {
    const w = world({
      lists: { "popular:movie": [range("movie", 1, 6)] },
      // movie:5 has no dataset row, movie:6 no IMDb ID at all. Both have a high TMDB vote average (the fake's 7.5).
      details: { "movie:6": detailsFor(summary("movie", 6), { imdbId: null }) },
      ratings: new Map([
        [tt(1), { rating: 8.2, votes: 90_000 }],
        [tt(2), { rating: 7.5, votes: 3_000 }],
        [tt(3), { rating: 7.4, votes: 50_000 }],
        [tt(4), { rating: 5.1, votes: 200 }],
      ]),
    });
    const { page, calls } = await deck(w, moviesAt(7.5));
    const cards = cardsOf(page);
    expect(keysOf(cards)).toEqual(["movie:1", "movie:2"]);
    expect(cards.map((c) => c.imdb.kind === "rated" && c.imdb.rating)).toEqual([8.2, 7.5]);
    // A list summary carries no IMDb data, so the rating can't be checked before the details: all six were read.
    expect(calls.details.sort()).toEqual(range("movie", 1, 6).map(formatTitleKey).sort());
    expect(calls.lists[0].filters).toEqual({ mediaType: "movie" });
  });

  test("a thin deck pages forward to its end: each call moves the cursor, and the last one is null", async () => {
    const pages = Array.from({ length: 4 }, (_, p) => range("movie", p * 20 + 1, 20));
    // One title in twenty clears the bar.
    const ratings = new Map(pages.flat().map((s) => [tt(s.tmdbId), { rating: s.tmdbId % 20 === 7 ? 8.5 : 6.5, votes: 9_000 }]));
    const { service } = fakeService(world({ lists: { "popular:movie": pages }, ratings }));
    const dealt: string[] = [];
    let cursor: string | null = null;
    const seen = new Set<string>();
    let calls = 0;
    do {
      const result = await service.getDeck(USER, { ...moviesAt(8), cursor });
      if (!result.ok) throw new Error(JSON.stringify(result.error));
      const page = result.value as { cards: DeckPageCard[]; nextCursor: string | null };
      dealt.push(...keysOf(page.cards));
      expect(page.nextCursor === null || !seen.has(page.nextCursor)).toBe(true);
      if (page.nextCursor) seen.add(page.nextCursor);
      cursor = page.nextCursor;
      calls++;
    } while (cursor !== null && calls < 20);
    expect(cursor).toBeNull();
    expect(dealt).toEqual(["movie:7", "movie:27", "movie:47", "movie:67"]);
  });

  test("ratings that can't be read are an outage: it throws, never deals an empty page that moves the cursor", async () => {
    const w = world({ lists: { "popular:movie": [range("movie", 1, 3)] }, ratingsThrow: true });
    await expect(fakeService(w).service.getDeck(USER, moviesAt(7))).rejects.toThrow(/IMDb ratings are unavailable/);
    // An empty table (the first daily load has not landed) too.
    const empty = world({ lists: { "popular:movie": [range("movie", 1, 3)] }, ratings: new Map() });
    await expect(fakeService(empty).service.getDeck(USER, moviesAt(7))).rejects.toThrow(/IMDb ratings are unavailable/);
    // Without a minimum the same outage still serves the deck (the rating shows as unavailable).
    expect(cardsOf((await deck(w, { mode: "popular", filters: { mediaTypes: ["movie"] } })).page).length).toBe(3);
  });

  test("a cursor is bound to its minimum, and cursors from before the filter existed still continue", async () => {
    const pages = Array.from({ length: 5 }, (_, p) => range("movie", p * 20 + 1, 20));
    const w = world({ lists: { "popular:movie": pages }, ratings: new Map([[tt(1), { rating: 9, votes: 1 }]]) });
    const { page, service } = await deck(w, moviesAt(7.5));
    const cursor = (page as { nextCursor: string }).nextCursor;
    expect(cursor).toBeTruthy();
    for (const filters of [{ mediaTypes: ["movie" as const] }, { mediaTypes: ["movie" as const], minImdbRating: 8 }]) {
      expect(await service.getDeck(USER, { mode: "popular", filters, cursor })).toMatchObject({
        ok: false,
        error: { code: "invalid_deck_query" },
      });
    }
    expect((await service.getDeck(USER, { ...moviesAt(7.5), cursor })).ok).toBe(true);
    // No minimum: the same canonical string as before this filter, so a cursor issued before the deploy stays valid.
    expect(canonicalFilters({ mediaTypes: ["movie"], onMyServices: true })).toBe('{"t":["movie"],"g":[],"y":[null,null],"s":true}');
  });

  test("a thin page reaches deeper, within a fixed bound: up to MIN_RATING_TAKE_ROUNDS rounds of the quota", async () => {
    // Ten pages of twenty; only every twentieth title clears 8, so one round of 20 finds one card at most.
    const pages = Array.from({ length: 10 }, (_, p) => range("movie", p * 20 + 1, 20));
    const ratings = new Map(pages.flat().map((s) => [tt(s.tmdbId), { rating: s.tmdbId % 20 === 3 ? 8.4 : 6.1, votes: 9_000 }]));
    const w = world({ lists: { "popular:movie": pages }, ratings });
    const { page, calls } = await deck(w, moviesAt(8));
    // Three rounds of 20 read 60 titles and found the three that clear the bar, then stopped at the bound.
    expect(keysOf(cardsOf(page))).toEqual(["movie:3", "movie:23", "movie:43"]);
    expect(calls.stats[0].detailLookups).toBe(POOL_QUOTA.single * MIN_RATING_TAKE_ROUNDS);
    expect(calls.stats[0].listLookups).toBeLessThanOrEqual(MAX_PAGES_PER_STREAM);
    expect((page as { nextCursor: string | null }).nextCursor).toBeTruthy();
    // Without a minimum the same deck takes one round, as before.
    const plain = await deck(w, { mode: "popular", filters: { mediaTypes: ["movie"] } });
    expect(plain.calls.stats[0].detailLookups).toBe(POOL_QUOTA.single);
  });

  test("deeper rounds stop once the page has enough cards", async () => {
    const pages = Array.from({ length: 10 }, (_, p) => range("movie", p * 20 + 1, 20));
    // A quarter clear the bar: the first round of 20 deals 5, which meets the target.
    const ratings = new Map(pages.flat().map((s) => [tt(s.tmdbId), { rating: s.tmdbId % 4 === 0 ? 8 : 6, votes: 9_000 }]));
    const { page, calls } = await deck(world({ lists: { "popular:movie": pages }, ratings }), moviesAt(7.5));
    expect(cardsOf(page).length).toBeGreaterThanOrEqual(MIN_RATING_PAGE_TARGET);
    expect(calls.stats[0].detailLookups).toBe(POOL_QUOTA.single);
  });

  test("the blend's deeper reach stays within its stated bound, and never deals a title twice", async () => {
    const lists: FakeWorld["lists"] = {};
    for (const pool of ["popular", "deep_cuts", "top_rated"]) {
      for (const mt of ["movie", "tv"] as const) lists[`${pool}:${mt}`] = Array.from({ length: 10 }, (_, p) => range(mt, p * 20 + 1, 20, TOP));
    }
    // Nothing clears 9.5, so every round runs.
    const ratings = new Map(Array.from({ length: 200 }, (_, i) => [tt(i + 1), { rating: 7, votes: 9_000 }]));
    const { calls, page } = await deck(world({ lists, ratings }), { mode: "blend", filters: { minImdbRating: 9.5 } });
    expect(cardsOf(page)).toEqual([]);
    const stats = calls.stats[0];
    expect(stats.detailLookups).toBeLessThanOrEqual(POOL_QUOTA.blend * 4 * MIN_RATING_TAKE_ROUNDS);
    expect(stats.listLookups).toBeLessThanOrEqual(MAX_PAGES_PER_STREAM * 3 * 2);
    expect(new Set(calls.details).size).toBe(calls.details.length);
    expect((page as { nextCursor: string | null }).nextCursor).toBeTruthy();
  });

  describe("an outage in a later take round (issue 70)", () => {
    // Six pages of twenty with one title in each clearing 8, so a call runs every round. Everything streams on service 8.
    const pages = Array.from({ length: 6 }, (_, p) => range("movie", p * 20 + 1, 20));
    const all = pages.flat();
    const onService = { US: emptyCountry({ flatrate: [provider(8, "Eight")] }) };
    const base = (shuffleSeed: string | null) =>
      world({
        lists: { "popular:movie": pages },
        ratings: new Map(all.map((s) => [tt(s.tmdbId), { rating: s.tmdbId % 20 === 3 ? 8.4 : 6.1, votes: 9_000 }])),
        details: Object.fromEntries(all.map((s) => [formatTitleKey(s), detailsFor(s, { providersByCountry: onService })])),
        settings: { country: "US", providerIds: [8] },
        shuffleSeed,
      });
    const request = { mode: "popular" as const, filters: { mediaTypes: ["movie" as const], minImdbRating: 8, onMyServices: true } };
    const outages: Record<string, { error: RegExp; start: (w: FakeWorld, keys: string[]) => void }> = {
      details: { error: /details lookups failed/, start: (w, keys) => (w.failingDetails = new Set(keys)) },
      providers: {
        error: /streaming availability is unknown/,
        start: (w, keys) => {
          for (const s of all) if (keys.includes(formatTitleKey(s))) w.details[formatTitleKey(s)] = detailsFor(s, { providersByCountry: null });
        },
      },
      ratings: { error: /IMDb ratings are unavailable/, start: (w, keys) => (w.failingRatings = new Set(keys.map((k) => tt(Number(k.split(":")[1]))))) },
    };

    for (const [name, outage] of Object.entries(outages)) {
      for (const round of [2, 3]) {
        for (const seed of [null, "deal-2"]) {
          test(`${name}, round ${round}, ${seed ? "shuffled" : "ranked"}: the cards found so far are dealt, and the deck carries on from there`, async () => {
            const control = await deck(base(seed), request);
            // All three rounds ran full. (Some seeds spend a list read on a page past the end, which leaves round 3 short.)
            expect(control.calls.details.length).toBe(POOL_QUOTA.single * MIN_RATING_TAKE_ROUNDS);
            const roundKeys = control.calls.details.slice((round - 1) * POOL_QUOTA.single, round * POOL_QUOTA.single);
            const found = cardsOf(control.page).filter((c) => !control.calls.details.slice((round - 1) * POOL_QUOTA.single).includes(formatTitleKey(c)));
            expect(found.length).toBe(round - 1);

            const w = base(seed);
            outage.start(w, roundKeys);
            const { page, service } = await deck(w, request);
            expect(keysOf(cardsOf(page)).sort()).toEqual(keysOf(found).sort());
            const cursor = (page as { nextCursor: string | null }).nextCursor;
            expect(cursor).toBeTruthy();
            // The next page starts at the round that failed, so while the outage lasts it is a first round's failure.
            await expect(service.getDeck(USER, { ...request, cursor })).rejects.toThrow(outage.error);

            const healed = base(seed);
            w.failingDetails = undefined;
            w.failingRatings = undefined;
            w.details = healed.details;
            const after = fakeService(w);
            const dealt = keysOf(cardsOf(page));
            let next = cursor;
            for (let calls = 0; next !== null && calls < 10; calls++) {
              const result = await after.service.getDeck(USER, { ...request, cursor: next });
              if (!result.ok) throw new Error(JSON.stringify(result.error));
              dealt.push(...keysOf(cardsOf(result.value)));
              next = (result.value as { nextCursor: string | null }).nextCursor;
            }
            expect(next).toBeNull();
            // Every title that clears the minimum, each once, and every title from the failed round on read again.
            expect(dealt.sort()).toEqual(pages.map((_, p) => `movie:${p * 20 + 3}`).sort());
            expect(after.calls.details.length).toBe(all.length - (round - 1) * POOL_QUOTA.single);
          });
        }
      }
    }
  });

  test("an outage on the last titles of every list never reads as the end of the deck (issue 70)", async () => {
    // Two lists of thirty share the quota of twenty, so round 3 takes the last ten of each.
    const movies = range("movie", 1, 30);
    const series = range("tv", 101, 30);
    const last = [...movies.slice(20), ...series.slice(20)].map(formatTitleKey);
    const split = (list: typeof movies) => [list.slice(0, 20), list.slice(20)];
    const w = world({
      lists: { "popular:movie": split(movies), "popular:tv": split(series) },
      ratings: new Map([
        [tt(1), { rating: 9, votes: 9_000 }],
        [tt(30), { rating: 9, votes: 9_000 }],
        [`${tt(130)}9`, { rating: 9, votes: 9_000 }],
      ]),
      failingDetails: new Set(last),
    });
    const request = { mode: "popular" as const, filters: { minImdbRating: 8 } };
    const { page, service } = await deck(w, request);
    expect(keysOf(cardsOf(page))).toEqual(["movie:1"]);
    const cursor = (page as { nextCursor: string | null }).nextCursor;
    expect(cursor).toBeTruthy();
    w.failingDetails = new Set();
    const healed = await service.getDeck(USER, { ...request, cursor });
    if (!healed.ok) throw new Error("expected ok");
    expect(healed.value).toMatchObject({ nextCursor: null });
    expect(keysOf(cardsOf(healed.value)).sort()).toEqual(["movie:30", "tv:130"]);
  });

  describe("why a page is empty (issue 70)", () => {
    const pages = Array.from({ length: 6 }, (_, p) => range("movie", p * 20 + 1, 20, TOP));
    const rated = (rating: number, votes = 90_000) => new Map(pages.flat().map((s) => [tt(s.tmdbId), { rating, votes }]));

    test("the minimum refused titles that fit otherwise: the page says so", async () => {
      const { page } = await deck(world({ lists: { "popular:movie": pages }, ratings: rated(6) }), moviesAt(8));
      expect(page).toMatchObject({ cards: [], emptiedByMinimum: true });
    });

    test("everything read was already sorted: the minimum is not blamed", async () => {
      const states = pages.flat().map((s): UserTitleState => ({ mediaType: "movie", tmdbId: s.tmdbId, status: "passed" }));
      const { page } = await deck(world({ lists: { "popular:movie": pages }, ratings: rated(9), states }), moviesAt(8));
      expect(page).toMatchObject({ cards: [], nextCursor: expect.any(String), emptiedByMinimum: false });
    });

    test("another rule refuses the titles whatever the minimum (top rated's vote floor): the minimum is not blamed", async () => {
      const { page } = await deck(world({ lists: { "top_rated:movie": pages }, ratings: rated(6, 10) }), { ...moviesAt(8), mode: "top_rated" });
      expect(page).toMatchObject({ cards: [], nextCursor: expect.any(String), emptiedByMinimum: false });
    });

    test("a page with cards is not empty", async () => {
      const { page } = await deck(world({ lists: { "popular:movie": pages }, ratings: rated(9) }), moviesAt(8));
      expect(page).toMatchObject({ emptiedByMinimum: false });
    });
  });

  test("a minimum that is not a number from 0 to 10 is a typed error, with no calls", async () => {
    const { service, calls } = fakeService(world());
    for (const minImdbRating of [11, -1, "7", Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = await service.getDeck(USER, { filters: { minImdbRating } } as never);
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_deck_query" } });
    }
    expect(calls.lists).toEqual([]);
  });
});

describe("getDeck: the bound on TMDB work", () => {
  test("the blend with both media types and every seed stays within the stated bound", async () => {
    const seeds = Array.from({ length: FOR_YOU_SEED_COUNT + 2 }, (_, i) => ({ mediaType: "movie" as const, tmdbId: 9000 + i }));
    const lists: FakeWorld["lists"] = {};
    for (const pool of ["popular", "deep_cuts", "top_rated"]) {
      for (const mt of ["movie", "tv"] as const) lists[`${pool}:${mt}`] = Array.from({ length: 10 }, (_, p) => range(mt, p * 20 + 1, 20, TOP));
    }
    for (const s of seeds) lists[`for_you:movie:${s.tmdbId}`] = Array.from({ length: 10 }, (_, p) => range("movie", 5000 + p * 20, 20));
    const w = world({ lists, seeds, ratedCount: 50 });
    const { calls } = await deck(w);
    const stats = calls.stats[0];
    expect(stats.listLookups).toBeLessThanOrEqual(MAX_PAGES_PER_STREAM * (3 * 2 + FOR_YOU_SEED_COUNT));
    expect(stats.detailLookups).toBeLessThanOrEqual(POOL_QUOTA.blend * 4);
    expect(new Set(calls.lists.filter((c) => c.stream.startsWith("for_you")).map((c) => c.stream)).size).toBe(FOR_YOU_SEED_COUNT);
  });
});

describe("getCard", () => {
  muteWarnings();

  const s = summary("movie", 603);
  const netflix = provider(8, "Netflix", 1);
  const apple = provider(2, "Apple TV", 5);
  const hulu = provider(15, "Hulu", 3);
  const base = () =>
    world({
      settings: { country: "US", providerIds: [15] },
      details: {
        "movie:603": detailsFor(s, {
          providersByCountry: {
            US: emptyCountry({ link: "https://tmdb.example/603", flatrate: [netflix, hulu], rent: [apple], buy: [apple] }),
          },
        }),
        "tv:603": null,
      },
      ratings: new Map([["tt0000603", { rating: 8.7, votes: 2_000_000 }]]),
      rows: { "movie:603": { status: "seen", rating: 4.5, review: "Great.", skipUntil: null } },
    });

  test("returns the full card with the user's status, so Search shows the same card", async () => {
    const { service } = fakeService(base());
    const result = await service.getCard(USER, { mediaType: "movie", tmdbId: 603 });
    if (!result.ok) throw new Error("expected ok");
    const card = result.value;
    expect(card).toMatchObject({
      mediaType: "movie",
      tmdbId: 603,
      title: "movie 603",
      year: 2020,
      genres: [{ id: 18, name: "Genre 18" }],
      runtimeMinutes: 120,
      numberOfSeasons: null,
      imdb: { kind: "rated", imdbId: "tt0000603", rating: 8.7, votes: 2_000_000 },
      synopsis: "About movie 603.",
      trailerYouTubeKey: "yt603",
      userState: { status: "seen", rating: 4.5, review: "Great." },
    });
    expect(known(card.streaming).link).toBe("https://tmdb.example/603");
    expect(known(card.streaming).onMyServices).toBe(true);
    expect(card.streaming.attribution).toEqual(JUSTWATCH_ATTRIBUTION);
    // Mine first, then other streaming services, then rent or buy only.
    expect(known(card.streaming).providers.map((p) => [p.name, p.isMine, p.offers])).toEqual([
      ["Hulu", true, ["subscription"]],
      ["Netflix", false, ["subscription"]],
      ["Apple TV", false, ["rent", "buy"]],
    ]);
    expect(known(card.streaming).providers[0].logoUrl).toBe("https://image.tmdb.org/t/p/w92/logo15.png");
  });

  test("an expired skip shows as no status, a live skip as skipped (the deck's rule, as in Search)", async () => {
    const expired = base();
    expired.rows["movie:603"] = { status: "skipped", rating: null, review: null, skipUntil: new Date(NOW.getTime() - 1000) };
    expect(await fakeService(expired).service.getCard(USER, { mediaType: "movie", tmdbId: 603 })).toMatchObject({ ok: true, value: { userState: null } });
    const live = base();
    const until = new Date(NOW.getTime() + 86_400_000);
    live.rows["movie:603"] = { status: "skipped", rating: null, review: null, skipUntil: until };
    expect(await fakeService(live).service.getCard(USER, { mediaType: "movie", tmdbId: 603 })).toMatchObject({
      ok: true,
      value: { userState: { status: "skipped", skipUntil: until } },
    });
  });

  test("a title TMDB does not know is unknown_title", async () => {
    const { service } = fakeService(base());
    expect(await service.getCard(USER, { mediaType: "tv", tmdbId: 603 })).toEqual({ ok: false, error: { code: "unknown_title" } });
  });

  test("a bad reference is invalid_title, with no TMDB call", async () => {
    const { service, calls } = fakeService(base());
    for (const ref of [{ mediaType: "person", tmdbId: 1 }, { mediaType: "movie", tmdbId: 0 }, null]) {
      const result = await service.getCard(USER, ref as never);
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_title" } });
    }
    expect(calls.details).toEqual([]);
  });

  test("no country listing: no providers, not on my services", async () => {
    const w = base();
    w.settings = { country: "DE", providerIds: [15] };
    const result = await fakeService(w).service.getCard(USER, { mediaType: "movie", tmdbId: 603 });
    if (!result.ok) throw new Error("expected ok");
    expect(result.value.streaming).toMatchObject({ kind: "known", country: "DE", providers: [], onMyServices: false, link: null });
  });

  test("availability unknown (issue 30): the card says unknown, with the JustWatch credit, not an empty provider list", async () => {
    const w = base();
    w.details["movie:603"] = detailsFor(s, { providersByCountry: null });
    const result = await fakeService(w).service.getCard(USER, { mediaType: "movie", tmdbId: 603 });
    if (!result.ok) throw new Error("expected ok");
    expect(result.value.streaming as unknown).toEqual({ kind: "unknown", country: "US", attribution: JUSTWATCH_ATTRIBUTION, providers: [] }); // providers: [] only for pre-#30 bundles, outside the type
  });

  test("IMDb: none without a mapping or a dataset row, unavailable when the lookup fails or the table is empty", async () => {
    const w = base();
    w.details["movie:603"] = detailsFor(s, { imdbId: null });
    expect((await fakeService(w).service.getCard(USER, { mediaType: "movie", tmdbId: 603 })) as unknown).toMatchObject({
      ok: true,
      value: { imdb: { kind: "none", imdbId: null } },
    });
    // The table is loaded (it holds another title's row), so a missing row means IMDb has no rating. That answer is cached.
    const w2 = base();
    w2.ratings = new Map([["tt0000001", { rating: 7, votes: 100 }]]);
    const { service: s2, calls: c2 } = fakeService(w2);
    for (let i = 0; i < 2; i++) {
      expect(await s2.getCard(USER, { mediaType: "movie", tmdbId: 603 })).toMatchObject({
        value: { imdb: { kind: "none", imdbId: "tt0000603" } },
      });
    }
    expect(c2.ratingProbes).toBe(1);
    // An empty table says nothing about IMDb. It is asked about again next time, so the first load shows at once.
    const w4 = base();
    w4.ratings = new Map();
    const { service: s4, calls: c4 } = fakeService(w4);
    expect(await s4.getCard(USER, { mediaType: "movie", tmdbId: 603 })).toMatchObject({
      value: { imdb: { kind: "unavailable", imdbId: "tt0000603" } },
    });
    w4.ratings.set("tt0000603", { rating: 8.7, votes: 2_000_000 });
    expect(await s4.getCard(USER, { mediaType: "movie", tmdbId: 603 })).toMatchObject({ value: { imdb: { kind: "rated" } } });
    expect(c4.ratingProbes).toBe(1);
    const w3 = base();
    w3.ratingsThrow = true;
    expect(await fakeService(w3).service.getCard(USER, { mediaType: "movie", tmdbId: 603 })).toMatchObject({
      value: { imdb: { kind: "unavailable", imdbId: "tt0000603" } },
    });
  });
});

describe("hiddenTitles", () => {
  // NOW is 2026-11-07T12:00:00Z (test-fakes).
  const states: UserTitleState[] = [
    { mediaType: "tv", tmdbId: 2734, status: "watchlist" },
    { mediaType: "movie", tmdbId: 2, status: "passed" },
    { mediaType: "movie", tmdbId: 3, status: "seen" },
    { mediaType: "movie", tmdbId: 4, status: "skipped", skipUntil: new Date("2026-11-21T12:00:00Z") },
    { mediaType: "movie", tmdbId: 5, status: "skipped", skipUntil: new Date("2026-11-01T00:00:00Z") },
  ];
  const ref = (mediaType: "movie" | "tv", tmdbId: number) => ({ mediaType, tmdbId });

  test("returns the titles on a list or skipped until later, by the deck's own rule", async () => {
    const { service, calls } = fakeService(world({ states }));
    const asked = [ref("tv", 2734), ref("movie", 2), ref("movie", 3), ref("movie", 4), ref("movie", 5), ref("movie", 6)];
    const result = await service.hiddenTitles(USER, asked);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    // movie:5's skip has expired (that is how the deck dealt it), and movie:6 has no row: both stay.
    expect(keysOf(result.value)).toEqual(["tv:2734", "movie:2", "movie:3", "movie:4"]);
    // One read, for exactly the titles asked about.
    expect(calls.stateLookups).toEqual([keysOf(asked)]);
  });

  test("keeps a movie and a series with the same TMDB ID apart", async () => {
    const { service } = fakeService(world({ states }));
    expect(await service.hiddenTitles(USER, [ref("movie", 2734), ref("tv", 2)])).toEqual({ ok: true, value: [] });
  });

  test("asks about each title once, and an empty list reads nothing", async () => {
    const { service, calls } = fakeService(world({ states }));
    const result = await service.hiddenTitles(USER, [ref("movie", 2), ref("movie", 2)]);
    expect(result.ok && keysOf(result.value)).toEqual(["movie:2"]);
    expect(await service.hiddenTitles(USER, [])).toEqual({ ok: true, value: [] });
    expect(calls.stateLookups).toEqual([["movie:2"]]);
  });

  test("refuses input that is not a short list of titles, before reading anything", async () => {
    const { service, calls } = fakeService(world({ states }));
    for (const bad of [null, "tv:2734", [{ mediaType: "film", tmdbId: 1 }], [{ mediaType: "tv", tmdbId: -1 }]]) {
      expect(await service.hiddenTitles(USER, bad)).toMatchObject({ ok: false, error: { code: "invalid_title" } });
    }
    const tooMany = Array.from({ length: MAX_HIDDEN_CHECK + 1 }, (_, i) => ref("movie", i + 1));
    expect(await service.hiddenTitles(USER, tooMany)).toMatchObject({ ok: false, error: { code: "invalid_title" } });
    expect(await service.hiddenTitles("", [ref("movie", 2)])).toMatchObject({ ok: false, error: { code: "invalid_user" } });
    expect(calls.stateLookups).toEqual([]);
  });

  test("passes only the identity on, not other fields the caller sent", async () => {
    const { service } = fakeService(world({ states }));
    const result = await service.hiddenTitles(USER, [{ mediaType: "movie", tmdbId: 2, status: "seen", extra: 1 }]);
    expect(result).toEqual({ ok: true, value: [{ mediaType: "movie", tmdbId: 2 }] });
  });
});

describe("getDeck: a fresh deal each new deck", () => {
  const request: DeckRequest = { mode: "popular", filters: { mediaTypes: ["movie"] } };
  const PAGE_SIZE = 4;
  /** A popular movie list of `pages` pages. Page n holds IDs (n - 1) * 100 + 1 and up, so an ID names its page. */
  const listOf = (pages: number) => Array.from({ length: pages }, (_, i) => range("movie", i * 100 + 1, PAGE_SIZE));
  const pageOfId = (tmdbId: number) => Math.floor(tmdbId / 100) + 1;
  const order = (seed: string) => seededFrontWeightedOrder(SHUFFLE_WINDOW_PAGES, seed, "pages|popular:movie", SHUFFLE_FRONT_BIAS);

  /** Pages a deck through to its end. Returns each page's cards and every list page read, in order. */
  async function dealAll(w: FakeWorld) {
    const { service, calls } = fakeService(w);
    const dealt: DeckPageCard[][] = [];
    let cursor: string | null = null;
    let guard = 0;
    do {
      const result = await service.getDeck(USER, { ...request, cursor });
      if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
      const page = result.value;
      if (page.kind !== "cards") throw new Error("expected cards");
      dealt.push(page.cards);
      cursor = page.nextCursor;
    } while (cursor !== null && ++guard < 100);
    expect(cursor).toBeNull();
    return { dealt, cards: dealt.flat(), pagesRead: calls.lists.map((c) => c.page), calls };
  }

  test("reads the window's pages in the seed's order, then the rest in TMDB's order, each page and title exactly once", async () => {
    const total = SHUFFLE_WINDOW_PAGES + 3;
    const { cards, pagesRead } = await dealAll(world({ lists: { "popular:movie": listOf(total) }, shuffleSeed: "s1" }));
    expect(pagesRead).toEqual([...order("s1"), total - 2, total - 1, total]);
    expect(pagesRead.slice(0, SHUFFLE_WINDOW_PAGES)).not.toEqual(Array.from({ length: SHUFFLE_WINDOW_PAGES }, (_, i) => i + 1));
    expect(new Set(keysOf(cards)).size).toBe(total * PAGE_SIZE);
    expect(cards).toHaveLength(total * PAGE_SIZE);
  });

  test("the same mode and filters open on a different run of cards each time", async () => {
    const w = world({ lists: { "popular:movie": listOf(SHUFFLE_WINDOW_PAGES) } });
    const openings = new Set<string>();
    const firstCards = new Set<string>();
    for (let i = 0; i < 40; i++) {
      w.shuffleSeed = `deal-${i}`;
      const cards = cardsOf((await deck(w, request)).page);
      openings.add(keysOf(cards).join(","));
      firstCards.add(keysOf(cards)[0]);
    }
    expect(openings.size).toBe(40);
    // Not only a new order of the same top titles: the opening card comes from all over the window.
    expect(new Set([...firstCards].map((k) => pageOfId(Number(k.split(":")[1])))).size).toBeGreaterThan(8);
  });

  test("the same seed is the same deck, page for page", async () => {
    const lists = { "popular:movie": listOf(SHUFFLE_WINDOW_PAGES + 2) };
    const a = await dealAll(world({ lists, shuffleSeed: "s1" }));
    const b = await dealAll(world({ lists, shuffleSeed: "s1" }));
    expect(b.dealt.map(keysOf)).toEqual(a.dealt.map(keysOf));
    const c = await dealAll(world({ lists, shuffleSeed: "s2" }));
    expect(keysOf(c.cards)).not.toEqual(keysOf(a.cards));
    expect(keysOf(c.cards).sort()).toEqual(keysOf(a.cards).sort());
  });

  test("a page's titles are dealt in the seed's order, not ranked", async () => {
    const w = world({ lists: { "popular:movie": [range("movie", 1, 20)] }, shuffleSeed: "s1" });
    const got = keysOf(cardsOf((await deck(w, request)).page));
    const ranked = range("movie", 1, 20).map((s) => `movie:${s.tmdbId}`);
    expect([...got].sort()).toEqual([...ranked].sort());
    expect(got).not.toEqual(ranked);
  });

  test("the cursor carries the seed, so one deck keeps its deal even when new decks would get another", async () => {
    const total = SHUFFLE_WINDOW_PAGES;
    const w = world({ lists: { "popular:movie": listOf(total) }, shuffleSeed: "s1" });
    const { service, calls } = fakeService(w);
    const first = await service.getDeck(USER, request);
    if (!first.ok || first.value.kind !== "cards") throw new Error("expected cards");
    const cursor = first.value.nextCursor!;
    const state = decodeCursor(cursor);
    if (typeof state === "string") throw new Error(state);
    expect(state.shuffleSeed).toBe("s1");

    w.shuffleSeed = "s2";
    const seen = new Set(keysOf(first.value.cards));
    let next: string | null = cursor;
    while (next !== null) {
      const result = await service.getDeck(USER, { ...request, cursor: next });
      if (!result.ok || result.value.kind !== "cards") throw new Error("expected cards");
      for (const key of keysOf(result.value.cards)) {
        expect(seen.has(key)).toBe(false);
        seen.add(key);
      }
      next = result.value.nextCursor;
    }
    expect(calls.lists.map((c) => c.page)).toEqual(order("s1"));
    expect(seen.size).toBe(total * PAGE_SIZE);
  });

  test("a short list: a first page past its end costs one extra lookup, then only pages that exist are read", async () => {
    // A seed whose order opens past page 2, with page 2 before page 1, so the test also sees the order kept.
    const seed = Array.from({ length: 500 }, (_, i) => `short-${i}`).find((s) => {
      const o = order(s);
      return o[0] > 2 && o.indexOf(2) < o.indexOf(1);
    })!;
    const { cards, pagesRead, dealt } = await dealAll(world({ lists: { "popular:movie": listOf(2) }, shuffleSeed: seed }));
    expect(pagesRead).toEqual([order(seed)[0], 2, 1]);
    expect(keysOf(cards).sort()).toEqual(keysOf([...range("movie", 1, PAGE_SIZE), ...range("movie", 101, PAGE_SIZE)]).sort());
    // One call: the miss, both real pages, and the end all fit the per-stream page budget.
    expect(dealt).toHaveLength(1);
  });

  test("a list with nothing in it is a finished deck, not a stuck one", async () => {
    const { page, calls } = await deck(world({ lists: { "popular:movie": [] }, shuffleSeed: "s1" }), request);
    expect(page).toEqual({ kind: "cards", cards: [], nextCursor: null, emptiedByMinimum: false });
    expect(calls.lists).toHaveLength(1);
  });

  test("a user who has sorted whole pages skips past them in the seed's order, within the page budget", async () => {
    const o = order("s1");
    const sorted = (page: number): UserTitleState[] =>
      range("movie", (page - 1) * 100 + 1, PAGE_SIZE).map((s) => ({ mediaType: "movie", tmdbId: s.tmdbId, status: "passed" }));
    const w = world({
      lists: { "popular:movie": listOf(SHUFFLE_WINDOW_PAGES) },
      states: [...sorted(o[0]), ...sorted(o[1])],
      shuffleSeed: "s1",
    });
    const { page, calls } = await deck(w, request);
    expect(calls.lists.map((c) => c.page)).toEqual(o.slice(0, MAX_PAGES_PER_STREAM));
    expect(new Set(cardsOf(page).map((c) => pageOfId(c.tmdbId)))).toEqual(new Set([o[2]]));
  });

  test("each stream gets its own page order from the one seed", async () => {
    const lists = { "popular:movie": listOf(SHUFFLE_WINDOW_PAGES), "popular:tv": Array.from({ length: SHUFFLE_WINDOW_PAGES }, (_, i) => range("tv", i * 100 + 1, PAGE_SIZE)) };
    let different = 0;
    for (const seed of ["a", "b", "c", "d", "e"]) {
      const { calls } = await deck(world({ lists, shuffleSeed: seed }), { mode: "popular" });
      const first = (stream: string) => calls.lists.find((c) => c.stream === stream)!.page;
      if (first("popular:movie") !== first("popular:tv")) different++;
    }
    expect(different).toBeGreaterThan(0);
  });

  test("with no seed maker given, every new deck gets its own random seed", async () => {
    const w = world({ lists: { "popular:movie": listOf(SHUFFLE_WINDOW_PAGES) }, randomSeeds: true });
    const { service } = fakeService(w);
    const seedsSeen = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const result = await service.getDeck(USER, request);
      if (!result.ok || result.value.kind !== "cards") throw new Error("expected cards");
      const state = decodeCursor(result.value.nextCursor);
      if (typeof state === "string") throw new Error(state);
      expect(isShuffleSeed(state.shuffleSeed)).toBe(true);
      seedsSeen.add(state.shuffleSeed!);
    }
    expect(seedsSeen.size).toBe(20);
  });

  test("a cursor from before the shuffle (no seed) continues its deck in ranked order", async () => {
    const w = world({ lists: { "popular:movie": listOf(4) }, shuffleSeed: "s1" });
    const { service, calls } = fakeService(w);
    const first = await service.getDeck(USER, request);
    if (!first.ok || first.value.kind !== "cards") throw new Error("expected cards");
    const context = decodeCursor(first.value.nextCursor);
    if (typeof context === "string") throw new Error(context);
    calls.lists.length = 0;
    const old = encodeCursor({ ...context, shuffleSeed: null, positions: new Map([["popular:movie", { page: 2, offset: 0 }]]) });
    expect(Buffer.from(old, "base64url").toString("utf8")).not.toContain('"r"');
    const result = await service.getDeck(USER, { ...request, cursor: old });
    if (!result.ok || result.value.kind !== "cards") throw new Error("expected cards");
    expect(calls.lists.map((c) => c.page)).toEqual([2, 3, 4]);
    expect(keysOf(result.value.cards)).toEqual(keysOf([2, 3, 4].flatMap((p) => range("movie", (p - 1) * 100 + 1, PAGE_SIZE))));
  });

  test("a cursor with a tampered seed is a typed error, with no calls", async () => {
    const { service, calls } = fakeService(world({ lists: { "popular:movie": listOf(4) }, shuffleSeed: "s1" }));
    const first = await service.getDeck(USER, request);
    if (!first.ok || first.value.kind !== "cards") throw new Error("expected cards");
    const body = JSON.parse(Buffer.from(first.value.nextCursor!, "base64url").toString("utf8"));
    calls.lists.length = 0;
    for (const r of ["", "a|b", "x".repeat(33), 7, null, { a: 1 }]) {
      const cursor = Buffer.from(JSON.stringify({ ...body, r }), "utf8").toString("base64url");
      expect(await service.getDeck(USER, { ...request, cursor })).toMatchObject({ ok: false, error: { code: "invalid_deck_query", message: "cursor is malformed" } });
    }
    expect(calls.lists).toHaveLength(0);
  });

  test("the blend and for you are shuffled too, and never deal a title twice", async () => {
    const seedsOf: FakeWorld["seeds"] = [{ mediaType: "movie", tmdbId: 9001 }];
    const lists = {
      "popular:movie": [range("movie", 1, 20)],
      "deep_cuts:movie": [range("movie", 101, 20)],
      "top_rated:movie": [range("movie", 201, 20, TOP)],
      "for_you:movie:9001": [range("movie", 301, 20)],
    };
    const filters: DeckFilters = { mediaTypes: ["movie"] };
    const runs = new Set<string>();
    for (const seed of ["a", "b", "c"]) {
      const { page } = await deck(world({ lists, seeds: seedsOf, ratedCount: FOR_YOU_MIN_RATINGS, shuffleSeed: seed }), { filters });
      const cards = cardsOf(page);
      expect(new Set(keysOf(cards)).size).toBe(cards.length);
      expect(new Set(cards.map((c) => c.source))).toEqual(new Set(["popular", "deep_cuts", "top_rated", "for_you"]));
      runs.add(keysOf(cards).join(","));
    }
    expect(runs.size).toBe(3);
  });

  test("a caller's shuffle seed names the deal: the same seed is the same first page, and the cursor carries it", async () => {
    const w = world({ lists: { "popular:movie": listOf(SHUFFLE_WINDOW_PAGES) }, randomSeeds: true });
    const { service } = fakeService(w);
    const first = async (shuffleSeed: string) => {
      const result = await service.getDeck(USER, { ...request, shuffleSeed });
      if (!result.ok || result.value.kind !== "cards") throw new Error("expected cards");
      return result.value;
    };
    const a = await first("mine");
    expect(keysOf((await first("mine")).cards)).toEqual(keysOf(a.cards));
    // The call reads its first three steps of the seed's page order (MAX_PAGES_PER_STREAM).
    expect(new Set(a.cards.map((c) => pageOfId(c.tmdbId)))).toEqual(new Set(order("mine").slice(0, 3)));
    const state = decodeCursor(a.nextCursor);
    if (typeof state === "string") throw new Error(state);
    expect(state.shuffleSeed).toBe("mine");
    // Beside a cursor the request's seed is ignored: the deck keeps its deal.
    const next = await service.getDeck(USER, { ...request, cursor: a.nextCursor, shuffleSeed: "other" });
    const again = await service.getDeck(USER, { ...request, cursor: a.nextCursor });
    expect(next).toEqual(again);
  });

  test("a bad shuffle seed in the request is a typed error, with no calls", async () => {
    const { service, calls } = fakeService(world({ lists: { "popular:movie": listOf(2) } }));
    for (const shuffleSeed of ["", "a|b", "x".repeat(33), 7, {}]) {
      const result = await service.getDeck(USER, { ...request, shuffleSeed } as never);
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_deck_query" } });
    }
    expect(calls.lists).toEqual([]);
  });

  test("a first page that fails asks for the same pages when the caller tries again with its seed", async () => {
    const w = world({ lists: { "popular:movie": listOf(SHUFFLE_WINDOW_PAGES) }, randomSeeds: true, failingLists: new Set(["popular:movie"]) });
    const { service, calls } = fakeService(w);
    await expect(service.getDeck(USER, { ...request, shuffleSeed: "retry" })).rejects.toThrow();
    const failedPages = calls.lists.map((c) => c.page);
    expect(failedPages[0]).toBe(order("retry")[0]);
    w.failingLists = new Set();
    calls.lists.length = 0;
    const result = await service.getDeck(USER, { ...request, shuffleSeed: "retry" });
    expect(result.ok).toBe(true);
    expect(calls.lists[0].page).toBe(order("retry")[0]);
  });

  test("a list TMDB refuses for good on its first shuffled page keeps its place, and the deck still deals", async () => {
    const lists = { "popular:movie": listOf(3), "deep_cuts:movie": [range("movie", 5001, 20)] };
    const w = world({ lists, shuffleSeed: "s1", refusedLists: new Set(["popular:movie"]) });
    const { page, calls } = await deck(w, { filters: { mediaTypes: ["movie"] } });
    const cards = cardsOf(page);
    expect(cards.length).toBeGreaterThan(0);
    expect(new Set(cards.map((c) => c.source))).toEqual(new Set(["deep_cuts"]));
    // Refused once, never asked again in the call.
    expect(calls.lists.filter((c) => c.stream === "popular:movie")).toHaveLength(1);
  });

  test("a minimum IMDb rating under a shuffle pages to the end and deals each passing title once", async () => {
    const tt = (id: number) => `tt${String(id).padStart(7, "0")}`;
    const pages = listOf(6);
    const passing = (id: number) => id % 100 === 2;
    const ratings = new Map(pages.flat().map((s) => [tt(s.tmdbId), { rating: passing(s.tmdbId) ? 8.5 : 6.5, votes: 9_000 }]));
    const { service } = fakeService(world({ lists: { "popular:movie": pages }, ratings, shuffleSeed: "s1" }));
    const dealt: string[] = [];
    const cursors = new Set<string>();
    let cursor: string | null = null;
    let calls = 0;
    do {
      const result = await service.getDeck(USER, { mode: "popular", filters: { mediaTypes: ["movie"], minImdbRating: 8 }, cursor });
      if (!result.ok || result.value.kind !== "cards") throw new Error("expected cards");
      dealt.push(...keysOf(result.value.cards));
      cursor = result.value.nextCursor;
      if (cursor) {
        expect(cursors.has(cursor)).toBe(false);
        cursors.add(cursor);
      }
    } while (cursor !== null && ++calls < 20);
    expect(cursor).toBeNull();
    expect([...dealt].sort()).toEqual(pages.flat().filter((s) => passing(s.tmdbId)).map(formatTitleKey).sort());
  });

  test("a for you list is shuffled in a narrow window: its first pages in a seeded order, then the rest in order", async () => {
    const seedTitles: FakeWorld["seeds"] = [{ mediaType: "movie", tmdbId: 9001 }];
    const lists = { "for_you:movie:9001": listOf(FOR_YOU_SHUFFLE_WINDOW_PAGES + 3) };
    const openings = new Set<number>();
    for (const shuffleSeed of ["a", "b", "c", "d", "e", "f", "g", "h"]) {
      const { service, calls } = fakeService(world({ lists, seeds: seedTitles, ratedCount: FOR_YOU_MIN_RATINGS, shuffleSeed }));
      let cursor: string | null = null;
      let guard = 0;
      do {
        const result = await service.getDeck(USER, { mode: "for_you", filters: { mediaTypes: ["movie"] }, cursor });
        if (!result.ok || result.value.kind !== "cards") throw new Error("expected cards");
        cursor = result.value.nextCursor;
      } while (cursor !== null && ++guard < 50);
      const read = calls.lists.map((c) => c.page).filter((p) => p <= lists["for_you:movie:9001"].length);
      const window = read.slice(0, FOR_YOU_SHUFFLE_WINDOW_PAGES);
      expect([...window].sort((x, y) => x - y)).toEqual([1, 2, 3]);
      expect(read.slice(FOR_YOU_SHUFFLE_WINDOW_PAGES)).toEqual([4, 5, 6]);
      openings.add(window[0]);
    }
    expect(openings.size).toBeGreaterThan(1);
  });
});
