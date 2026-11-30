import { describe, expect, test } from "bun:test";
import { validateUsername } from "@/core/usernames/rule";
import { USERNAME_RULE, USERNAME_TAKEN, usernameErrorMessage, usernameProblemMessage } from "./username-copy";

describe("the words for a refused username", () => {
  test("each way of breaking the rule has its own line", () => {
    expect(usernameProblemMessage("too_short")).toBe("Too short. Use at least 3 characters.");
    expect(usernameProblemMessage("too_long")).toBe("Too long. Use at most 20 characters.");
    expect(usernameProblemMessage("bad_characters")).toBe("Use only lowercase letters, digits, and underscores.");
    expect(usernameProblemMessage("not_text")).toBe("Use only lowercase letters, digits, and underscores.");
    expect(USERNAME_RULE).toBe("3 to 20 lowercase letters, digits, or underscores.");
  });

  test("the row's own check and the server's answer read the same", () => {
    for (const name of ["ab", "a".repeat(21), "Potato", "po tato", "potato!"]) {
      const result = validateUsername(name);
      if (result.ok || result.error.code !== "invalid_username") throw new Error(`expected ${name} to be refused`);
      expect(usernameErrorMessage(result.error)).toBe(usernameProblemMessage(result.error.reason));
    }
  });

  test("a taken name says so", () => {
    expect(usernameErrorMessage({ code: "username_taken" })).toBe(USERNAME_TAKEN);
  });

  test("a flag that is off, and every other error, has no username wording: the action's usual line shows", () => {
    expect(usernameErrorMessage({ code: "feature_off" })).toBeNull();
    expect(usernameErrorMessage({ code: "unknown_user" })).toBeNull();
    expect(usernameErrorMessage({ code: "invalid_user" })).toBeNull();
  });
});
