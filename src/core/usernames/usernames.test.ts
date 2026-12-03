import { describe, expect, test } from "bun:test";
import { createFlags } from "../flags";
import type { UsernameProblem } from "./rule";
import { createUsernames, type UsernameStore } from "./usernames";

// A test-only flag stands in for `friends`, granted per test, as the
// feature-flags skill asks: both sides of the flag are tested here.
const FLAG = "test-friends";

/** A store in memory, shaped like the usernames table (one row per user, each name held once), that counts its calls. */
function memoryStore(knownUsers: string[] = ["user-a", "user-b"]) {
  const byUser = new Map<string, string>();
  let calls = 0;
  const store: UsernameStore = {
    async read(userId) {
      calls += 1;
      return byUser.get(userId) ?? null;
    },
    async claim(userId, username) {
      calls += 1;
      if (!knownUsers.includes(userId)) return "unknown_user";
      for (const [holder, name] of byUser) if (name === username && holder !== userId) return "taken";
      byUser.set(userId, username);
      return "claimed";
    },
    async claimFirst(userId, username) {
      calls += 1;
      if (!knownUsers.includes(userId)) return "unknown_user";
      if (byUser.has(userId)) return "has_one";
      for (const name of byUser.values()) if (name === username) return "taken";
      byUser.set(userId, username);
      return "claimed";
    },
  };
  return { store, byUser, calls: () => calls };
}

function setup(granted: string[] = ["user-a", "user-b"]) {
  const db = memoryStore();
  const grants = new Set(granted);
  const flags = createFlags([FLAG] as const, {
    read: async (flag, userId) => ({ released: false, granted: flag === FLAG && userId !== null && grants.has(userId) }),
  });
  const usernames = createUsernames({ requireFlag: (userId) => flags.require(userId, FLAG), store: db.store });
  return { ...db, grants, usernames };
}

const FEATURE_OFF = { ok: false, error: { code: "feature_off" } } as const;

describe("usernames with the flag on", () => {
  test("a user has no username until they set one", async () => {
    const { usernames } = setup();
    expect(await usernames.getUsername("user-a")).toEqual({ ok: true, value: null });
  });

  test("setting a valid username saves it, and reading gives it back", async () => {
    const { usernames, byUser } = setup();
    expect(await usernames.setUsername("user-a", "potato_fan")).toEqual({ ok: true, value: "potato_fan" });
    expect(await usernames.getUsername("user-a")).toEqual({ ok: true, value: "potato_fan" });
    expect(await usernames.getUsername("user-b")).toEqual({ ok: true, value: null });
    expect([...byUser]).toEqual([["user-a", "potato_fan"]]);
  });

  test("an invalid username is refused with its reason and the store is never asked", async () => {
    const { usernames, byUser, calls } = setup();
    const cases: [unknown, UsernameProblem][] = [
      ["ab", "too_short"],
      ["a".repeat(21), "too_long"],
      ["Potato", "bad_characters"],
      ["po tato", "bad_characters"],
      ["potato!", "bad_characters"],
      [42, "not_text"],
      [undefined, "not_text"],
    ];
    for (const [input, reason] of cases) {
      expect(await usernames.setUsername("user-a", input)).toEqual({ ok: false, error: { code: "invalid_username", reason } });
    }
    expect(calls()).toBe(0);
    expect(byUser.size).toBe(0);
  });

  test("an invalid change leaves the username the user had", async () => {
    const { usernames } = setup();
    await usernames.setUsername("user-a", "first_name");
    expect((await usernames.setUsername("user-a", "Second Name")).ok).toBe(false);
    expect(await usernames.getUsername("user-a")).toEqual({ ok: true, value: "first_name" });
  });

  test("a username another user holds is refused, and both keep what they had", async () => {
    const { usernames } = setup();
    await usernames.setUsername("user-a", "potato_fan");
    await usernames.setUsername("user-b", "other_name");
    expect(await usernames.setUsername("user-b", "potato_fan")).toEqual({ ok: false, error: { code: "username_taken" } });
    expect(await usernames.getUsername("user-a")).toEqual({ ok: true, value: "potato_fan" });
    expect(await usernames.getUsername("user-b")).toEqual({ ok: true, value: "other_name" });
  });

  test("a taken username typed with capitals is refused too (by the rule, before the store)", async () => {
    const { usernames } = setup();
    await usernames.setUsername("user-a", "potato_fan");
    const result = await usernames.setUsername("user-b", "Potato_Fan");
    expect(result).toEqual({ ok: false, error: { code: "invalid_username", reason: "bad_characters" } });
    expect(await usernames.getUsername("user-b")).toEqual({ ok: true, value: null });
  });

  test("after a change the old username can be claimed by someone else", async () => {
    const { usernames } = setup();
    await usernames.setUsername("user-a", "first_name");
    expect(await usernames.setUsername("user-a", "second_name")).toEqual({ ok: true, value: "second_name" });
    expect(await usernames.setUsername("user-b", "first_name")).toEqual({ ok: true, value: "first_name" });
    expect(await usernames.getUsername("user-a")).toEqual({ ok: true, value: "second_name" });
    // And the one who changed can't take it back while it is held.
    expect(await usernames.setUsername("user-a", "first_name")).toEqual({ ok: false, error: { code: "username_taken" } });
  });

  test("setting the username you already have succeeds", async () => {
    const { usernames } = setup();
    await usernames.setUsername("user-a", "potato_fan");
    expect(await usernames.setUsername("user-a", "potato_fan")).toEqual({ ok: true, value: "potato_fan" });
  });

  test("an id with no user row is unknown_user", async () => {
    const { usernames, grants } = setup();
    grants.add("ghost");
    expect(await usernames.setUsername("ghost", "potato_fan")).toEqual({ ok: false, error: { code: "unknown_user" } });
  });
});

