import { describe, expect, test } from "bun:test";
import { rowsToRead } from "./rows-to-read";

const rows = ["movie:1", "tv:1", "movie:2"];
const none: ReadonlySet<string> = new Set();

describe("rowsToRead", () => {
  test("nothing changed and nothing asked: nothing to read", () => {
    expect(rowsToRead(rows, { recheck: false, changed: none, again: none })).toEqual([]);
  });

  test("rows kept for Back: every row", () => {
    expect(rowsToRead(rows, { recheck: true, changed: none, again: none })).toEqual(rows);
  });

  test("a title changed since the read: that row only, by media type and ID", () => {
    expect(rowsToRead(rows, { recheck: false, changed: new Set(["tv:1"]), again: none })).toEqual(["tv:1"]);
  });

  test("a title asked to be read again (issue 197): that row, and any changed ones, in row order", () => {
    expect(rowsToRead(rows, { recheck: false, changed: new Set(["movie:2"]), again: new Set(["movie:1"]) })).toEqual([
      "movie:1",
      "movie:2",
    ]);
  });

  test("a title not on screen asked again: nothing to read", () => {
    expect(rowsToRead(rows, { recheck: false, changed: none, again: new Set(["movie:99"]) })).toEqual([]);
  });

  test("the read-again log can't say which: every row", () => {
    expect(rowsToRead(rows, { recheck: false, changed: none, again: null })).toEqual(rows);
  });

  test("the change log can't say which: only a recheck reads (the screen searches again regardless)", () => {
    expect(rowsToRead(rows, { recheck: true, changed: null, again: new Set(["movie:1"]) })).toEqual(rows);
    expect(rowsToRead(rows, { recheck: false, changed: null, again: new Set(["movie:1"]) })).toEqual([]);
  });
});
