import { beforeAll, describe, expect, test } from "bun:test";
import { featureFlagGrants, featureFlagReleases, users } from "@/db/schema";
import { emptyDatabase } from "@/db/test-database";
import { flagOnSince } from "./index";
import { createPostgresFlagTimesStore } from "./postgres";
import { createFlagSince, type FlagTimes } from "./since";

const NAMES = ["test-flag"] as const;
const at = (iso: string) => new Date(iso);

// The rule runs on the real store (postgres.ts) and a real Postgres in this process (src/db/test-database.ts).

beforeAll(emptyDatabase, 60_000);

/** Accounts user-a and user-b, with the flag's release and each account's grant at these times. */
async function setup(rows: { released?: string; granted?: Record<string, string> } = {}) {
  const db = await emptyDatabase();
  await db.insert(users).values(["user-a", "user-b"].map((id) => ({ id, name: id, email: `${id}@example.com` })));
  if (rows.released) await db.insert(featureFlagReleases).values({ flag: "test-flag", releasedAt: at(rows.released) });
  for (const [userId, iso] of Object.entries(rows.granted ?? {})) {
    await db.insert(featureFlagGrants).values({ flag: "test-flag", userId, createdAt: at(iso) });
  }
  // Rows of another flag, which must never count for this one.
  await db.insert(featureFlagReleases).values({ flag: "other-flag", releasedAt: at("2026-11-01T00:00:00Z") });
  await db.insert(featureFlagGrants).values({ flag: "other-flag", userId: "user-a", createdAt: at("2026-11-01T00:00:00Z") });
  return { onSince: createFlagSince(NAMES, createPostgresFlagTimesStore(() => db)) };
}

/** The rule on a store that answers this, whoever asks. */
const givenTimes = (times: FlagTimes) => createFlagSince(NAMES, { readTimes: async () => times });

describe("since when a flag has been on for an account", () => {
  test("off (no grant, no release) is null", async () => {
    const { onSince } = await setup();
    expect(await onSince("user-a", "test-flag")).toBeNull();
    expect(await onSince(null, "test-flag")).toBeNull();
  });

  test("a grant gives the grant's time, for that account only", async () => {
    const { onSince } = await setup({ granted: { "user-a": "2026-12-01T10:00:00Z" } });
    expect(await onSince("user-a", "test-flag")).toEqual(at("2026-12-01T10:00:00Z"));
    expect(await onSince("user-b", "test-flag")).toBeNull();
  });

  test("a release gives the release's time, to everyone, signed out too", async () => {
    const { onSince } = await setup({ released: "2026-12-10T10:00:00Z" });
    expect(await onSince("user-a", "test-flag")).toEqual(at("2026-12-10T10:00:00Z"));
    expect(await onSince(null, "test-flag")).toEqual(at("2026-12-10T10:00:00Z"));
  });

  test("granted and then released: the earlier of the two, so a release does not move an early-access account's time", async () => {
    const { onSince } = await setup({ released: "2026-12-10T10:00:00Z", granted: { "user-a": "2026-12-01T10:00:00Z" } });
    expect(await onSince("user-a", "test-flag")).toEqual(at("2026-12-01T10:00:00Z"));
  });

  test("a signed-out caller never gets a grant's time", async () => {
    const onSince = givenTimes({ releasedAt: null, grantedAt: at("2026-12-01T10:00:00Z") });
    for (const id of [null, undefined, "", 0, {}]) expect(await onSince(id, "test-flag")).toBeNull();
  });

  test("a name that is not in code is null, and the database is never asked", async () => {
    const onSince = createFlagSince(NAMES, {
      readTimes: async () => {
        throw new Error("the store was asked");
      },
    });
    // @ts-expect-error a name that is not in the list is a type error
    expect(await onSince("user-a", "removed-flag")).toBeNull();
  });

  test("a time the store could not read as a date does not turn the flag on", async () => {
    const onSince = givenTimes({ releasedAt: new Date("nonsense"), grantedAt: null });
    expect(await onSince("user-a", "test-flag")).toBeNull();
  });

  test("the app's own read refuses a name it does not list without a database", async () => {
    // No DATABASE_URL in tests: this passes only because the store is never asked.
    // @ts-expect-error not a name in FEATURE_FLAGS
    expect(await flagOnSince("user-a", "not-a-flag")).toBeNull();
  });
});
