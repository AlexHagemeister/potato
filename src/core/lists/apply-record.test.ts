import { describe, expect, test } from "bun:test";
import { encodeCursor, updatedSortKey } from "../library/list";
import { DEFAULT_LIST_SORT, type ListSort, type TitleRecord } from "../library/types";
import type { ListStatus, TitleStatus } from "../types";
import { applyTitleRecord, placeTitleRecord } from "./apply-record";
import type { ListRow } from "./lists";

/** When row `tmdbId` last changed in the fixture: a lower id is newer, so each list below is in list order. */
const at = (tmdbId: number) => new Date(Date.UTC(2026, 10, 20 - tmdbId));
/** A change made now, newer than every row. */
const NOW = new Date("2026-11-25T10:00:00Z");
const LONG_AGO = new Date("2026-10-01T10:00:00Z");

function row(tmdbId: number, status: ListStatus, extra: Partial<ListRow> = {}): ListRow {
  return {
    mediaType: "movie",
    tmdbId,
    status,
    rating: status === "seen" ? 3 : null,
    review: null,
    updatedAt: at(tmdbId),
    title: `Title ${tmdbId}`,
    year: 2000,
    posterUrl: `https://img/${tmdbId}.jpg`,
    ...extra,
  };
}

function record(tmdbId: number, status: TitleStatus, extra: Partial<TitleRecord> = {}): TitleRecord {
  return {
    mediaType: "movie",
    tmdbId,
    status,
    rating: status === "seen" ? 4 : null,
    review: null,
    reviewVisibility: "private",
    skipUntil: status === "skipped" ? NOW : null,
    createdAt: LONG_AGO,
    updatedAt: NOW,
    ...extra,
  };
}

type Lists = Record<ListStatus, { rows: ListRow[]; nextCursor: string | null }>;

/** The cursor a server page ending on this row carries, as getListRows makes it. */
const cursorAfter = (r: ListRow) => encodeCursor({ sort: "updated_desc", values: updatedSortKey(r) });
const W_CURSOR = cursorAfter(row(2, "watchlist"));
const P_CURSOR = cursorAfter(row(6, "passed"));

/** Watchlist and Passed have more pages, Seen doesn't. */
function lists(): Lists {
  return {
    watchlist: { rows: [row(1, "watchlist"), row(2, "watchlist")], nextCursor: W_CURSOR },
    seen: { rows: [row(3, "seen"), row(4, "seen", { review: "Old review." })], nextCursor: null },
    passed: { rows: [row(5, "passed"), row(6, "passed")], nextCursor: P_CURSOR },
  };
}

const ids = (l: Lists, status: ListStatus) => l[status].rows.map((r) => r.tmdbId);
const ref = (tmdbId: number) => ({ mediaType: "movie" as const, tmdbId });

