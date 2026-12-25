"use server";
// The server action for a friend's lists (issue 225): Show more. Thin glue (CLAUDE.md rule 3): it resolves the reader
// from the session cookie, never from client input, and calls core, which checks on every call that the two are
// still friends, and checks the filters, the sort, and the cursor.
import { normalizeFilterChoice, toDeckFilters, type FilterChoice } from "@/core/filters";
import { getFriendListRows } from "@/core/friends";
import type { ListSort } from "@/core/library/types";
import type { ListRowsPage } from "@/core/lists";
import { withDeferredRefresh } from "@/core/tmdb";
import type { ListStatus } from "@/core/types";
import { deferAfterResponse } from "@/lib/after-response";
import { getCurrentUserForRequest } from "@/lib/current-user";

export type ActionResult<T> = { ok: true; value: T } | { ok: false; error: string; gone?: true };

const FAILED = "Couldn't load more. Try again.";

/**
 * The next page of one of a friend's lists, under the same filters and sort as the page before. `gone` when the
 * person is no longer a friend the reader can see (unfriended, renamed, or the username now belongs to another account): the screen sends the reader back.
 * A null cursor reads the first page.
 */
export async function loadMoreFriendListAction(
  friend: { username: string; key: string },
  status: ListStatus,
  cursor: string | null,
  choice: FilterChoice,
  sort: ListSort,
): Promise<ActionResult<ListRowsPage>> {
  try {
    const user = await getCurrentUserForRequest();
    if (!user) return { ok: false, error: "You're signed out. Sign in again." };
    // Titles with expired details show their cached copy, and are refreshed after the response (issues 359 and 361).
    const result = await withDeferredRefresh(deferAfterResponse, () =>
      getFriendListRows(user.id, friend?.username, status, {
        key: friend?.key ?? null,
        cursor,
        filters: toDeckFilters(normalizeFilterChoice(choice), new Date()),
        sort,
      }),
    );
    if (result.ok) return result;
    if (result.error.code === "person_not_found") {
      return { ok: false, error: "These lists can't be shown anymore.", gone: true };
    }
    console.error("friend lists action rejected:", result.error);
    return { ok: false, error: FAILED };
  } catch (err) {
    console.error("friend lists action failed:", err);
    return { ok: false, error: FAILED };
  }
}
