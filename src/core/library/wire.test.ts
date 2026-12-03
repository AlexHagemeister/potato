import { describe, expect, test } from "bun:test";
import { readActionOutcome, readTitleRecord, readTitleRecordOrNull } from "./wire";
import type { TitleRecord } from "./types";

const RECORD: TitleRecord = {
  mediaType: "movie",
  tmdbId: 603,
  status: "seen",
  rating: 8.5,
  review: "Still holds up.\nSecond line.",
  reviewVisibility: "private",
  skipUntil: null,
  createdAt: new Date("2026-10-01T12:00:00.000Z"),
  updatedAt: new Date("2026-10-03T08:30:15.123Z"),
};

/** The row as a JSON route sends it: every date a string. */
const overJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe("readTitleRecord", () => {
  test("a row that crossed JSON comes back equal, with its dates as Dates", () => {
    const read = readTitleRecord(overJson(RECORD));
    expect(read).toEqual(RECORD);
    expect(read?.updatedAt).toBeInstanceOf(Date);
    expect(read?.updatedAt.getTime()).toBe(RECORD.updatedAt.getTime());
  });

  test("a skipped row keeps its skip date", () => {
    const skipped = { ...RECORD, status: "skipped" as const, rating: null, review: null, skipUntil: new Date("2026-12-24T00:00:00.000Z") };
    expect(readTitleRecord(overJson(skipped))).toEqual(skipped);
  });

  test("a row read back, sent again, reads the same (an Undo sends back what the save answered)", () => {
    const once = readTitleRecord(overJson(RECORD));
    expect(readTitleRecord(overJson(once))).toEqual(RECORD);
  });

  test("fields the reader does not know are left out", () => {
    const read = readTitleRecord({ ...(overJson(RECORD) as object), userId: "someone", extra: 1 });
    expect(read).toEqual(RECORD);
  });

  test.each([
    ["not an object", "seen"],
    ["null", null],
    ["no title", { ...RECORD, tmdbId: undefined }],
    ["a bad media type", { ...RECORD, mediaType: "book" }],
    ["an unknown status", { ...RECORD, status: "liked" }],
    ["a status from the prototype", { ...RECORD, status: "toString" }],
    ["a rating that is text", { ...RECORD, rating: "8" }],
    ["a rating that is not finite", { ...RECORD, rating: Number.NaN }],
    ["a review that is a number", { ...RECORD, review: 5 }],
    ["a visibility that is not text", { ...RECORD, reviewVisibility: 1 }],
    ["no visibility", { ...RECORD, reviewVisibility: undefined }],
    ["a bad date", { ...RECORD, updatedAt: "yesterday" }],
    ["a missing date", { ...RECORD, createdAt: undefined }],
    ["a bad skip date", { ...RECORD, skipUntil: "soon" }],
  ])("%s is not a row", (_name, value) => {
    expect(readTitleRecord(value)).toBeUndefined();
  });
});

test("a row friends may read keeps its visibility", () => {
  const read = readTitleRecord(JSON.parse(JSON.stringify({ ...RECORD, reviewVisibility: "friends" })));
  expect(read).toEqual({ ...RECORD, reviewVisibility: "friends" });
});

test("a visibility this client does not know is still a row, kept as sent", () => {
  const read = readTitleRecord(JSON.parse(JSON.stringify({ ...RECORD, reviewVisibility: "public" })));
  expect(read).toEqual({ ...RECORD, reviewVisibility: "public" as never });
});

describe("readTitleRecordOrNull", () => {
  test("null is no row, and anything else unreadable is undefined", () => {
    expect(readTitleRecordOrNull(null)).toBeNull();
    expect(readTitleRecordOrNull(undefined)).toBeUndefined();
    expect(readTitleRecordOrNull({})).toBeUndefined();
  });
});

describe("readActionOutcome", () => {
  test("reads both rows, either of which may be null", () => {
    expect(readActionOutcome(overJson({ previous: null, current: RECORD }))).toEqual({ previous: null, current: RECORD });
    expect(readActionOutcome(overJson({ previous: RECORD, current: null }))).toEqual({ previous: RECORD, current: null });
  });

  test("an outcome with a row it cannot read, or a missing one, is undefined", () => {
    expect(readActionOutcome({ previous: null })).toBeUndefined();
    expect(readActionOutcome({ previous: null, current: { status: "seen" } })).toBeUndefined();
    expect(readActionOutcome(null)).toBeUndefined();
    expect(readActionOutcome("ok")).toBeUndefined();
  });
});
