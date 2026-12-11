import { describe, expect, test } from "bun:test";
import { RATING_MAX, RATING_MIN, REVIEW_MAX_LENGTH, type TitleRecord } from "./types";
import { validateUserId } from "../result";
import { rowVisible } from "../deck/build-deck";
import { SKIP_DAYS } from "../deck/constants";
import {
  isValidRating,
  parseTitleRecord,
  UNDO_CLOCK_ALLOWANCE_MS,
  UNDO_DATE_FLOOR,
  UNDO_SKIP_ALLOWANCE_MS,
  validateDeckContext,
  validateRating,
  validateReview,
  validateTitleRef,
  validateWriteId,
} from "./validate";

describe("rating bounds: 0.5 to 10 in half steps", () => {
  test("accepts every half step from 0.5 to 10", () => {
    const steps = Array.from({ length: 20 }, (_, i) => (i + 1) / 2);
    expect(steps[0]).toBe(0.5);
    expect(steps.at(-1)).toBe(10);
    for (const r of steps) expect(isValidRating(r)).toBe(true);
  });

  test("the ends of the scale are 0.5 and 10", () => {
    expect(RATING_MIN).toBe(0.5);
    expect(RATING_MAX).toBe(10);
    expect(isValidRating(0.5)).toBe(true);
    expect(isValidRating(10)).toBe(true);
    expect(isValidRating(10.5)).toBe(false);
    expect(isValidRating(0)).toBe(false);
  });

  test.each([0, 0.25, 0.75, 4.9, 7.25, 9.9, 9.75, 10.5, 11, 20, -1, -0.5, Number.NaN, Infinity, -Infinity])("rejects %p", (r) => {
    expect(isValidRating(r)).toBe(false);
    expect(validateRating(r)).toEqual({ ok: false, error: { code: "invalid_rating", rating: r } });
  });

  test.each(["4", null, undefined, {}, [[4]], true])("rejects non-number %p", (r) => {
    expect(validateRating(r).ok).toBe(false);
  });

  test("returns the rating when valid", () => {
    expect(validateRating(3.5)).toEqual({ ok: true, value: 3.5 });
    expect(validateRating(10)).toEqual({ ok: true, value: 10 });
    expect(validateRating(7.5)).toEqual({ ok: true, value: 7.5 });
  });
});

describe("validateReview", () => {
  test("absent, null, empty, and whitespace-only mean no review", () => {
    for (const r of [undefined, null, "", "   ", "\n\t "]) expect(validateReview(r)).toEqual({ ok: true, value: null });
  });

  test("keeps text exactly as written, surrounding whitespace included", () => {
    expect(validateReview("  Great.  ")).toEqual({ ok: true, value: "  Great.  " });
  });

  test("accepts exactly the max length, rejects one more", () => {
    expect(validateReview("a".repeat(REVIEW_MAX_LENGTH)).ok).toBe(true);
    expect(validateReview("a".repeat(REVIEW_MAX_LENGTH + 1))).toMatchObject({ ok: false, error: { code: "invalid_review" } });
  });

  test("rejects a non-string", () => {
    expect(validateReview(5)).toMatchObject({ ok: false, error: { code: "invalid_review" } });
  });

  test("rejects a NUL character, which Postgres text cannot store", () => {
    expect(validateReview("bad\u0000byte")).toMatchObject({ ok: false, error: { code: "invalid_review" } });
  });
});

describe("validateUserId and validateTitleRef", () => {
  test("user id must be a non-empty string", () => {
    expect(validateUserId("u1").ok).toBe(true);
    for (const u of ["", null, undefined, 5]) expect(validateUserId(u)).toEqual({ ok: false, error: { code: "invalid_user" } });
  });

  test("accepts movie and tv with a positive integer ID, and strips extra fields", () => {
    expect(validateTitleRef({ mediaType: "tv", tmdbId: 1399, extra: "x" })).toEqual({ ok: true, value: { mediaType: "tv", tmdbId: 1399 } });
  });

  test.each([
    null,
    "movie:603",
    { mediaType: "film", tmdbId: 603 },
    { mediaType: "movie", tmdbId: 0 },
    { mediaType: "movie", tmdbId: -1 },
    { mediaType: "movie", tmdbId: 1.5 },
    { mediaType: "movie", tmdbId: "603" },
    { mediaType: "movie", tmdbId: Number.MAX_SAFE_INTEGER + 1 },
    { mediaType: "movie", tmdbId: 2_147_483_648 },
    { mediaType: "tv", tmdbId: 3_000_000_000 },
  ])("rejects %p", (ref) => {
    expect(validateTitleRef(ref)).toMatchObject({ ok: false, error: { code: "invalid_title" } });
  });
});