describe("applyTitleRecord", () => {
  test("an edit on the same list replaces the row in place, keeping its title and poster", () => {
    const out = applyTitleRecord(lists(), ref(4), record(4, "seen", { rating: 5, review: "New review." }));
    expect(ids(out, "seen")).toEqual([3, 4]);
    expect(out.seen.rows[1]).toEqual({ ...row(4, "seen"), rating: 5, review: "New review.", updatedAt: NOW });
  });

  test("a move puts the row at the top of its new list and keeps each list's cursor", () => {
    const out = applyTitleRecord(lists(), ref(6), record(6, "watchlist"));
    expect(ids(out, "passed")).toEqual([5]);
    expect(ids(out, "watchlist")).toEqual([6, 1, 2]);
    expect(out.watchlist.rows[0]).toMatchObject({ status: "watchlist", rating: null, title: "Title 6", updatedAt: NOW });
    expect(out.watchlist.nextCursor).toBe(W_CURSOR);
    expect(out.passed.nextCursor).toBe(P_CURSOR);
  });

  test("Seen carries the rating and review to the Seen list", () => {
    const out = applyTitleRecord(lists(), ref(2), record(2, "seen", { rating: 4.5, review: "Loved it." }));
    expect(ids(out, "watchlist")).toEqual([1]);
    expect(out.seen.rows[0]).toMatchObject({ tmdbId: 2, status: "seen", rating: 4.5, review: "Loved it." });
  });

  test("an Undo puts a moved row back where it was, from the earlier time it restores", () => {
    const moved = applyTitleRecord(lists(), ref(5), record(5, "watchlist"));
    expect(ids(moved, "watchlist")).toEqual([5, 1, 2]);
    const undone = applyTitleRecord(moved, ref(5), record(5, "passed", { updatedAt: at(5) }));
    expect(ids(undone, "watchlist")).toEqual([1, 2]);
    expect(ids(undone, "passed")).toEqual([5, 6]);
    expect(undone.passed.rows[0]).toEqual(row(5, "passed"));
  });

  test("an Undo of an edit applies though its time is older than the row's", () => {
    const edited = applyTitleRecord(lists(), ref(4), record(4, "seen", { rating: 5, review: "New review." }));
    const undone = applyTitleRecord(edited, ref(4), record(4, "seen", { rating: 3, review: "Old review.", updatedAt: at(4) }));
    expect(undone.seen.rows[1]).toEqual(row(4, "seen", { review: "Old review." }));
  });

  test("a row whose place is past the loaded rows waits for Show more, or ends a list with no more pages", () => {
    const later = applyTitleRecord(lists(), ref(3), record(3, "passed", { updatedAt: LONG_AGO }));
    expect(ids(later, "seen")).toEqual([4]);
    expect(ids(later, "passed")).toEqual([5, 6]);
    const last = applyTitleRecord(lists(), ref(1), record(1, "seen", { updatedAt: LONG_AGO }));
    expect(ids(last, "seen")).toEqual([3, 4, 1]);
  });

  test("an Undo of a move puts back the last row loaded, the one the list's cursor names", () => {
    const passed = applyTitleRecord(lists(), ref(2), record(2, "passed"));
    expect(ids(passed, "watchlist")).toEqual([1]);
    const undone = applyTitleRecord(passed, ref(2), record(2, "watchlist", { updatedAt: at(2) }));
    expect(ids(undone, "watchlist")).toEqual([1, 2]);
    expect(ids(undone, "passed")).toEqual([5, 6]);
  });

  test("equal times fall back to the identity order the server uses", () => {
    const base = lists();
    base.passed.rows = [5, 6, 7].map((id) => row(id, "passed", { updatedAt: NOW }));
    const out = applyTitleRecord(base, ref(6), record(6, "watchlist"));
    expect(ids(out, "passed")).toEqual([5, 7]);
    const back = applyTitleRecord(out, ref(6), record(6, "passed"));
    expect(ids(back, "passed")).toEqual([5, 6, 7]);
  });

  test("a skip or a removed row takes the title off the lists", () => {
    expect(ids(applyTitleRecord(lists(), ref(1), record(1, "skipped")), "watchlist")).toEqual([2]);
    const gone = applyTitleRecord(lists(), ref(3), null);
    expect(ids(gone, "seen")).toEqual([4]);
  });

  test("Skip then Undo: the dropped row comes back in its place, with its title and poster", () => {
    const start = lists();
    const kept = start.passed.rows[1];
    const skipped = applyTitleRecord(start, ref(6), record(6, "skipped"));
    expect(ids(skipped, "passed")).toEqual([5]);
    // The Undo's record restores the earlier time. The lists no longer show the title, so the dropped row is handed in.
    const undone = applyTitleRecord(skipped, ref(6), record(6, "passed", { updatedAt: at(6) }), kept);
    expect(ids(undone, "passed")).toEqual([5, 6]);
    expect(undone.passed.rows[1]).toEqual(row(6, "passed"));
  });

  test("Remove rating then Undo: the dropped Seen row comes back with its rating and review", () => {
    const start = lists();
    const kept = start.seen.rows[1];
    const removed = applyTitleRecord(start, ref(4), null);
    expect(ids(removed, "seen")).toEqual([3]);
    const undone = applyTitleRecord(
      removed,
      ref(4),
      record(4, "seen", { rating: 3, review: "Old review.", updatedAt: at(4) }),
      kept,
    );
    expect(ids(undone, "seen")).toEqual([3, 4]);
    expect(undone.seen.rows[1]).toEqual(row(4, "seen", { review: "Old review." }));
  });

  test("a known row is used only for its own title, and only when the lists don't show it", () => {
    const before = lists();
    expect(applyTitleRecord(before, ref(99), record(99, "watchlist"), row(98, "watchlist"))).toBe(before);
    // Shown: the shown row wins, so its title and poster stay.
    const out = applyTitleRecord(before, ref(5), record(5, "watchlist"), row(5, "passed", { title: "Old copy" }));
    expect(out.watchlist.rows[0]).toMatchObject({ tmdbId: 5, title: "Title 5" });
  });

  test("the lists' order is an updated sort, which the placement above relies on", () => {
    // These lists carry no sort, so applyTitleRecord orders them by the default, which the tests above assume is an
    // updated sort (newest change first). If the default list sort ever changes, so must they.
    expect(DEFAULT_LIST_SORT.startsWith("updated_")).toBe(true);
  });

  test("a title the lists don't show changes nothing", () => {
    const before = lists();
    expect(applyTitleRecord(before, ref(99), record(99, "watchlist"))).toBe(before);
    expect(applyTitleRecord(before, { mediaType: "tv", tmdbId: 1 }, null)).toBe(before);
  });

  test("leaves the lists it was given untouched", () => {
    const before = lists();
    const copy = structuredClone(before);
    applyTitleRecord(before, ref(6), record(6, "watchlist"));
    expect(before).toEqual(copy);
  });
});

