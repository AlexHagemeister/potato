import { describe, expect, test } from "bun:test";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { friendProfiles } from "@/db/schema";
import {
  DISPLAY_NAME_MAX_LENGTH,
  escapeLike,
  readPeopleQuery,
  SEARCH_MAX_LENGTH,
  suggestUsername,
  validateDisplayName,
} from "./rule";

const reason = (input: unknown) => {
  const r = validateDisplayName(input);
  return r.ok ? r.value : r.error.code === "invalid_display_name" ? `!${r.error.reason}` : r.error.code;
};

describe("display names", () => {
  test("any script, accents, and emoji are kept as typed", () => {
    for (const name of ["Alex", "José María", "李小龙", "Zoë 🥔", "O'Neil-Smith", "a"]) expect(reason(name)).toBe(name);
  });
  test("spaces at the ends go, and runs of white space inside become one space", () => {
    expect(reason("  Alex  ")).toBe("Alex");
    expect(reason("Alex \t\n  H")).toBe("Alex H");
    expect(reason("Alex H")).toBe("Alex H");
  });
  test("empty, only spaces, too long, control characters, and non-strings are refused", () => {
    expect(reason("")).toBe("!empty");
    expect(reason("   \n ")).toBe("!empty");
    expect(reason("a".repeat(DISPLAY_NAME_MAX_LENGTH))).toBe("a".repeat(40));
    expect(reason("a".repeat(DISPLAY_NAME_MAX_LENGTH + 1))).toBe("!too_long");
    // 40 emoji are 40 characters to Postgres (code points), not 80.
    expect(reason("🥔".repeat(40))).toBe("🥔".repeat(40));
    expect(reason("🥔".repeat(41))).toBe("!too_long");
    expect(reason("Al\u0000ex")).toBe("!bad_characters");
    expect(reason("Al\u007fex")).toBe("!bad_characters");
    // Direction marks can make a name read backwards.
    expect(reason("Al\u202Eex")).toBe("!bad_characters");
    expect(reason("\u2066Alex")).toBe("!bad_characters");
    // Only invisible marks: looks blank.
    expect(reason("\u200B\u200B")).toBe("!empty");
    expect(reason("\u200D")).toBe("!empty");
    // Letters and symbols that draw as blank.
    for (const blank of ["\u3164", "\u115F\u1160", "\uFFA0\uFFA0", "\u2800", "\u17B4 \u17B5", "\uFE0F\uFE0F", "\u034F", "\u180B", "\u{E0100}"]) expect(reason(blank)).toBe("!empty");
    // A blank-looking character beside a real one is fine.
    expect(reason("Al\u3164")).toBe("Al\u3164");
    // A joined emoji keeps its joiner.
    expect(reason("👩‍👩‍👧 Fam")).toBe("👩‍👩‍👧 Fam");
    for (const input of [undefined, null, 5, {}, ["Alex"]]) expect(reason(input)).toBe("!not_text");
  });
  test("the database check holds the same length and trim rule", () => {
    const check = getTableConfig(friendProfiles).checks.find((c) => c.name === "friend_profiles_display_name_check");
    if (!check) throw new Error("friend_profiles_display_name_check is missing");
    const text = new PgDialect().sqlToQuery(check.value).sql;
    expect(text).toContain(`between 1 and ${DISPLAY_NAME_MAX_LENGTH}`);
    expect(text).toContain("btrim");
  });
});

describe("search queries", () => {
  const read = (input: unknown) => {
    const r = readPeopleQuery(input);
    return r.ok ? r.value : r.error.code;
  };
  test("lowercased, a leading @ dropped, spaces tidied", () => {
    expect(read("  @Potato_Fan ")).toEqual({ text: "potato_fan", exactUsername: "potato_fan", usernameLike: true });
    expect(read("Alex   Hag")).toEqual({ text: "alex hag", exactUsername: null, usernameLike: false });
    expect(read("jo")).toEqual({ text: "jo", exactUsername: null, usernameLike: true });
    expect(read("José")).toEqual({ text: "josé", exactUsername: null, usernameLike: false });
  });
  test("too short after tidying, too long, or not a string is refused", () => {
    for (const input of ["", "a", " @a ", "@", "  ", 5, null, undefined, {}]) expect(read(input)).toBe("invalid_people_query");
    expect(read("a".repeat(SEARCH_MAX_LENGTH))).not.toBe("invalid_people_query");
    expect(read("a".repeat(SEARCH_MAX_LENGTH + 1))).toBe("invalid_people_query");
    expect(read("a".repeat(100_000))).toBe("invalid_people_query");
  });
  test("LIKE wildcards are escaped, so _ and % match only themselves", () => {
    expect(escapeLike("a_b%c\\d")).toBe("a\\_b\\%c\\\\d");
  });
});

describe("username suggestions", () => {
  test("made from the name: accents dropped, lowercased, other runs become one underscore", () => {
    expect(suggestUsername("Alex Hagemeister")).toBe("alex_hagemeister");
    expect(suggestUsername("José María O'Neil")).toBe("jose_maria_o_neil");
    expect(suggestUsername("  ZOË!! ")).toBe("zoe");
  });
  test("cut to 20 characters without a trailing underscore", () => {
    const s = suggestUsername("Christopher Montgomery Smith");
    expect(s).toBe("christopher_montgome");
    expect(suggestUsername("Abcdefghijklmnopqrs Tuv")).toBe("abcdefghijklmnopqrs");
  });
  test("null when too little is left", () => {
    for (const name of ["李小龙", "🥔", "Al", "!!", "", null, 5]) expect(suggestUsername(name)).toBeNull();
  });
});
