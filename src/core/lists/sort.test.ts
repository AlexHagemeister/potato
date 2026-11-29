import { describe, expect, test } from "bun:test";
import { parseListQuery } from "../library/list";
import { DEFAULT_LIST_SORT, LIST_SORTS } from "../library/types";
import { LIST_STATUSES } from "../types";
import {
  DEFAULT_LIST_SORTS,
  describeListSort,
  listSortFor,
  listSortsFromParams,
  listSortsToParams,
  normalizeListSorts,
  sameListSorts,
  SORT_OPTIONS,
  sortOptionsFor,
} from "./sort";

describe("the Lists tab's sorts", () => {
  test("My rating is offered on Seen alone; the rest on every list", () => {
    expect(sortOptionsFor("seen")).toEqual(["recent", "mine", "imdb", "year", "title"]);
    expect(sortOptionsFor("watchlist")).toEqual(["recent", "imdb", "year", "title"]);
    expect(sortOptionsFor("passed")).toEqual(["recent", "imdb", "year", "title"]);
  });

  test("every option and its reverse is a sort the library takes on each list that offers it", () => {
    for (const status of LIST_STATUSES) {
      for (const by of sortOptionsFor(status)) {
        for (const sort of [SORT_OPTIONS[by].first, SORT_OPTIONS[by].reverse]) {
          expect(parseListQuery(status, { sort }).ok).toBe(true);
          expect(describeListSort(sort)).toEqual({ by, reversed: sort === SORT_OPTIONS[by].reverse });
          expect(listSortFor(status, sort)).toBe(sort);
        }
      }
    }
    expect(SORT_OPTIONS.recent.first).toBe(DEFAULT_LIST_SORT);
  });

  test("a sort a list doesn't offer, or anything unknown, opens the default instead of an error", () => {
    expect(listSortFor("watchlist", "rating_desc")).toBe(DEFAULT_LIST_SORT);
    expect(listSortFor("passed", "rating_asc")).toBe(DEFAULT_LIST_SORT);
    expect(listSortFor("seen", "created_desc")).toBe(DEFAULT_LIST_SORT); // the library's, not the tab's
    for (const junk of ["", "title", "IMDB_DESC", null, undefined, 3, {}, ["imdb_desc"]]) {
      expect(listSortFor("watchlist", junk)).toBe(DEFAULT_LIST_SORT);
    }
    expect(normalizeListSorts(null)).toEqual(DEFAULT_LIST_SORTS);
    expect(normalizeListSorts({ watchlist: "imdb_desc", seen: "rating_asc", passed: "rating_desc", extra: 1 })).toEqual({
      watchlist: "imdb_desc",
      seen: "rating_asc",
      passed: DEFAULT_LIST_SORT,
    });
  });

  test("the address holds each list's sort, defaults left out, and reads back the same", () => {
    expect(listSortsToParams(DEFAULT_LIST_SORTS)).toEqual({});
    const sorts = { watchlist: "imdb_desc", seen: "rating_desc", passed: "title_desc" } as const;
    const params = listSortsToParams(sorts);
    expect(params).toEqual({ wsort: "imdb_desc", ssort: "rating_desc", psort: "title_desc" });
    expect(listSortsFromParams(new URLSearchParams(params))).toEqual(sorts);
    expect(listSortsFromParams(params)).toEqual(sorts);
    expect(listSortsFromParams({ wsort: ["year_asc", "imdb_desc"] })).toEqual({ ...DEFAULT_LIST_SORTS, watchlist: "year_asc" });
    expect(listSortsFromParams(new URLSearchParams("wsort=rating_desc&ssort=bogus"))).toEqual(DEFAULT_LIST_SORTS);
    expect(sameListSorts(sorts, { ...sorts })).toBe(true);
    expect(sameListSorts(sorts, { ...sorts, passed: "title_asc" })).toBe(false);
  });

  test("the library sorts the tab doesn't offer are the created ones alone", () => {
    expect(LIST_SORTS.filter((s) => describeListSort(s) === null)).toEqual(["created_desc", "created_asc"]);
  });
});
