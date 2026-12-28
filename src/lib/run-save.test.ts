// The envelope every save of a title's row runs in (issue 403): who the user is, a fault of the server's own, and
// telling friends only of a save that landed.

import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";

import * as realTell from "@/lib/tell-friends";

let signedIn = true;
let sessionThrows = false;
const told: { ok: boolean; ref: unknown; undo: boolean }[] = [];

mock.module("@/lib/current-user", () => ({
  getCurrentUserForRequest: async () => {
    if (sessionThrows) throw new Error("db down");
    return signedIn ? { id: "user-1" } : null;
  },
}));

// Loaded first and put back after this file, so no other test file gets this fake (issue 363).
const tell = { ...realTell };
afterAll(() => {
  mock.module("@/lib/tell-friends", () => tell);
});
mock.module("@/lib/tell-friends", () => ({
  tellFriendsOfSave: (_user: string, ref: unknown, result: { ok: boolean }, { undo = false } = {}) => {
    told.push({ ok: result.ok, ref, undo });
    return result;
  },
}));

// A query string loads a fresh copy, so it imports this file's fakes.
const realPath = "./run-save?real";
const { runAsUser, runSave, SIGNED_OUT } = (await import(realPath)) as typeof import("./run-save");

const ref = { mediaType: "movie", tmdbId: 1 } as const;
const outcome = { previous: null, current: null } as never;
const landed = async () => ({ ok: true as const, value: outcome });
const refusedWith = (code: string) => async () => ({ ok: false as const, error: { code } as never });
const fault = async (): Promise<never> => {
  throw new Error("db down");
};
const envelope = { outage: "Couldn't save. Try again.", logAs: "test failed:", refused: () => ({ ok: false as const, error: "Refused." }) };

/** Runs `fn` with the server log caught in `logged`. */
const logged: unknown[] = [];
function quietly<T>(fn: () => Promise<T>): Promise<T> {
  const error = console.error;
  console.error = (label: unknown) => void logged.push(label);
  return fn().finally(() => {
    console.error = error;
  });
}

beforeEach(() => {
  signedIn = true;
  sessionThrows = false;
  told.length = 0;
  logged.length = 0;
});

describe("runAsUser", () => {
  test("signed out: the write never runs, and the answer says sign in, with no retry", async () => {
    signedIn = false;
    let ran = false;
    const result = await runAsUser(async () => ((ran = true), landed()), envelope);
    expect(result).toEqual({ ok: false, error: SIGNED_OUT });
    expect(ran).toBe(false);
  });

  for (const code of ["invalid_user", "unknown_user"]) {
    test(`core's ${code} answers signed out, without the caller's words`, async () => {
      let asked = false;
      const result = await runAsUser(refusedWith(code), { ...envelope, refused: () => ((asked = true), { ok: false, error: "Refused." }) });
      expect(result).toEqual({ ok: false, error: SIGNED_OUT });
      expect(asked).toBe(false);
    });
  }

  test("any other refusal is the caller's words, as the signed-in user, with no retry", async () => {
    const result = await runAsUser(refusedWith("invalid_rating"), {
      ...envelope,
      refused: (error, userId) => ({ ok: false, error: `${error.code} for ${userId}` }),
    });
    expect(result).toEqual({ ok: false, error: "invalid_rating for user-1" });
  });

  test("a thrown error, in the write, the session read, or the caller's words, answers the outage with retry", async () => {
    const expected = { ok: false as const, error: "Couldn't save. Try again.", retry: true };
    expect(await quietly(() => runAsUser(fault, envelope))).toEqual(expected);
    expect(await quietly(() => runAsUser(refusedWith("invalid_rating"), { ...envelope, refused: fault }))).toEqual(expected);
    sessionThrows = true;
    expect(await quietly(() => runAsUser(landed, envelope))).toEqual(expected);
    expect(logged).toEqual(["test failed:", "test failed:", "test failed:"]);
  });
});

describe("runSave", () => {
  test("a save that landed answers as core did and tells friends of that title", async () => {
    expect(await runSave(ref, landed, envelope)).toEqual({ ok: true, value: outcome });
    expect(told).toEqual([{ ok: true, ref, undo: false }]);
  });

  test("an Undo that landed tells friends as an Undo", async () => {
    await runSave(ref, landed, { ...envelope, undo: true });
    expect(told).toEqual([{ ok: true, ref, undo: true }]);
  });

  test("a refusal or a fault tells nobody", async () => {
    await runSave(ref, refusedWith("wrong_state"), envelope);
    signedIn = false;
    await runSave(ref, landed, envelope);
    signedIn = true;
    await quietly(() => runSave(ref, fault, envelope));
    expect(told).toEqual([]);
  });
});