describe("picking a first username (the asks for one)", () => {
  test("a user with none gets the name", async () => {
    const { usernames } = setup();
    expect(await usernames.pickFirstUsername("user-a", "potato_fan")).toEqual({ ok: true, value: "potato_fan" });
    expect(await usernames.getUsername("user-a")).toEqual({ ok: true, value: "potato_fan" });
  });

  test("a user who got a username meanwhile keeps it, and the answer is null, not an error", async () => {
    const { usernames, byUser } = setup();
    await usernames.setUsername("user-a", "set_elsewhere");
    expect(await usernames.pickFirstUsername("user-a", "the_suggestion")).toEqual({ ok: true, value: null });
    expect(byUser.get("user-a")).toBe("set_elsewhere");
    // The same name as the one held is not a change either.
    expect(await usernames.pickFirstUsername("user-a", "set_elsewhere")).toEqual({ ok: true, value: null });
  });

  test("a name another user holds is refused as taken, and a bad one by the rule", async () => {
    const { usernames, byUser } = setup();
    await usernames.setUsername("user-b", "potato_fan");
    expect(await usernames.pickFirstUsername("user-a", "potato_fan")).toEqual({ ok: false, error: { code: "username_taken" } });
    expect(await usernames.pickFirstUsername("user-a", "Spud!")).toMatchObject({ ok: false, error: { code: "invalid_username" } });
    expect(byUser.has("user-a")).toBe(false);
  });

  test("an id with no user row is unknown_user", async () => {
    const { usernames, grants } = setup();
    grants.add("ghost");
    expect(await usernames.pickFirstUsername("ghost", "potato_fan")).toEqual({ ok: false, error: { code: "unknown_user" } });
  });

  test("with the flag off it is refused before the rule, and the store is never touched", async () => {
    const { usernames, calls } = setup([]);
    expect(await usernames.pickFirstUsername("user-a", "NOT valid!")).toEqual(FEATURE_OFF);
    expect(await usernames.pickFirstUsername("user-a", "potato_fan")).toEqual(FEATURE_OFF);
    expect(calls()).toBe(0);
  });
});

describe("usernames with the flag off", () => {
  test("reading and setting are refused with feature_off, and the store is never touched", async () => {
    const { usernames, byUser, calls } = setup(["user-a"]);
    expect(await usernames.getUsername("user-b")).toEqual(FEATURE_OFF);
    expect(await usernames.setUsername("user-b", "potato_fan")).toEqual(FEATURE_OFF);
    expect(calls()).toBe(0);
    expect(byUser.size).toBe(0);
  });

  test("the refusal comes before the rule: a bad name gets feature_off, not a hint about usernames", async () => {
    const { usernames } = setup([]);
    expect(await usernames.setUsername("user-a", "NOT valid!")).toEqual(FEATURE_OFF);
    expect(await usernames.setUsername("user-a", undefined)).toEqual(FEATURE_OFF);
  });

  test("a signed-out or malformed caller is refused the same way", async () => {
    const { usernames, calls } = setup();
    for (const caller of [null, undefined, "", 42, {}]) {
      expect(await usernames.getUsername(caller)).toEqual(FEATURE_OFF);
      expect(await usernames.setUsername(caller, "potato_fan")).toEqual(FEATURE_OFF);
    }
    expect(calls()).toBe(0);
  });

  test("a grant and a revoke take effect on the next call, and a revoke keeps the saved name hidden, not deleted", async () => {
    const { usernames, grants, byUser } = setup([]);
    expect(await usernames.setUsername("user-a", "potato_fan")).toEqual(FEATURE_OFF);
    grants.add("user-a");
    expect(await usernames.setUsername("user-a", "potato_fan")).toEqual({ ok: true, value: "potato_fan" });
    grants.delete("user-a");
    expect(await usernames.getUsername("user-a")).toEqual(FEATURE_OFF);
    expect(await usernames.setUsername("user-a", "other_name")).toEqual(FEATURE_OFF);
    expect(byUser.get("user-a")).toBe("potato_fan");
  });

  test("one flag read per call", async () => {
    let reads = 0;
    const flags = createFlags([FLAG] as const, {
      read: async () => {
        reads += 1;
        return { released: false, granted: true };
      },
    });
    const usernames = createUsernames({ requireFlag: (userId) => flags.require(userId, FLAG), store: memoryStore().store });
    await usernames.getUsername("user-a");
    expect(reads).toBe(1);
    await usernames.setUsername("user-a", "potato_fan");
    expect(reads).toBe(2);
  });
});
