import { beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { featureFlagGrants, featureFlagReleases, users } from "@/db/schema";
import { emptyDatabase } from "@/db/test-database";
import { createFlagAdmin } from "./admin";
import { createFlags, type FlagStore } from "./flags";
import { flags as appFlags, isFlagOn } from "./index";
import { createPostgresFlagStore } from "./postgres";
import { FEATURE_FLAGS, FLAG_NAME_PATTERN } from "./registry";

// A test-only flag. No real flag is named here: each feature adds its own.
const NAMES = ["test-flag", "other-test-flag"] as const;

// The decision runs on the real store (postgres.ts), and grants, revokes, and releases are made by the flags tool's own
// functions (admin.ts), on a real Postgres in this process (src/db/test-database.ts).

beforeAll(emptyDatabase, 60_000);

const email = (userId: string) => `${userId}@example.com`;

/** An empty database with accounts user-a and user-b, the flags tool on it, and a store that counts its reads. */
async function setup() {
  const db = await emptyDatabase();
  await db.insert(users).values(["user-a", "user-b"].map((id) => ({ id, name: id, email: email(id) })));
  const real = createPostgresFlagStore(() => db);
  let reads = 0;
  const store: FlagStore = {
    read(flag, userId) {
      reads += 1;
      return real.read(flag, userId);
    },
  };
  const tool = createFlagAdmin(() => db);
  return {
    db,
    tool,
    flags: createFlags(NAMES, store),
    grant: (flag: string, userId: string) => tool.grantFlag(NAMES, flag, email(userId)),
    revoke: (flag: string, userId: string) => tool.revokeFlag(NAMES, flag, email(userId)),
    release: (flag: string) => tool.releaseFlag(NAMES, flag),
    unrelease: (flag: string) => tool.unreleaseFlag(NAMES, flag),
    reads: () => reads,
  };
}

/** The accounts with a grant, as "flag|user". */
const grantsIn = async (db: Db) => (await db.select().from(featureFlagGrants)).map((g) => `${g.flag}|${g.userId}`).sort();

describe("the flag decision", () => {
  test("a flag with no grant and no release is off for every account and for no account", async () => {
    const { flags } = await setup();
    expect(await flags.isOn("user-a", "test-flag")).toBe(false);
    expect(await flags.isOn("user-b", "test-flag")).toBe(false);
    expect(await flags.isOn(null, "test-flag")).toBe(false);
  });

  test("a grant turns the flag on for that account only, and only that flag", async () => {
    const { flags, ...db } = await setup();
    await db.grant("test-flag", "user-a");
    expect(await flags.isOn("user-a", "test-flag")).toBe(true);
    expect(await flags.isOn("user-b", "test-flag")).toBe(false);
    expect(await flags.isOn(null, "test-flag")).toBe(false);
    expect(await flags.isOn("user-a", "other-test-flag")).toBe(false);
  });

  test("a grant and a revoke show on the very next call: nothing is remembered", async () => {
    const { flags, ...db } = await setup();
    expect(await flags.isOn("user-a", "test-flag")).toBe(false);
    await db.grant("test-flag", "user-a");
    expect(await flags.isOn("user-a", "test-flag")).toBe(true);
    await db.revoke("test-flag", "user-a");
    expect(await flags.isOn("user-a", "test-flag")).toBe(false);
    expect(db.reads()).toBe(3);
  });

  test("a release turns the flag on for every account, granted or not, and signed out", async () => {
    const { flags, ...db } = await setup();
    await db.release("test-flag");
    expect(await flags.isOn("user-a", "test-flag")).toBe(true);
    expect(await flags.isOn("user-b", "test-flag")).toBe(true);
    expect(await flags.isOn(null, "test-flag")).toBe(true);
    expect(await flags.isOn("user-a", "other-test-flag")).toBe(false);
    await db.unrelease("test-flag");
    expect(await flags.isOn("user-a", "test-flag")).toBe(false);
  });

  test("a user id that is not a non-empty string counts as signed out", async () => {
    const { flags, ...db } = await setup();
    // Accounts with these very ids, granted the flag, to show the id is never passed on.
    for (const id of ["", "undefined", "0"]) {
      await db.db.insert(users).values({ id, name: "Odd", email: email(id) });
      await db.grant("test-flag", id);
    }
    expect(await grantsIn(db.db)).toHaveLength(3);
    for (const id of [undefined, "", 0, {}, ["user-a"]]) {
      expect(await flags.isOn(id, "test-flag")).toBe(false);
    }
  });

  test("a name that is not in code is off, even with a grant and a release in the database", async () => {
    const { flags, ...db } = await setup();
    await db.db.insert(featureFlagGrants).values({ flag: "removed-flag", userId: "user-a" });
    await db.db.insert(featureFlagReleases).values({ flag: "removed-flag" });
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
    const { flags, ...db } = await setup();
    expect(await flags.require("user-a", "test-flag")).toEqual({ ok: false, error: { code: "feature_off" } });
    expect(await flags.require(null, "test-flag")).toEqual({ ok: false, error: { code: "feature_off" } });
    await db.grant("test-flag", "user-a");
    expect(await flags.require("user-a", "test-flag")).toEqual({ ok: true, value: null });
    expect(await flags.require("user-b", "test-flag")).toEqual({ ok: false, error: { code: "feature_off" } });
  });

  test("granting twice changes nothing: the first grant and its time stand", async () => {
    const { db, grant } = await setup();
    const first = new Date("2026-12-01T10:00:00Z");
    await db.insert(featureFlagGrants).values({ flag: "test-flag", userId: "user-a", createdAt: first });
    expect(await grant("test-flag", "user-a")).toEqual({ ok: true, value: "already_granted" });
    expect(await db.select().from(featureFlagGrants)).toEqual([{ flag: "test-flag", userId: "user-a", createdAt: first }]);
  });

  test("revoking one account's flag leaves its other flags and everyone else's grants", async () => {
    const { db, grant, revoke } = await setup();
    await grant("test-flag", "user-a");
    await grant("other-test-flag", "user-a");
    await grant("test-flag", "user-b");
    expect(await revoke("test-flag", "user-a")).toEqual({ ok: true, value: "revoked" });
    expect(await grantsIn(db)).toEqual(["other-test-flag|user-a", "test-flag|user-b"]);
  });

  test("taking one release back leaves the other flag released, and the grants as they were", async () => {
    const { flags, grant, release, unrelease } = await setup();
    await grant("test-flag", "user-a");
    await release("test-flag");
    await release("other-test-flag");
    expect(await unrelease("test-flag")).toEqual({ ok: true, value: "unreleased" });
    expect(await flags.isOn("user-a", "test-flag")).toBe(true);
    expect(await flags.isOn("user-b", "test-flag")).toBe(false);
    expect(await flags.isOn("user-b", "other-test-flag")).toBe(true);
  });

  test("a grant goes only to the account whose email is exactly the one given", async () => {
    const { db, tool } = await setup();
    for (const miss of ["USER-A@example.com", "user-", "%", "nobody@example.com"]) {
      expect((await tool.grantFlag(NAMES, "test-flag", miss)).ok).toBe(false);
    }
    expect(await grantsIn(db)).toEqual([]);
  });

  test("deleting an account removes its grants, and no one else's", async () => {
    const { db, flags, grant } = await setup();
    await grant("test-flag", "user-a");
    await grant("test-flag", "user-b");
    await db.delete(users).where(eq(users.id, "user-a"));
    expect(await grantsIn(db)).toEqual(["test-flag|user-b"]);
    expect(await flags.isOn("user-a", "test-flag")).toBe(false);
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
