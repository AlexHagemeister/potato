import { describe, expect, test } from "bun:test";
import { signInReturnPath } from "../auth/return-path";
import { isInAppPath } from "../in-app-path";
import { personPath, shareMessage } from "./share";

describe("share", () => {
  test("a username's link is its page under /friends", () => {
    expect(personPath("potato_lord")).toBe("/friends/potato_lord");
  });
  test("the page is a place inside the app, and sign-in returns to it", () => {
    const path = personPath("potato_lord");
    expect(isInAppPath(path)).toBe(true);
    expect(signInReturnPath(path, "")).toBe(path);
  });
  test("the message is Alex's approved text (2026-12-03), character for character, with the link once", () => {
    const link = "https://example.test/friends/potato_lord";
    const text = shareMessage("potato_lord", link);
    expect(text).toBe(
      "po·ta·to (v.): to watch tv with the ambition of a vegetable. be my potato frand: @potato_lord 🥔 https://example.test/friends/potato_lord",
    );
    expect(text).toContain("po·ta·to");
    expect(text.split(link).length - 1).toBe(1);
  });
});
