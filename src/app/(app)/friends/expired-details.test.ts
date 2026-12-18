// A friend's lists and Watch together answer from expired cached details at once and refresh them after the response
// (issue 361), as Lists does (issue 359). Each action is run as the app runs it, over a TMDB client wired as the app's
// is (deferRefresh: currentRefreshDeferrer), with core's real Friends rules over in-memory stores. Only Next's after()
// is stood in for: what it is handed waits in `deferred` until the test runs it.

import { beforeEach, describe, expect, mock, test } from "bun:test";
import { AsyncResource } from "node:async_hooks";
import { MemoryCacheStore } from "@/core/cache/cache-store";
import { createFriendLists } from "@/core/friends/friend-lists";
import type { Person } from "@/core/friends/friends";
import { createWatchTogether } from "@/core/friends/together";
import type { ListRow } from "@/core/lists";
import { ok } from "@/core/result";
import { currentRefreshDeferrer } from "@/core/tmdb/app-client";
import { createTmdbClient } from "@/core/tmdb/client";
import { TMDB_TTL_MS } from "@/core/tmdb/constants";
import { json, matrixDetails } from "@/core/tmdb/test-fixtures";

const ids = [1, 2, 3].map((tmdbId) => ({ mediaType: "movie" as const, tmdbId }));
const clock = { now: new Date("2026-12-01T12:00:00Z") };
const tmdb = { version: 1 };
/** Every TMDB request, as it is sent. */
const calls: string[] = [];

const client = createTmdbClient({
  token: "t",
  cache: new MemoryCacheStore(),
  fetch: async (input) => {
    const path = new URL(input).pathname.replace("/3", "");
    calls.push(path);
    const id = Number(path.split("/")[2]);
    return json({ ...matrixDetails, id, title: `T${id} v${tmdb.version}` })();
  },
  now: () => clock.now,
  sleep: async () => {},
  deferRefresh: currentRefreshDeferrer,
});

/** What the actions handed to after(). Next runs a callback in the async context it was made in, hence the bind. */
const deferred: (() => Promise<void>)[] = [];
const afterResponse = () => Promise.all(deferred.splice(0).map((run) => run()));

mock.module("@/lib/after-response", () => ({
  deferAfterResponse: (write: () => Promise<void>) => void deferred.push(AsyncResource.bind(write)),
}));
mock.module("@/lib/current-user", () => ({ getCurrentUserForRequest: async () => ({ id: "viewer" }) }));

const pal: Person = { username: "pal", key: "pal-key", name: "Pal", photo: null, relation: "friends" };
const friendLists = createFriendLists({
  findFriend: async () => ok({ id: "pal-id", person: pal }),
  // The Lists read's one TMDB step: a batched lookupTitles of the page's titles (core/lists createTitleInfoLookup).
  getListRows: async (_userId, status, options) => {
    const found = await client.lookupTitles(ids);
    const rows = [...found.values()].map((d) => ({ mediaType: d.mediaType, tmdbId: d.tmdbId, title: d.title }) as ListRow);
    return ok({ status, sort: options.sort!, rows, nextCursor: null });
  },
});
const watchTogether = createWatchTogether({
  store: { sharedWatchlist: async () => ids.map((id) => ({ ...id, friends: [{ username: "pal", name: "Pal", photo: null }] })) },
  // As core/friends/index.ts's sharedTitleLookup: one batched lookupTitles.
  lookup: async (refs) => {
    const found = await client.lookupTitles(refs);
    return new Map([...found].map(([key, d]) => [key, { title: d.title, year: d.year, posterUrl: null }]));
  },
});
mock.module("@/core/friends", () => ({
  getFriendListRows: friendLists.getFriendListRows,
  getWatchTogether: watchTogether.getWatchTogether,
}));

const { loadMoreFriendListAction } = await import("./[username]/actions");
const { watchTogetherAction } = await import("./together-actions");

beforeEach(async () => {
  // Every title cached, then aged past its 7 days, and changed at TMDB since.
  await client.lookupTitles(ids);
  clock.now = new Date(clock.now.getTime() + TMDB_TTL_MS.details + 24 * 60 * 60 * 1000);
  tmdb.version++;
  calls.length = 0;
  deferred.length = 0;
});

describe("expired cached details on Friends (issue 361)", () => {
  test("a friend's list (Show more) answers from the expired copies, with no TMDB request awaited", async () => {
    const result = await loadMoreFriendListAction({ username: "pal", key: "pal-key" }, "watchlist", "", {} as never, "updated_desc");
    expect(calls).toEqual([]);
    expect(result.ok && result.value.rows.map((row) => row.title)).toEqual([1, 2, 3].map((id) => `T${id} v${tmdb.version - 1}`));

    await afterResponse();
    expect(calls).toHaveLength(3);
    const next = await client.lookupTitles(ids);
    expect([...next.values()].map((d) => d.title)).toEqual([1, 2, 3].map((id) => `T${id} v${tmdb.version}`));
    expect(calls).toHaveLength(3); // fresh now: no request
  });

  test("Watch together answers from the expired copies, with no TMDB request awaited", async () => {
    const shared = await watchTogetherAction();
    expect(calls).toEqual([]);
    expect(shared?.map((row) => row.title)).toEqual([1, 2, 3].map((id) => `T${id} v${tmdb.version - 1}`));

    await afterResponse();
    expect(calls).toHaveLength(3);
    const next = await client.lookupTitles(ids);
    expect([...next.values()].map((d) => d.title)).toEqual([1, 2, 3].map((id) => `T${id} v${tmdb.version}`));
    expect(calls).toHaveLength(3);
  });
});
