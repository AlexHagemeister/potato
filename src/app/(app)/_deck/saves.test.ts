// The server half of an Undo's `retry` flag (issue 211): only the server's own fault (a thrown error) sets it.
// A core refusal, answered by its code, comes out the same on every try and never does. And the Discover sort's
// write id (issue 338), and a title card sort's: passed to core, and a sort its Undo beat to the server answered as expected, not a failure.
// And the For You note (issue 284): a card write that lands queues its title's facts after the response, and nothing else does.

import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";

import * as realLibrary from "@/core/library";
import * as realFacts from "@/core/title-facts";
import * as realTell from "@/lib/tell-friends";
import * as realNextServer from "next/server";

import type { CoreError } from "@/core/library";

let restoreAnswer: () => Promise<unknown> = async () => ({ ok: true, value: { previous: null, current: null } });
/** What core answers a card write: Pass, Skip, Watchlist, or Seen it. */
let writeAnswer: () => Promise<unknown> = async () => ({ ok: false, error: { code: "unset" } });
let passOptions: unknown = null;
let signedIn = true;
/** What after() was handed, run only when a test drains it. */
const queued: (() => unknown)[] = [];
const noted: unknown[] = [];

mock.module("@/lib/current-user", () => ({
  getCurrentUserForRequest: async () => (signedIn ? { id: "user-1" } : null),
}));

// Bun keeps a module mock for the whole run, and a mock that loads a module first fixes its export names (Bun 1.3.5). So the
// real module is loaded first (the import above) and the mock only patches it, and it is put back after this file,
// so no other test file gets this one's fakes or misses an export they lack (issue 363).
const library = { ...realLibrary };
const facts = { ...realFacts };
const tell = { ...realTell };
const nextServer = { ...realNextServer };
afterAll(() => {
  mock.module("@/core/library", () => library);
  mock.module("@/core/title-facts", () => facts);
  mock.module("@/lib/tell-friends", () => tell);
  mock.module("next/server", () => nextServer);
});

// Outside a request the real after() throws, so a card write that lands would answer as a fault. This one only
// collects. Telling friends is faked, so the only work it collects is the note, and the real note would reach TMDB.
mock.module("next/server", () => ({ ...realNextServer, after: (task: () => unknown) => void queued.push(task) }));
mock.module("@/lib/tell-friends", () => ({ tellFriendsOfSave: (_user: string, _ref: unknown, result: unknown) => result }));
mock.module("@/core/title-facts", () => ({ ...realFacts, noteSortedTitle: async (r: unknown) => void noted.push(r) }));

