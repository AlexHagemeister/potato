// The Discover store's Undo paths (issue 84, item 4), and its return to the foreground (resumeDeck, issue 55). These pin
// the store's behavior as it is today. They are not a statement of the ideal: where today's behavior is questionable,
// the test says so and names the issue. Since issue 338 a sort carries a write id, and its Undo names that id and is
// sent at the tap, without waiting for the sort. Seen it's Undo still sends its save's outcome.
//
// Every call the store makes is HTTP (/api/deck, /api/deck/sort, /api/deck/undo, /api/deck/seen, /api/deck/hidden),
// and goes through a stubbed fetch. The store's state is read through its own hook's server snapshot
// (renderToString), so store.ts needs no test seam.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { JUSTWATCH_ATTRIBUTION } from "@/core/attribution";
import type { DeckPageCard } from "@/core/deck-service/types";
import { DEFAULT_DECK_CHOICE } from "@/core/filters";
import type { UndoInput } from "@/core/library";
import type { DeckResponse } from "@/app/api/deck/route";
import type { DeckActionResult } from "./saves";
import { getChangeVersion, getPendingTitles, titlesChangedSince } from "../library-changes";

// ---- The Undo and Seen it routes, stubbed (the fetch stub below calls these) ----

/** One Undo sent: the title, and either the sort's write id or (Seen it) its save's outcome. */
type UndoCall = { ref: unknown; writeId?: unknown; outcome?: unknown };
let undoCalls: UndoCall[] = [];
/**
 * What the next POST /api/deck/undo answers. A function so a test can make it throw (no answer came) or wait. The
 * answer may carry the outcome as it crosses JSON, with its dates as strings.
 */
let undoAnswer: () => Promise<DeckActionResult | { ok: true; outcome: UndoInput }> = async () => ({
  ok: true,
  outcome: { previous: null, current: null },
});
let seenAnswer: () => Promise<DeckActionResult | { ok: true; outcome: UndoInput }> = async () => ({ ok: false, error: "unset" });

const store = await import("./store");
type DeckState = ReturnType<typeof store.useDeck>;

/** The store's state now, read through useDeck's server snapshot. */
function snapshot(): DeckState {
  let seen: DeckState | undefined;
  function Probe() {
    seen = store.useDeck();
    return null;
  }
  renderToString(createElement(Probe));
  return seen!;
}

/**
 * How the store sent each Undo, read from the bodies POST /api/deck/undo got: the title and the write id, or the
 * outcome as it crossed JSON, with its dates as strings.
 */
function undosSent(): UndoCall[] {
  return undoCalls;
}

// ---- Fixtures ----

function card(tmdbId: number): DeckPageCard {
  return {
    mediaType: "movie",
    tmdbId,
    posterUrl: null,
    title: `Title ${tmdbId}`,
    year: 2020,
    genres: [{ id: 878, name: "Science Fiction" }],
    runtimeMinutes: 120,
    numberOfSeasons: null,
    imdb: { kind: "rated", imdbId: `tt${tmdbId}`, rating: 7.1, votes: 1000 },
    synopsis: "A synopsis.",
    streaming: { kind: "known", country: "US", attribution: JUSTWATCH_ATTRIBUTION, providers: [], onMyServices: false, link: null },
    trailerYouTubeKey: null,
    userState: null,
    source: "popular",
  };
}

const dealCards = () => [101, 102, 103, 104, 105, 106, 107, 108].map(card);
/** New objects for each test, as each page the app fetches has: the store keeps an unanswered sort by its card object. */
let CARDS = dealCards();

/** A row as it crosses JSON from the sort route: every date an ISO string. */
function row(tmdbId: number, fields: Partial<Record<string, unknown>>) {
  return {
    mediaType: "movie" as const,
    tmdbId,
    status: "passed" as const,
    rating: null,
    review: null,
    reviewVisibility: "private" as const,
    skipUntil: null,
    createdAt: "2026-10-01T12:00:00.000Z",
    updatedAt: "2026-10-02T12:00:00.000Z",
    ...fields,
  };
}

const FAR_FUTURE = "2099-01-01T00:00:00.000Z";
const FAR_PAST = "2001-01-01T00:00:00.000Z";

/** Earlier rows a sorted title can carry, each as the sort's `previous`. */
const PREVIOUS = {
  seen: (id: number) =>
    row(id, { status: "seen", rating: 7.5, review: "Slow start, great last act.\nWould watch again.", updatedAt: "2026-10-03T08:30:15.123Z" }),
  watchlist: (id: number) => row(id, { status: "watchlist" }),
  skippedUntilLater: (id: number) => row(id, { status: "skipped", skipUntil: FAR_FUTURE }),
  skippedRunOut: (id: number) => row(id, { status: "skipped", skipUntil: FAR_PAST }),
};

// ---- The HTTP side, stubbed ----

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Sort requests in the order sent. Each answers when its test resolves it. */
let sortRequests: { body: { kind: string; title: unknown; deck?: unknown; writeId?: unknown }; reply: Deferred<Response> }[] = [];
/** The bodies POST /api/deck/seen got, in the order sent. */
let seenBodies: Record<string, unknown>[] = [];
/** What GET /api/deck answers, when a test sets it. Null: a page of CARDS. */
let deckAnswer: (() => Promise<Response>) | null = null;
/** The titles each sorted-elsewhere check asked about, and what the check answers (null: none hidden). */
let hiddenChecks: unknown[] = [];
let hiddenAnswer: (() => Promise<Response>) | null = null;

const realFetch = globalThis.fetch;

beforeAll(() => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("/api/deck/sort")) {
      const reply = deferred<Response>();
      sortRequests.push({ body: JSON.parse(String(init?.body)), reply });
      return reply.promise;
    }
    if (url.startsWith("/api/deck/hidden")) {
      hiddenChecks.push(JSON.parse(String(init?.body)).titles);
      return hiddenAnswer ? hiddenAnswer() : Response.json({ ok: true, hidden: [] });
    }
    if (url.startsWith("/api/deck/undo")) {
      const { title, outcome, writeId } = JSON.parse(String(init?.body));
      undoCalls.push({ ref: title, ...(writeId === undefined ? { outcome } : { writeId }) });
      // A throw here is a request that got no answer.
      return Response.json(await undoAnswer());
    }
    if (url.startsWith("/api/deck/seen")) {
      seenBodies.push(JSON.parse(String(init?.body)));
      return Response.json(await seenAnswer());
    }
    if (url.startsWith("/api/deck/choice")) return Response.json({ ok: true });
    if (url.startsWith("/api/deck")) {
      if (deckAnswer) return deckAnswer();
      const body: DeckResponse = { ok: true, page: { kind: "cards", cards: CARDS, nextCursor: null } };
      return Response.json(body);
    }
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;
});

afterAll(() => {
  globalThis.fetch = realFetch;
});

/** Lets every pending promise and timer-free callback run. */
async function settle() {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
}

/** The Undo of sort request `i`, as the store sends it: the sort's title and the write id the sort was sent with. */
function undoOf(i: number): UndoCall {
  const { title, writeId } = sortRequests[i].body;
  expect(typeof writeId).toBe("string");
  return { ref: title, writeId };
}

/** The sort route's answer: a saved sort with the given outcome, sent through JSON as the route sends it. */
function answerSort(i: number, result: DeckActionResult | { ok: true; outcome: UndoInput }) {
  sortRequests[i].reply.resolve(Response.json(result));
}

let userSeq = 0;

beforeEach(async () => {
  CARDS = dealCards();
  undoCalls = [];
  sortRequests = [];
  seenBodies = [];
  deckAnswer = null;
  hiddenChecks = [];
  hiddenAnswer = null;
  undoAnswer = async () => ({ ok: true, outcome: { previous: null, current: null } });
  // A fresh user each test resets the store's module state (the queue, the last sort, the toast).
  store.startDeck(`user-${++userSeq}`, "US:", DEFAULT_DECK_CHOICE);
  await settle();
  expect(top()).toBe(101);
});

/** The TMDB id of the card on screen, or null. */
function top(): number | null {
  return snapshot().queue.cards[0]?.tmdbId ?? null;
}
function queued(id: number): boolean {
  return snapshot().queue.cards.some((c) => c.tmdbId === id);
}

// ---- The tests ----

describe("a sort is sent with the deck its card was dealt from (issue 284)", () => {
  // The queued card, as the screen passes it: the object the page fetch put in the queue, not the fixture.
  const onScreen = () => snapshot().queue.cards[0];

  test("Pass, Skip, and Watchlist send the mode the page was asked for and the card's pool", async () => {
    store.sortCard("watchlist", onScreen());
    expect(sortRequests[0].body).toEqual({
      kind: "watchlist",
      title: { mediaType: "movie", tmdbId: 101 },
      writeId: expect.any(String),
      deck: { mode: DEFAULT_DECK_CHOICE.mode, source: "popular" },
    });
    // Answered, so no save for this title is left waiting into the next test.
    answerSort(0, { ok: true, outcome: { previous: null, current: row(101, { status: "watchlist" }) } });
    await settle();
  });

  test("Seen it sends the same deck with its rating", async () => {
    seenAnswer = async () => ({ ok: true, outcome: { previous: null, current: row(101, { status: "seen", rating: 9, review: null }) } });
    expect(await store.markCardSeen(onScreen(), 9, null)).toBeNull();
    expect(seenBodies).toEqual([
      {
        title: { mediaType: "movie", tmdbId: 101 },
        rating: 9,
        review: null,
        deck: { mode: DEFAULT_DECK_CHOICE.mode, source: "popular" },
        writeId: expect.any(String),
      },
    ]);
  });

  test("a card the deck didn't deal (no page asked for it) is sent with no deck, and still saves", async () => {
    // The fixture object never went through a page fetch, so the store has no mode for it.
    store.sortCard("pass", CARDS[0]);
    expect(sortRequests[0].body).toEqual({ kind: "pass", title: { mediaType: "movie", tmdbId: 101 }, writeId: expect.any(String) });
    answerSort(0, { ok: true, outcome: { previous: null, current: row(101, {}) } });
    await settle();
  });

  test("a card whose pool doesn't fit the mode it was dealt in is still sent as dealt: whether it fits is core's call", async () => {
    store.chooseDeck({ ...DEFAULT_DECK_CHOICE, mode: "top_rated" });
    await settle();
    // The page stub deals CARDS, all from popular, so none fits top_rated. Core saves such a sort and logs nothing.
    store.sortCard("pass", onScreen());
    expect(sortRequests[0].body).toEqual({
      kind: "pass",
      title: { mediaType: "movie", tmdbId: 101 },
      writeId: expect.any(String),
      deck: { mode: "top_rated", source: "popular" },
    });
    answerSort(0, { ok: true, outcome: { previous: null, current: row(101, {}) } });
    await settle();
  });
});

