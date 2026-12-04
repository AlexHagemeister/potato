import { describe, expect, test } from "bun:test";
import type { ListRow, ListRowsOptions, ListRowsPage } from "../lists/lists";
import { fail, ok, type Result } from "../result";
import type { DeckFilters, ListStatus } from "../types";
import { createFriendLists } from "./friend-lists";
import type { Friends } from "./friends";

const NOBODY = { ok: false, error: { code: "person_not_found" } } as const;
const BLAKE = { username: "blake", key: "k".repeat(32), name: "Blake Moss", photo: null, relation: "friends" } as const;

const row = (status: ListStatus, tmdbId: number, extra: Partial<ListRow> = {}): ListRow => ({
  mediaType: "movie",
  tmdbId,
  status,
  rating: status === "seen" ? 8 : null,
  review: status === "seen" ? "Their private words." : null,
  updatedAt: new Date("2026-12-01T00:00:00Z"),
  title: `Title ${tmdbId}`,
  year: 2020,
  posterUrl: null,
  ...extra,
});

/** A viewer "me" whose only friend is blake (account "blake-id"), and a record of every list read. */
function setup(opts: { friends?: boolean; fail?: ListStatus } = {}) {
  let areFriends = opts.friends ?? true;
  const reads: { userId: string; status: ListStatus; options: ListRowsOptions }[] = [];
  const findFriend: Friends["findFriend"] = async (userId, username) =>
    userId === "me" && username === "blake" && areFriends ? ok({ id: "blake-id", person: BLAKE }) : fail({ code: "person_not_found" });
  const getListRows = async (userId: string, status: ListStatus, options: ListRowsOptions): Promise<Result<ListRowsPage>> => {
    reads.push({ userId, status, options });
    if (status === opts.fail) return fail({ code: "invalid_list_query", message: "cursor is malformed" });
    return ok({ status, sort: options.sort ?? "updated_desc", rows: [row(status, 1), row(status, 2)], nextCursor: status === "seen" ? "next" : null });
  };
  return { lists: createFriendLists({ findFriend, getListRows }), reads, unfriend: () => (areFriends = false) };
}

describe("a friend's lists", () => {
  test("a friend reads the three lists, with ratings and without reviews", async () => {
    const { lists, reads } = setup();
    const got = await lists.getFriendLists("me", "blake");
    if (!got.ok) throw new Error("expected the lists");
    expect(got.value.friend).toEqual(BLAKE);
    expect(Object.keys(got.value.lists).sort()).toEqual(["passed", "seen", "watchlist"]);
    expect(got.value.lists.seen.rows.map((r) => r.rating)).toEqual([8, 8]);
    for (const page of Object.values(got.value.lists)) expect(page.rows.every((r) => r.review === null)).toBe(true);
    // Nothing that reaches the reader names the friend's account.
    expect(JSON.stringify(got.value)).not.toContain("blake-id");
    expect(JSON.stringify(got.value)).not.toContain("private words");
    // The rows are the friend's. Only the three lists are read: Skipped is no list.
    expect(reads.map((r) => [r.userId, r.status]).sort()).toEqual([
      ["blake-id", "passed"],
      ["blake-id", "seen"],
      ["blake-id", "watchlist"],
    ]);
  });

  test("the filters pass through, each list takes its own sort, and 'on my services' means the reader's", async () => {
    const { lists, reads } = setup();
    const filters: DeckFilters = { mediaTypes: ["tv"], onMyServices: true };
    await lists.getFriendLists("me", "blake", { filters, sorts: { seen: "rating_desc", watchlist: "rating_desc", passed: "title_asc" } });
    const by = Object.fromEntries(reads.map((r) => [r.status, r.options]));
    expect(by.seen.sort).toBe("rating_desc");
    // The rating sort is the Seen list's alone: another list reads newest first.
    expect(by.watchlist.sort).toBe("updated_desc");
    expect(by.passed.sort).toBe("title_asc");
    for (const r of reads) {
      expect(r.options.filters).toEqual(filters);
      expect(r.options.servicesOf).toBe("me");
    }
  });

  test("anyone who is not a friend reads nothing, on a first page and on Show more", async () => {
    const { lists, reads, unfriend } = setup();
    expect(await lists.getFriendLists("stranger", "blake")).toEqual(NOBODY);
    expect(await lists.getFriendListRows("stranger", "blake", "seen", { cursor: "next" })).toEqual(NOBODY);
    expect(await lists.getFriendLists("me", "nobody")).toEqual(NOBODY);
    // Friends when the page opened, not anymore when Show more is tapped: the cursor is worth nothing.
    unfriend();
    expect(await lists.getFriendListRows("me", "blake", "seen", { cursor: "next" })).toEqual(NOBODY);
    expect(await lists.getFriendLists("me", "blake")).toEqual(NOBODY);
    expect(reads).toEqual([]);
  });

  test("Show more reads the friend's next page, without reviews, and only one of the three lists", async () => {
    const { lists, reads } = setup();
    const page = await lists.getFriendListRows("me", "blake", "seen", { cursor: "next", sort: "rating_asc" });
    if (!page.ok) throw new Error("expected a page");
    expect(page.value.rows.every((r) => r.review === null && r.rating === 8)).toBe(true);
    expect(reads).toEqual([{ userId: "blake-id", status: "seen", options: { filters: undefined, sort: "rating_asc", cursor: "next", servicesOf: "me" } }]);
    // The key the first page gave still names the account: the page comes. Any other key: nobody.
    expect((await lists.getFriendListRows("me", "blake", "seen", { key: BLAKE.key })).ok).toBe(true);
    expect(reads.length).toBe(2);
    for (const key of ["x".repeat(32), "", null, 5]) {
      expect(await lists.getFriendListRows("me", "blake", "seen", { key })).toEqual(NOBODY);
    }
    // A wrong key is refused before any list is read.
    expect(reads.length).toBe(2);
    reads.length = 1;
    for (const status of ["skipped", "", null, 3]) {
      const refused = await lists.getFriendListRows("me", "blake", status, {});
      expect(refused.ok === false && refused.error.code).toBe("invalid_list_query");
    }
    expect(reads.length).toBe(1);
  });

  test("a list read that fails fails the whole read", async () => {
    const { lists } = setup({ fail: "passed" });
    const got = await lists.getFriendLists("me", "blake");
    expect(got.ok === false && got.error.code).toBe("invalid_list_query");
  });
});
