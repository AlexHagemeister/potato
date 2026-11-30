// The server half of an Undo's `retry` flag (issue 211): only the server's own fault (a thrown error) sets it.
// A core refusal, answered by its code, comes out the same on every try and never does.

import { beforeEach, describe, expect, mock, test } from "bun:test";

import type { CoreError } from "@/core/library";

let restoreAnswer: () => Promise<unknown> = async () => ({ ok: true, value: { previous: null, current: null } });
let signedIn = true;

mock.module("@/lib/current-user", () => ({
  getCurrentUserForRequest: async () => (signedIn ? { id: "user-1" } : null),
}));

// The core exports the actions module imports. The real ones would reach the database.
mock.module("@/core/library", () => ({
  getTitleState: async () => ({ ok: false, error: { code: "not_found" } }),
  isChangedElsewhere: (error: CoreError) =>
    error.code === "wrong_state" || error.code === "stale_value" || error.code === "not_found",
  readChangedElsewhere: async () => ({ current: null }),
  markSeen: async () => {
    throw new Error("db down");
  },
  passTitle: async () => ({ ok: false, error: { code: "unset" } }),
  skipTitle: async () => ({ ok: false, error: { code: "unset" } }),
  watchlistTitle: async () => ({ ok: false, error: { code: "unset" } }),
  restoreTitleState: () => restoreAnswer(),
  saveDeckChoice: async () => ({ ok: false, error: { code: "unset" } }),
}));

// A query string loads a fresh copy, so another test file's mock of "./actions" does not stand in for it.
const realPath = "./actions?real";
const actions = (await import(realPath)) as typeof import("./actions");

const ref = { mediaType: "movie", tmdbId: 1 } as const;
const outcome = { previous: null, current: null } as never;
const refuse = (error: object) => async () => ({ ok: false, error });

beforeEach(() => {
  signedIn = true;
  restoreAnswer = async () => ({ ok: true, value: { previous: null, current: null } });
});

describe("an Undo's retry flag", () => {
  for (const undo of [actions.undoSortAction, actions.undoCardSortAction]) {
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