describe("sort, then Undo after the save settles", () => {
  test("the card comes back on top and the Undo names the sort's write id", async () => {
    const c = CARDS[0];
    store.sortCard("pass", c);
    expect(top()).toBe(102);
    expect(snapshot().toast?.message).toBe("Passed");
    expect(sortRequests[0].body).toEqual({ kind: "pass", title: { mediaType: "movie", tmdbId: 101 }, writeId: expect.any(String) });

    const outcome = { previous: null, current: row(101, { status: "passed" }) };
    answerSort(0, { ok: true, outcome });
    await settle();

    const undoing = store.undoLastSort();
    // At the tap: the card is back, the toast is gone, and the buttons wait.
    expect(top()).toBe(101);
    expect(snapshot().toast).toBeNull();
    expect(snapshot().undoing).toBe(true);
    await undoing;

    expect(undosSent()).toEqual([undoOf(0)]);
    expect(top()).toBe(101);
    expect(snapshot().undoing).toBe(false);
    expect(snapshot().notice).toBeNull();
  });

  test("each tap gets its own write id", async () => {
    store.sortCard("pass", CARDS[0]);
    store.sortCard("pass", CARDS[1]);
    expect(sortRequests[0].body.writeId).not.toBe(sortRequests[1].body.writeId);
    answerSort(0, { ok: true, outcome: { previous: null, current: row(101, {}) } });
    answerSort(1, { ok: true, outcome: { previous: null, current: row(102, {}) } });
    await settle();
  });

  test("a second Undo does nothing: the toast's Undo is spent", async () => {
    store.sortCard("pass", CARDS[0]);
    answerSort(0, { ok: true, outcome: { previous: null, current: row(101, {}) } });
    await settle();
    await store.undoLastSort();
    await store.undoLastSort();
    expect(undosSent()).toHaveLength(1);
  });

  test("Undo after the toast was dismissed does nothing", async () => {
    store.sortCard("skip", CARDS[0]);
    answerSort(0, { ok: true, outcome: { previous: null, current: row(101, { status: "skipped", skipUntil: FAR_FUTURE }) } });
    await settle();
    store.dismissToast(snapshot().toast!.id);
    await store.undoLastSort();
    expect(undosSent()).toHaveLength(0);
    expect(top()).toBe(102);
  });
});

describe("Undo of a sort of a title that already had a row: the card goes where that row says", () => {
  // In each case the sort's outcome names the earlier row as `previous`. The Undo names the sort's write id, and core
  // puts that row back. The card's place is decided at the tap from the known outcome.
  const cases: { name: string; previous: (id: number) => ReturnType<typeof row>; cardBack: boolean }[] = [
    { name: "Seen with a rating and a review", previous: PREVIOUS.seen, cardBack: false },
    { name: "Watchlist", previous: PREVIOUS.watchlist, cardBack: false },
    { name: "Skipped until later", previous: PREVIOUS.skippedUntilLater, cardBack: false },
    { name: "Skipped, its return date passed", previous: PREVIOUS.skippedRunOut, cardBack: true },
  ];

  for (const { name, previous, cardBack } of cases) {
    test(`${name}: ${cardBack ? "the card comes back on top" : "the card stays out of the deck"}`, async () => {
      const c = CARDS[0];
      store.sortCard("watchlist", c);
      const outcome = { previous: previous(101), current: row(101, { status: "watchlist", createdAt: "2026-10-01T12:00:00.000Z" }) };
      answerSort(0, { ok: true, outcome });
      await settle();

      const undoing = store.undoLastSort();
      // The place is decided at the tap, from the known outcome. A title on a list, or skipped until later, never
      // shows in the deck (VISION invariant 3), so it does not flash back.
      expect(top()).toBe(cardBack ? 101 : 102);
      await undoing;

      expect(undosSent()).toEqual([undoOf(0)]);
      expect(queued(101)).toBe(cardBack);
      expect(snapshot().notice).toBeNull();
      expect(snapshot().undoing).toBe(false);
    });
  }

  test("Seen it, then Undo: the Seen save's outcome is sent back", async () => {
    const c = CARDS[0];
    const outcome = {
      previous: PREVIOUS.skippedRunOut(101),
      current: row(101, { status: "seen", rating: 9.5, review: "Loved it." }),
    };
    // A copy, so a store that edited the outcome in place would fail the comparison below.
    seenAnswer = async () => ({ ok: true, outcome: structuredClone(outcome) as never });
    expect(await store.markCardSeen(c, 9.5, "Loved it.")).toBeNull();
    expect(snapshot().toast?.message).toBe("Marked as seen");
    expect(top()).toBe(102);

    await store.undoLastSort();
    expect(undosSent()).toEqual([{ ref: { mediaType: "movie", tmdbId: 101 }, outcome }]);
    expect(top()).toBe(101);
  });

  test("Seen it still unanswered, then Pass on the same card: the refused Pass leaves the Seen save's Undo alone", async () => {
    const c = CARDS[0];
    const seen = row(101, { status: "seen", rating: 8, review: null });
    const answer = deferred<DeckActionResult>();
    seenAnswer = () => answer.promise as never;
    // The sheet was cancelled while its save had no answer, so the card is still in the deck.
    const saving = store.markCardSeen(c, 8, null);
    store.sortCard("pass", c);
    await settle();
    // The Pass waits for the Seen save, which is for the same title.
    expect(sortRequests).toHaveLength(0);
    answer.resolve({ ok: true, outcome: { previous: null, current: seen } as never });
    expect(await saving).toBeNull();
    await settle();
    expect(snapshot().toast?.message).toBe("Marked as seen");
    answerSort(0, { ok: false, error: "Not passed: you already marked this Seen.", stale: true, current: seen as never });
    await settle();
    // The Undo on offer is still the Seen save's own, not the failed Pass's.
    expect(snapshot().toast?.message).toBe("Marked as seen");
    expect(snapshot().notice?.message).toBe("Not passed: you already marked this Seen.");
    await store.undoLastSort();
    expect(undosSent()).toEqual([{ ref: { mediaType: "movie", tmdbId: 101 }, outcome: { previous: null, current: seen } }]);
  });

  test("the Undo's answer names a row on a list: the card leaves again", async () => {
    // The title was on the Watchlist elsewhere, and the Undo reached the server first: core answers with the row as
    // it is now, which keeps the card out of the deck (VISION invariant 3).
    store.sortCard("pass", CARDS[0]);
    undoAnswer = async () => ({ ok: true, outcome: { previous: PREVIOUS.watchlist(101), current: PREVIOUS.watchlist(101) } });
    const undoing = store.undoLastSort();
    expect(top()).toBe(101);
    await undoing;
    expect(queued(101)).toBe(false);
    expect(snapshot().notice).toBeNull();
    answerSort(0, { ok: false, error: "Undone.", undone: true });
    await settle();
    expect(queued(101)).toBe(false);
    expect(snapshot().notice).toBeNull();
  });
});

describe("Undo while the sort's save is still on its way (issue 338)", () => {
  test("the card comes back at once, and the Undo is sent at once, by the sort's write id", async () => {
    store.sortCard("pass", CARDS[0]);
    const undoing = store.undoLastSort();
    expect(top()).toBe(101);
    expect(snapshot().undoing).toBe(true);
    // Sent inside the tap, before the sort has answered: a reload now keeps it (issue 112).
    expect(undosSent()).toEqual([undoOf(0)]);
    await undoing;
    expect(top()).toBe(101);
    expect(snapshot().undoing).toBe(false);
    // The sort lands after its Undo, and core makes it write nothing. Nothing to say.
    answerSort(0, { ok: false, error: "Undone.", undone: true });
    await settle();
    expect(top()).toBe(101);
    expect(snapshot().notice).toBeNull();
    expect(snapshot().toast).toBeNull();
  });

  test("the sort answers first, saved: the Undo already sent undoes it, and nothing more is sent", async () => {
    store.sortCard("pass", CARDS[0]);
    const answer = deferred<DeckActionResult>();
    undoAnswer = () => answer.promise;
    const undoing = store.undoLastSort();
    answerSort(0, { ok: true, outcome: { previous: null, current: row(101, { status: "passed" }) } });
    await settle();
    answer.resolve({ ok: true, outcome: { previous: row(101, { status: "passed" }), current: null } as never });
    await undoing;
    expect(undosSent()).toEqual([undoOf(0)]);
    expect(top()).toBe(101);
    expect(snapshot().notice).toBeNull();
  });

  test("a failed sort: the Undo is still sent, the card stays on top, and nothing is said", async () => {
    // The sort may have landed with its answer lost, so the Undo goes anyway. The card is back, as asked.
    store.sortCard("pass", CARDS[0]);
    const undoing = store.undoLastSort();
    answerSort(0, { ok: false, error: "Couldn't save. Try again." });
    await undoing;
    await settle();
    expect(undosSent()).toEqual([undoOf(0)]);
    expect(top()).toBe(101);
    expect(snapshot().notice).toBeNull();
    expect(snapshot().undoing).toBe(false);
  });

  test("a sort refused as stale: the card stays out, and the refusal says where the title is", async () => {
    store.sortCard("pass", CARDS[0]);
    undoAnswer = async () => ({ ok: true, outcome: { previous: PREVIOUS.watchlist(101), current: PREVIOUS.watchlist(101) } });
    const undoing = store.undoLastSort();
    answerSort(0, { ok: false, stale: true, error: "Already on your Watchlist." });
    await undoing;
    await settle();
    expect(queued(101)).toBe(false);
    expect(snapshot().notice?.message).toBe("Already on your Watchlist.");
  });

  test("the Undo refused as stale beside a refused sort: nothing was written, so the Undo says nothing", async () => {
    // A sort its guard refused can race its Undo to a wrong_state (core, #345). The pair means nothing was written.
    store.sortCard("pass", CARDS[0]);
    undoAnswer = async () => ({ ok: false, stale: true, error: "Couldn't undo: this title changed since." });
    const undoing = store.undoLastSort();
    await settle();
    // The Undo's refusal waits for the sort's answer before it says anything.
    expect(snapshot().notice).toBeNull();
    answerSort(0, { ok: false, stale: true, error: "Already on your Watchlist." });
    await undoing;
    await settle();
    expect(queued(101)).toBe(false);
    expect(snapshot().notice?.message).toBe("Already on your Watchlist.");
    expect(snapshot().toast).toBeNull();
  });

  test("the Undo refused as stale beside a saved sort: the sort stands, the card leaves, and the refusal shows", async () => {
    store.sortCard("pass", CARDS[0]);
    undoAnswer = async () => ({ ok: false, stale: true, error: "Couldn't undo: this title changed since." });
    const undoing = store.undoLastSort();
    await settle();
    answerSort(0, { ok: true, outcome: { previous: null, current: row(101, {}) } });
    await undoing;
    expect(queued(101)).toBe(false);
    expect(snapshot().notice?.message).toBe("Couldn't undo: this title changed since.");
    expect(snapshot().toast).toBeNull();
  });

  test("sorted again after the Undo, while the first sort is still on its way: the new sort waits for the Undo", async () => {
    store.sortCard("pass", CARDS[0]);
    const answer = deferred<DeckActionResult>();
    undoAnswer = () => answer.promise;
    const undoing = store.undoLastSort();
    await settle();
    store.sortCard("watchlist", CARDS[0]);
    await settle();
    // Behind the first sort and its Undo in the title's order (title-saves), so it lands last.
    expect(sortRequests).toHaveLength(1);
    answerSort(0, { ok: false, error: "Undone.", undone: true });
    answer.resolve({ ok: true, outcome: { previous: null, current: null } as never });
    await undoing;
    await settle();
    expect(sortRequests).toHaveLength(2);
    expect(sortRequests[1].body.writeId).not.toBe(sortRequests[0].body.writeId);
    answerSort(1, { ok: true, outcome: { previous: null, current: row(101, { status: "watchlist" }) } });
    await settle();
    expect(queued(101)).toBe(false);
    expect(snapshot().toast?.message).toBe("Added to Watchlist");
    expect(snapshot().notice).toBeNull();
  });
});