// The core exports the saves module imports. The real ones would reach the database.
mock.module("@/core/library", () => ({
  getTitleState: async () => ({ ok: false, error: { code: "not_found" } }),
  isChangedElsewhere: (error: CoreError) =>
    error.code === "wrong_state" || error.code === "stale_value" || error.code === "not_found",
  readChangedElsewhere: async () => ({ current: null }),
  markSeen: () => writeAnswer(),
  passTitle: (_user: string, _ref: unknown, options: unknown) => {
    passOptions = options;
    return writeAnswer();
  },
  skipTitle: () => writeAnswer(),
  watchlistTitle: () => writeAnswer(),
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
  queued.length = 0;
  noted.length = 0;
  writeAnswer = async () => ({ ok: false, error: { code: "unset" } });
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

  test("a thrown error on a sort is marked too, so it isn't read as a refusal; a refused sort is not", async () => {
    writeAnswer = async () => {
      throw new Error("db down");
    };
    expect(await actions.sortDeckCardAction("pass", ref, undefined, "w-1")).toEqual({
      ok: false,
      error: "Couldn't save. Try again.",
      retry: true,
    });
    for (const error of [{ code: "wrong_state", status: "passed", expected: [] }, { code: "not_found" }]) {
      writeAnswer = refuse(error);
      expect(await actions.sortDeckCardAction("pass", ref, undefined, "w-1")).not.toHaveProperty("retry");
    }
  });
});

describe("a title card sort's write id", () => {
  test("is passed to core, and a page from before it sends none and saves as it did", async () => {
    writeAnswer = async () => ({ ok: true, value: { previous: null, current: null } });
    await actions.sortCardAction("pass", ref, "w-1");
    expect(passOptions).toEqual({ shownOnNoList: false, deck: undefined, writeId: "w-1" });
    await actions.sortCardAction("pass", ref);
    expect(passOptions).toEqual({ shownOnNoList: false, deck: undefined });
  });
});

describe("a Discover sort's write id (issue 338)", () => {
  test("is passed to core with the sort", async () => {
    writeAnswer = async () => ({ ok: true, value: { previous: null, current: null } });
    await actions.sortDeckCardAction("pass", ref, undefined, "w-1");
    expect(passOptions).toEqual({ shownOnNoList: true, deck: undefined, writeId: "w-1" });
  });

  test("a sort its Undo beat to the server answers `undone`, and is not logged as a failure", async () => {
    writeAnswer = refuse({ code: "write_undone" });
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

describe("the For You note after a card write (issue 284)", () => {
  const landed = async () => ({ ok: true, value: { previous: null, current: null } });
  const writes = [
    ["Discover Pass", () => actions.sortDeckCardAction("pass", ref, undefined, "w-1")],
    ["Discover Skip", () => actions.sortDeckCardAction("skip", ref)],
    ["Discover Watchlist", () => actions.sortDeckCardAction("watchlist", ref)],
    ["title card Pass", () => actions.sortCardAction("pass", ref, "w-1")],
    ["title card Skip", () => actions.sortCardAction("skip", ref)],
    ["title card Watchlist", () => actions.sortCardAction("watchlist", ref)],
    ["Seen it", () => actions.markSeenAction(ref, 8, "Great.")],
  ] as const;
  const undos = [
    ["undoSortAction", () => actions.undoSortAction(ref, outcome)],
    ["undoDeckWriteAction", () => actions.undoDeckWriteAction(ref, "w-1")],
    ["undoCardSortAction", () => actions.undoCardSortAction(ref, outcome)],
  ] as const;

  /** Runs `fn` with the server log caught, since refusals and faults log on purpose. */
  async function quietly<T>(fn: () => Promise<T>): Promise<T> {
    const error = console.error;
    console.error = () => {};
    try {
      return await fn();
    } finally {
      console.error = error;
    }
  }

  for (const [name, write] of writes) {
    test(`${name} that lands queues its title's note, after the response`, async () => {
      writeAnswer = landed;
      expect(await write()).toMatchObject({ ok: true });
      expect(queued).toHaveLength(1);
      expect(noted).toEqual([]);
      for (const task of queued) await task();
      expect(noted).toEqual([ref]);
    });

    for (const error of [
      { code: "wrong_state", status: "seen", expected: [] },
      { code: "write_undone" },
      { code: "not_found" },
      { code: "invalid_rating" },
    ]) {
      test(`${name} refused with ${error.code} queues nothing`, async () => {
        writeAnswer = refuse(error);
        expect((await quietly(write)).ok).toBe(false);
        expect(queued).toEqual([]);
      });
    }

    test(`${name} that throws queues nothing`, async () => {
      writeAnswer = async () => {
        throw new Error("db down");
      };
      expect(await quietly(write)).toMatchObject({ ok: false, retry: true });
      expect(queued).toEqual([]);
    });

    test(`${name} signed out queues nothing`, async () => {
      signedIn = false;
      writeAnswer = landed;
      expect((await write()).ok).toBe(false);
      expect(queued).toEqual([]);
    });
  }

  for (const [name, undo] of undos) {
    test(`${name} that lands queues nothing`, async () => {
      expect(await undo()).toMatchObject({ ok: true });
      expect(queued).toEqual([]);
    });
  }
});
