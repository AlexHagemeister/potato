// The server half of a Lists save's `retry` flag (issue 212): the server's own fault (a thrown error) sets it on
// every save, since a throw can follow a commit and the screen must read the lists again. A core refusal, answered by
// its code, never does. And Remove rating's own words when core refuses it because the title changed elsewhere.

import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";

import * as realLibrary from "@/core/library";

let answer: () => Promise<unknown> = async () => ({ ok: true, value: { previous: null, current: null } });
/** What core's read after a refusal answers: null when the refusal doesn't mean the title changed elsewhere. */
let changed: { current: unknown } | null = null;
let readArgs: unknown[] = [];

mock.module("@/lib/current-user", () => ({
  getCurrentUserForRequest: async () => ({ id: "user-1" }),
}));

// Bun keeps a module mock for the whole run, and a mock that loads a module first fixes its export names (Bun 1.3.5). So the
// real module is loaded first (the import above) and the mock only patches it, and it is put back after this file,
// so no other test file gets this one's fakes or misses an export they lack (issue 363).
const library = { ...realLibrary };
afterAll(() => {
  mock.module("@/core/library", () => library);
});

// The core exports the saves module imports. The real ones would reach the database.
mock.module("@/core/library", () => ({
  moveTitle: () => answer(),
  updateRatingReview: () => answer(),
  removeRatingReview: () => answer(),
  restoreTitleState: () => answer(),
  readChangedElsewhere: async (...args: unknown[]) => {
    readArgs = args;
    return changed;
  },
}));

// A query string loads a fresh copy, so another test file's mock of "./saves" does not stand in for it.
const realPath = "./saves?real";
const saves = (await import(realPath)) as typeof import("./saves");

const ref = { mediaType: "movie", tmdbId: 550 } as const;
const shown = { rating: 8, review: null };
const outcome = { previous: null, current: null } as never;
const each = [
  ["+ Watchlist", () => saves.addToWatchlistAction(ref)],
  ["Watchlist to Seen", () => saves.markSeenAction(ref, 8, "")],
  ["Edit rating", () => saves.editRatingAction(ref, 7, "", shown)],
  ["Remove rating", () => saves.removeRatingAction(ref, 8, null)],
  ["Undo", () => saves.undoAction(ref, outcome)],
] as const;

beforeEach(() => {
  answer = async () => ({ ok: true, value: { previous: null, current: null } });
  changed = null;
  readArgs = [];
});

describe("a Lists save's retry flag", () => {
  for (const [name, save] of each) {
    test(`${name}: a thrown error answers with retry`, async () => {
      answer = async () => {
        throw new Error("db down");
      };
      const result = await save();
      expect(result.ok).toBe(false);
      expect(!result.ok && result.retry).toBe(true);
    });

    test(`${name}: a core refusal never does`, async () => {
      answer = async () => ({ ok: false, error: { code: "invalid_rating" } });
      const result = await save();
      expect(result.ok).toBe(false);
      expect(!result.ok && result.retry).toBeFalsy();
    });
  }

  test("an Undo's server fault says undo", async () => {
    answer = async () => {
      throw new Error("db down");
    };
    expect(await saves.undoAction(ref, outcome)).toEqual({ ok: false, error: "Couldn't undo. Try again.", retry: true });
  });
});

describe("Remove rating refused because the title changed elsewhere", () => {
  const seenNow = { mediaType: "movie", tmdbId: 550, status: "seen", rating: 6, review: "Changed." } as never;
  const watchlistNow = { mediaType: "movie", tmdbId: 550, status: "watchlist", rating: null, review: null } as never;
  const CHANGED = "Not removed: the rating or review changed since you opened this. Open Edit rating to see it.";
  const GONE = "Not removed: this title changed since you opened this and isn't on your Seen list now.";

  test("a changed rating or review says so, with the title's row as it is now", async () => {
    const error = { code: "stale_value" };
    answer = async () => ({ ok: false, error });
    changed = { current: seenNow };
    expect(await saves.removeRatingAction(ref, 8, null)).toStrictEqual({ ok: false, error: CHANGED, stale: true, current: seenNow });
    expect(readArgs).toEqual(["user-1", ref, error]);
  });

  test("a title that left Seen says so, with where it is now", async () => {
    answer = async () => ({ ok: false, error: { code: "wrong_state", status: "watchlist", expected: ["seen"] } });
    changed = { current: watchlistNow };
    expect(await saves.removeRatingAction(ref, 8, null)).toStrictEqual({ ok: false, error: GONE, stale: true, current: watchlistNow });
  });

  test("a title on no list now carries current: null", async () => {
    answer = async () => ({ ok: false, error: { code: "not_found" } });
    changed = { current: null };
    expect(await saves.removeRatingAction(ref, 8, null)).toStrictEqual({ ok: false, error: GONE, stale: true, current: null });
  });

  test("when the row can't be read, the words and stale come without current", async () => {
    answer = async () => ({ ok: false, error: { code: "stale_value" } });
    changed = { current: undefined };
    expect(await saves.removeRatingAction(ref, 8, null)).toStrictEqual({ ok: false, error: CHANGED, stale: true });
  });

  test("any other refusal is a bug, worded as one, not stale", async () => {
    answer = async () => ({ ok: false, error: { code: "invalid_rating" } });
    const error = console.error;
    console.error = () => {};
    try {
      expect(await saves.removeRatingAction(ref, 8, null)).toStrictEqual({ ok: false, error: "Couldn't remove. Try again." });
    } finally {
      console.error = error;
    }
  });
});