describe("a failed Undo leaves the state honest", () => {
  test("refused: the sort stands, so the card leaves again, the error shows, and the buttons free up", async () => {
    store.sortCard("pass", CARDS[0]);
    answerSort(0, { ok: true, outcome: { previous: null, current: row(101, {}) } });
    await settle();
    undoAnswer = async () => ({ ok: false, error: "That changed somewhere else." });
    await store.undoLastSort();
    expect(undosSent()).toHaveLength(1);
    expect(queued(101)).toBe(false);
    expect(top()).toBe(102);
    expect(snapshot().notice?.message).toBe("That changed somewhere else.");
    expect(snapshot().toast).toBeNull();
    expect(snapshot().undoing).toBe(false);
    // No second try after an answer that refused it: the Undo is spent (issue 176 offers it again only with no answer).
    await store.undoLastSort();
    expect(undosSent()).toHaveLength(1);
  });

  test("thrown (no connection): the card leaves, and the same Undo is offered again (issue 176)", async () => {
    store.sortCard("pass", CARDS[0]);
    const outcome = { previous: null, current: row(101, {}) };
    answerSort(0, { ok: true, outcome });
    await settle();
    const firstToast = snapshot().toast!;
    undoAnswer = async () => {
      throw new Error("network down");
    };
    await store.undoLastSort();
    expect(queued(101)).toBe(false);
    expect(snapshot().notice?.message).toBe("Couldn't undo. Check your connection.");
    expect(snapshot().undoing).toBe(false);
    // Offered again beside the notice, as a new toast (a full window of its own) with the sort's own words.
    const again = snapshot().toast!;
    expect(again.message).toBe("Passed");
    expect(again.id).not.toBe(firstToast.id);

    // Back online: the retry names the same write id, the card comes back, and the notice goes.
    undoAnswer = async () => ({ ok: true, outcome: { previous: null, current: null } });
    await store.undoLastSort();
    expect(undosSent()).toEqual([undoOf(0), undoOf(0)]);
    expect(top()).toBe(101);
    expect(snapshot().notice).toBeNull();
    expect(snapshot().toast).toBeNull();
    // Spent once it lands.
    await store.undoLastSort();
    expect(undosSent()).toHaveLength(2);
  });

  test("no answer, then the sort answers that its Undo landed: the card is back, and the notice and Undo go", async () => {
    store.sortCard("pass", CARDS[0]);
    undoAnswer = async () => {
      throw new Error("network down");
    };
    await store.undoLastSort();
    expect(queued(101)).toBe(false);
    expect(snapshot().notice?.message).toBe("Couldn't undo. Check your connection.");
    answerSort(0, { ok: false, error: "Undone.", undone: true });
    await settle();
    expect(top()).toBe(101);
    expect(snapshot().notice).toBeNull();
    expect(snapshot().toast).toBeNull();
    await store.undoLastSort();
    expect(undosSent()).toHaveLength(1);
  });

  test("no answer, retried, and then the sort fails: the retry's card stays, and nothing is said", async () => {
    store.sortCard("pass", CARDS[0]);
    undoAnswer = async () => {
      throw new Error("network down");
    };
    await store.undoLastSort();
    undoAnswer = async () => ({ ok: true, outcome: { previous: null, current: null } });
    await store.undoLastSort();
    expect(top()).toBe(101);
    answerSort(0, { ok: false, error: "Couldn't save. Try again." });
    await settle();
    expect(top()).toBe(101);
    expect(snapshot().notice).toBeNull();
  });

  test("thrown while the sort is still on its way: offered again, and the retry names the same write id", async () => {
    store.sortCard("watchlist", CARDS[0]);
    undoAnswer = async () => {
      throw new Error("network down");
    };
    await store.undoLastSort();
    expect(snapshot().toast?.message).toBe("Added to Watchlist");
    expect(queued(101)).toBe(false);
    undoAnswer = async () => ({ ok: true, outcome: { previous: null, current: null } });
    await store.undoLastSort();
    expect(undosSent()).toEqual([undoOf(0), undoOf(0)]);
    expect(top()).toBe(101);
    answerSort(0, { ok: false, error: "Undone.", undone: true });
    await settle();
    expect(top()).toBe(101);
    expect(snapshot().notice).toBeNull();
  });

  test("Seen it with a rating and review, Undo thrown: offered again, and the retry sends the Seen save's outcome", async () => {
    const outcome = {
      previous: null,
      current: row(101, { status: "seen", rating: 8.5, review: "Écoute: still great.\nSecond line ☕" }),
    };
    seenAnswer = async () => ({ ok: true, outcome: structuredClone(outcome) as never });
    expect(await store.markCardSeen(CARDS[0], 8.5, "Écoute: still great.\nSecond line ☕")).toBeNull();
    undoAnswer = async () => {
      throw new Error("network down");
    };
    await store.undoLastSort();
    // The Seen row stands: the card stays out of the deck, and the Undo is on offer again.
    expect(queued(101)).toBe(false);
    expect(snapshot().toast?.message).toBe("Marked as seen");
    undoAnswer = async () => ({ ok: true, outcome: { previous: null, current: null } });
    await store.undoLastSort();
    expect(undosSent()).toHaveLength(2);
    expect(undosSent()[1].outcome).toEqual(outcome);
    expect(top()).toBe(101);
  });

  test("the server's own error (nothing written): the Undo is offered again and can be tried", async () => {
    store.sortCard("pass", CARDS[0]);
    const outcome = { previous: null, current: row(101, {}) };
    answerSort(0, { ok: true, outcome });
    await settle();
    undoAnswer = async () => ({ ok: false, retry: true, error: "Couldn't undo. Try again." });
    await store.undoLastSort();
    expect(snapshot().notice?.message).toBe("Couldn't undo. Try again.");
    expect(snapshot().toast?.message).toBe("Passed");
    expect(queued(101)).toBe(false);
    undoAnswer = async () => ({ ok: true, outcome: { previous: null, current: null } });
    await store.undoLastSort();
    expect(undosSent()).toEqual([undoOf(0), undoOf(0)]);
    expect(top()).toBe(101);
  });

  test("a refusal (the title changed since): no Undo is offered again", async () => {
    store.sortCard("pass", CARDS[0]);
    answerSort(0, { ok: true, outcome: { previous: null, current: row(101, {}) } });
    await settle();
    undoAnswer = async () => ({ ok: false, stale: true, error: "Couldn't undo: this title changed since." });
    await store.undoLastSort();
    expect(snapshot().toast).toBeNull();
    await store.undoLastSort();
    expect(undosSent()).toHaveLength(1);
  });

  test("thrown, then the retry is refused (the first try had landed): the sort's Undo is spent and its error shows", async () => {
    store.sortCard("pass", CARDS[0]);
    answerSort(0, { ok: true, outcome: { previous: null, current: row(101, {}) } });
    await settle();
    undoAnswer = async () => {
      throw new Error("answer lost");
    };
    await store.undoLastSort();
    undoAnswer = async () => ({ ok: false, stale: true, error: "Couldn't undo: this title changed since." });
    await store.undoLastSort();
    expect(undosSent()).toHaveLength(2);
    expect(snapshot().notice?.message).toBe("Couldn't undo: this title changed since.");
    expect(snapshot().toast).toBeNull();
    await store.undoLastSort();
    expect(undosSent()).toHaveLength(2);
  });

  test("thrown: the Undo offered again ends when its toast runs out", async () => {
    store.sortCard("pass", CARDS[0]);
    answerSort(0, { ok: true, outcome: { previous: null, current: row(101, {}) } });
    await settle();
    undoAnswer = async () => {
      throw new Error("network down");
    };
    await store.undoLastSort();
    store.dismissToast(snapshot().toast!.id);
    await store.undoLastSort();
    expect(undosSent()).toHaveLength(1);
  });

  test("thrown after a settings change ended the Undo window: nothing is offered again", async () => {
    store.sortCard("pass", CARDS[0]);
    answerSort(0, { ok: true, outcome: { previous: null, current: row(101, {}) } });
    await settle();
    const answer = deferred<DeckActionResult>();
    undoAnswer = () => answer.promise;
    const undoing = store.undoLastSort();
    await settle();
    store.startDeck(`user-${userSeq}`, "US:8", DEFAULT_DECK_CHOICE);
    answer.reject(new Error("network down"));
    await undoing;
    expect(snapshot().notice?.message).toBe("Couldn't undo. Check your connection.");
    expect(snapshot().toast).toBeNull();
    await store.undoLastSort();
    expect(undosSent()).toHaveLength(1);
  });

  // reset() does not move the Undo window, so only the generation check in undoLastSort keeps a failed Undo from
  // being offered again to the next user. These pin it.
  test("thrown after the user changed mid-Undo: the late failure shows nothing and offers nothing to the new user", async () => {
    store.sortCard("pass", CARDS[0]);
    answerSort(0, { ok: true, outcome: { previous: null, current: row(101, {}) } });
    await settle();
    const answer = deferred<DeckActionResult>();
    undoAnswer = () => answer.promise;
    const undoing = store.undoLastSort();
    await settle();
    store.startDeck(`user-${++userSeq}`, "US:", DEFAULT_DECK_CHOICE);
    answer.reject(new Error("network down"));
    await undoing;
    expect(snapshot().notice).toBeNull();
    expect(snapshot().toast).toBeNull();
    await store.undoLastSort();
    expect(undosSent()).toHaveLength(1);
  });

  test("a late answer after the user changed mid-Undo does nothing to the new user's deck", async () => {
    store.sortCard("pass", CARDS[0]);
    answerSort(0, { ok: true, outcome: { previous: null, current: row(101, {}) } });
    await settle();
    const answer = deferred<DeckActionResult>();
    undoAnswer = () => answer.promise;
    const undoing = store.undoLastSort();
    await settle();
    store.startDeck(`user-${++userSeq}`, "US:", DEFAULT_DECK_CHOICE);
    // The new user's first page has come, so only the late answer could change the deck from here.
    await settle();
    const before = snapshot();
    answer.resolve({ ok: false, stale: true, error: "Couldn't undo: this title changed since." });
    await undoing;
    expect(snapshot().notice).toBeNull();
    expect(snapshot().toast).toBeNull();
    expect(snapshot().queue).toBe(before.queue);
    expect(snapshot().undoing).toBe(before.undoing);
  });

  test("offered again, then the user changed: the old Undo is gone and sends nothing", async () => {
    store.sortCard("pass", CARDS[0]);
    answerSort(0, { ok: true, outcome: { previous: null, current: row(101, {}) } });
    await settle();
    undoAnswer = async () => {
      throw new Error("network down");
    };
    await store.undoLastSort();
    expect(snapshot().toast?.message).toBe("Passed");
    store.startDeck(`user-${++userSeq}`, "US:", DEFAULT_DECK_CHOICE);
    expect(snapshot().toast).toBeNull();
    undoAnswer = async () => ({ ok: true, outcome: { previous: null, current: null } });
    await store.undoLastSort();
    expect(undosSent()).toHaveLength(1);
  });

  test("CURRENT BEHAVIOR, issue 84 item 1: a failed Undo of a kept-out card shows an error for a change never seen", async () => {
    // The card never came back (its earlier row was Watchlist), yet the failure still shows a notice. Declined in PR 82
    // round 1 with reasons; pinned here so a change to it is deliberate.
    store.sortCard("pass", CARDS[0]);
    answerSort(0, { ok: true, outcome: { previous: PREVIOUS.watchlist(101), current: row(101, {}) } });
    await settle();
    undoAnswer = async () => ({ ok: false, error: "Couldn't undo." });
    const undoing = store.undoLastSort();
    expect(snapshot().undoing).toBe(true);
    await undoing;
    expect(queued(101)).toBe(false);
    expect(snapshot().notice?.message).toBe("Couldn't undo.");
  });
});

