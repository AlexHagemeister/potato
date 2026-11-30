import { describe, expect, test } from "bun:test";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { usernames } from "@/db/schema";
import { USERNAME_MAX_LENGTH, USERNAME_MIN_LENGTH, validateUsername } from "./rule";

const refusal = (input: unknown) => {
  const result = validateUsername(input);
  return result.ok ? "accepted" : result.error.code === "invalid_username" ? result.error.reason : result.error.code;
};

describe("the username rule", () => {
  test("3 to 20 lowercase letters, digits, or underscores are accepted as typed", () => {
    for (const name of ["abc", "a_1", "___", "123", "potato_fan_42", "a".repeat(20), "abcdefghijklmnopqrst"]) {
      expect(validateUsername(name)).toEqual({ ok: true, value: name });
    }
    expect(USERNAME_MIN_LENGTH).toBe(3);
    expect(USERNAME_MAX_LENGTH).toBe(20);
  });

  test("too short and too long are refused, at the exact edges", () => {
    expect(refusal("")).toBe("too_short");
    expect(refusal("ab")).toBe("too_short");
    expect(refusal("abc")).toBe("accepted");
    expect(refusal("a".repeat(20))).toBe("accepted");
    expect(refusal("a".repeat(21))).toBe("too_long");
    expect(refusal("a".repeat(5000))).toBe("too_long");
  });

  test("capitals, spaces, and symbols are refused, never lowercased or trimmed", () => {
    for (const name of [
      "Potato",
      "POTATO",
      "potatO",
      "po tato",
      " potato",
      "potato ",
      "potato\n",
      "potato\t",
      "po-tato",
      "po.tato",
      "po@tato",
      "@potato",
      "potato!",
      "potato/..",
      "pot'ato",
      "potato;--",
    ]) {
      expect(refusal(name)).toBe("bad_characters");
    }
  });

  test("letters outside a to z are refused, including ones that look or lowercase alike", () => {
    // é, a Cyrillic "а", a fullwidth "a", the Kelvin sign (lowercases to "k"), a dotless i, an emoji, a zero-width space.
    for (const name of ["café", "pаtato", "ａbc", "Kelvin", "ıii", "pot🥔", "pot​ato", "١٢٣"]) {
      expect(refusal(name)).toBe("bad_characters");
    }
  });

  test("a bad character is reported before the length", () => {
    expect(refusal("A")).toBe("bad_characters");
    expect(refusal(`${"a".repeat(30)}!`)).toBe("bad_characters");
  });

  test("anything that is not a string is refused", () => {
    for (const input of [undefined, null, 123, true, {}, [], ["abc"], { toString: () => "abc" }]) {
      expect(refusal(input)).toBe("not_text");
    }
  });
});

describe("the database's copy of the rule", () => {
  test("the check on usernames.username is the same pattern and lengths", () => {
    const config = getTableConfig(usernames);
    const rule = config.checks.find((c) => c.name === "usernames_username_check");
    if (!rule) throw new Error("usernames_username_check is missing");
    const text = new PgDialect().sqlToQuery(rule.value).sql;
    expect(text).toContain(`'^[a-z0-9_]{${USERNAME_MIN_LENGTH},${USERNAME_MAX_LENGTH}}$'`);
  });

  test("the username column has a unique index, so the database refuses a taken name", () => {
    const config = getTableConfig(usernames);
    const index = config.indexes.find((i) => i.config.name === "usernames_username_idx");
    expect(index?.config.unique).toBe(true);
    expect(index?.config.columns.map((c) => (c as { name?: string }).name)).toEqual(["username"]);
  });
});
