import { describe, expect, test } from "bun:test";
import { flagOnSince } from "./index";
import { createFlagSince, type FlagTimes } from "./since";

const NAMES = ["test-flag"] as const;
const at = (iso: string) => new Date(iso);

function setup(times: Partial<Record<string, FlagTimes>>) {
  let reads = 0;
  const onSince = createFlagSince(NAMES, {
    async readTimes(flag, userId) {
      reads += 1;
      const row = times[`${flag}|${userId}`] ?? times[`${flag}|*`];
      return row ?? { releasedAt: null, grantedAt: null };
    },
  });
  return { onSince, reads: () => reads };
}

describe("since when a flag has been on for an account", () => {
  test("off (no grant, no release) is null", async () => {
    const { onSince } = setup({});
    expect(await onSince("user-a", "test-flag")).toBeNull();
    expect(await onSince(null, "test-flag")).toBeNull();
  });

  test("a grant gives the grant's time, for that account only", async () => {
    const { onSince } = setup({ "test-flag|user-a": { releasedAt: null, grantedAt: at("2026-12-01T10:00:00Z") } });
    expect(await onSince("user-a", "test-flag")).toEqual(at("2026-12-01T10:00:00Z"));
    expect(await onSince("user-b", "test-flag")).toBeNull();
  });

  test("a release gives the release's time, to everyone, signed out too", async () => {
    const { onSince } = setup({ "test-flag|*": { releasedAt: at("2026-12-10T10:00:00Z"), grantedAt: null } });
    expect(await onSince("user-a", "test-flag")).toEqual(at("2026-12-10T10:00:00Z"));
    expect(await onSince(null, "test-flag")).toEqual(at("2026-12-10T10:00:00Z"));
  });

  test("granted and then released: the earlier of the two, so a release does not move an early-access account's time", async () => {
    const { onSince } = setup({
      "test-flag|user-a": { releasedAt: at("2026-12-10T10:00:00Z"), grantedAt: at("2026-12-01T10:00:00Z") },
    });
    expect(await onSince("user-a", "test-flag")).toEqual(at("2026-12-01T10:00:00Z"));
  });

  test("a signed-out caller never gets a grant's time", async () => {
    const { onSince } = setup({ "test-flag|*": { releasedAt: null, grantedAt: at("2026-12-01T10:00:00Z") } });
    for (const id of [null, undefined, "", 0, {}]) expect(await onSince(id, "test-flag")).toBeNull();
  });

  test("a name that is not in code is null, and the database is never asked", async () => {
    const { onSince, reads } = setup({ "removed-flag|*": { releasedAt: at("2026-12-10T10:00:00Z"), grantedAt: null } });
    // @ts-expect-error a name that is not in the list is a type error
    expect(await onSince("user-a", "removed-flag")).toBeNull();
    expect(reads()).toBe(0);
  });

  test("a time the store could not read as a date does not turn the flag on", async () => {
    const { onSince } = setup({ "test-flag|*": { releasedAt: new Date("nonsense"), grantedAt: null } });
    expect(await onSince("user-a", "test-flag")).toBeNull();
  });

  test("the app's own read refuses a name it does not list without a database", async () => {
    // No DATABASE_URL in tests: this passes only because the store is never asked.
    // @ts-expect-error not a name in FEATURE_FLAGS
    expect(await flagOnSince("user-a", "not-a-flag")).toBeNull();
  });
});
