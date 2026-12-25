"use server";

// Server actions for the Lists tab's reads: the lists under a filter or a
// sort, and Show more. Thin glue (CLAUDE.md rule 3): each one resolves the
// user from the session cookie, never from client input, and calls core, which
// checks every input (the filters, the sorts, the cursor). The tab's saves are
// not here: they go through JSON routes, so a save already made is never left
// waiting in the browser behind another one (saves.ts, issue 113).

import type { ListSort } from "@/core/library";
import { normalizeFilterChoice, toDeckFilters, type FilterChoice } from "@/core/filters";
import { getAllLists, getListRows, listSortFor, normalizeListSorts, type ListRowsPage, type ListSorts } from "@/core/lists";
import { withDeferredRefresh } from "@/core/tmdb";
import type { ListStatus } from "@/core/types";
import { deferAfterResponse } from "@/lib/after-response";
import { run, type ActionResult } from "./saves";

/** The filters for a choice from the client. Core cleans the choice, and the server's clock dates the era. */
const filtersFrom = (choice: unknown) => toDeckFilters(normalizeFilterChoice(choice), new Date());

/**
 * Titles with expired details show their cached copy, and "on my services" goes by where they streamed up to three days
 * ago. Both are refreshed after the response (issues 359 and 206).
 */
const refreshLater = <T>(read: () => Promise<T>) => withDeferredRefresh(deferAfterResponse, read, ["details", "providers"]);

/** The first page of every list under these filters, each in its own sort. Core checks the sorts (normalizeListSorts). */
export async function loadListsAction(
  choice: FilterChoice,
  sorts: ListSorts,
): Promise<ActionResult<Record<ListStatus, ListRowsPage>>> {
  return run(
    (userId) => refreshLater(() => getAllLists(userId, { filters: filtersFrom(choice), sorts: normalizeListSorts(sorts) })),
    { outage: "Couldn't load your lists. Try again." },
  );
}

/**
 * The next page of a list, under the same filters and sort as the page before. Core refuses a cursor that belongs to
 * another sort.
 */
export async function loadMoreAction(
  status: ListStatus,
  cursor: string,
  choice: FilterChoice,
  sort: ListSort,
): Promise<ActionResult<ListRowsPage>> {
  return run(
    (userId) => refreshLater(() => getListRows(userId, status, { cursor, filters: filtersFrom(choice), sort: listSortFor(status, sort) })),
    { outage: "Couldn't load more. Try again." },
  );
}
