import { describe, expect, test } from "bun:test";
import { deployedVersion, dismissalKey, isCheckDue, VERSION_CHECK_MIN_GAP_MS, versionToOffer } from "./refresh";

describe("the version a server runs", () => {
  test("the deployment's commit, or null when there is none or it is empty", () => {
    expect(deployedVersion({ VERCEL_GIT_COMMIT_SHA: "abc123" })).toBe("abc123");
    expect(deployedVersion({ VERCEL_GIT_COMMIT_SHA: "" })).toBeNull();
    expect(deployedVersion({})).toBeNull();
  });
});

describe("when to offer a refresh", () => {
  test("the same version: nothing", () => {
    expect(versionToOffer({ running: "aaa", latest: "aaa", dismissed: null })).toBeNull();
  });

  test("a different version on the server is offered, a rollback included", () => {
    expect(versionToOffer({ running: "aaa", latest: "bbb", dismissed: null })).toBe("bbb");
    expect(versionToOffer({ running: "bbb", latest: "aaa", dismissed: null })).toBe("aaa");
  });

  test("dismissed for that version it stays away, and a later version is offered again", () => {
    const dismissed = dismissalKey("aaa", "bbb");
    expect(versionToOffer({ running: "aaa", latest: "bbb", dismissed })).toBeNull();
    expect(versionToOffer({ running: "aaa", latest: "ccc", dismissed })).toBe("ccc");
  });

  test("a rollback to a version once dismissed is offered: the dismissal was for another running version", () => {
    // Dismissed bbb while running aaa. Later the app loads ccc, and production rolls back to bbb.
    const dismissed = dismissalKey("aaa", "bbb");
    expect(versionToOffer({ running: "ccc", latest: "bbb", dismissed })).toBe("bbb");
    // And dismissing that offer holds for it alone.
    expect(versionToOffer({ running: "ccc", latest: "bbb", dismissed: dismissalKey("ccc", "bbb") })).toBeNull();
    // A bare version dismisses nothing.
    expect(versionToOffer({ running: "aaa", latest: "bbb", dismissed: "bbb" })).toBe("bbb");
  });

  test("an unknown version on either side never prompts: a local run, a failed check, an odd answer", () => {
    for (const unknown of [null, undefined, "", 7, {}]) {
      expect(versionToOffer({ running: unknown, latest: "bbb", dismissed: null })).toBeNull();
      expect(versionToOffer({ running: "aaa", latest: unknown, dismissed: null })).toBeNull();
    }
    expect(versionToOffer({ running: null, latest: null, dismissed: null })).toBeNull();
  });
});

describe("how often to ask", () => {
  test("the first check is always due, and the next one only after the gap", () => {
    expect(isCheckDue(null, 1_000)).toBe(true);
    expect(isCheckDue(1_000, 1_000 + VERSION_CHECK_MIN_GAP_MS - 1)).toBe(false);
    expect(isCheckDue(1_000, 1_000 + VERSION_CHECK_MIN_GAP_MS)).toBe(true);
  });
});
