import { beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { usernames as usernamesTable, users } from "@/db/schema";
import { emptyDatabase } from "@/db/test-database";
import { pgErrorCode, UNIQUE_VIOLATION } from "../pg-error";
import { createPostgresUsernameStore } from "./postgres";
import type { UsernameProblem } from "./rule";
import { createUsernames, type UsernameStore } from "./usernames";

// The rules run on the real store (postgres.ts) and a real Postgres in this process (src/db/test-database.ts), since
// "one name per user, one user per name" lives in its SQL and the table's indexes. Two claims at the same moment are
// checked by scripts/usernames-integration.ts.

beforeAll(emptyDatabase, 60_000);

/** A store that must not be reached. */
const noStore = new Proxy({} as UsernameStore, {
  get(_target, name) {
    throw new Error(`the store was asked: ${String(name)}`);
  },
});

/** Accounts user-a and user-b, with no username. */
async function setup() {
  const db = await emptyDatabase();
  await db.insert(users).values(["user-a", "user-b"].map((id) => ({ id, name: id, email: `${id}@example.com` })));
  return { db, usernames: createUsernames({ store: createPostgresUsernameStore(() => db) }) };
}

/** Every usernames row, as [user, username]. */
const rowsOf = async (db: Db) => (await db.select().from(usernamesTable).orderBy(usernamesTable.userId)).map((r) => [r.userId, r.username]);

describe("usernames", () => {
  test("a user has no username until they set one", async () => {
    const { usernames } = await setup();
    expect(await usernames.getUsername("user-a")).toEqual({ ok: true, value: null });
  });

  test("setting a valid username saves it, and reading gives it back", async () => {
    const { db, usernames } = await setup();
    expect(await usernames.setUsername("user-a", "potato_fan")).toEqual({ ok: true, value: "potato_fan" });
    expect(await usernames.getUsername("user-a")).toEqual({ ok: true, value: "potato_fan" });
    expect(await usernames.getUsername("user-b")).toEqual({ ok: true, value: null });
    expect(await rowsOf(db)).toEqual([["user-a", "potato_fan"]]);
  });

  test("an invalid username is refused with its reason and the store is never asked", async () => {
    const usernames = createUsernames({ store: noStore });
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
  });

  test("an invalid change leaves the username the user had", async () => {
    const { usernames } = await setup();
    await usernames.setUsername("user-a", "first_name");
    expect((await usernames.setUsername("user-a", "Second Name")).ok).toBe(false);
    expect(await usernames.getUsername("user-a")).toEqual({ ok: true, value: "first_name" });
  });

  test("a username another user holds is refused, and both keep what they had", async () => {
    const { usernames } = await setup();
    await usernames.setUsername("user-a", "potato_fan");
    await usernames.setUsername("user-b", "other_name");
    expect(await usernames.setUsername("user-b", "potato_fan")).toEqual({ ok: false, error: { code: "username_taken" } });
    expect(await usernames.getUsername("user-a")).toEqual({ ok: true, value: "potato_fan" });
    expect(await usernames.getUsername("user-b")).toEqual({ ok: true, value: "other_name" });
  });

  test("a taken username typed with capitals is refused too (by the rule, before the store)", async () => {
    const { usernames } = await setup();
    await usernames.setUsername("user-a", "potato_fan");
    const result = await usernames.setUsername("user-b", "Potato_Fan");
    expect(result).toEqual({ ok: false, error: { code: "invalid_username", reason: "bad_characters" } });
    expect(await usernames.getUsername("user-b")).toEqual({ ok: true, value: null });
  });

  test("after a change the old username can be claimed by someone else", async () => {
    const { db, usernames } = await setup();
    await usernames.setUsername("user-a", "first_name");
    expect(await usernames.setUsername("user-a", "second_name")).toEqual({ ok: true, value: "second_name" });
    expect(await usernames.setUsername("user-b", "first_name")).toEqual({ ok: true, value: "first_name" });
    expect(await usernames.getUsername("user-a")).toEqual({ ok: true, value: "second_name" });
    // One row each: the change moved the row, it did not add one.
    expect(await rowsOf(db)).toEqual([
      ["user-a", "second_name"],
      ["user-b", "first_name"],
    ]);
    // And the one who changed can't take it back while it is held.
    expect(await usernames.setUsername("user-a", "first_name")).toEqual({ ok: false, error: { code: "username_taken" } });
  });

  test("updated_at moves on a change, and setting the username you already have writes nothing", async () => {
    const { db, usernames } = await setup();
    const hourOld = new Date(Date.now() - 60 * 60 * 1000);
    await db.insert(usernamesTable).values({ userId: "user-a", username: "potato_fan", updatedAt: hourOld });
    const updatedAt = async () => (await db.select().from(usernamesTable))[0].updatedAt;
    expect(await usernames.setUsername("user-a", "potato_fan")).toEqual({ ok: true, value: "potato_fan" });
    expect(await updatedAt()).toEqual(hourOld);
    expect((await usernames.setUsername("user-a", "tater_fan")).ok).toBe(true);
    expect((await updatedAt()).getTime()).toBeGreaterThan(hourOld.getTime());
  });

  test("an id with no user row is unknown_user", async () => {
    const { usernames } = await setup();
    expect(await usernames.setUsername("ghost", "potato_fan")).toEqual({ ok: false, error: { code: "unknown_user" } });
  });

  test("the table itself refuses a second holder, a second name for one user, and a name the rule would not take", async () => {
    // With core bypassed. Capitals are refused, so a name can't be held twice in two letter cases either.
    const { db, usernames } = await setup();
    await usernames.setUsername("user-a", "potato_fan");
    const refusal = async (userId: string, username: string) => {
      try {
        await db.insert(usernamesTable).values({ userId, username });
        return null;
      } catch (error) {
        return pgErrorCode(error);
      }
    };
    expect(await refusal("user-b", "potato_fan")).toBe(UNIQUE_VIOLATION);
    expect(await refusal("user-a", "other_name")).toBe(UNIQUE_VIOLATION);
    const CHECK_VIOLATION = "23514";
    for (const bad of ["Potato_Fan", "ab", "a".repeat(21), "po tato", "potato\n"]) expect(await refusal("user-b", bad)).toBe(CHECK_VIOLATION);
    expect(await rowsOf(db)).toEqual([["user-a", "potato_fan"]]);
  });

  test("deleting the account frees its username, and no one else's", async () => {
    const { db, usernames } = await setup();
    await usernames.setUsername("user-a", "potato_fan");
    await usernames.setUsername("user-b", "other_name");
    await db.delete(users).where(eq(users.id, "user-a"));
    expect(await rowsOf(db)).toEqual([["user-b", "other_name"]]);
    expect(await usernames.setUsername("user-b", "potato_fan")).toEqual({ ok: true, value: "potato_fan" });
  });
});

describe("picking a first username (the asks for one)", () => {
  test("a user with none gets the name", async () => {
    const { usernames } = await setup();
    expect(await usernames.pickFirstUsername("user-a", "potato_fan")).toEqual({ ok: true, value: "potato_fan" });
    expect(await usernames.getUsername("user-a")).toEqual({ ok: true, value: "potato_fan" });
  });

  test("a user who got a username meanwhile keeps it, and the answer is null, not an error", async () => {
    const { db, usernames } = await setup();
    await usernames.setUsername("user-a", "set_elsewhere");
    expect(await usernames.pickFirstUsername("user-a", "the_suggestion")).toEqual({ ok: true, value: null });
    expect(await usernames.getUsername("user-a")).toEqual({ ok: true, value: "set_elsewhere" });
    // The same name as the one held is not a change either.
    expect(await usernames.pickFirstUsername("user-a", "set_elsewhere")).toEqual({ ok: true, value: null });
    // Nor does a name someone else holds: the answer is still that they have one.
    await usernames.setUsername("user-b", "blakes_name");
    expect(await usernames.pickFirstUsername("user-a", "blakes_name")).toEqual({ ok: true, value: null });
    expect(await rowsOf(db)).toEqual([
      ["user-a", "set_elsewhere"],
      ["user-b", "blakes_name"],
    ]);
  });

  test("a name another user holds is refused as taken, and a bad one by the rule", async () => {
    const { db, usernames } = await setup();
    await usernames.setUsername("user-b", "potato_fan");
    expect(await usernames.pickFirstUsername("user-a", "potato_fan")).toEqual({ ok: false, error: { code: "username_taken" } });
    expect(await usernames.pickFirstUsername("user-a", "Spud!")).toMatchObject({ ok: false, error: { code: "invalid_username" } });
    expect(await rowsOf(db)).toEqual([["user-b", "potato_fan"]]);
  });

  test("an id with no user row is unknown_user", async () => {
    const { usernames } = await setup();
    expect(await usernames.pickFirstUsername("ghost", "potato_fan")).toEqual({ ok: false, error: { code: "unknown_user" } });
  });
});

describe("callers", () => {
  test("a signed-out or malformed caller is refused, and the store is never touched", async () => {
    const usernames = createUsernames({ store: noStore });
    for (const caller of [null, undefined, "", 42, {}]) {
      expect(await usernames.getUsername(caller)).toEqual({ ok: false, error: { code: "invalid_user" } });
      expect(await usernames.setUsername(caller, "potato_fan")).toEqual({ ok: false, error: { code: "invalid_user" } });
      expect(await usernames.pickFirstUsername(caller, "potato_fan")).toEqual({ ok: false, error: { code: "invalid_user" } });
    }
  });
});
