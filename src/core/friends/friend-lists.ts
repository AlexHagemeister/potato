// A friend's lists (issue 225, part of issue 221): their Watchlist, their
// Seen list with their ratings, and their Passed list, read by a friend.
//
// The rules, here in core so the app and the future AI connection get the
// same answers (CLAUDE.md architecture rule 3, VISION invariant 7):
//
//   - Only a friend reads them. Every read, a first page and a later one
//     alike, starts at findFriend, which knows the person only while the two
//     accounts are friends and both have the `friends` feature. Anyone else
//     gets `person_not_found`, the same answer as for a username nobody
//     holds. Nothing a client sends (a cursor, a key) stands in for that check.
//   - The lists are the three VISION names. Skipped titles are no list, so
//     they are never read, and neither are the friend's settings.
//   - Their reviews are left out of every row: they reach friends through
//     the card (on-title.ts, issue 229), under that file's visibility rule.
//     The rating stays: it is what the Seen list shows.
//   - The filters and sorts are the ones your own lists take. "My rating" on
//     their Seen list sorts by their rating, the one the row shows. "On my
//     services" means the reader's services, not the friend's.
//   - Nothing here writes. A friend's rows are changed by their owner alone.
import type { ListRowsOptions, ListRowsPage } from "../lists/lists";
import { listSortFor } from "../lists/sort";
import { LIST_STATUSES, type DeckFilters, type ListStatus } from "../types";
import { fail, ok, type Result } from "../result";
import type { Friends, Person } from "./friends";

/** A friend and the first page of each of their lists. */
export interface FriendLists {
  friend: Person;
  lists: Record<ListStatus, ListRowsPage>;
}

export interface FriendListsApi {
  /**
   * The friend who holds `username` and the first page of each of their
   * lists, under `filters`, each list in its own sort (anything a list
   * doesn't offer reads newest first). Errors: `person_not_found`, and the
   * list reads' own (`invalid_list_query` for bad filters).
   */
  getFriendLists(userId: unknown, username: unknown, options?: { filters?: DeckFilters; sorts?: unknown }): Promise<Result<FriendLists>>;
  /**
   * One more page of one of the friend's lists, under the same filters and
   * sort as the page before. With `key` (the friend's Person.key, as the first
   * page gave it), the username must still belong to that account: after a
   * rename, a name another friend took is `person_not_found`, so their rows
   * never continue the first friend's list. Errors: `person_not_found`, and the list reads'
   * own (a cursor from another sort is `invalid_list_query`).
   */
  getFriendListRows(
    userId: unknown,
    username: unknown,
    status: unknown,
    options?: { filters?: DeckFilters; sort?: unknown; cursor?: string | null; key?: unknown },
  ): Promise<Result<ListRowsPage>>;
}

/** The page with every review left out. */
function withoutReviews(page: ListRowsPage): ListRowsPage {
  return { ...page, rows: page.rows.map((row) => ({ ...row, review: null })) };
}

export function createFriendLists(deps: {
  findFriend: Friends["findFriend"];
  /** The Lists tab's own read of one page (core/lists getListRows). */
  getListRows: (userId: string, status: ListStatus, options: ListRowsOptions) => Promise<Result<ListRowsPage>>;
}): FriendListsApi {
  const { findFriend, getListRows } = deps;

  async function page(
    viewerId: string,
    friendId: string,
    status: ListStatus,
    options: { filters?: DeckFilters; sort?: unknown; cursor?: string | null },
  ): Promise<Result<ListRowsPage>> {
    const read = await getListRows(friendId, status, {
      filters: options.filters,
      sort: listSortFor(status, options.sort),
      cursor: options.cursor,
      servicesOf: viewerId,
    });
    return read.ok ? ok(withoutReviews(read.value)) : read;
  }

  async function getFriendLists(
    userId: unknown,
    username: unknown,
    options: { filters?: DeckFilters; sorts?: unknown } = {},
  ): Promise<Result<FriendLists>> {
    const found = await findFriend(userId, username);
    if (!found.ok) return found;
    const sorts = (typeof options.sorts === "object" && options.sorts !== null ? options.sorts : {}) as Partial<Record<ListStatus, unknown>>;
    const pages = await Promise.all(
      LIST_STATUSES.map((status) => page(userId as string, found.value.id, status, { filters: options.filters, sort: sorts[status] })),
    );
    const lists = {} as Record<ListStatus, ListRowsPage>;
    for (const read of pages) {
      if (!read.ok) return read;
      lists[read.value.status] = read.value;
    }
    return ok({ friend: found.value.person, lists });
  }

  async function getFriendListRows(
    userId: unknown,
    username: unknown,
    status: unknown,
    options: { filters?: DeckFilters; sort?: unknown; cursor?: string | null; key?: unknown } = {},
  ): Promise<Result<ListRowsPage>> {
    const found = await findFriend(userId, username);
    if (!found.ok) return found;
    if (options.key !== undefined && options.key !== found.value.person.key) return fail({ code: "person_not_found" });
    if (!(LIST_STATUSES as readonly unknown[]).includes(status)) {
      return fail({ code: "invalid_list_query", message: `status must be one of ${LIST_STATUSES.join(", ")}` });
    }
    return page(userId as string, found.value.id, status as ListStatus, options);
  }

  return { getFriendLists, getFriendListRows };
}
