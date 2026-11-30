import { describe, expect, test } from "bun:test";
import { createFlags, type FlagState, type FlagStore } from "./flags";
import { flags as appFlags, isFlagOn } from "./index";
import { FEATURE_FLAGS, FLAG_NAME_PATTERN } from "./registry";

// A test-only flag. No real flag is named here: each feature adds its own.
const NAMES = ["test-flag", "other-test-flag"] as const;

/** A store in memory, shaped like the two tables, that counts its reads. */
function memoryStore() {
  const released = new Set<string>();
  const grants = new Set<string>();
  let reads = 0;
  const store: FlagStore = {
    async read(flag, userId): Promise<FlagState> {
      reads += 1;
      return {
        released: released.has(flag),
        granted: userId !== null && grants.has(`${flag}|${userId}`),
      };
    },
  };
  return {
    store,
    grant: (flag: string, userId: string) => grants.add(`${flag}|${userId}`),
    revoke: (flag: string, userId: string) => grants.delete(`${flag}|${userId}`),
    release: (flag: string) => released.add(flag),
    unrelease: (flag: string) => released.delete(flag),
    reads: () => reads,
  };
}

describe("the flag decision", () => {
  test("a flag with no grant and no release is off for every account and for no account", async () => {
    const db = memoryStore();
    const flags = createFlags(NAMES, db.store);
    expect(await flags.isOn("user-a", "test-flag")).toBe(false);
    expect(await flags.isOn("user-b", "test-flag")).toBe(false);
    expect(await flags.isOn(null, "test-flag")).toBe(false);
  });

  test("a grant turns the flag on for that account only, and only that flag", async () => {
    const db = memoryStore();
    const flags = createFlags(NAMES, db.store);
    db.grant("test-flag", "user-a");
    expect(await flags.isOn("user-a", "test-flag")).toBe(true);
    expect(await flags.isOn("user-b", "test-flag")).toBe(false);
    expect(await flags.isOn(null, "test-flag")).toBe(false);
    expect(await flags.isOn("user-a", "other-test-flag")).toBe(false);
  });

  test("a grant and a revoke show on the very next call: nothing is remembered", async () => {
    const db = memoryStore();
    const flags = createFlags(NAMES, db.store);
    expect(await flags.isOn("user-a", "test-flag")).toBe(false);
    db.grant("test-flag", "user-a");
    expect(await flags.isOn("user-a", "test-flag")).toBe(true);
    db.revoke("test-flag", "user-a");
    expect(await flags.isOn("user-a", "test-flag")).toBe(false);
    expect(db.reads()).toBe(3);
  });

  test("a release turns the flag on for every account, granted or not, and signed out", async () => {
    const db = memoryStore();
    const flags = createFlags(NAMES, db.store);
    db.release("test-flag");
    expect(await flags.isOn("user-a", "test-flag")).toBe(true);
    expect(await flags.isOn("user-b", "test-flag")).toBe(true);
    expect(await flags.isOn(null, "test-flag")).toBe(true);
    expect(await flags.isOn("user-a", "other-test-flag")).toBe(false);
    db.unrelease("test-flag");
    expect(await flags.isOn("user-a", "test-flag")).toBe(false);
  });

  test("a user id that is not a non-empty string counts as signed out", async () => {
    const db = memoryStore();
    const flags = createFlags(NAMES, db.store);
    // A store that would say yes to anything, to show the id is never passed on.
    db.grant("test-flag", "");
    db.grant("test-flag", "undefined");
    for (const id of [undefined, "", 0, {}, ["user-a"]]) {
      expect(await flags.isOn(id, "test-flag")).toBe(false);
    }
  });

  test("a name that is not in code is off, even with a grant and a release in the database", async () => {
    const db = memoryStore();
    const flags = createFlags(NAMES, db.store);
    db.grant("removed-flag", "user-a");
    db.release("removed-flag");
    // @ts-expect-error a name that is not in the list is a type error
    expect(await flags.isOn("user-a", "removed-flag")).toBe(false);
    // @ts-expect-error the same name is a type error for require
    expect((await flags.require("user-a", "removed-flag")).ok).toBe(false);
    // Past the types (a cast, a value from a request), the answer is still off.
    for (const name of ["", "TEST-FLAG", "test-flag ", "constructor", "__proto__", 7, null, undefined]) {
      expect(await flags.isOn("user-a", name as never)).toBe(false);
    }
    // The database is never asked about a name that is not in code.
    expect(db.reads()).toBe(0);
  });

  test("require refuses with feature_off when the flag is off, and passes when it is on", async () => {
    const db = memoryStore();
    const flags = createFlags(NAMES, db.store);
    expect(await flags.require("user-a", "test-flag")).toEqual({ ok: false, error: { code: "feature_off" } });
    expect(await flags.require(null, "test-flag")).toEqual({ ok: false, error: { code: "feature_off" } });
    db.grant("test-flag", "user-a");
    expect(await flags.require("user-a", "test-flag")).toEqual({ ok: true, value: null });
    expect(await flags.require("user-b", "test-flag")).toEqual({ ok: false, error: { code: "feature_off" } });
  });

  test("a failed read throws: an outage never turns a flag on", async () => {
    const flags = createFlags(NAMES, {
      read: async () => {
        throw new Error("database is down");
      },
    });
    await expect(flags.isOn("user-a", "test-flag")).rejects.toThrow("database is down");
    await expect(flags.require("user-a", "test-flag")).rejects.toThrow("database is down");
  });
});

describe("the flags in code", () => {
  test("every name is well formed and listed once", () => {
    const names: readonly string[] = FEATURE_FLAGS;
    for (const name of names) expect(name).toMatch(FLAG_NAME_PATTERN);
    expect(new Set(names).size).toBe(names.length);
    expect(appFlags.names).toBe(FEATURE_FLAGS);
  });

  test("a name the app does not list is off without a database", async () => {
    // No DATABASE_URL in tests: this passes only because the store is never asked.
    // @ts-expect-error the app's own check refuses a name that is not in FEATURE_FLAGS
    expect(await isFlagOn("user-a", "not-a-flag")).toBe(false);
  });
});
