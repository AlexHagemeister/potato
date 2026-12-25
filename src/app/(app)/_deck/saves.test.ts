// The server half of an Undo's `retry` flag (issue 211): only the server's own fault (a thrown error) sets it.
// A core refusal, answered by its code, comes out the same on every try and never does. And the Discover sort's
// write id (issue 338): passed to core, and a sort its Undo beat to the server answered as expected, not a failure.

import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";

import * as realLibrary from "@/core/library";

import type { CoreError } from "@/core/library";

let restoreAnswer: () => Promise<unknown> = async () => ({ ok: true, value: { previous: null, current: null } });
let passAnswer: () => Promise<unknown> = async () => ({ ok: false, error: { code: "unset" } });
let passOptions: unknown = null;
let signedIn = true;

mock.module("@/lib/current-user", () => ({
  getCurrentUserForRequest: async () => (signedIn ? { id: "user-1" } : null),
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
  getTitleState: async () => ({ ok: false, error: { code: "not_found" } }),
  isChangedElsewhere: (error: CoreError) =>
    error.code === "wrong_state" || error.code === "stale_value" || error.code === "not_found",
  readChangedElsewhere: async () => ({ current: null }),
  markSeen: async () => {
    throw new Error("db down");
  },
  passTitle: (_user: string, _ref: unknown, options: unknown) => {
    passOptions = options;
    return passAnswer();
  },
  skipTitle: async () => ({ ok: false, error: { code: "unset" } }),
  watchlistTitle: async () => ({ ok: false, error: { code: "unset" } }),
  restoreTitleState: () => restoreAnswer(),
  undoWrite: () => restoreAnswer(),
  saveDeckChoice: async () => ({ ok: false, error: { code: "unset" } }),
}));

// A query string loads a fresh copy, so another test file's mock of "./saves" does not stand in for it.
const realPath = "./saves?real";
const actions = (await import(realPath)) as typeof import("./saves");

const ref = { mediaType: "movie", tmdbId: 1 } as const;
const outcome = { previous: null, current: null } as never;
const refuse = (error: object) => async () => ({ ok: false, error });

beforeEach(() => {
  signedIn = true;
  passOptions = null;
  passAnswer = async () => ({ ok: false, error: { code: "unset" } });
  restoreAnswer = async () => ({ ok: true, value: { previous: null, current: null } });
});

describe("an Undo's retry flag", () => {
  const byWriteId = (r: typeof ref) => actions.undoDeckWriteAction(r, "w-1");
  Object.defineProperty(byWriteId, "name", { value: "undoDeckWriteAction" });
  for (const undo of [actions.undoSortAction, actions.undoCardSortAction, byWriteId]) {
    test(`${undo.name}: a thrown error offers the Undo again`, async () => {
      restoreAnswer = async () => {
        throw new Error("db down");
      };
      const result = await undo(ref, outcome);
      expect(result).toEqual({ ok: false, error: "Couldn't undo. Try again.", retry: true });
    });

    for (const error of [
      { code: "invalid_snapshot", message: "bad" },
      { code: "invalid_title", message: "bad" },
      { code: "invalid_move", message: "bad" },
    ]) {
      test(`${undo.name}: ${error.code} gives no retry`, async () => {
        restoreAnswer = refuse(error);
        const result = await undo(ref, outcome);
        expect(result.ok).toBe(false);
        expect(result).not.toHaveProperty("retry");
      });
    }

    test(`${undo.name}: a stale refusal gives no retry`, async () => {
      restoreAnswer = refuse({ code: "wrong_state", status: "passed", expected: [] });
      const result = await undo(ref, outcome);
      expect(result).toMatchObject({ ok: false, stale: true });
      expect(result).not.toHaveProperty("retry");
    });

    test(`${undo.name}: signed out gives no retry`, async () => {
      signedIn = false;
      const result = await undo(ref, outcome);
      expect(result.ok).toBe(false);
      expect(result).not.toHaveProperty("retry");
    });
  }

  test("a thrown error on a save (not an Undo) gives no retry", async () => {
    const result = await actions.markSeenAction(ref, 7, null);
    expect(result).not.toHaveProperty("retry");
  });
});

describe("a title card's sort (issue 97)", () => {
  const onWatchlist = () => {
    passAnswer = refuse({ code: "wrong_state", status: "watchlist", expected: [] });
  };

  test("from no list: tells core so with the tap's id, and a refusal says where the title is", async () => {
    onWatchlist();
    const result = await actions.sortCardAction("pass", ref, true, "w-1");
    expect(passOptions).toEqual({ shownOnNoList: true, deck: undefined, writeId: "w-1" });
    expect(result).toMatchObject({ ok: false, stale: true, error: "Already on your Watchlist." });
  });

  test("an older client's request, or a claim that isn't strictly true, asks core for the move it made before", async () => {
    passAnswer = refuse({ code: "wrong_state", status: "seen", expected: [] });
    for (const claim of [undefined, false, "true", 1]) {
      await actions.sortCardAction("pass", ref, claim as never);
      expect(passOptions).toEqual({ shownOnNoList: false, deck: undefined });
    }
  });

  test("a title marked Seen elsewhere keeps the button's own words, whatever the card showed", async () => {
    passAnswer = refuse({ code: "wrong_state", status: "seen", expected: [] });
    for (const claim of [undefined, true]) {
      const result = await actions.sortCardAction("pass", ref, claim);
      expect(!result.ok && result.error).toStartWith("Not passed: you already marked this Seen");
    }
  });
});

describe("a Discover sort's write id (issue 338)", () => {
  test("is passed to core with the sort", async () => {
    passAnswer = async () => ({ ok: true, value: { previous: null, current: null } });
    await actions.sortDeckCardAction("pass", ref, undefined, "w-1");
    expect(passOptions).toEqual({ shownOnNoList: true, deck: undefined, writeId: "w-1" });
  });

  test("a sort its Undo beat to the server answers `undone`, and is not logged as a failure", async () => {
    passAnswer = refuse({ code: "write_undone" });
    const logged: unknown[] = [];
    const error = console.error;
    console.error = (...args: unknown[]) => void logged.push(args);
    try {
      const result = await actions.sortDeckCardAction("pass", ref, undefined, "w-1");
      expect(result).toMatchObject({ ok: false, undone: true });
      expect(result).not.toHaveProperty("stale");
    } finally {
      console.error = error;
    }
    expect(logged).toEqual([]);
  });
});
