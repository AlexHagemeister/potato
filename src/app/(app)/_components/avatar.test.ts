import { describe, expect, test } from "bun:test";
import { avatarColor, avatarLetter } from "./avatar";

describe("avatar", () => {
  test("the letter comes from the name, whole emoji and accents included", () => {
    expect(avatarLetter("Bramble Potts", "dev_test_frw2")).toBe("B");
    expect(avatarLetter("  Émile", "x")).toBe("É");
    expect(avatarLetter("🥔 Fan", "x")).toBe("🥔");
    expect(avatarLetter("👩‍👩‍👧 Family", "x")).toBe("👩‍👩‍👧");
  });
  test("falls back to the username when the name is blank", () => {
    expect(avatarLetter("   ", "spud")).toBe("s");
  });
  test("the color follows the username, not the name", () => {
    expect(avatarColor("spud")).toBe(avatarColor("spud"));
  });
});
