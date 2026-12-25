import { beforeAll, describe, expect, test } from "bun:test";
import { featureFlagGrants, featureFlagReleases, users } from "@/db/schema";
import { emptyDatabase } from "@/db/test-database";
import { createFlagAdmin, releaseFlag } from "./admin";
import { createFlags } from "./flags";
import { createPostgresFlagStore, createPostgresFlagTimesStore } from "./postgres";
import { FEATURE_FLAGS, NEVER_RELEASE, neverReleaseReason } from "./registry";
import { createFlagSince } from "./since";

beforeAll(emptyDatabase, 60_000);

describe("flags that are never released", () => {
  test("feedback-inbox is a permission in code and on the never-release list", () => {
    expect(FEATURE_FLAGS).toContain("feedback-inbox");
    expect(NEVER_RELEASE.has("feedback-inbox")).toBe(true);
    expect(neverReleaseReason("feedback-inbox")).toContain("never released");
    expect(neverReleaseReason("friends")).toBeNull();
  });

  test("the flags tool refuses to release one, before it reaches any database", async () => {
    // No DATABASE_URL in tests: this passes only because the refusal comes first.
    const result = await releaseFlag(FEATURE_FLAGS, "feedback-inbox");
    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain("is a permission, not a feature");
  });

  // The tool can't write this row, but raw SQL can.
  test("a release row that got into the database anyway turns it on for nobody but its grants", async () => {
    const db = await emptyDatabase();
    await db.insert(users).values(["reader", "other"].map((id) => ({ id, name: id, email: `${id}@example.com` })));
    await db.insert(featureFlagReleases).values(
      (["feedback-inbox", "notifications"] as const).map((flag) => ({ flag, releasedAt: new Date("2026-12-01T00:00:00Z") })),
    );
    const granted = new Date("2026-12-10T00:00:00Z");
    await db.insert(featureFlagGrants).values({ flag: "feedback-inbox", userId: "reader", createdAt: granted });
    const flags = createFlags(FEATURE_FLAGS, createPostgresFlagStore(() => db));
    const onSince = createFlagSince(FEATURE_FLAGS, createPostgresFlagTimesStore(() => db));

    for (const id of ["other", null]) {
      expect(await flags.isOn(id, "feedback-inbox")).toBe(false);
      expect((await flags.require(id, "feedback-inbox")).ok).toBe(false);
      expect(await onSince(id, "feedback-inbox")).toBeNull();
      // A feature's release still counts.
      expect(await flags.isOn(id, "notifications")).toBe(true);
    }
    expect(await flags.isOn("reader", "feedback-inbox")).toBe(true);
    // Since the grant, not the earlier release.
    expect(await onSince("reader", "feedback-inbox")).toEqual(granted);

    // The flags tool still sees the row and can remove it.
    const tool = createFlagAdmin(() => db);
    expect((await tool.readEarlyAccess(FEATURE_FLAGS)).find((r) => r.flag === "feedback-inbox")?.releasedAt).not.toBeNull();
    expect(await tool.unreleaseFlag(FEATURE_FLAGS, "feedback-inbox")).toEqual({ ok: true, value: "unreleased" });
  });
});