describe("a second sort replaces the Undo toast", () => {
  test("Undo restores the second sort only", async () => {
    store.sortCard("pass", CARDS[0]);
    const first = snapshot().toast!;
    store.sortCard("watchlist", CARDS[1]);
    const second = snapshot().toast!;
    expect(second.id).not.toBe(first.id);
    expect(second.message).toBe("Added to Watchlist");
    expect(top()).toBe(103);

    const outcomeA = { previous: null, current: row(101, { status: "passed" }) };
    const outcomeB = { previous: null, current: row(102, { status: "watchlist" }) };
    answerSort(0, { ok: true, outcome: outcomeA });
    answerSort(1, { ok: true, outcome: outcomeB });
    await settle();

    await store.undoLastSort();
    expect(undosSent()).toEqual([undoOf(1)]);
    expect(top()).toBe(102);
    expect(queued(101)).toBe(false);
  });

  test("the first sort failing later leaves the second sort's toast and Undo alone", async () => {
    store.sortCard("pass", CARDS[0]);
    store.sortCard("skip", CARDS[1]);
    const second = snapshot().toast!;
    answerSort(0, { ok: false, error: "Couldn't save. Try again." });
    await settle();
    // The failed card comes back on top with its error. The second sort's toast stays.
    expect(top()).toBe(101);
    expect(snapshot().toast).toEqual(second);
    expect(snapshot().notice?.message).toBe("Couldn't save. Try again.");

    const outcomeB = { previous: null, current: row(102, { status: "skipped", skipUntil: FAR_FUTURE }) };
    answerSort(1, { ok: true, outcome: outcomeB });
    await settle();
    await store.undoLastSort();
    expect(undosSent()).toEqual([undoOf(1)]);
    expect(top()).toBe(102);
    expect(queued(101)).toBe(true);
  });
});

