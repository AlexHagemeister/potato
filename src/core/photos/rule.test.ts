import { describe, expect, test } from "bun:test";
import { defaultAvatar } from "./rule";

describe("defaultAvatar", () => {
  test("the letter is the username's first", () => {
    expect(defaultAvatar("spud", "Bramble Potts").letter).toBe("s");
    expect(defaultAvatar("__tater", "Bramble").letter).toBe("t");
    expect(defaultAvatar("9lives", "Cat").letter).toBe("9");
  });

  test("the username sets the color, so a new display name keeps it", () => {
    expect(defaultAvatar("spud", "Bramble").color).toBe(defaultAvatar("spud", "Someone Else").color);
    expect(defaultAvatar("spud", "x").color).toMatch(/^#[0-9a-f]{6}$/);
    const colors = new Set(["spud", "tater", "mash", "chip", "fry", "hash", "wedge", "gnocchi"].map((u) => defaultAvatar(u, "").color));
    expect(colors.size).toBeGreaterThan(1);
  });

  test("a username keeps the color the Friends tab gave it before photos", () => {
    // The hash and palette predate this file, so nobody's circle changed color with it.
    let hash = 0;
    for (const c of "spud") hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
    const palette = ["#e8590c", "#2f9e44", "#1971c2", "#9c36b5", "#c2255c", "#0c8599", "#e67700", "#5f3dc4"];
    expect(defaultAvatar("spud", "").color).toBe(palette[hash % palette.length]);
  });

  test("a username of only underscores falls back to the name's letter", () => {
    expect(defaultAvatar("___", "Émile").letter).toBe("É");
  });

  test("with no username: the name's first letter, whole emoji and accents included, and a color from the name", () => {
    expect(defaultAvatar(null, "  Émile").letter).toBe("É");
    expect(defaultAvatar(null, "🥔 Fan").letter).toBe("🥔");
    expect(defaultAvatar(null, "👩‍👩‍👧 Family").letter).toBe("👩‍👩‍👧");
    expect(defaultAvatar(null, "Bramble").color).toBe(defaultAvatar(null, " Bramble ").color);
  });

  test("nothing to take a letter from is a question mark", () => {
    expect(defaultAvatar(null, "   ").letter).toBe("?");
    expect(defaultAvatar("___", "...").letter).toBe("?");
  });
});
