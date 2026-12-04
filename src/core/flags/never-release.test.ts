import { describe, expect, test } from "bun:test";
import { releaseFlag } from "./admin";
import { FEATURE_FLAGS, NEVER_RELEASE, neverReleaseReason } from "./registry";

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
});