describe("placeTitleRecord under the other sorts", () => {
  type Sorted = Record<ListStatus, { rows: ListRow[]; nextCursor: string | null; sort?: ListSort }>;
  const sortedIds = (l: Sorted, status: ListStatus) => l[status].rows.map((r) => r.tmdbId);
  /** Watchlist under `sort`, its rows given in that order, plus two Passed rows to move from. */
  function sorted(sort: ListSort, watch: ListRow[], passedRows: ListRow[], nextCursor: string | null = null): Sorted {
    return {
      watchlist: { rows: watch, nextCursor, sort },
      seen: { rows: [], nextCursor: null, sort: DEFAULT_LIST_SORT },
      passed: { rows: passedRows, nextCursor: null, sort },
    };
  }
  const w = (id: number, extra: Partial<ListRow>) => row(id, "watchlist", extra);
  const p = (id: number, extra: Partial<ListRow>) => row(id, "passed", extra);

  test("IMDb rating: a moved row goes where its rating puts it, and one with no rating goes last, both ways", () => {
    const desc = [w(1, { imdbRating: 8 }), w(2, { imdbRating: 7 }), w(7, { imdbRating: null })];
    const from = [p(5, { imdbRating: 7.5 }), p(8, { imdbRating: null })];
    let out = placeTitleRecord(sorted("imdb_desc", desc, from), ref(5), record(5, "watchlist"));
    expect(out.unplaced).toBe(false);
    expect(sortedIds(out.lists, "watchlist")).toEqual([1, 5, 2, 7]);
    expect(out.lists.watchlist.rows[1]).toMatchObject({ status: "watchlist", imdbRating: 7.5, updatedAt: NOW });
    out = placeTitleRecord(sorted("imdb_desc", desc, from), ref(8), record(8, "watchlist"));
    expect(sortedIds(out.lists, "watchlist")).toEqual([1, 2, 7, 8]);

    const asc = [w(2, { imdbRating: 7 }), w(1, { imdbRating: 8 }), w(7, { imdbRating: null })];
    out = placeTitleRecord(sorted("imdb_asc", asc, from), ref(5), record(5, "watchlist"));
    expect(sortedIds(out.lists, "watchlist")).toEqual([2, 5, 1, 7]);
    out = placeTitleRecord(sorted("imdb_asc", asc, from), ref(8), record(8, "watchlist"));
    expect(sortedIds(out.lists, "watchlist")).toEqual([2, 1, 7, 8]);
  });

  test("IMDb rating: a row read without IMDb ratings is never guessed into place", () => {
    const before = sorted("imdb_desc", [w(1, { imdbRating: 8 })], [p(5, {})]);
    const out = placeTitleRecord(before, ref(5), record(5, "watchlist"));
    expect(out).toEqual({ lists: before, unplaced: true });
    expect(out.lists).toBe(before);
    // The same when a row already shown lacks it.
    const shown = sorted("imdb_desc", [w(1, {})], [p(5, { imdbRating: 6 })]);
    expect(placeTitleRecord(shown, ref(5), record(5, "watchlist")).unplaced).toBe(true);
  });

  test("IMDb rating: a place past the list's cursor waits for Show more; a cursor from another sort counts as past", () => {
    const watch = [w(1, { imdbRating: 8 }), w(2, { imdbRating: 7 })];
    const cursor = encodeCursor({ sort: "imdb_desc", values: [0, 7, "movie", 2] });
    const from = [p(5, { imdbRating: 6 }), p(6, { imdbRating: 7.5 })];
    let out = placeTitleRecord(sorted("imdb_desc", watch, from, cursor), ref(5), record(5, "watchlist"));
    expect(sortedIds(out.lists, "watchlist")).toEqual([1, 2]);
    expect(sortedIds(out.lists, "passed")).toEqual([6]);
    out = placeTitleRecord(sorted("imdb_desc", watch, from, cursor), ref(6), record(6, "watchlist"));
    expect(sortedIds(out.lists, "watchlist")).toEqual([1, 6, 2]);
    // A row equal to the cursor's own row (an Undo of a move off the list) comes back at the end.
    const back = placeTitleRecord(sorted("imdb_desc", [w(1, { imdbRating: 8 })], [p(2, { imdbRating: 7 })], cursor), ref(2), record(2, "watchlist"));
    expect(sortedIds(back.lists, "watchlist")).toEqual([1, 2]);
    const foreign = encodeCursor({ sort: "updated_desc", values: updatedSortKey(watch[1]) });
    out = placeTitleRecord(sorted("imdb_desc", watch, from, foreign), ref(5), record(5, "watchlist"));
    expect(sortedIds(out.lists, "watchlist")).toEqual([1, 2]);
  });

  test("release year: newest first or oldest first, no year last", () => {
    const from = [p(5, { year: 2005 }), p(8, { year: null })];
    const desc = [w(1, { year: 2010 }), w(2, { year: 2000 }), w(7, { year: null })];
    expect(sortedIds(placeTitleRecord(sorted("year_desc", desc, from), ref(5), record(5, "watchlist")).lists, "watchlist")).toEqual([1, 5, 2, 7]);
    expect(sortedIds(placeTitleRecord(sorted("year_desc", desc, from), ref(8), record(8, "watchlist")).lists, "watchlist")).toEqual([1, 2, 7, 8]);
    const asc = [w(2, { year: 2000 }), w(1, { year: 2010 }), w(7, { year: null })];
    expect(sortedIds(placeTitleRecord(sorted("year_asc", asc, from), ref(5), record(5, "watchlist")).lists, "watchlist")).toEqual([2, 5, 1, 7]);
    expect(sortedIds(placeTitleRecord(sorted("year_asc", asc, from), ref(8), record(8, "watchlist")).lists, "watchlist")).toEqual([2, 1, 7, 8]);
  });

  test("title: A to Z or Z to A ignoring case, an unknown title last", () => {
    const from = [p(5, { title: "beta" }), p(8, { title: "" })];
    const az = [w(1, { title: "Alpha" }), w(2, { title: "Gamma" }), w(7, { title: "" })];
    expect(sortedIds(placeTitleRecord(sorted("title_asc", az, from), ref(5), record(5, "watchlist")).lists, "watchlist")).toEqual([1, 5, 2, 7]);
    expect(sortedIds(placeTitleRecord(sorted("title_asc", az, from), ref(8), record(8, "watchlist")).lists, "watchlist")).toEqual([1, 2, 7, 8]);
    const za = [w(2, { title: "Gamma" }), w(1, { title: "Alpha" }), w(7, { title: "" })];
    expect(sortedIds(placeTitleRecord(sorted("title_desc", za, from), ref(5), record(5, "watchlist")).lists, "watchlist")).toEqual([2, 5, 1, 7]);
    expect(sortedIds(placeTitleRecord(sorted("title_desc", za, from), ref(8), record(8, "watchlist")).lists, "watchlist")).toEqual([2, 1, 7, 8]);
  });

  /** Seen under My rating: 9, 6, 3. */
  function seenBy(sort: "rating_desc" | "rating_asc"): Sorted {
    const rows = [row(3, "seen", { rating: 9 }), row(4, "seen", { rating: 6, review: "Fine." }), row(10, "seen", { rating: 3 })];
    return {
      watchlist: { rows: [row(1, "watchlist")], nextCursor: null, sort: DEFAULT_LIST_SORT },
      seen: { rows: sort === "rating_desc" ? rows : [...rows].reverse(), nextCursor: null, sort },
      passed: { rows: [], nextCursor: null, sort: DEFAULT_LIST_SORT },
    };
  }

  test("My rating: a rating edit moves the row to its new place, both ways", () => {
    const up = placeTitleRecord(seenBy("rating_desc"), ref(4), record(4, "seen", { rating: 9.5, review: "Fine." }));
    expect(sortedIds(up.lists, "seen")).toEqual([4, 3, 10]);
    expect(up.lists.seen.rows[0]).toMatchObject({ rating: 9.5, review: "Fine.", title: "Title 4" });
    const down = placeTitleRecord(seenBy("rating_desc"), ref(4), record(4, "seen", { rating: 2, review: "Fine." }));
    expect(sortedIds(down.lists, "seen")).toEqual([3, 10, 4]);
    const asc = placeTitleRecord(seenBy("rating_asc"), ref(4), record(4, "seen", { rating: 9.5, review: "Fine." }));
    expect(sortedIds(asc.lists, "seen")).toEqual([10, 3, 4]);
    // A tie on the rating puts the latest change first.
    const tie = placeTitleRecord(seenBy("rating_desc"), ref(4), record(4, "seen", { rating: 9, review: "Fine." }));
    expect(sortedIds(tie.lists, "seen")).toEqual([4, 3, 10]);
  });

  test("My rating: an Undo puts the rating and review back, and the row back in its place", () => {
    const edited = placeTitleRecord(seenBy("rating_desc"), ref(4), record(4, "seen", { rating: 10, review: "Changed." }));
    const undone = placeTitleRecord(edited.lists, ref(4), record(4, "seen", { rating: 6, review: "Fine.", updatedAt: at(4) }));
    expect(undone.lists).toEqual(seenBy("rating_desc"));
    // Remove rating, then Undo: the dropped row comes back from the known copy.
    const known = seenBy("rating_desc").seen.rows[1];
    const removed = placeTitleRecord(seenBy("rating_desc"), ref(4), null);
    expect(sortedIds(removed.lists, "seen")).toEqual([3, 10]);
    const back = placeTitleRecord(removed.lists, ref(4), record(4, "seen", { rating: 6, review: "Fine.", updatedAt: at(4) }), known);
    expect(back.lists).toEqual(seenBy("rating_desc"));
  });

  test("under the default sort an edit still stays in place", () => {
    const base = lists();
    const out = placeTitleRecord(base, ref(3), record(3, "seen", { rating: 1 }));
    expect(out.unplaced).toBe(false);
    expect(ids(out.lists, "seen")).toEqual([3, 4]);
  });
});