describe("a failed sort brings back the Undo its toast replaced (issue 44 item 1)", () => {
  const OUTCOME_A = { previous: null, current: row(101, { status: "passed" }) };
  const FAILED: DeckActionResult = { ok: false, error: "Couldn't save. Try again." };

  /** Pass on card 101, saved. Returns its toast. */
  async function passFirst(outcome: UndoInput = OUTCOME_A as never) {
    store.sortCard("pass", CARDS[0]);
    answerSort(0, { ok: true, outcome });
    await settle();
    return snapshot().toast!;
  }

  test("the failed card comes back with its error, and the earlier sort's Undo is offered again and works once", async () => {
    const first = await passFirst();
    store.sortCard("watchlist", CARDS[1]);
    expect(snapshot().toast?.message).toBe("Added to Watchlist");
    answerSort(1, FAILED);
    await settle();

    expect(top()).toBe(102);
    expect(snapshot().notice?.message).toBe("Couldn't save. Try again.");
    // The earlier sort's words with its title (issue 179), as a new toast with a full window of its own.
    expect(snapshot().toast?.message).toBe("Passed Title 101");
    expect(snapshot().toast?.id).not.toBe(first.id);

    await store.undoLastSort();
    expect(undosSent()).toEqual([undoOf(0)]);
    expect(top()).toBe(101);
    expect(snapshot().toast).toBeNull();
    // Spent: no second Undo, of this sort or any other.
    await store.undoLastSort();
    expect(undosSent()).toHaveLength(1);
  });

  test("no connection (the request throws): the same", async () => {
    await passFirst();
    store.sortCard("skip", CARDS[1]);
    sortRequests[1].reply.reject(new TypeError("Failed to fetch"));
    await settle();
    expect(top()).toBe(102);
    expect(snapshot().notice?.message).toBe("Couldn't save. Check your connection.");
    expect(snapshot().toast?.message).toBe("Passed Title 101");
    await store.undoLastSort();
    expect(undosSent()).toEqual([undoOf(0)]);
  });

  test("refused as stale: the refused card stays out, and the earlier Undo is still offered (another title)", async () => {
    await passFirst();
    store.sortCard("pass", CARDS[1]);
    answerSort(1, { ok: false, stale: true, error: "Already on your Watchlist." });
    await settle();
    expect(queued(102)).toBe(false);
    expect(snapshot().notice?.message).toBe("Already on your Watchlist.");
    expect(snapshot().toast?.message).toBe("Passed Title 101");
    await store.undoLastSort();
    expect(undosSent()).toEqual([undoOf(0)]);
  });

  test("the Undo brought back names the earlier sort, and the card goes where that sort's earlier row says", async () => {
    const outcome = { previous: PREVIOUS.seen(101), current: row(101, { status: "watchlist" }) };
    store.sortCard("watchlist", CARDS[0]);
    answerSort(0, { ok: true, outcome: structuredClone(outcome) as never });
    await settle();
    store.sortCard("pass", CARDS[1]);
    answerSort(1, FAILED);
    await settle();
    expect(snapshot().toast?.message).toBe("Added Title 101 to Watchlist");
    await store.undoLastSort();
    expect(undosSent()).toEqual([undoOf(0)]);
    // Back on the Seen list, so the card stays out of the deck (VISION invariant 3).
    expect(queued(101)).toBe(false);
  });

  test("the same card sorted again and failing again: the earlier Undo comes back each time", async () => {
    await passFirst();
    store.sortCard("watchlist", CARDS[1]);
    answerSort(1, FAILED);
    await settle();
    store.sortCard("watchlist", CARDS[1]);
    expect(snapshot().toast?.message).toBe("Added to Watchlist");
    answerSort(2, FAILED);
    await settle();
    expect(snapshot().toast?.message).toBe("Passed Title 101");
    await store.undoLastSort();
    expect(undosSent()).toEqual([undoOf(0)]);
  });

  describe("both sorts fail: no Undo is offered and none is sent", () => {
    const orders: { name: string; run: () => Promise<void> }[] = [
      {
        name: "the earlier one first",
        run: async () => {
          answerSort(0, FAILED);
          await settle();
          answerSort(1, FAILED);
        },
      },
      {
        name: "the later one first",
        run: async () => {
          answerSort(1, FAILED);
          await settle();
          // Brought back while its own save was still on its way.
          expect(snapshot().toast?.message).toBe("Passed Title 101");
          answerSort(0, FAILED);
        },
      },
      {
        name: "both answers in the same tick",
        run: async () => {
          answerSort(0, FAILED);
          answerSort(1, FAILED);
        },
      },
      {
        name: "both in the same tick, the later answer first",
        run: async () => {
          answerSort(1, FAILED);
          answerSort(0, FAILED);
        },
      },
    ];
    for (const { name, run } of orders) {
      test(name, async () => {
        store.sortCard("pass", CARDS[0]);
        store.sortCard("watchlist", CARDS[1]);
        await run();
        await settle();
        expect(snapshot().toast).toBeNull();
        expect(queued(101)).toBe(true);
        expect(queued(102)).toBe(true);
        await store.undoLastSort();
        expect(undosSent()).toHaveLength(0);
      });
    }
  });

  test("brought back while its own save is still on its way: the Undo is sent at once, by that sort's write id", async () => {
    store.sortCard("pass", CARDS[0]);
    store.sortCard("watchlist", CARDS[1]);
    answerSort(1, FAILED);
    await settle();
    expect(snapshot().toast?.message).toBe("Passed Title 101");
    const undoing = store.undoLastSort();
    expect(undosSent()).toEqual([undoOf(0)]);
    answerSort(0, { ok: true, outcome: OUTCOME_A });
    await undoing;
    expect(undosSent()).toEqual([undoOf(0)]);
    expect(top()).toBe(101);
  });

  test("the Undo brought back runs out with its toast: a later failed sort does not bring it back again", async () => {
    await passFirst();
    store.sortCard("watchlist", CARDS[1]);
    answerSort(1, FAILED);
    await settle();
    store.dismissToast(snapshot().toast!.id);
    expect(snapshot().toast).toBeNull();
    store.sortCard("skip", CARDS[1]);
    answerSort(2, FAILED);
    await settle();
    expect(snapshot().toast).toBeNull();
    await store.undoLastSort();
    expect(undosSent()).toHaveLength(0);
  });

  test("an Undo that had run out before the failed tap stays gone", async () => {
    const first = await passFirst();
    store.dismissToast(first.id);
    store.sortCard("watchlist", CARDS[1]);
    answerSort(1, FAILED);
    await settle();
    expect(snapshot().toast).toBeNull();
    await store.undoLastSort();
    expect(undosSent()).toHaveLength(0);
  });

  test("an Undo already used is never offered again: undo, sort again, and that sort fails", async () => {
    await passFirst();
    await store.undoLastSort();
    expect(undosSent()).toHaveLength(1);
    store.sortCard("watchlist", CARDS[0]);
    answerSort(1, FAILED);
    await settle();
    expect(snapshot().toast).toBeNull();
    await store.undoLastSort();
    expect(undosSent()).toHaveLength(1);
  });

  test("Undo tapped on the later sort, which then fails: the earlier Undo does not come back", async () => {
    await passFirst();
    store.sortCard("watchlist", CARDS[1]);
    const undoing = store.undoLastSort();
    answerSort(1, FAILED);
    await undoing;
    await settle();
    expect(snapshot().toast).toBeNull();
    expect(undosSent()).toEqual([undoOf(1)]);
    await store.undoLastSort();
    expect(undosSent()).toHaveLength(1);
  });

  test("the later sort saved: the earlier Undo is gone for good, even when a third sort fails after the toast ran out", async () => {
    await passFirst();
    store.sortCard("watchlist", CARDS[1]);
    answerSort(1, { ok: true, outcome: { previous: null, current: row(102, { status: "watchlist" }) } });
    await settle();
    store.dismissToast(snapshot().toast!.id);
    store.sortCard("skip", CARDS[2]);
    answerSort(2, FAILED);
    await settle();
    expect(snapshot().toast).toBeNull();
    await store.undoLastSort();
    expect(undosSent()).toHaveLength(0);
  });

  test("three sorts, the last fails: the second sort's Undo comes back, never the first's", async () => {
    await passFirst();
    const outcomeB = { previous: null, current: row(102, { status: "watchlist" }) };
    store.sortCard("watchlist", CARDS[1]);
    store.sortCard("skip", CARDS[2]);
    answerSort(1, { ok: true, outcome: outcomeB });
    answerSort(2, FAILED);
    await settle();
    expect(snapshot().toast?.message).toBe("Added Title 102 to Watchlist");
    await store.undoLastSort();
    expect(undosSent()).toEqual([undoOf(1)]);
    await store.undoLastSort();
    expect(undosSent()).toHaveLength(1);
  });

  test("three sorts, the last two fail: one sort deep, so the first sort's Undo does not come back", async () => {
    await passFirst();
    store.sortCard("watchlist", CARDS[1]);
    store.sortCard("skip", CARDS[2]);
    answerSort(1, FAILED);
    await settle();
    answerSort(2, FAILED);
    await settle();
    expect(snapshot().toast).toBeNull();
    await store.undoLastSort();
    expect(undosSent()).toHaveLength(0);
  });

  test("three sorts, the last fails and then the second: still one sort deep, the first sort's Undo does not come back", async () => {
    await passFirst();
    store.sortCard("watchlist", CARDS[1]);
    store.sortCard("skip", CARDS[2]);
    answerSort(2, FAILED);
    await settle();
    expect(snapshot().toast?.message).toBe("Added Title 102 to Watchlist");
    answerSort(1, FAILED);
    await settle();
    expect(snapshot().toast).toBeNull();
    await store.undoLastSort();
    expect(undosSent()).toHaveLength(0);
  });

  test("a settings change after the tap drops both Undos: the failed sort brings nothing back", async () => {
    await passFirst();
    store.sortCard("watchlist", CARDS[1]);
    // The same user with other services: the queued cards' streaming data is stale, which ends the Undo window.
    store.startDeck(`user-${userSeq}`, "US:8", DEFAULT_DECK_CHOICE);
    expect(snapshot().toast).toBeNull();
    answerSort(1, FAILED);
    await settle();
    expect(snapshot().toast).toBeNull();
    await store.undoLastSort();
    expect(undosSent()).toHaveLength(0);
  });

  // A new deck between the tap and the failure changes nothing, as for any Undo: only a settings change ends the
  // Undo window (core's deckInputChange), and Check again keeps it. The failed card and the Undone card both land
  // on top of the new deck.
  const newDecks: { name: string; change: () => void }[] = [
    { name: "a new mode", change: () => store.chooseDeck({ ...DEFAULT_DECK_CHOICE, mode: "top_rated" }) },
    {
      name: "new filters",
      change: () => store.chooseDeck({ ...DEFAULT_DECK_CHOICE, filters: { ...DEFAULT_DECK_CHOICE.filters, type: "tv" } }),
    },
    { name: "Check again (a new deal)", change: () => store.startOver() },
  ];
  for (const { name, change } of newDecks) {
    test(`${name} after the tap: the failed sort still brings the earlier Undo back, onto the new deck`, async () => {
      await passFirst();
      store.sortCard("watchlist", CARDS[1]);
      change();
      await settle();
      // The later sort's own toast outlives the new deck, as before this change.
      expect(snapshot().toast?.message).toBe("Added to Watchlist");
      answerSort(1, FAILED);
      await settle();
      expect(top()).toBe(102);
      expect(snapshot().notice?.message).toBe("Couldn't save. Try again.");
      expect(snapshot().toast?.message).toBe("Passed Title 101");
      await store.undoLastSort();
      expect(undosSent()).toEqual([undoOf(0)]);
      expect(top()).toBe(101);
      await store.undoLastSort();
      expect(undosSent()).toHaveLength(1);
    });
  }

  test("a new user after the tap: the old user's failed sort brings nothing back", async () => {
    await passFirst();
    store.sortCard("watchlist", CARDS[1]);
    store.startDeck(`user-${++userSeq}`, "US:", DEFAULT_DECK_CHOICE);
    answerSort(1, FAILED);
    await settle();
    expect(snapshot().toast).toBeNull();
    await store.undoLastSort();
    expect(undosSent()).toHaveLength(0);
  });
});

// Issue 55 item 2: the app comes back to the foreground with Discover open (no remount), which is resumeDeck. It does
// what a return to the tab does (startDeck with the same user and settings).
describe("back in the foreground with Discover open (resumeDeck)", () => {
  const LOCKED: DeckResponse = { ok: true, page: { kind: "locked", mode: "for_you", ratedCount: 2, required: 5, remaining: 3 } };

  test("a locked deck asks again, and opens when ratings made elsewhere unlocked it", async () => {
    deckAnswer = async () => Response.json(LOCKED);
    store.startDeck(`user-${++userSeq}`, "US:", DEFAULT_DECK_CHOICE);
    await settle();
    expect(snapshot().gate?.kind).toBe("locked");
    deckAnswer = null;
    store.resumeDeck();
    await settle();
    expect(snapshot().gate).toBeNull();
    expect(top()).toBe(101);
  });

  test("a locked deck still locked stays locked", async () => {
    deckAnswer = async () => Response.json(LOCKED);
    store.startDeck(`user-${++userSeq}`, "US:", DEFAULT_DECK_CHOICE);
    await settle();
    store.resumeDeck();
    await settle();
    expect(snapshot().gate?.kind).toBe("locked");
    expect(top()).toBeNull();
  });

  test("after a failed page fetch, it tries again (back online)", async () => {
    deckAnswer = async () => {
      throw new TypeError("offline");
    };
    store.startDeck(`user-${++userSeq}`, "US:", DEFAULT_DECK_CHOICE);
    await settle();
    expect(snapshot().failed).toBe(true);
    deckAnswer = null;
    store.resumeDeck();
    await settle();
    expect(snapshot().failed).toBe(false);
    expect(top()).toBe(101);
  });

  test("with cards queued, it checks them for sorts made elsewhere and drops those", async () => {
    hiddenAnswer = async () => Response.json({ ok: true, hidden: [{ mediaType: "movie", tmdbId: 101 }] });
    store.resumeDeck();
    await settle();
    expect(hiddenChecks).toHaveLength(1);
    expect(top()).toBe(102);
    expect(queued(101)).toBe(false);
  });

  test("a gated deck sends no sorted-elsewhere check", async () => {
    deckAnswer = async () => Response.json(LOCKED);
    store.startDeck(`user-${++userSeq}`, "US:", DEFAULT_DECK_CHOICE);
    await settle();
    hiddenChecks = [];
    store.resumeDeck();
    await settle();
    expect(hiddenChecks).toHaveLength(0);
  });
});