describe("parseTitleRecord (undo input)", () => {
  const ref = { mediaType: "movie", tmdbId: 603 } as const;
  const seen: TitleRecord = {
    ...ref,
    status: "seen",
    rating: 4.5,
    review: "Whoa.",
    reviewVisibility: "private",
    skipUntil: null,
    createdAt: new Date("2026-01-01T00:00:00.123Z"),
    updatedAt: new Date("2026-01-02T00:00:00.456Z"),
  };
  /** The server's clock when the undo arrives. */
  const now = new Date("2026-01-03T00:00:00.000Z");
  const DAY_MS = 86_400_000;
  /** A moment `ms` after `now`, as JSON carries it. */
  const at = (ms: number) => new Date(now.getTime() + ms).toISOString();
  const skipped = { ...seen, status: "skipped", rating: null, review: null };

  test("round-trips a record through JSON to the same values", () => {
    const parsed = parseTitleRecord(JSON.parse(JSON.stringify(seen)), ref, now);
    expect(parsed).toEqual({ ok: true, value: seen });
  });

  test("takes a record with Date objects, as a caller on the server passes it, to the same values", () => {
    expect(parseTitleRecord(seen, ref, now)).toEqual({ ok: true, value: seen });
  });

  test("keeps the review's visibility as given, 'private' or 'friends', so undo puts back the one the row had (issue 229)", () => {
    for (const reviewVisibility of ["private", "friends"] as const) {
      const parsed = parseTitleRecord(JSON.parse(JSON.stringify({ ...seen, reviewVisibility })), ref, now);
      expect(parsed).toEqual({ ok: true, value: { ...seen, reviewVisibility } });
    }
    // A state that is not Seen keeps it too: the column is restored as it was.
    const parsed = parseTitleRecord({ ...seen, status: "watchlist", rating: null, review: null, reviewVisibility: "friends" }, ref, now);
    expect(parsed.ok && parsed.value.reviewVisibility).toBe("friends");
  });

  test("accepts a skipped state with an ISO skipUntil", () => {
    const parsed = parseTitleRecord({ ...skipped, skipUntil: "2026-01-15T00:00:00.000Z" }, ref, now);
    expect(parsed.ok && parsed.value.skipUntil?.toISOString()).toBe("2026-01-15T00:00:00.000Z");
  });

  test("ignores a user id inside the state", () => {
    const parsed = parseTitleRecord({ ...seen, userId: "someone-else" }, ref, now);
    expect(parsed.ok && "userId" in parsed.value).toBe(false);
  });

  test.each<[string, Record<string, unknown>]>([
    ["another title", { tmdbId: 604 }],
    ["another media type", { mediaType: "tv" }],
    ["an unknown status", { status: "deleted" }],
    ["a seen state with no rating", { rating: null }],
    ["a seen state with an off-scale rating", { rating: 10.5 }],
    ["a seen state with a rating off the half steps", { rating: 7.25 }],
    ["a rating on a watchlist state", { status: "watchlist", review: null }],
    ["a review on a passed state", { status: "passed", rating: null }],
    ["a skipped state with no skipUntil", { status: "skipped", rating: null, review: null, skipUntil: null }],
    ["skipUntil on a seen state", { skipUntil: "2026-01-15T00:00:00.000Z" }],
    ["a bad date", { createdAt: "not a date" }],
    ["a public visibility", { reviewVisibility: "public" }],
    ["no visibility", { reviewVisibility: undefined }],
    // Issue 27: a string with no offset parses in the host's time zone, so it names no one moment.
    ["a createdAt with no offset", { createdAt: "2026-01-01T00:00:00.123" }],
    ["an updatedAt with no offset", { updatedAt: "2026-01-02T00:00:00.456" }],
    ["a date with no time", { createdAt: "2026-01-01" }],
    ["a date with a space for the T", { createdAt: "2026-01-01 00:00:00.123Z" }],
    ["a date in another format", { createdAt: "Thu, 01 Jan 2026 00:00:00 GMT" }],
    ["a date as a number", { createdAt: Date.UTC(2026, 0, 1) }],
    ["a month that does not exist", { createdAt: "2026-13-01T00:00:00.000Z" }],
    ["an invalid Date", { updatedAt: new Date(Number.NaN) }],
    // Issue 22: dates no action could have returned.
    ["a createdAt before the floor", { createdAt: new Date(UNDO_DATE_FLOOR.getTime() - 1) }],
    ["an updatedAt before the floor", { updatedAt: "2025-12-31T23:59:59.999Z" }],
    ["a createdAt past the clock allowance", { createdAt: at(UNDO_CLOCK_ALLOWANCE_MS + 1) }],
    ["an updatedAt past the clock allowance", { updatedAt: new Date(now.getTime() + UNDO_CLOCK_ALLOWANCE_MS + 1) }],
    ["a createdAt in the year 3000", { createdAt: "3000-01-01T00:00:00.000Z" }],
    ["the latest Date JavaScript holds", { updatedAt: new Date(8.64e15) }],
    ["the earliest Date JavaScript holds", { createdAt: new Date(-8.64e15) }],
    ["a year written with six digits", { createdAt: "+010000-01-01T00:00:00.000Z" }],
  ])("rejects %s", (_name, change) => {
    expect(parseTitleRecord({ ...seen, ...change }, ref, now)).toMatchObject({ ok: false, error: { code: "invalid_snapshot" } });
  });

  test("rejects a non-object", () => {
    expect(parseTitleRecord("seen", ref, now).ok).toBe(false);
  });

  test.each<[string, unknown]>([
    ["no offset", "2026-01-15T00:00:00.000"],
    ["a date before the floor", new Date(UNDO_DATE_FLOOR.getTime() - 1)],
    ["a date past the skip allowance", at(UNDO_SKIP_ALLOWANCE_MS + 1)],
    ["the year 9999", "9999-12-31T23:59:59.999Z"],
  ])("rejects a skipUntil with %s", (_name, skipUntil) => {
    expect(parseTitleRecord({ ...skipped, skipUntil }, ref, now)).toMatchObject({ ok: false, error: { code: "invalid_snapshot" } });
  });

  test.each<[string, unknown, string]>([
    ["a Date object", new Date("2026-01-01T00:00:00.123Z"), "2026-01-01T00:00:00.123Z"],
    ["a toISOString string", "2026-01-01T00:00:00.123Z", "2026-01-01T00:00:00.123Z"],
    ["a +00:00 offset, as Postgres writes it", "2026-01-01T00:00:00.123+00:00", "2026-01-01T00:00:00.123Z"],
    ["another offset, read as the same moment", "2026-01-01T05:30:00.123+05:30", "2026-01-01T00:00:00.123Z"],
    ["microseconds, cut to the millisecond", "2026-01-01T00:00:00.123456+00:00", "2026-01-01T00:00:00.123Z"],
    ["no seconds", "2026-01-01T00:00Z", "2026-01-01T00:00:00.000Z"],
    ["exactly the floor", UNDO_DATE_FLOOR.toISOString(), UNDO_DATE_FLOOR.toISOString()],
    ["exactly the clock allowance", at(UNDO_CLOCK_ALLOWANCE_MS), at(UNDO_CLOCK_ALLOWANCE_MS)],
    ["a few seconds ahead, from a server whose clock runs fast", at(5_000), at(5_000)],
  ])("accepts a createdAt as %s", (_name, createdAt, expected) => {
    const parsed = parseTitleRecord({ ...seen, createdAt }, ref, now);
    expect(parsed.ok && parsed.value.createdAt.toISOString()).toBe(expected);
  });

  test.each<[string, unknown, string]>([
    ["SKIP_DAYS ahead of the clock", at(SKIP_DAYS * DAY_MS), at(SKIP_DAYS * DAY_MS)],
    ["exactly the skip allowance", at(UNDO_SKIP_ALLOWANCE_MS), at(UNDO_SKIP_ALLOWANCE_MS)],
    ["long past (a Skip that came back)", UNDO_DATE_FLOOR, UNDO_DATE_FLOOR.toISOString()],
    ["with a +00:00 offset", "2026-01-15T00:00:00+00:00", "2026-01-15T00:00:00.000Z"],
  ])("accepts a skipUntil %s", (_name, skipUntil, expected) => {
    const parsed = parseTitleRecord({ ...skipped, skipUntil }, ref, now);
    expect(parsed.ok && parsed.value.skipUntil?.toISOString()).toBe(expected);
  });

  // Issue 172: JavaScript reads these as other days (Feb 30 as March 2) instead of refusing them.
  test.each<[string, string]>([
    ["February 30", "2026-02-30T00:00:00Z"],
    ["February 29 outside a leap year", "2026-02-29T00:00:00.000Z"],
    ["April 31", "2026-04-31T12:00:00.000Z"],
    ["day 0", "2026-03-00T00:00:00.000Z"],
    ["hour 24", "2026-03-01T24:00:00.000Z"],
    ["minute 60", "2026-03-01T10:60:00.000Z"],
    ["second 60", "2026-03-01T10:00:60.000Z"],
    ["an offset of 24 hours", "2026-03-01T10:00:00.000+24:00"],
    ["an offset minute of 60", "2026-03-01T10:00:00.000+05:60"],
  ])("rejects %s, naming the rule", (_name, createdAt) => {
    expect(parseTitleRecord({ ...seen, createdAt }, ref, now)).toEqual({
      ok: false,
      error: { code: "invalid_snapshot", message: "createdAt names a day, time, or offset that does not exist" },
    });
  });

  test("a real day in years 0 to 99 is judged by its own calendar, not the 1900s: refused only for the floor", () => {
    // Year 0 is a leap year and 1900 is not, so 0000-02-29 is real; 0001-02-29 is not.
    expect(parseTitleRecord({ ...seen, createdAt: "0000-02-29T00:00:00Z" }, ref, now)).toEqual({
      ok: false,
      error: { code: "invalid_snapshot", message: "createdAt is before 2026-01-01T00:00:00.000Z, earlier than any action could have dated it" },
    });
    expect(parseTitleRecord({ ...seen, createdAt: "0001-02-29T00:00:00Z" }, ref, now)).toEqual({
      ok: false,
      error: { code: "invalid_snapshot", message: "createdAt names a day, time, or offset that does not exist" },
    });
  });

  test("accepts every real day of the year, as toISOString writes it, leap days included", () => {
    const leapNow = new Date("2028-12-31T00:00:00.000Z");
    for (const year of [2026, 2028]) {
      for (let day = new Date(Date.UTC(year, 0, 1)); day.getUTCFullYear() === year; day = new Date(day.getTime() + DAY_MS)) {
        const at = new Date(day.getTime() + 23 * 3_600_000 + 59 * 60_000 + 59_999).toISOString();
        const parsed = parseTitleRecord({ ...seen, createdAt: at, updatedAt: at }, ref, leapNow);
        expect([at, parsed.ok && parsed.value.createdAt.toISOString()]).toEqual([at, at]);
      }
    }
  });

  // Issue 172: the message says which field broke which rule, so a caller that sent it can fix it.
  test.each<[string, Record<string, unknown>, string]>([
    ["no offset", { createdAt: "2026-11-27T10:00:00.000" }, 'createdAt must be an ISO 8601 date-time with an explicit offset ("Z" or "+hh:mm"), as toISOString writes it'],
    ["a number", { updatedAt: Date.UTC(2026, 0, 1) }, "updatedAt must be a Date or an ISO 8601 string"],
    ["a missing date", { updatedAt: undefined }, "updatedAt must be a Date or an ISO 8601 string"],
    ["an invalid Date", { createdAt: new Date(Number.NaN) }, "createdAt names a day, time, or offset that does not exist"],
    ["before the floor", { createdAt: "2025-12-31T23:59:59.999Z" }, "createdAt is before 2026-01-01T00:00:00.000Z, earlier than any action could have dated it"],
    ["too far ahead", { updatedAt: "3000-01-01T00:00:00.000Z" }, "updatedAt is further past the server's clock than any action could have dated it"],
    ["a skip with no offset", { status: "skipped", rating: null, review: null, skipUntil: "2026-01-15T00:00:00" }, 'skipUntil must be an ISO 8601 date-time with an explicit offset ("Z" or "+hh:mm"), as toISOString writes it'],
    ["a skip with no date", { status: "skipped", rating: null, review: null, skipUntil: null }, "a skipped state needs a skipUntil"],
    ["a skip too far ahead", { status: "skipped", rating: null, review: null, skipUntil: "9999-12-31T23:59:59.999Z" }, "skipUntil is further past the server's clock than any action could have dated it"],
  ])("names the rule for a date with %s", (_name, change, message) => {
    expect(parseTitleRecord({ ...seen, ...change }, ref, now)).toEqual({ ok: false, error: { code: "invalid_snapshot", message } });
  });

  test("the skip allowance covers a Skip made now, with room to retune SKIP_DAYS", () => {
    expect(SKIP_DAYS * DAY_MS * 2).toBeLessThan(UNDO_SKIP_ALLOWANCE_MS);
  });

  // Apart from a day or time that does not exist (above), which the deck reads as another day and undo refuses.
  test("the offset pattern is the deck engine's: undo accepts a real skipUntil exactly when the deck reads it as a time", () => {
    const late = new Date("2026-03-01T00:00:00.000Z");
    for (const text of [
      "2026-01-15T00:00:00.000Z",
      "2026-01-15T00:00:00+00:00",
      "2026-01-15T00:00Z",
      "2026-01-15T00:00:00.000",
      "2026-01-15",
      "2026-01-15 00:00:00Z",
      "January 15, 2026",
    ]) {
      // The deck shows a skipped title after its return time only when it can read that time.
      const deckReadsIt = rowVisible(ref, { status: "skipped", skipUntil: text }, late);
      expect([text, parseTitleRecord({ ...skipped, skipUntil: text }, ref, now).ok]).toEqual([text, deckReadsIt]);
    }
  });
});

