import { describe, expect, test } from "bun:test";
import { DEFAULT_FILTER_CHOICE } from "@/core/filters";
import type { ListRow, ListRowsPage } from "@/core/lists";
import { catchUpFor, FRESH_READ_MARGIN_MS, MAX_REREADS, missedRow, readFromTop, refillJobs, type Refill } from "./catch-up";
import type { Lists } from "./shown";

describe("catchUpFor", () => {
  const fresh = { restored: false, stale: false, msSinceWrite: Infinity };
  const restored = { ...fresh, restored: true };

  test("a fresh render reads again only when a write settled within its read's margin, or is on its way", () => {
    expect(catchUpFor({ ...fresh, msSinceWrite: 0 })).toBe("behind");
    expect(catchUpFor({ ...fresh, msSinceWrite: FRESH_READ_MARGIN_MS })).toBe("behind");
    expect(catchUpFor({ ...fresh, msSinceWrite: FRESH_READ_MARGIN_MS + 1 })).toBe("clear");
    expect(catchUpFor({ ...fresh, stale: true })).toBe("clear");
  });

  test("a restored render hides its rows when they are stale or a write is on its way, and is left alone otherwise", () => {
    expect(catchUpFor({ ...restored, stale: true })).toBe("placeholders");
    expect(catchUpFor({ ...restored, msSinceWrite: 0 })).toBe("placeholders");
    expect(catchUpFor({ ...restored, msSinceWrite: 1 })).toBe("none");
    expect(catchUpFor(restored)).toBe("none");
  });
});

function lists(passed: number, nextCursor: string | null = "next"): Lists {
  const rows = Array.from({ length: passed }, (_, i) => ({ mediaType: "movie", tmdbId: i + 1 }) as ListRow);
  const empty = { rows: [], nextCursor: null, sort: "updated_desc" as const };
  return { watchlist: empty, seen: empty, passed: { rows, nextCursor, sort: "updated_desc" } };
}
const running = (want: number): Refill => ({
  filters: DEFAULT_FILTER_CHOICE,
  jobs: { passed: { cursor: "old", sort: "updated_desc", have: 50, want } },
  rereads: 0,
});

describe("refillJobs", () => {
  test("asks for the rows that were on screen past the fresh first page", () => {
    expect(refillJobs(lists(150), lists(50), null)).toEqual({ passed: { cursor: "next", sort: "updated_desc", have: 50, want: 150 } });
    expect(refillJobs(lists(50), lists(50), null)).toEqual({});
    expect(refillJobs(lists(150), lists(50, null), null)).toEqual({});
  });

  test("a reload during a refill still asks for every row that refill was bringing back (issue 38)", () => {
    expect(refillJobs(lists(50), lists(50), running(150)).passed?.want).toBe(150);
    expect(refillJobs(lists(200), lists(50), running(150)).passed?.want).toBe(200);
  });
});

describe("missedRow", () => {
  test("only when the list holds fewer rows than the page reaches through", () => {
    expect(missedRow(99, { through: 100 })).toBe(true);
    expect(missedRow(100, { through: 100 })).toBe(false);
    // More: a row was removed on another device since.
    expect(missedRow(101, { through: 100 })).toBe(false);
    // A page whose order and filters read no details never says.
    expect(missedRow(10, {})).toBe(false);
  });
});

describe("readFromTop", () => {
  const page = (ids: number[], nextCursor: string | null, through: number) => ({
    ok: true as const,
    value: { status: "passed", sort: "title_asc", rows: ids.map((tmdbId) => ({ mediaType: "movie", tmdbId })), nextCursor, through } as ListRowsPage,
  });
  const ids = (rows: ListRow[]) => rows.map((r) => r.tmdbId);

  test("reads pages from the top until it holds the rows wanted, and no further", async () => {
    const asked: (string | null)[] = [];
    const got = await readFromTop(3, async (cursor) => (asked.push(cursor), cursor === null ? page([1, 2], "a", 2) : page([3, 4], "b", 4)));
    expect(asked).toEqual([null, "a"]);
    expect(got.ok && [ids(got.rows), got.nextCursor]).toEqual([[1, 2, 3, 4], "b"]);
  });

  test("a read that misses a row too starts again, and gives up after MAX_REREADS", async () => {
    let tops = 0;
    const flaky = (until: number) => async (cursor: string | null) => {
      if (cursor === null) tops++;
      if (cursor === null) return page([1, 2], "a", 2);
      return tops < until ? page([4], null, 4) : page([3, 4], null, 4);
    };
    const got = await readFromTop(4, flaky(2));
    expect(tops).toBe(2);
    expect(got.ok && ids(got.rows)).toEqual([1, 2, 3, 4]);
    tops = 0;
    expect((await readFromTop(4, flaky(Infinity))).ok).toBe(true);
    expect(tops).toBe(MAX_REREADS);
  });

  test("a failed read is the answer", async () => {
    const failed = { ok: false as const, error: "no", gone: true as const };
    expect(await readFromTop(3, async (cursor) => (cursor === null ? page([1], "a", 1) : failed))).toEqual(failed);
  });
});