// PR 182 review: a resume must never trade a correct locked screen for an error or a skeleton, and never reload the
// page under the Seen it sheet.
describe("a resume keeps what the screen shows until an answer replaces it", () => {
  const LOCKED: DeckResponse = { ok: true, page: { kind: "locked", mode: "for_you", ratedCount: 2, required: 5, remaining: 3 } };

  async function lockedDeck() {
    deckAnswer = async () => Response.json(LOCKED);
    store.startDeck(`user-${++userSeq}`, "US:", DEFAULT_DECK_CHOICE);
    await settle();
    expect(store.viewOf(snapshot()).kind).toBe("locked");
  }

  test("a locked deck whose re-check fails stays locked, with no error", async () => {
    await lockedDeck();
    deckAnswer = async () => {
      throw new TypeError("offline");
    };
    store.resumeDeck();
    await settle();
    expect(store.viewOf(snapshot()).kind).toBe("locked");
    expect(snapshot().failed).toBe(false);
    // The next return asks again, and an answer opens it.
    deckAnswer = null;
    store.resumeDeck();
    await settle();
    expect(top()).toBe(101);
  });

  test("a locked deck stays locked, not a skeleton, while a slow re-check is on its way", async () => {
    await lockedDeck();
    const reply = deferred<Response>();
    deckAnswer = () => reply.promise;
    store.resumeDeck();
    await settle();
    expect(store.viewOf(snapshot()).kind).toBe("locked");
    reply.resolve(Response.json({ ok: true, page: { kind: "cards", cards: CARDS, nextCursor: null } }));
    await settle();
    expect(snapshot().gate).toBeNull();
    expect(top()).toBe(101);
  });

  describe("a signed-out answer", () => {
    let reloads = 0;
    const hadWindow = "window" in globalThis;
    beforeEach(async () => {
      reloads = 0;
      // A deck whose page fetch failed, so the resume's fill sends a page fetch.
      deckAnswer = async () => {
        throw new TypeError("offline");
      };
      store.startDeck(`user-${++userSeq}`, "US:", DEFAULT_DECK_CHOICE);
      await settle();
      expect(snapshot().failed).toBe(true);
      // Only after startDeck, which hooks page events when a window exists.
      (globalThis as { window?: unknown }).window = { location: { reload: () => reloads++ } };
      deckAnswer = async () => Response.json({ ok: false, error: "signed_out" }, { status: 401 });
    });
    afterEach(() => {
      store.holdReload(false);
      store.holdReload(false, "feedback-ask");
      if (!hadWindow) delete (globalThis as { window?: unknown }).window;
    });

    test("reloads at once when no sheet is open", async () => {
      store.resumeDeck();
      await settle();
      expect(reloads).toBe(1);
    });

    test("waits while the Seen it sheet is open, and reloads once it closes", async () => {
      store.holdReload(true);
      store.resumeDeck();
      await settle();
      expect(reloads).toBe(0);
      store.holdReload(false);
      expect(reloads).toBe(1);
      // The held reload runs once.
      store.holdReload(true);
      store.holdReload(false);
      expect(reloads).toBe(1);
    });

    test("the feedback ask with words typed holds it too, without reading as a sort under way (issue 317)", async () => {
      store.holdReload(true, "feedback-ask");
      expect(snapshot().sheetOpen).toBe(false);
      store.resumeDeck();
      await settle();
      expect(reloads).toBe(0);
      store.holdReload(false, "feedback-ask");
      expect(reloads).toBe(1);
    });

    test("waits until the last sheet holding it lets go", async () => {
      store.holdReload(true);
      store.holdReload(true, "feedback-ask");
      store.resumeDeck();
      await settle();
      store.holdReload(false);
      expect(snapshot().sheetOpen).toBe(false);
      expect(reloads).toBe(0);
      store.holdReload(false, "feedback-ask");
      expect(reloads).toBe(1);
    });
  });
});

describe("each deck write marks its title as on its way until it settles (issue 191)", () => {
  const key = "movie:101";
  const pendingNow = () => getPendingTitles().has(key);

  test("a sort: pending from the tap until its answer, then the change is noted", async () => {
    store.sortCard("pass", CARDS[0]);
    expect(pendingNow()).toBe(true);
    const at = getChangeVersion();
    answerSort(0, { ok: true, outcome: { previous: null, current: row(101, {}) } });
    await settle();
    expect(pendingNow()).toBe(false);
    expect(titlesChangedSince(at)).toEqual(new Set([key]));
  });

  test("a sort that fails with no connection still ends the mark", async () => {
    store.sortCard("pass", CARDS[0]);
    sortRequests[0].reply.reject(new Error("network down"));
    await settle();
    expect(pendingNow()).toBe(false);
  });

  test("a sort that settles after the user changed still ends the mark", async () => {
    store.sortCard("pass", CARDS[0]);
    store.startDeck(`user-${++userSeq}`, "US:", DEFAULT_DECK_CHOICE);
    answerSort(0, { ok: true, outcome: { previous: null, current: row(101, {}) } });
    await settle();
    expect(pendingNow()).toBe(false);
  });

  test("Seen it: pending while its save is on its way", async () => {
    const answer = deferred<DeckActionResult>();
    seenAnswer = () => answer.promise;
    const saving = store.markCardSeen(CARDS[0], 8, null);
    expect(pendingNow()).toBe(true);
    answer.resolve({ ok: false, error: "Couldn't save. Try again." });
    await saving;
    expect(pendingNow()).toBe(false);
  });

  test("Undo: pending from the tap until the Undo's answer, whether it lands or fails", async () => {
    store.sortCard("pass", CARDS[0]);
    answerSort(0, { ok: true, outcome: { previous: null, current: row(101, {}) } });
    await settle();
    const answer = deferred<DeckActionResult>();
    undoAnswer = () => answer.promise;
    const undoing = store.undoLastSort();
    expect(pendingNow()).toBe(true);
    await settle();
    expect(pendingNow()).toBe(true);
    answer.reject(new Error("network down"));
    await undoing;
    expect(pendingNow()).toBe(false);
  });

  test("an Undo tapped while the sort is still saving: pending until both settle", async () => {
    store.sortCard("pass", CARDS[0]);
    const undoing = store.undoLastSort();
    expect(pendingNow()).toBe(true);
    answerSort(0, { ok: true, outcome: { previous: null, current: row(101, {}) } });
    await undoing;
    expect(pendingNow()).toBe(false);
  });
});

describe("the sort count onboarding reads counts sorts only, not new toasts", () => {
  test("a failed save that puts the earlier Undo back adds no sort", async () => {
    expect(snapshot().sorts).toBe(0);
    store.sortCard("pass", CARDS[0]);
    answerSort(0, { ok: true, outcome: { previous: null, current: row(101, { status: "passed" }) } as never });
    await settle();
    expect(snapshot().sorts).toBe(1);
    const passToast = snapshot().toast!;
    store.sortCard("skip", CARDS[1]);
    expect(snapshot().sorts).toBe(2);
    answerSort(1, { ok: false, error: "Couldn't save. Try again." });
    await settle();
    // The Pass's Undo is back as a new toast, but no new sort was made.
    expect(snapshot().toast?.message).toBe("Passed Title 101");
    expect(snapshot().toast?.id).not.toBe(passToast.id);
    expect(snapshot().sorts).toBe(2);
  });

  test("an Undo with no answer, offered again, adds no sort", async () => {
    store.sortCard("pass", CARDS[0]);
    answerSort(0, { ok: true, outcome: { previous: null, current: row(101, {}) } as never });
    await settle();
    const first = snapshot().toast!;
    undoAnswer = async () => {
      throw new Error("network down");
    };
    await store.undoLastSort();
    expect(snapshot().toast?.id).not.toBe(first.id);
    expect(snapshot().sorts).toBe(1);
  });

  test("a new user's deck starts the count again", async () => {
    store.sortCard("pass", CARDS[0]);
    expect(snapshot().sorts).toBe(1);
    store.startDeck(`user-${++userSeq}`, "US:", DEFAULT_DECK_CHOICE);
    await settle();
    expect(snapshot().sorts).toBe(0);
    // Answered, so the title's saves (title-saves, kept across tests) are not left waiting behind it.
    answerSort(0, { ok: false, error: "Couldn't save. Try again." });
    await settle();
  });
});

describe("the first page asked for from the HTML (early-page.ts)", () => {
  const g = globalThis as unknown as Record<string, unknown>;
  beforeEach(() => {
    // The store hooks page exit on its first start in a browser. These fakes take the listeners and drop them.
    g.document = { addEventListener: () => {} };
  });
  afterEach(() => {
    // Deleted, not set to undefined: other test files tell server from browser by whether `window` exists.
    delete g.window;
    delete g.document;
  });

  test("a deck starting with the page's seed takes the early answer and sends no request of its own", async () => {
    const early = [{ ...CARDS[1] }];
    let deckFetches = 0;
    deckAnswer = async () => {
      deckFetches++;
      return Response.json({ ok: true, page: { kind: "cards", cards: CARDS, nextCursor: null } });
    };
    g.window = {
      addEventListener: () => {},
      __potatoEarlyDeck: { url: "/api/deck?shuffle=seedFromPage", answer: Promise.resolve({ ok: true, page: { kind: "cards", cards: early, nextCursor: null } }) },
    };
    store.startDeck(`user-${++userSeq}`, "US:", DEFAULT_DECK_CHOICE, "seedFromPage");
    await settle();
    expect(snapshot().queue.shuffleSeed).toBe("seedFromPage");
    expect(top()).toBe(CARDS[1].tmdbId);
    expect(deckFetches).toBe(0);
  });

  test("a failed early request is asked again with the same seed", async () => {
    const asked: string[] = [];
    const realDeckFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith("/api/deck?")) asked.push(String(input));
      return realDeckFetch(input, init);
    }) as typeof fetch;
    try {
      g.window = { addEventListener: () => {}, __potatoEarlyDeck: { url: "/api/deck?shuffle=s2", answer: Promise.resolve(null) } };
      store.startDeck(`user-${++userSeq}`, "US:", DEFAULT_DECK_CHOICE, "s2");
      await settle();
      expect(asked).toEqual(["/api/deck?shuffle=s2"]);
      expect(top()).toBe(101);
    } finally {
      globalThis.fetch = realDeckFetch;
    }
  });
});

