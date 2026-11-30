import { afterEach, describe, expect, test } from "bun:test";
import type { TitleRecord } from "@/core/library";
import { cardSort, deckSeen, listsWatchlist, ratingEdit, readDeckResult, readListsResult } from "./title-saves";

const ROW: TitleRecord = {
  mediaType: "movie",
  tmdbId: 603,
  status: "seen",
  rating: 8,
  review: null,
  reviewVisibility: "private",
  skipUntil: null,
  createdAt: new Date("2026-10-01T12:00:00.000Z"),
  updatedAt: new Date("2026-10-03T08:30:15.123Z"),
};
const OUTCOME = { previous: null, current: ROW };
const overJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe("readDeckResult", () => {
  test("a saved answer comes back with its rows' dates as Dates", () => {
    const read = readDeckResult(overJson({ ok: true, outcome: OUTCOME }));
    expect(read).toEqual({ ok: true, outcome: OUTCOME });
  });

  test("a refusal keeps its words, its stale mark, the row now there, and an Undo's retry", () => {
    expect(readDeckResult({ ok: false, error: "Couldn't save. Try again." })).toEqual({ ok: false, error: "Couldn't save. Try again." });
    expect(readDeckResult(overJson({ ok: false, error: "Changed.", stale: true, current: ROW }))).toEqual({
      ok: false,
      error: "Changed.",
      stale: true,
      current: ROW,
    });
    expect(readDeckResult({ ok: false, error: "Changed.", stale: true, current: null })).toEqual({
      ok: false,
      error: "Changed.",
      stale: true,
      current: null,
    });
    expect(readDeckResult({ ok: false, error: "Couldn't undo. Try again.", retry: true })).toEqual({
      ok: false,
      error: "Couldn't undo. Try again.",
      retry: true,
    });
  });

  test.each([
    ["nothing", undefined],
    ["null", null],
    ["text", "ok"],
    ["an empty object", {}],
    ["saved with no outcome", { ok: true }],
    ["saved with an outcome it cannot read", { ok: true, outcome: { previous: null, current: { status: "seen" } } }],
    ["the Lists shape", { ok: true, value: OUTCOME }],
    ["a refusal with no words", { ok: false }],
    ["a refusal whose words are not text", { ok: false, error: 5 }],
  ])("%s is no answer", (_name, answer) => {
    expect(readDeckResult(answer)).toBeUndefined();
  });
});

describe("readListsResult", () => {
  test("a saved answer and a refusal read back", () => {
    expect(readListsResult(overJson({ ok: true, value: OUTCOME }))).toEqual({ ok: true, value: OUTCOME });
    expect(readListsResult(overJson({ ok: false, error: "Changed.", stale: true, current: ROW }))).toEqual({
      ok: false,
      error: "Changed.",
      stale: true,
      current: ROW,
    });
  });

  test("the deck's shape, or a saved answer with nothing in it, is no answer", () => {
    expect(readListsResult(overJson({ ok: true, outcome: OUTCOME }))).toBeUndefined();
    expect(readListsResult({ ok: true })).toBeUndefined();
    expect(readListsResult(null)).toBeUndefined();
  });
});

describe("sending", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  /** A fetch that records each request and answers when the test says. */
  function stubFetch() {
    const sent: { url: string; body: unknown; answer: (body: unknown) => Promise<void>; drop: () => Promise<void> }[] = [];
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        sent.push({
          url: String(input),
          body: JSON.parse(String(init?.body)),
          answer: async (body) => {
            resolve(Response.json(body));
            await ticks();
          },
          drop: async () => {
            reject(new TypeError("Failed to fetch"));
            await ticks();
          },
        });
      })) as typeof fetch;
    return sent;
  }
  async function ticks() {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  }

  test("two saves for one title leave in the order made, the second when the first has an answer", async () => {
    const sent = stubFetch();
    const title = { mediaType: "movie", tmdbId: 9001 } as const;
    const first = cardSort("pass", title).send();
    const second = deckSeen(title, 8, null).send();
    await ticks();
    expect(sent.map((s) => s.url)).toEqual(["/api/title/sort"]);
    await sent[0].answer({ ok: true, outcome: OUTCOME });
    expect(sent.map((s) => s.url)).toEqual(["/api/title/sort", "/api/deck/seen"]);
    await sent[1].answer({ ok: false, error: "Changed.", stale: true, current: null });
    expect(await first).toEqual({ ok: true, outcome: OUTCOME });
    expect(await second).toEqual({ ok: false, error: "Changed.", stale: true, current: null });
  });

  test("the same id as a movie and as a series are two titles, sent together", async () => {
    const sent = stubFetch();
    const movie = listsWatchlist({ mediaType: "movie", tmdbId: 9002 }).send();
    const series = listsWatchlist({ mediaType: "tv", tmdbId: 9002 }).send();
    expect(sent).toHaveLength(2);
    await sent[0].answer({ ok: true, value: OUTCOME });
    await sent[1].answer({ ok: true, value: OUTCOME });
    await Promise.all([movie, series]);
  });

  test("a dropped connection, or an answer it cannot read, resolves as null and lets the next save leave", async () => {
    const sent = stubFetch();
    const title = { mediaType: "movie", tmdbId: 9003 } as const;
    const first = listsWatchlist(title).send();
    const second = listsWatchlist(title).send();
    const third = listsWatchlist(title).send();
    await sent[0].drop();
    expect(await first).toBeNull();
    expect(sent).toHaveLength(2);
    await sent[1].answer({ ok: true });
    expect(await second).toBeNull();
    await sent[2].answer({ ok: true, value: OUTCOME });
    expect(await third).toEqual({ ok: true, value: OUTCOME });
  });

  test("a signature names the route and everything sent, so only the very same save matches", () => {
    const title = { mediaType: "movie", tmdbId: 9004 } as const;
    const shown = { rating: 7, review: null };
    expect(ratingEdit(title, 8, "Good.", shown).signature).toBe(ratingEdit(title, 8, "Good.", shown).signature);
    expect(ratingEdit(title, 8, "Good.", shown).signature).not.toBe(ratingEdit(title, 8, "Good!", shown).signature);
    expect(ratingEdit(title, 8, "Good.", shown).signature).not.toBe(ratingEdit(title, 8.5, "Good.", shown).signature);
    expect(cardSort("pass", title).signature).not.toBe(cardSort("skip", title).signature);
  });
});
