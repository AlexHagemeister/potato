import { afterEach, describe, expect, test } from "bun:test";
import type { TitleRecord } from "@/core/library";
import { sortTap } from "@/core/sort-tap";
import type { TitleId } from "@/core/types";
import {
  cardSort,
  editSheet,
  isRowAsked,
  listsSeenSheet,
  listsWatchlist,
  readDeckResult,
  readListsResult,
  seenSheet,
  sendWaitingSaves,
} from "./title-saves";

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
/** A title card's button, tapped with nothing kept from an earlier tap. */
const card = (kind: "pass" | "skip" | "watchlist", title: TitleId) => cardSort(sortTap(null, kind), title);
/** The server's own fault: the save may have landed or not. */
const FAULT = { ok: false, error: "Couldn't save. Try again.", retry: true } as const;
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

  test("an Undo stopped by the server's own fault reads back with retry, and only a true retry counts (issue 212)", () => {
    expect(readListsResult(overJson({ ok: false, error: "Couldn't save. Try again.", retry: true }))).toEqual({
      ok: false,
      error: "Couldn't save. Try again.",
      retry: true,
    });
    expect(readListsResult(overJson({ ok: false, error: "No.", retry: "yes" }))).toEqual({ ok: false, error: "No." });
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
    const first = card("pass", title).send();
    const second = seenSheet(title).save(8, "").send();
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
    const edit = editSheet(title, shown);
    expect(edit.save(8, "Good.").signature).toBe(edit.save(8, "Good.").signature);
    expect(edit.save(8, "Good.").signature).not.toBe(edit.save(8, "Good!").signature);
    expect(edit.save(8, "Good.").signature).not.toBe(edit.save(8.5, "Good.").signature);
    expect(edit.save(8, "Good.").signature).not.toBe(editSheet(title, { rating: 6, review: null }).save(8, "Good.").signature);
    expect(card("pass", title).signature).not.toBe(card("skip", title).signature);
    expect(card("pass", title).key).toBe("movie:9004");
  });

  const at = (iso: string) => new Date(iso);
  const row = (status: TitleRecord["status"], updatedAt: string, rating: number | null = null, review: string | null = null): TitleRecord => ({
    ...ROW,
    tmdbId: 9100,
    status,
    rating,
    review,
    updatedAt: at(updatedAt),
  });

  // A title card's Pass, Skip, Watchlist replace whatever row is there. One sent ahead of an older save as the page
  // was hidden is sent once more after it, so the last tap is what the title ends on.
  describe("a card sort the page sent ahead of an older one", () => {
    const title = { mediaType: "movie", tmdbId: 9100 } as const;
    const NONE = row("skipped", "2026-10-01T00:00:00.000Z");
    const WATCHLIST = row("watchlist", "2026-10-03T00:00:01.000Z");
    const PASSED = row("passed", "2026-10-03T00:00:02.000Z");
    const PASSED_AGAIN = row("passed", "2026-10-03T00:00:04.000Z");
    const idOf = (request: { body: unknown }) => (request.body as { writeId: string }).writeId;

    test("is sent again once the older one has ended, and its Undo goes back to the row from before the tap", async () => {
      const sent = stubFetch();
      const watchlist = card("watchlist", title).send();
      const pass = card("pass", title).send();
      await ticks();
      expect(sent).toHaveLength(1);
      sendWaitingSaves();
      expect(sent.map((s) => (s.body as { kind: string }).kind)).toEqual(["watchlist", "pass"]);
      // The Pass lands first, then the older Watchlist lands on top of it.
      await sent[1].answer({ ok: true, outcome: { previous: NONE, current: PASSED } });
      const late = { ...WATCHLIST, updatedAt: at("2026-10-03T00:00:03.000Z") };
      await sent[0].answer({ ok: true, outcome: { previous: PASSED, current: late } });
      expect(await watchlist).toEqual({ ok: true, outcome: { previous: PASSED, current: late } });
      expect(sent.map((s) => (s.body as { kind: string }).kind)).toEqual(["watchlist", "pass", "pass"]);
      // The id it left with is spent: core finds the Watchlist row, not the Pass's own, so the Pass goes with a new id.
      expect(idOf(sent[2])).toBe(idOf(sent[1]));
      await sent[2].answer({ ok: false, error: "Changed.", stale: true, current: late });
      expect(idOf(sent[3])).not.toBe(idOf(sent[1]));
      await sent[3].answer({ ok: true, outcome: { previous: late, current: PASSED_AGAIN } });
      expect(await pass).toEqual({ ok: true, outcome: { previous: late, current: PASSED_AGAIN } });
    });

    test("when the second send found its own first row, the answer keeps the first one's previous row", async () => {
      const sent = stubFetch();
      const watchlist = card("watchlist", title).send();
      const pass = card("pass", title).send();
      sendWaitingSaves();
      // In order after all: Watchlist, then Pass.
      await sent[0].answer({ ok: true, outcome: { previous: NONE, current: WATCHLIST } });
      await sent[1].answer({ ok: true, outcome: { previous: WATCHLIST, current: PASSED } });
      // The same id: core answers with the first Pass, and writes nothing.
      expect(idOf(sent[2])).toBe(idOf(sent[1]));
      await sent[2].answer({ ok: true, outcome: { previous: WATCHLIST, current: PASSED } });
      await watchlist;
      expect(await pass).toEqual({ ok: true, outcome: { previous: WATCHLIST, current: PASSED } });
      expect(sent).toHaveLength(3);
    });

    test("is not sent again when it was refused, or when the page was never hidden", async () => {
      const sent = stubFetch();
      const watchlist = card("watchlist", title).send();
      const pass = card("pass", title).send();
      sendWaitingSaves();
      await sent[1].answer({ ok: false, error: "Changed.", stale: true, current: null });
      await sent[0].answer({ ok: true, outcome: { previous: NONE, current: WATCHLIST } });
      await Promise.all([watchlist, pass]);
      expect(sent).toHaveLength(2);

      const first = card("watchlist", title).send();
      const second = card("pass", title).send();
      await sent[2].answer({ ok: true, outcome: { previous: NONE, current: WATCHLIST } });
      await sent[3].answer({ ok: true, outcome: { previous: WATCHLIST, current: PASSED } });
      await Promise.all([first, second]);
      expect(sent).toHaveLength(4);
    });
  });

  test("a title card's button tapped again names the same tap: same signature, same write id", async () => {
    const sent = stubFetch();
    const title = { mediaType: "movie", tmdbId: 9109 } as const;
    const tap = sortTap(null, "skip" as const);
    const first = cardSort(tap, title);
    expect(cardSort(sortTap(tap, "skip"), title).signature).toBe(first.signature);
    const lost = first.send();
    await sent[0].answer(FAULT);
    expect(await lost).toEqual(FAULT);
    void cardSort(sortTap(tap, "skip"), title).send();
    expect(sent[1].body).toEqual(sent[0].body);
    expect(sent[0].body).toEqual({ kind: "skip", title, writeId: expect.any(String) });
    await sent[1].answer({ ok: true, outcome: OUTCOME });
  });

  // A rating sheet gives its Save button back when a save has no answer in time (issue 41), so one sheet can save
  // twice. The second save is judged against what the first one left, not the title as the sheet opened on it.
  describe("a rating sheet's second Save", () => {
    /** The ways a Save that landed can go unanswered: its answer lost, or the server's own fault after the write. */
    const LOST = [
      ["answer lost", "drop"],
      ["server fault", "fault"],
    ] as const;
    const SEEN_7 = row("seen", "2026-10-03T00:00:01.000Z", 7, null);
    const SEEN_9 = row("seen", "2026-10-03T00:00:02.000Z", 9, "Better on a second look.");
    const WATCHLIST = row("watchlist", "2026-10-02T00:00:00.000Z");

    test("Seen it: tapped while the first is on its way, it leaves as an edit of the row the first one left", async () => {
      const sent = stubFetch();
      const title = { mediaType: "movie", tmdbId: 9101 } as const;
      const sheet = seenSheet(title);
      const first = sheet.save(7, "").send();
      const second = sheet.save(9, "Better on a second look.").send();
      await ticks();
      expect(sent).toHaveLength(1);
      expect(sent[0].body).toEqual({ title, rating: 7, review: null, writeId: expect.any(String) });
      await sent[0].answer({ ok: true, outcome: { previous: WATCHLIST, current: SEEN_7 } });
      expect(sent[1].url).toBe("/api/lists/rating");
      expect(sent[1].body).toEqual({ title, rating: 9, review: "Better on a second look.", shown: { rating: 7, review: null } });
      await sent[1].answer({ ok: true, value: { previous: SEEN_7, current: SEEN_9 } });
      expect(await first).toEqual({ ok: true, outcome: { previous: WATCHLIST, current: SEEN_7 } });
      // In the deck's shape, and its Undo goes back to the row from before the sheet.
      expect(await second).toEqual({ ok: true, outcome: { previous: WATCHLIST, current: SEEN_9 } });
    });

    test("Seen it on a Discover card: the first Save carries the deck, and the edit after it carries none (issue 284)", async () => {
      const sent = stubFetch();
      const title = { mediaType: "movie", tmdbId: 9107 } as const;
      const deck = { mode: "blend", source: "for_you" } as const;
      const sheet = seenSheet(title, deck);
      const first = sheet.save(7, "").send();
      await ticks();
      expect(sent[0].body).toEqual({ title, rating: 7, review: null, deck, writeId: expect.any(String) });
      await sent[0].answer({ ok: true, outcome: { previous: null, current: SEEN_7 } });
      await first;
      const second = sheet.save(9, "Better on a second look.").send();
      expect(sent[1].url).toBe("/api/lists/rating");
      expect(sent[1].body).not.toHaveProperty("deck");
      await sent[1].answer({ ok: true, value: { previous: SEEN_7, current: SEEN_9 } });
      expect(await second).toEqual({ ok: true, outcome: { previous: null, current: SEEN_9 } });
    });

    test("Lists: after the first landed late, the next Save is an edit of what it left", async () => {
      const sent = stubFetch();
      const title = { mediaType: "movie", tmdbId: 9102 } as const;
      const sheet = listsSeenSheet(title);
      const first = sheet.save(7, "").send();
      await sent[0].answer({ ok: true, value: { previous: WATCHLIST, current: SEEN_7 } });
      await first;
      const second = sheet.save(9, "Better on a second look.").send();
      expect(sent[1].url).toBe("/api/lists/rating");
      expect((sent[1].body as { shown: unknown }).shown).toEqual({ rating: 7, review: null });
      await sent[1].answer({ ok: true, value: { previous: SEEN_7, current: SEEN_9 } });
      expect(await second).toEqual({ ok: true, value: { previous: WATCHLIST, current: SEEN_9 } });
    });

    test("Edit rating: the second edit names the rating the first one left, and a third the second's", async () => {
      const sent = stubFetch();
      const title = { mediaType: "movie", tmdbId: 9103 } as const;
      const sheet = editSheet(title, { rating: 5, review: "Fine." });
      const OPENED = row("seen", "2026-10-02T00:00:00.000Z", 5, "Fine.");
      void sheet.save(7, "").send();
      void sheet.save(9, "Better on a second look.").send();
      const third = sheet.save(9.5, "Better on a second look.").send();
      expect((sent[0].body as { shown: unknown }).shown).toEqual({ rating: 5, review: "Fine." });
      await sent[0].answer({ ok: true, value: { previous: OPENED, current: SEEN_7 } });
      expect((sent[1].body as { shown: unknown }).shown).toEqual({ rating: 7, review: null });
      await sent[1].answer({ ok: true, value: { previous: SEEN_7, current: SEEN_9 } });
      expect((sent[2].body as { shown: unknown }).shown).toEqual({ rating: 9, review: "Better on a second look." });
      const last = { ...SEEN_9, rating: 9.5 };
      await sent[2].answer({ ok: true, value: { previous: SEEN_9, current: last } });
      expect(await third).toEqual({ ok: true, value: { previous: OPENED, current: last } });
    });

    test("a first save that was refused changes nothing: the second is judged against the title as the sheet opened on it", async () => {
      const sent = stubFetch();
      const title = { mediaType: "movie", tmdbId: 9104 } as const;
      const sheet = seenSheet(title);
      const first = sheet.save(7, "").send();
      const second = sheet.save(9, "").send();
      await sent[0].answer({ ok: false, error: "Couldn't save. Try again." });
      expect(sent[1].url).toBe("/api/deck/seen");
      // With a new write id: the first had an answer, so its id is spent.
      expect(sent[1].body).toEqual({ title, rating: 9, review: null, writeId: expect.any(String) });
      expect((sent[1].body as { writeId: string }).writeId).not.toBe((sent[0].body as { writeId: string }).writeId);
      await sent[1].answer({ ok: true, outcome: { previous: WATCHLIST, current: { ...SEEN_9, review: null } } });
      expect((await first)?.ok).toBe(false);
      expect((await second)?.ok).toBe(true);
    });

    test("a first save with no answer that did land: the second, refused over this page's own row, is sent once more as an edit of it", async () => {
      const sent = stubFetch();
      const title = { mediaType: "movie", tmdbId: 9105 } as const;
      const sheet = seenSheet(title);
      const first = sheet.save(7, "").send();
      await sent[0].drop();
      expect(await first).toBeNull();
      const second = sheet.save(9, "Better on a second look.").send();
      expect(sent[1].url).toBe("/api/deck/seen");
      await sent[1].answer({ ok: false, error: "Not saved: this title was marked Seen since you opened this, and its rating stays.", stale: true, current: SEEN_7 });
      expect(sent[2].url).toBe("/api/lists/rating");
      expect(sent[2].body).toEqual({ title, rating: 9, review: "Better on a second look.", shown: { rating: 7, review: null } });
      await sent[2].answer({ ok: true, value: { previous: SEEN_7, current: SEEN_9 } });
      expect(await second).toEqual({ ok: true, outcome: { previous: SEEN_7, current: SEEN_9 } });
    });

    test("refused over a rating this page never asked for, the refusal stands and nothing more is sent", async () => {
      const sent = stubFetch();
      const title = { mediaType: "movie", tmdbId: 9106 } as const;
      const sheet = seenSheet(title);
      const first = sheet.save(7, "").send();
      await sent[0].drop();
      await first;
      const second = sheet.save(9, "").send();
      const elsewhere = { ...SEEN_7, rating: 3 };
      const refusal = { ok: false as const, error: "Not saved: this title was marked Seen since you opened this, and its rating stays.", stale: true, current: elsewhere };
      await sent[1].answer(refusal);
      expect(await second).toEqual(refusal);
      expect(sent).toHaveLength(2);
    });

    test("a first Save of a sheet refused as stale is never sent again: nothing on this page asked for that row", async () => {
      const sent = stubFetch();
      const title = { mediaType: "movie", tmdbId: 9108 } as const;
      const only = seenSheet(title).save(7, "").send();
      await sent[0].answer({ ok: false, error: "Changed.", stale: true, current: SEEN_7 });
      expect((await only)?.ok).toBe(false);
      expect(sent).toHaveLength(1);
    });

    // Issue 366: a first Save that landed with no answer. Sent again with the sheet's write id, core answers with
    // that Save's own answer, so the sheet's Undo goes back to the row from before it. A fake server plays core.
    describe.each([
      ["Lists", (title: TitleId) => listsSeenSheet(title), "/api/lists/seen", WATCHLIST],
      ["Seen it", (title: TitleId) => seenSheet(title), "/api/deck/seen", null],
    ] as const)("%s: a first Save that landed with no answer", (_name, open, path, opened) => {
      /** Core, for one title: a first save writes from `opened` and marks the row with its write id. */
      function fakeCore(sent: ReturnType<typeof stubFetch>) {
        let now: TitleRecord | null = opened;
        let mark: { writeId: string; previous: TitleRecord | null } | null = null;
        /** Write ids claimed (title_writes): a claimed id writes nothing again. */
        const claimed = new Set<string>();
        let seq = 0;
        const seen = (rating: number, review: string | null) => row("seen", `2026-10-04T00:00:${String(++seq).padStart(2, "0")}.000Z`, rating, review);
        const stored = (review: string | null) => (review === null || review.trim() === "" ? null : review);
        const respond = async (i: number, how: "answer" | "drop" | "fault" | "release fails" = "answer") => {
          const { url, body } = sent[i];
          const b = body as { rating: number; review: string | null; writeId?: string; shown?: { rating: number; review: string | null } };
          type Answer = { ok: true; outcome: { previous: TitleRecord | null; current: TitleRecord | null } } | { ok: false; error: string; stale?: true; retry?: true; current?: TitleRecord | null };
          let answer: Answer;
          if (url === path && b.writeId && claimed.has(b.writeId)) {
            // writeIdTaken: the first send's answer while the row is still its own, else a refusal.
            answer = mark?.writeId === b.writeId ? { ok: true, outcome: { previous: mark.previous, current: now } } : { ok: false, error: "Changed.", stale: true, current: now };
          } else if (url === path && now?.status !== "seen") {
            const previous = now;
            now = seen(b.rating, stored(b.review));
            mark = b.writeId ? { writeId: b.writeId, previous } : null;
            if (b.writeId) claimed.add(b.writeId);
            answer = { ok: true, outcome: { previous, current: now } };
          } else if (url === path) {
            // Refused by the guard: the claim is given back, unless that release fails (the route's outage answer).
            if (how === "release fails" && b.writeId) claimed.add(b.writeId);
            answer = how === "release fails" ? FAULT : { ok: false, error: "Already Seen.", stale: true, current: now };
          } else if (now?.status === "seen" && b.shown?.rating === now.rating && b.shown.review === now.review) {
            const previous = now;
            if (b.rating !== now.rating || stored(b.review) !== now.review) {
              now = seen(b.rating, stored(b.review));
              mark = null;
            }
            answer = { ok: true, outcome: { previous, current: now } };
          } else {
            answer = { ok: false, error: "Changed.", stale: true, current: now };
          }
          if (how === "drop") return sent[i].drop();
          if (how === "fault") return sent[i].answer(FAULT);
          return sent[i].answer(path === "/api/lists/seen" || url !== path ? toLists(answer) : answer);
        };
        return Object.assign(respond, {
          /** An Undo by outcome: the row from before, and no mark. */
          undo(previous: TitleRecord | null) {
            now = previous;
            mark = null;
          },
          /** Another write on the title: a rating edit, a removal, a move. It clears the mark. */
          write(row: TitleRecord | null) {
            now = row;
            mark = null;
          },
        });
      }
      const toLists = (a: { ok: boolean; outcome?: unknown }) => (a.ok ? { ok: true, value: a.outcome } : a);
      const outcomeOf = (r: unknown) => {
        const a = r as { ok: boolean; outcome?: { previous: unknown; current: unknown }; value?: { previous: unknown; current: unknown } };
        return a.outcome ?? a.value;
      };

      test.each(LOST)("the second Save, with the same rating, gets the first one's answer, and its Undo goes back to before the sheet (%s)", async (_how, lost) => {
        const sent = stubFetch();
        const title = { mediaType: "movie", tmdbId: (path === "/api/lists/seen" ? 9110 : 9111) + (lost === "fault" ? 100 : 0) } as const;
        const core = fakeCore(sent);
        const sheet = open(title);
        const first = sheet.save(7, "").send();
        await core(0, lost);
        expect((await first)?.ok ?? false).toBe(false);
        const second = sheet.save(7, "").send();
        await core(1);
        expect(sent).toHaveLength(2);
        const outcome = outcomeOf(await second);
        expect(outcome?.previous).toEqual(opened);
        expect(outcome?.current).toMatchObject({ status: "seen", rating: 7 });
      });

      test.each(LOST)("the second Save, with another rating, is an edit of what the first left, and its Undo goes back to before the sheet (%s)", async (_how, lost) => {
        const sent = stubFetch();
        const title = { mediaType: "movie", tmdbId: (path === "/api/lists/seen" ? 9112 : 9113) + (lost === "fault" ? 100 : 0) } as const;
        const core = fakeCore(sent);
        const sheet = open(title);
        const first = sheet.save(7, "").send();
        await core(0, lost);
        await first;
        const second = sheet.save(9, "Better on a second look.").send();
        await core(1);
        expect(sent[2].url).toBe("/api/lists/rating");
        expect((sent[2].body as { shown: unknown }).shown).toEqual({ rating: 7, review: null });
        await core(2);
        const outcome = outcomeOf(await second);
        expect(outcome?.previous).toEqual(opened);
        expect(outcome?.current).toMatchObject({ status: "seen", rating: 9, review: "Better on a second look." });
      });

      test.each(LOST)("a sheet opened again sends the unanswered Save's write id, so its Undo goes back to before the first sheet (%s)", async (_how, lost) => {
        const sent = stubFetch();
        const title = { mediaType: "movie", tmdbId: (path === "/api/lists/seen" ? 9116 : 9117) + (lost === "fault" ? 100 : 0) } as const;
        const core = fakeCore(sent);
        const first = open(title).save(7, "").send();
        await core(0, lost);
        await first;
        const again = open(title).save(7, "").send();
        expect((sent[1].body as { writeId: string }).writeId).toBe((sent[0].body as { writeId: string }).writeId);
        await core(1);
        expect(sent).toHaveLength(2);
        expect(outcomeOf(await again)?.previous).toEqual(opened);
      });

      test.each(LOST)("after a lost answer, Save again, and Undo, a new sheet on the title saves with a write id of its own (%s)", async (_how, lost) => {
        const sent = stubFetch();
        const title = { mediaType: "movie", tmdbId: (path === "/api/lists/seen" ? 9120 : 9121) + (lost === "fault" ? 100 : 0) } as const;
        const core = fakeCore(sent);
        const sheet = open(title);
        const first = sheet.save(7, "").send();
        await core(0, lost);
        await first;
        const second = sheet.save(7, "").send();
        await core(1);
        core.undo(outcomeOf(await second)!.previous as TitleRecord | null);
        const again = open(title).save(5, "").send();
        await ticks();
        expect((sent[2].body as { writeId: string }).writeId).not.toBe((sent[0].body as { writeId: string }).writeId);
        await core(2);
        expect(sent).toHaveLength(3);
        const outcome = outcomeOf(await again);
        expect(outcome?.previous).toEqual(opened);
        expect(outcome?.current).toMatchObject({ status: "seen", rating: 5 });
      });

      test.each(LOST)("a lost Save whose row another write has changed since: a new sheet's Save still saves (%s)", async (_how, lost) => {
        const sent = stubFetch();
        const title = { mediaType: "movie", tmdbId: (path === "/api/lists/seen" ? 9122 : 9123) + (lost === "fault" ? 100 : 0) } as const;
        const core = fakeCore(sent);
        const first = open(title).save(7, "").send();
        await core(0, lost);
        await first;
        // The rating removed (or the title moved back) elsewhere on the page: the row is as it was, with no mark.
        core.write(opened);
        const again = open(title).save(5, "").send();
        await core(1);
        await ticks();
        if (sent.length > 2) await core(2);
        const outcome = outcomeOf(await again);
        expect(outcome?.previous).toEqual(opened);
        expect(outcome?.current).toMatchObject({ status: "seen", rating: 5 });
      });

      test("a refused Save whose write id the server could not give back: the next is refused, and the one after takes a new id", async () => {
        const sent = stubFetch();
        const title = { mediaType: "movie", tmdbId: path === "/api/lists/seen" ? 9124 : 9125 } as const;
        const core = fakeCore(sent);
        core.write(row("seen", "2026-10-03T12:00:00.000Z", 3, null));
        const sheet = open(title);
        const first = sheet.save(7, "").send();
        await core(0, "release fails");
        expect((await first)?.ok).toBe(false);
        // The title is allowed again (the other rating removed). The fault may have followed a write, so the next Save
        // names it, and only its refusal shows it did not.
        core.write(opened);
        const second = sheet.save(7, "").send();
        await core(1);
        expect((await second)?.ok).toBe(false);
        expect(sent).toHaveLength(2);
        const third = sheet.save(7, "").send();
        await ticks();
        expect((sent[2].body as { writeId: string }).writeId).not.toBe((sent[0].body as { writeId: string }).writeId);
        await core(2);
        expect(outcomeOf(await third)?.current).toMatchObject({ status: "seen", rating: 7 });
      });

      test.each(LOST)("a first Save that reaches core after a later one the hidden page sent ahead of it never writes over it (%s)", async (_how, lost) => {
        const sent = stubFetch();
        const title = { mediaType: "movie", tmdbId: (path === "/api/lists/seen" ? 9114 : 9115) + (lost === "fault" ? 100 : 0) } as const;
        const core = fakeCore(sent);
        const sheet = open(title);
        const first = sheet.save(7, "").send();
        const second = sheet.save(9, "").send();
        sendWaitingSaves();
        // The later Save lands first, and its answer is lost. The first gets the later one's answer, and stops there.
        await core(1, lost);
        await core(0);
        expect(sent).toHaveLength(2);
        expect((await second)?.ok ?? false).toBe(false);
        const outcome = outcomeOf(await first);
        expect(outcome?.previous).toEqual(opened);
        expect(outcome?.current).toMatchObject({ rating: 9 });
      });
    });

    // Issue 368: the same for Edit rating. Its first Save is an edit of the row the sheet opened with, sent with the
    // sheet's write id. A fake server plays core's updateRatingReview: a new id is claimed and marks the row with the
    // row it replaced; the same id again on a row that is not as shown is the first send's answer, and writes
    // nothing; on the row as shown it is an edit that keeps the mark (issue 337).
    describe("Edit rating: a first Save that landed with no answer", () => {
      const OPENED = row("seen", "2026-10-02T00:00:00.000Z", 5, "Fine.");
      function fakeCore(sent: ReturnType<typeof stubFetch>) {
        let now: TitleRecord = OPENED;
        let mark: { writeId: string; previous: TitleRecord } | null = null;
        const claimed = new Set<string>();
        let seq = 0;
        const stored = (review: string | null) => (review === null || review.trim() === "" ? null : review);
        return async (i: number, how: "answer" | "drop" | "fault" = "answer") => {
          const b = sent[i].body as { rating: number; review: string; shown: { rating: number; review: string | null }; writeId?: string };
          expect(sent[i].url).toBe("/api/lists/rating");
          const asShown = b.shown.rating === now.rating && b.shown.review === now.review;
          const replay = b.writeId !== undefined && mark?.writeId === b.writeId && !asShown;
          const stale = { ok: false, error: "Changed.", stale: true, current: now };
          let answer: unknown;
          if (b.rating === b.shown.rating && stored(b.review) === b.shown.review) {
            // Changes nothing: writes and claims nothing.
            answer = asShown ? { ok: true, value: { previous: now, current: now } } : replay ? { ok: true, value: { previous: mark!.previous, current: now } } : stale;
          } else if (b.writeId !== undefined && claimed.has(b.writeId) && !(asShown && mark?.writeId === b.writeId)) {
            answer = replay ? { ok: true, value: { previous: mark!.previous, current: now } } : stale;
          } else if (asShown) {
            const previous = now;
            now = row("seen", `2026-10-04T00:00:${String(++seq).padStart(2, "0")}.000Z`, b.rating, stored(b.review));
            if (b.writeId === undefined) mark = null;
            else if (!claimed.has(b.writeId)) mark = { writeId: b.writeId, previous };
            if (b.writeId !== undefined) claimed.add(b.writeId);
            answer = { ok: true, value: { previous, current: now } };
          } else {
            answer = stale;
          }
          return how === "drop" ? sent[i].drop() : sent[i].answer(how === "fault" ? FAULT : answer);
        };
      }
      const valueOf = (r: unknown) => (r as { value?: { previous: unknown; current: unknown } } | null)?.value;

      test.each(LOST)("the second Save, with another rating: its Undo goes back to the rating the sheet opened with (%s)", async (_how, lost) => {
        const sent = stubFetch();
        const title = { mediaType: "movie", tmdbId: (9130) + (lost === "fault" ? 100 : 0) } as const;
        const core = fakeCore(sent);
        const sheet = editSheet(title, { rating: 5, review: "Fine." });
        const first = sheet.save(7, "Fine.").send();
        await core(0, lost);
        expect((await first)?.ok ?? false).toBe(false);
        const second = sheet.save(9, "Fine.").send();
        await core(1);
        expect((sent[1].body as { writeId?: string }).writeId).toBe((sent[0].body as { writeId: string }).writeId);
        await core(2);
        expect(sent).toHaveLength(3);
        expect(valueOf(await second)?.previous).toEqual(OPENED);
        expect(valueOf(await second)?.current).toMatchObject({ rating: 9, review: "Fine." });
      });

      test.each(LOST)("the second Save, with the same rating, gets the first one's answer (%s)", async (_how, lost) => {
        const sent = stubFetch();
        const title = { mediaType: "movie", tmdbId: (9131) + (lost === "fault" ? 100 : 0) } as const;
        const core = fakeCore(sent);
        const sheet = editSheet(title, { rating: 5, review: "Fine." });
        const first = sheet.save(7, "Fine.").send();
        await core(0, lost);
        await first;
        const second = sheet.save(7, "Fine.").send();
        await core(1);
        expect(sent).toHaveLength(2);
        expect(valueOf(await second)?.previous).toEqual(OPENED);
        expect(valueOf(await second)?.current).toMatchObject({ rating: 7 });
      });

      test.each(LOST)("the second Save, back to the rating the sheet opened with, goes back to it, and so does its Undo (%s)", async (_how, lost) => {
        const sent = stubFetch();
        const title = { mediaType: "movie", tmdbId: (9132) + (lost === "fault" ? 100 : 0) } as const;
        const core = fakeCore(sent);
        const sheet = editSheet(title, { rating: 5, review: "Fine." });
        const first = sheet.save(7, "Fine.").send();
        await core(0, lost);
        await first;
        const second = sheet.save(5, "Fine.").send();
        await core(1);
        await core(2);
        expect(valueOf(await second)?.previous).toEqual(OPENED);
        expect(valueOf(await second)?.current).toMatchObject({ rating: 5, review: "Fine." });
      });

      test.each(LOST)("a sheet opened again with the rating it showed before sends the lost Save's write id, and its Undo goes back to that rating (%s)", async (_how, lost) => {
        const sent = stubFetch();
        const title = { mediaType: "movie", tmdbId: (9133) + (lost === "fault" ? 100 : 0) } as const;
        const core = fakeCore(sent);
        const first = editSheet(title, { rating: 5, review: "Fine." }).save(7, "Fine.").send();
        await core(0, lost);
        await first;
        const again = editSheet(title, { rating: 5, review: "Fine." }).save(9, "Fine.").send();
        await core(1);
        expect((sent[1].body as { writeId?: string }).writeId).toBe((sent[0].body as { writeId: string }).writeId);
        await core(2);
        expect(valueOf(await again)?.previous).toEqual(OPENED);
        expect(valueOf(await again)?.current).toMatchObject({ rating: 9 });
      });

      test.each(LOST)("a sheet opened again on the row the lost Save left saves on its own id: its Undo goes back to that row, even after a lost answer of its own (%s)", async (_how, lost) => {
        const sent = stubFetch();
        const title = { mediaType: "movie", tmdbId: (9134) + (lost === "fault" ? 100 : 0) } as const;
        const core = fakeCore(sent);
        const first = editSheet(title, { rating: 5, review: "Fine." }).save(7, "Fine.").send();
        await core(0, lost);
        await first;
        const sheet = editSheet(title, { rating: 7, review: "Fine." });
        const lostSave = sheet.save(9, "Fine.").send();
        await ticks();
        expect((sent[1].body as { writeId: string }).writeId).not.toBe((sent[0].body as { writeId: string }).writeId);
        await core(1, lost);
        await lostSave;
        const again = sheet.save(9, "Fine.").send();
        await core(2);
        expect(sent).toHaveLength(3);
        expect(valueOf(await again)?.previous).toMatchObject({ rating: 7, review: "Fine." });
        expect(valueOf(await again)?.current).toMatchObject({ rating: 9 });
      });

      test.each(LOST)("the edit after the first one's own answer, lost too: the next Save still goes back to the rating the sheet opened with (%s)", async (_how, lost) => {
        const sent = stubFetch();
        const title = { mediaType: "movie", tmdbId: (9135) + (lost === "fault" ? 100 : 0) } as const;
        const core = fakeCore(sent);
        const sheet = editSheet(title, { rating: 5, review: "Fine." });
        const first = sheet.save(7, "Fine.").send();
        await core(0, lost);
        await first;
        const second = sheet.save(8, "Fine.").send();
        await core(1);
        // The edit of the row at 7 lands, and its answer is lost.
        await core(2, lost);
        expect((await second)?.ok ?? false).toBe(false);
        const third = sheet.save(9, "Fine.").send();
        for (let i = 3; i < 5 && sent.length > i; i++) await core(i);
        expect(valueOf(await third)?.previous).toEqual(OPENED);
        expect(valueOf(await third)?.current).toMatchObject({ rating: 9 });
      });
    });

    test("after a Save that faulted without landing and one that landed, another device's rating equal to the faulted one is not written over", async () => {
      const sent = stubFetch();
      const title = { mediaType: "movie", tmdbId: 9140 } as const;
      const sheet = seenSheet(title);
      const faulted = sheet.save(7, "").send();
      await sent[0].answer(FAULT);
      await faulted;
      const SEEN_8 = row("seen", "2026-10-04T00:00:01.000Z", 8, null);
      const landed = sheet.save(8, "").send();
      await sent[1].answer({ ok: true, outcome: { previous: null, current: SEEN_8 } });
      expect((await landed)?.ok).toBe(true);
      // Another device sets 7. This page's Edit rating sheet is still open on 8.
      const elsewhere = row("seen", "2026-10-04T00:00:02.000Z", 7, null);
      const refusal = { ok: false as const, error: "Changed.", stale: true, current: elsewhere };
      const edit = editSheet(title, { rating: 8, review: null }).save(9, "").send();
      await sent[2].answer(refusal);
      expect(sent).toHaveLength(3);
      expect(await edit).toEqual(refusal);
    });

    test("isRowAsked: a Seen row with the rating asked and the review as core stores it", () => {
      expect(isRowAsked(SEEN_7, { rating: 7, review: "" })).toBe(true);
      expect(isRowAsked(SEEN_7, { rating: 7, review: "   " })).toBe(true);
      expect(isRowAsked(SEEN_7, { rating: 7, review: null })).toBe(true);
      expect(isRowAsked(SEEN_9, { rating: 9, review: "Better on a second look." })).toBe(true);
      expect(isRowAsked(SEEN_9, { rating: 9, review: "Better" })).toBe(false);
      expect(isRowAsked(SEEN_7, { rating: 7.5, review: "" })).toBe(false);
      expect(isRowAsked(WATCHLIST, { rating: 7, review: "" })).toBe(false);
      expect(isRowAsked(null, { rating: 7, review: "" })).toBe(false);
    });
  });
});