describe("the races the review of #351 found", () => {
  /** Runs `body` with the save limit (bounded-saves' 15 s) cut to nothing, so an Undo's wait runs out at once. */
  async function withShortSaveLimit(body: () => Promise<void>) {
    const real = globalThis.setTimeout;
    globalThis.setTimeout = ((fn: () => void, ms?: number) => real(fn, ms === 15_000 ? 0 : ms)) as typeof setTimeout;
    try {
      await body();
    } finally {
      globalThis.setTimeout = real;
    }
  }

  test("1: the sort failed with an answer, then the Undo got none: the card stays, and nothing is said", async () => {
    store.sortCard("pass", CARDS[0]);
    const answer = deferred<DeckActionResult>();
    undoAnswer = () => answer.promise;
    const undoing = store.undoLastSort();
    answerSort(0, { ok: false, error: "Couldn't save. Try again." });
    await settle();
    answer.reject(new Error("network down"));
    await undoing;
    expect(top()).toBe(101);
    expect(snapshot().notice).toBeNull();
    expect(snapshot().toast).toBeNull();
  });

  test("1: the sort answered that its Undo landed, then the Undo got no answer: the card stays, and nothing is said", async () => {
    store.sortCard("pass", CARDS[0]);
    const answer = deferred<DeckActionResult>();
    undoAnswer = () => answer.promise;
    const undoing = store.undoLastSort();
    answerSort(0, { ok: false, error: "Undone.", undone: true });
    await settle();
    answer.reject(new Error("network down"));
    await undoing;
    await settle();
    expect(top()).toBe(101);
    expect(snapshot().notice).toBeNull();
    expect(snapshot().toast).toBeNull();
    // No Undo answer named the row, so the deck's check asks whether the title is on a list elsewhere.
    expect(hiddenChecks.length).toBeGreaterThan(0);
  });

  test("2: a late stale refusal beside a sort still on its way waits for the sort, which wrote nothing", async () => {
    await withShortSaveLimit(async () => {
      store.sortCard("pass", CARDS[0]);
      const answer = deferred<DeckActionResult>();
      undoAnswer = () => answer.promise;
      await store.undoLastSort();
      expect(snapshot().toast?.message).toBe("Passed");
      answer.resolve({ ok: false, stale: true, error: "Couldn't undo: this title changed since." });
      await settle();
      // Waiting on the sort: the refusal says nothing yet.
      expect(snapshot().notice?.message).not.toBe("Couldn't undo: this title changed since.");
      answerSort(0, { ok: false, stale: true, error: "Already on your Watchlist." });
      await settle();
      expect(queued(101)).toBe(false);
      expect(snapshot().notice?.message).toBe("Already on your Watchlist.");
    });
  });

  test("2: an Undo offered again reads the sort's answer that came after it was offered", async () => {
    store.sortCard("pass", CARDS[0]);
    undoAnswer = async () => {
      throw new Error("network down");
    };
    await store.undoLastSort();
    // The sort lands after the Undo was offered again, over a title on the Watchlist (its earlier row).
    answerSort(0, { ok: true, outcome: { previous: PREVIOUS.watchlist(101), current: row(101, { status: "passed" }) } });
    await settle();
    const answer = deferred<DeckActionResult>();
    undoAnswer = () => answer.promise;
    const undoing = store.undoLastSort();
    // Placed at the tap from the sort's answer: back on the Watchlist, so not on top.
    expect(queued(101)).toBe(false);
    answer.resolve({ ok: true, outcome: { previous: row(101, { status: "passed" }), current: PREVIOUS.watchlist(101) } as never });
    await undoing;
    expect(queued(101)).toBe(false);
  });

  test("3: the sort answers that an Undo offered again landed, and the title is on a list elsewhere: the card stays out", async () => {
    store.sortCard("pass", CARDS[0]);
    undoAnswer = async () => {
      throw new Error("network down");
    };
    await store.undoLastSort();
    hiddenAnswer = async () => Response.json({ ok: true, hidden: [{ mediaType: "movie", tmdbId: 101 }] });
    answerSort(0, { ok: false, error: "Undone.", undone: true });
    await settle();
    expect(queued(101)).toBe(false);
    expect(snapshot().notice).toBeNull();
    expect(snapshot().toast).toBeNull();
  });

  test("4: a refused Undo waiting on its sort does not take out the card a newer Undo brought back", async () => {
    store.sortCard("pass", CARDS[0]);
    undoAnswer = async () => ({ ok: false, stale: true, error: "Couldn't undo: this title changed since." });
    const undoing = store.undoLastSort();
    await settle();
    // Sorted again and undone while the first sort is still on its way.
    store.sortCard("watchlist", CARDS[0]);
    undoAnswer = async () => ({ ok: true, outcome: { previous: null, current: null } });
    await store.undoLastSort();
    expect(top()).toBe(101);
    // The first sort lands: the first Undo's refusal now reads as the sort standing, but the screen has moved on.
    answerSort(0, { ok: true, outcome: { previous: null, current: row(101, { status: "passed" }) } });
    await undoing;
    await settle();
    answerSort(1, { ok: false, error: "Undone.", undone: true });
    await settle();
    expect(top()).toBe(101);
    expect(snapshot().notice).toBeNull();
  });
});

// Issue 41: the sheet covers the notice, so a notice that came up under it was never seen.
describe("a notice and the Seen it sheet", () => {
  const SEEN: DeckActionResult = { ok: true, outcome: { previous: null, current: row(102, { status: "seen", rating: 8 }) } } as never;
  const FAILED: DeckActionResult = { ok: false, error: "Couldn't save. Try again." };

  test("an earlier card's failure that arrives under the open sheet is still there after Save", async () => {
    store.sortCard("pass", CARDS[0]);
    store.holdReload(true);
    try {
      answerSort(0, FAILED);
      await settle();
      seenAnswer = async () => SEEN;
      expect(await store.markCardSeen(CARDS[1], 8, null)).toBeNull();
    } finally {
      store.holdReload(false);
    }
    expect(snapshot().notice?.message).toBe("Couldn't save. Try again.");
    expect(snapshot().toast?.message).toBe("Marked as seen");
    // The next sort clears it, as it does any old notice.
    store.sortCard("pass", CARDS[2]);
    expect(snapshot().notice).toBeNull();
    answerSort(1, { ok: true, outcome: { previous: null, current: row(103, {}) } });
    await settle();
  });

  test("a notice that was up before the sheet opened is old news after Save", async () => {
    store.sortCard("pass", CARDS[0]);
    answerSort(0, FAILED);
    await settle();
    expect(snapshot().notice).not.toBeNull();
    store.holdReload(true);
    try {
      seenAnswer = async () => SEEN;
      expect(await store.markCardSeen(CARDS[1], 8, null)).toBeNull();
    } finally {
      store.holdReload(false);
    }
    expect(snapshot().notice).toBeNull();
  });
});

describe("a Seen it save of the sheet's own that failed late", () => {
  test("its notice goes once Save is tapped again and lands", async () => {
    // Run the 15 second wait for an answer out at once.
    const real = globalThis.setTimeout;
    globalThis.setTimeout = ((fn: () => void, ms?: number) => real(fn, ms === 15_000 ? 0 : ms)) as typeof setTimeout;
    const opened = {};
    store.holdReload(true);
    try {
      const slow = deferred<DeckActionResult>();
      seenAnswer = () => slow.promise;
      expect(await store.markCardSeen(CARDS[0], 8, null, undefined, opened)).toBe("No answer yet. Your save may still go through.");
      slow.resolve({ ok: false, error: "Couldn't save. Try again." });
      await settle();
      expect(snapshot().notice?.message).toBe("Couldn't save. Try again.");
      globalThis.setTimeout = real;
      seenAnswer = async () => ({ ok: true, outcome: { previous: null, current: row(101, { status: "seen", rating: 8 }) } });
      expect(await store.markCardSeen(CARDS[0], 8, null, undefined, opened)).toBeNull();
    } finally {
      globalThis.setTimeout = real;
      store.holdReload(false);
    }
    expect(snapshot().notice).toBeNull();
  });

  test("the same when the sheet was closed and opened again for the second Save", async () => {
    const real = globalThis.setTimeout;
    globalThis.setTimeout = ((fn: () => void, ms?: number) => real(fn, ms === 15_000 ? 0 : ms)) as typeof setTimeout;
    try {
      const slow = deferred<DeckActionResult>();
      seenAnswer = () => slow.promise;
      store.holdReload(true);
      expect(await store.markCardSeen(CARDS[0], 8, null, undefined, {})).toBe("No answer yet. Your save may still go through.");
      store.holdReload(false);
      store.holdReload(true);
      globalThis.setTimeout = real;
      const second = store.markCardSeen(CARDS[0], 6, null, undefined, {});
      seenAnswer = async () => ({ ok: true, outcome: { previous: null, current: row(101, { status: "seen", rating: 6 }) } });
      slow.resolve({ ok: false, error: "Couldn't save. Try again." });
      expect(await second).toBeNull();
    } finally {
      globalThis.setTimeout = real;
      store.holdReload(false);
    }
    expect(snapshot().toast?.message).toBe("Marked as seen");
    expect(snapshot().notice).toBeNull();
  });
});

describe("the title in a brought-back Undo (issue 179)", () => {
  const cases = [
    ["pass", "Passed Title 101"],
    ["skip", "Skipped Title 101 for now"],
    ["watchlist", "Added Title 101 to Watchlist"],
  ] as const;
  for (const [kind, words] of cases) {
    test(`${kind}: "${words}"`, async () => {
      store.sortCard(kind, CARDS[0]);
      expect(snapshot().toast?.message).not.toContain("Title 101");
      answerSort(0, { ok: true, outcome: { previous: null, current: row(101, {}) } });
      await settle();
      store.sortCard("pass", CARDS[1]);
      answerSort(1, { ok: false, error: "Couldn't save. Try again." });
      await settle();
      expect(snapshot().toast?.message).toBe(words);
    });
  }
});