describe("a save's deck context (issue 284)", () => {
  test("none: undefined or null, so the save logs nothing", () => {
    expect(validateDeckContext(undefined)).toEqual({ ok: true, value: null });
    expect(validateDeckContext(null)).toEqual({ ok: true, value: null });
  });

  test("a single mode with its own pool, and the blend with any pool", () => {
    for (const mode of ["popular", "deep_cuts", "top_rated", "for_you"] as const) {
      expect(validateDeckContext({ mode, source: mode })).toEqual({ ok: true, value: { mode, source: mode } });
      expect(validateDeckContext({ mode: "blend", source: mode })).toEqual({ ok: true, value: { mode: "blend", source: mode } });
    }
  });

  test("keeps only mode and source, so nothing else the caller sent rides along", () => {
    expect(validateDeckContext({ mode: "for_you", source: "for_you", position: 3, userId: "x" })).toEqual({
      ok: true,
      value: { mode: "for_you", source: "for_you" },
    });
  });

  test("anything else is not a context, and the problem names the part that is wrong", () => {
    const problem = (deck: unknown) => {
      const r = validateDeckContext(deck);
      return r.ok ? null : r.problem;
    };
    expect(problem("for_you")).toBe("deck must be an object with mode and source");
    expect(problem({})).toBe("deck.mode is not a discovery mode");
    expect(problem({ mode: "box_office", source: "popular" })).toBe("deck.mode is not a discovery mode");
    expect(problem({ mode: "blend", source: "blend" })).toBe("deck.source is not a pool");
    expect(problem({ mode: "blend" })).toBe("deck.source is not a pool");
    expect(problem({ mode: "for_you", source: "popular" })).toBe("deck.source must be deck.mode unless the mode is blend");
  });
});

describe("write ids (issue 337)", () => {
  test("a random UUID, and any 1 to 64 letters, digits, dashes, or underscores, is a write id", () => {
    for (const id of [crypto.randomUUID(), "a", "A_b-9", "x".repeat(64)]) {
      expect(validateWriteId(id)).toEqual({ ok: true, value: id });
    }
  });

  test("anything else is invalid_write_id", () => {
    for (const id of ["", "x".repeat(65), "a b", "a.b", "é", "a\n", 42, null, undefined, {}]) {
      const r = validateWriteId(id);
      expect(r.ok ? null : r.error.code).toBe("invalid_write_id");
    }
  });
});
