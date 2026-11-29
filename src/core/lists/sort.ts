// The sorts the Lists tab offers, per list, and how the address holds them. The orders themselves are the library's
// (LIST_SORTS, sortKey): the app and a future AI connection read the same ones (VISION invariant 7). No framework
// code here, so the Lists screen and the server share it.

import { DEFAULT_LIST_SORT, LIST_SORTS, type ListSort } from "../library/types";
import { LIST_STATUSES, type ListStatus } from "../types";

/** What a list is sorted by, as the Lists tab offers it. Each has a first direction and its reverse. */
export type SortBy = "recent" | "imdb" | "mine" | "year" | "title";

/** The sort each list shows, by list. */
export type ListSorts = Record<ListStatus, ListSort>;

export const DEFAULT_LIST_SORTS: ListSorts = { watchlist: DEFAULT_LIST_SORT, seen: DEFAULT_LIST_SORT, passed: DEFAULT_LIST_SORT };

/** For each option: its words, and the library sorts for its first direction and its reverse. */
export const SORT_OPTIONS: Record<SortBy, { label: string; first: ListSort; reverse: ListSort; firstLabel: string; reverseLabel: string }> = {
  recent: { label: "Recent", first: "updated_desc", reverse: "updated_asc", firstLabel: "Newest first", reverseLabel: "Oldest first" },
  imdb: { label: "IMDb rating", first: "imdb_desc", reverse: "imdb_asc", firstLabel: "Highest first", reverseLabel: "Lowest first" },
  mine: { label: "My rating", first: "rating_desc", reverse: "rating_asc", firstLabel: "Highest first", reverseLabel: "Lowest first" },
  year: { label: "Release year", first: "year_desc", reverse: "year_asc", firstLabel: "Newest first", reverseLabel: "Oldest first" },
  title: { label: "Title", first: "title_asc", reverse: "title_desc", firstLabel: "A to Z", reverseLabel: "Z to A" },
};

/** The options a list offers, in the order the sort sheet shows them. My rating is the Seen list's alone. */
export function sortOptionsFor(status: ListStatus): SortBy[] {
  return status === "seen" ? ["recent", "mine", "imdb", "year", "title"] : ["recent", "imdb", "year", "title"];
}

/** The option and direction a library sort stands for, or null for a sort the Lists tab doesn't offer. */
export function describeListSort(sort: ListSort): { by: SortBy; reversed: boolean } | null {
  for (const by of Object.keys(SORT_OPTIONS) as SortBy[]) {
    if (SORT_OPTIONS[by].first === sort) return { by, reversed: false };
    if (SORT_OPTIONS[by].reverse === sort) return { by, reversed: true };
  }
  return null;
}

/**
 * The sort a list shows for a value from outside (the address, a client): the value when the list offers it, else
 * the default. So an address that names My rating on the Watchlist, or anything unknown, opens the default order
 * instead of an error. (The library itself refuses a sort a list can't take, as a typed error.)
 */
export function listSortFor(status: ListStatus, value: unknown): ListSort {
  if (!(LIST_SORTS as readonly unknown[]).includes(value)) return DEFAULT_LIST_SORT;
  const described = describeListSort(value as ListSort);
  return described && sortOptionsFor(status).includes(described.by) ? (value as ListSort) : DEFAULT_LIST_SORT;
}

/** Every list's sort from a value from outside, each checked by listSortFor. */
export function normalizeListSorts(value: unknown): ListSorts {
  const v = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const out = {} as ListSorts;
  for (const status of LIST_STATUSES) out[status] = listSortFor(status, v[status]);
  return out;
}

export function sameListSorts(a: ListSorts, b: ListSorts): boolean {
  return LIST_STATUSES.every((s) => a[s] === b[s]);
}

/** The query parameter names, one per list. Short, since they show in the address bar. */
const PARAM: Record<ListStatus, string> = { watchlist: "wsort", seen: "ssort", passed: "psort" };

/** The names listSortsToParams may write. */
export const SORT_PARAM_NAMES: readonly string[] = Object.values(PARAM);

/** The query parameters for the lists' sorts, defaults left out. */
export function listSortsToParams(sorts: ListSorts): Record<string, string> {
  const out: Record<string, string> = {};
  for (const status of LIST_STATUSES) {
    const sort = listSortFor(status, sorts[status]);
    if (sort !== DEFAULT_LIST_SORT) out[PARAM[status]] = sort;
  }
  return out;
}

type ParamValue = string | string[] | null | undefined;

/** The lists' sorts from query parameters (Next's searchParams or a URLSearchParams). Anything unknown is the default. */
export function listSortsFromParams(params: URLSearchParams | Record<string, ParamValue>): ListSorts {
  const get = (name: string): string | undefined => {
    if (params instanceof URLSearchParams) return params.get(name) ?? undefined;
    const v = params[name];
    return Array.isArray(v) ? v[0] : (v ?? undefined);
  };
  const out = {} as ListSorts;
  for (const status of LIST_STATUSES) out[status] = listSortFor(status, get(PARAM[status]));
  return out;
}