describe("a sort that fails after a settings change (issue 41)", () => {
  test("its title is dealt again, even when the new deck's pages had ended", async () => {
    store.sortCard("pass", CARDS[0]);
    store.startDeck(`user-${userSeq}`, "US:8", DEFAULT_DECK_CHOICE);
    await settle();
    // The new deck's one page came and went while the sort was still saving, so it left the title out.
    expect(snapshot().queue.exhausted).toBe(true);
    expect(queued(101)).toBe(false);
    answerSort(0, { ok: false, error: "Couldn't save. Try again." });
    await settle();
    expect(snapshot().notice?.message).toBe("Couldn't save. Try again: Title 101.");
    // Sort on until the queue runs low and asks for more.
    for (const c of CARDS.slice(1, 5)) {
      store.sortCard("pass", c);
      answerSort(sortRequests.length - 1, { ok: true, outcome: { previous: null, current: row(c.tmdbId, {}) } });
    }
    await settle();
    expect(queued(101)).toBe(true);
  });
});

describe("a page on its way when the sorted-elsewhere check is sent (issue 55)", () => {
  test("its cards are checked once it lands", async () => {
    const page = deferred<Response>();
    deckAnswer = () => page.promise;
    store.startDeck(`user-${++userSeq}`, "US:", DEFAULT_DECK_CHOICE);
    await settle();
    // 101 is sorted elsewhere after the server read the page, and then the app comes back.
    hiddenAnswer = async () => Response.json({ ok: true, hidden: [{ mediaType: "movie", tmdbId: 101 }] });
    store.resumeDeck();
    await settle();
    page.resolve(Response.json({ ok: true, page: { kind: "cards", cards: CARDS, nextCursor: null } } satisfies DeckResponse));
    await settle();
    expect(queued(101)).toBe(false);
    expect(top()).toBe(102);
    expect(hiddenChecks).toHaveLength(1);
  });

  test("the same when a check of the queued cards is still on its way as the page lands", async () => {
    // One card queued, and the next page on its way.
    deckAnswer = async () => Response.json({ ok: true, page: { kind: "cards", cards: [CARDS[7]], nextCursor: "c" } } satisfies DeckResponse);
    const page = deferred<Response>();
    let asked = 0;
    const first = deckAnswer;
    deckAnswer = () => (asked++ === 0 ? first() : page.promise);
    store.startDeck(`user-${++userSeq}`, "US:", DEFAULT_DECK_CHOICE);
    await settle();
    expect(top()).toBe(108);
    const slow = deferred<Response>();
    hiddenAnswer = () => (hiddenChecks.length === 1 ? slow.promise : Promise.resolve(Response.json({ ok: true, hidden: [{ mediaType: "movie", tmdbId: 101 }] })));
    store.resumeDeck();
    page.resolve(Response.json({ ok: true, page: { kind: "cards", cards: CARDS, nextCursor: null } } satisfies DeckResponse));
    await settle();
    slow.resolve(Response.json({ ok: true, hidden: [] }));
    await settle();
    expect(queued(101)).toBe(false);
  });

  test("a return while a check is out sends its own, since a title may have been sorted elsewhere after the first", async () => {
    const slow = deferred<Response>();
    hiddenAnswer = () => (hiddenChecks.length === 1 ? slow.promise : Promise.resolve(Response.json({ ok: true, hidden: [{ mediaType: "movie", tmdbId: 101 }] })));
    store.resumeDeck();
    store.resumeDeck();
    await settle();
    expect(hiddenChecks).toHaveLength(2);
    expect(top()).toBe(102);
    slow.resolve(Response.json({ ok: true, hidden: [] }));
    await settle();
    expect(queued(101)).toBe(false);
  });

  test("a page asked for after the return needs no check of its own", async () => {
    deckAnswer = async () => {
      throw new TypeError("offline");
    };
    store.startDeck(`user-${++userSeq}`, "US:", DEFAULT_DECK_CHOICE);
    await settle();
    deckAnswer = null;
    store.resumeDeck();
    await settle();
    expect(top()).toBe(101);
    expect(hiddenChecks).toHaveLength(0);
  });
});

describe("the same button on the same card after a sort got no answer", () => {
  const SAVED = { ok: true, outcome: { previous: null, current: row(101, { status: "watchlist" }) } } as const;
  const idOf = (i: number) => sortRequests[i].body.writeId;
  // The saves for a title leave in order across the page, so one left on its way would hold up the next test's.
  afterEach(async () => {
    for (let i = 0; i < sortRequests.length; i++) {
      answerSort(i, SAVED);
      await settle();
    }
  });
  /** Sorts the card on top, loses the answer, and returns the card, back on top. */
  async function lose(kind: "pass" | "skip" | "watchlist") {
    const card = snapshot().queue.cards[0];
    store.sortCard(kind, card);
    sortRequests.at(-1)!.reply.reject(new TypeError("Failed to fetch"));
    await settle();
    expect(snapshot().queue.cards[0]).toBe(card);
    return card;
  }

  test("sends the same write id, and its Undo names it", async () => {
    const card = await lose("watchlist");
    store.sortCard("watchlist", card);
    expect(idOf(1)).toBe(idOf(0));
    answerSort(1, SAVED);
    await settle();
    expect(queued(101)).toBe(false);
    expect(snapshot().notice).toBeNull();
    await store.undoLastSort();
    expect(undoCalls).toEqual([undoOf(0)]);
    expect(top()).toBe(101);
    // That id has had an Undo: the next tap is a new one.
    store.sortCard("watchlist", card);
    expect(idOf(2)).not.toBe(idOf(0));
  });

  test("stays the same tap while no answer comes", async () => {
    await lose("skip");
    await lose("skip");
    store.sortCard("skip", snapshot().queue.cards[0]);
    expect(idOf(1)).toBe(idOf(0));
    expect(idOf(2)).toBe(idOf(0));
  });

  test("another button is a new tap, and so is the first button after it", async () => {
    const card = await lose("skip");
    await lose("pass");
    store.sortCard("skip", card);
    expect(new Set([idOf(0), idOf(1), idOf(2)]).size).toBe(3);
  });

  test("a refusal gives the id up", async () => {
    const card = snapshot().queue.cards[0];
    store.sortCard("pass", card);
    answerSort(0, { ok: false, error: "Couldn't save: this title changed just now. Try again." });
    await settle();
    store.sortCard("pass", card);
    expect(idOf(1)).not.toBe(idOf(0));
  });

  // The server's own fault says nothing about whether the sort landed, so it is no refusal.
  const FAULT = { ok: false, error: "Couldn't save. Try again.", retry: true } as const;

  test("a server fault keeps the id, on a first tap", async () => {
    const card = snapshot().queue.cards[0];
    store.sortCard("skip", card);
    answerSort(0, FAULT);
    await settle();
    expect(top()).toBe(101);
    expect(snapshot().notice?.message).toBe(FAULT.error);
    store.sortCard("skip", card);
    expect(idOf(1)).toBe(idOf(0));
  });

  test("a server fault on the same tap sent again sends nothing more by itself, and keeps the id", async () => {
    const card = await lose("skip");
    store.sortCard("skip", card);
    answerSort(1, FAULT);
    await settle();
    expect(sortRequests).toHaveLength(2);
    expect(top()).toBe(101);
    store.sortCard("skip", card);
    expect(idOf(2)).toBe(idOf(0));
  });

  test("a sort that failed with a server fault may have landed, so its Undo, failed too, is offered again", async () => {
    const card = snapshot().queue.cards[0];
    store.sortCard("skip", card);
    const answer = deferred<DeckActionResult>();
    undoAnswer = () => answer.promise as never;
    const undoing = store.undoLastSort();
    answerSort(0, FAULT);
    await settle();
    answer.resolve({ ok: false, error: "Couldn't undo. Try again.", retry: true });
    await undoing;
    await settle();
    expect(snapshot().toast?.message).toBe("Skipped for now");
    expect(snapshot().notice?.message).toBe("Couldn't undo. Try again.");
  });

  test("an id whose Undo was tapped is never sent again, even after the Undo failed", async () => {
    const card = snapshot().queue.cards[0];
    undoAnswer = async () => {
      throw new Error("network down");
    };
    store.sortCard("pass", card);
    const undoing = store.undoLastSort();
    sortRequests[0].reply.reject(new TypeError("Failed to fetch"));
    await undoing;
    await settle();
    store.sortCard("pass", card);
    await settle();
    expect(idOf(1)).not.toBe(idOf(0));
  });

  test("refused, it goes once more with an id of its own, which its Undo names", async () => {
    // The first tap landed, and another device skipped the title since: the old id is refused, a new tap goes over it.
    const card = await lose("watchlist");
    store.sortCard("watchlist", card);
    answerSort(1, { ok: false, stale: true, error: "Already skipped. It comes back to Discover later." });
    await settle();
    expect(sortRequests).toHaveLength(3);
    expect(idOf(1)).toBe(idOf(0));
    expect(idOf(2)).not.toBe(idOf(0));
    expect(snapshot().notice).toBeNull();
    const undoing = store.undoLastSort();
    expect(undoCalls).toEqual([undoOf(2)]);
    answerSort(2, SAVED);
    await undoing;
  });

  test("refused after its Undo was tapped, it is not sent again", async () => {
    const card = await lose("watchlist");
    store.sortCard("watchlist", card);
    const undoing = store.undoLastSort();
    expect(undoCalls).toEqual([undoOf(1)]);
    answerSort(1, { ok: false, stale: true, error: "Already on your Passed list." });
    await undoing;
    await settle();
    expect(sortRequests).toHaveLength(2);
  });

  test("refused twice, the title's place shows and the card stays out", async () => {
    const card = await lose("watchlist");
    store.sortCard("watchlist", card);
    for (const i of [1, 2]) {
      answerSort(i, { ok: false, stale: true, error: "Already on your Passed list." });
      await settle();
    }
    expect(sortRequests).toHaveLength(3);
    expect(queued(101)).toBe(false);
    expect(snapshot().notice?.message).toBe("Already on your Passed list.");
  });
});
