// Integration checks for the Discover deck's sort log (deck_sort_events, issue 284) against the real tables.
//
// They run in two places, from the one list deckSortChecks() makes:
//   - `bun run test:db:deck-sorts` runs every check, against potato_dev and
//     never production (main, below).
//   - `bun run test`, in CI too, runs them on a Postgres inside the test
//     process, all but the two that need two statements at the same moment
//     (library-integration.test.ts).
//
// Importing this file reads no environment variable or file, opens no
// connection, and runs no check.
//
// What it holds the log to: a row exactly when a sort made from a Discover
// card landed, none for a save from anywhere else or a save that failed or
// was refused, one per sort however it races, and none left for a sort that
// was undone, whether by its outcome or by its write id (issue 337), and
// however the sort and its Undo race.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { and, eq, inArray, sql } from "drizzle-orm";
import { deleteAccount } from "../src/core/account/delete";
import { SKIP_DAYS } from "../src/core/deck/constants";
import * as library from "../src/core/library";
import type { DeckSortContext } from "../src/core/library";
import { getDb, type Db } from "../src/db/client";
import { deckSortEvents, titleStatus, titleWrites, users } from "../src/db/schema";
import type { Check } from "./library-integration";

/**
 * The checks, and the users that must exist before any of them runs. `db` is
 * the database the checks look at directly. The library reaches it through
 * getDb(), so the caller makes sure the two are the same. `deleteAccount`
 * deletes an account: the app's own way reaches the Blob store too, so the
 * caller says whether to use it.
 */
export async function deckSortChecks(
  db: Db,
  deleteAccount: (userId: string) => Promise<boolean>,
): Promise<{ users: (typeof users.$inferInsert)[]; checks: Check[] }> {
  const checks: Check[] = [];
  const check = async (name: string, run: () => Promise<void>) => {
    checks.push({ section: "Discover's sort log", name, run });
  };

  const runId = randomUUID().slice(0, 8);
  const user = (key: string) => ({
    id: `itest-ds-${key}-${runId}`,
    email: `dev-test-ds-${key}-${runId}@example.com`,
    name: `Deck sorts ${key} ${runId}`,
  });
  const U = user("main");
  const GONE = user("gone");
  const OTHER = user("other");
  const ALL = [U, GONE, OTHER];

  type Ref = { mediaType: "movie" | "tv"; tmdbId: number };
  let nextId = 900_000;
  /** A fresh title for each check, so no check sees another's rows. */
  const title = (mediaType: "movie" | "tv" = "movie"): Ref => ({ mediaType, tmdbId: ++nextId });

  const FOR_YOU = { mode: "for_you", source: "for_you" } as const;
  const BLEND_POPULAR = { mode: "blend", source: "popular" } as const;
  /** A Discover card's options: shown on no list, with its deck. */
  const deckCard = (deck: DeckSortContext = FOR_YOU) => ({ shownOnNoList: true, deck });

  const eventsOf = async (userId: string, ref?: Ref) =>
    db
      .select()
      .from(deckSortEvents)
      .where(
        ref
          ? and(eq(deckSortEvents.userId, userId), eq(deckSortEvents.mediaType, ref.mediaType), eq(deckSortEvents.tmdbId, ref.tmdbId))
          : eq(deckSortEvents.userId, userId),
      )
      .orderBy(deckSortEvents.sortedAt, deckSortEvents.id);
  const rowOf = async (userId: string, ref: Ref) =>
    (
      await db
        .select()
        .from(titleStatus)
        .where(and(eq(titleStatus.userId, userId), eq(titleStatus.mediaType, ref.mediaType), eq(titleStatus.tmdbId, ref.tmdbId)))
    )[0] ?? null;

  function must<T>(result: { ok: true; value: T } | { ok: false; error: unknown }): T {
    if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
    return result.value;
  }

  // 1. Each button from a Discover card logs one row: the status and rating written, the deck, and the write's instant.
  await check("Pass, Skip, Watchlist, and Seen it from a Discover card each log one row, as written, at the write's instant", async () => {
    const kinds = [
      ["passed", (r: Ref) => library.passTitle(U.id, r, deckCard())],
      ["skipped", (r: Ref) => library.skipTitle(U.id, r, deckCard())],
      ["watchlist", (r: Ref) => library.watchlistTitle(U.id, r, deckCard(BLEND_POPULAR))],
      ["seen", (r: Ref) => library.markSeen(U.id, r, { rating: 8.5, review: "Good." }, { deck: FOR_YOU })],
    ] as const;
    for (const [status, sort] of kinds) {
      const ref = title(status === "seen" ? "tv" : "movie");
      const outcome = must(await sort(ref));
      const events = await eventsOf(U.id, ref);
      assert.equal(events.length, 1, `${status}: one row`);
      const [e] = events;
      assert.equal(e.status, status);
      assert.equal(e.rating, status === "seen" ? 8.5 : null);
      assert.deepEqual([e.mode, e.source], status === "watchlist" ? ["blend", "popular"] : ["for_you", "for_you"]);
      assert.equal(e.sortedAt.getTime(), outcome.current!.updatedAt.getTime());
    }
  });

  // 2. A save with no deck context logs nothing: Search, Lists, a title card, the AI connection.
  await check("saves with no deck context (a title card, Lists, the AI connection) log nothing", async () => {
    const a = title();
    const b = title();
    must(await library.passTitle(U.id, a));
    must(await library.watchlistTitle(U.id, b, { shownOnNoList: true }));
    must(await library.moveTitle(U.id, b, { from: "watchlist", to: "seen", rating: 9 }));
    const c = title();
    must(await library.markSeen(U.id, c, { rating: 6 }));
    for (const ref of [a, b, c]) assert.equal((await eventsOf(U.id, ref)).length, 0);
  });

  // 3. A bad deck context never costs the save: Pass, Skip, Watchlist, and Seen it all land and log nothing.
  await check("a bad deck context saves the sort (Pass, Skip, Watchlist, Seen it) and logs nothing", async () => {
    const bad: unknown[] = [{ mode: "for_you", source: "popular" }, { mode: "box_office", source: "popular" }, "for_you", {}];
    const kinds = ["pass", "skip", "watchlist", "seen"] as const;
    const quiet = console.error;
    console.error = () => {}; // core reports each bad context to the server log; keep the run's output readable
    try {
      for (const deck of bad) {
        for (const kind of kinds) {
          const ref = title();
          const opts = { shownOnNoList: true, deck: deck as never };
          const saved =
            kind === "pass"
              ? await library.passTitle(U.id, ref, opts)
              : kind === "skip"
                ? await library.skipTitle(U.id, ref, opts)
                : kind === "watchlist"
                  ? await library.watchlistTitle(U.id, ref, opts)
                  : await library.markSeen(U.id, ref, { rating: 8 }, { deck: deck as never });
          assert.ok(saved.ok, `${kind} with deck ${JSON.stringify(deck)} saves`);
          assert.notEqual(await rowOf(U.id, ref), null);
          assert.equal((await eventsOf(U.id, ref)).length, 0);
        }
      }
    } finally {
      console.error = quiet;
    }
  });

  // 3b. Refused saves log nothing: a bad rating, a title already on a list, a Seen title.
  await check("a bad rating, a stale Discover card, and a second Seen it log nothing", async () => {
    const ref = title();
    const badRating = await library.markSeen(U.id, ref, { rating: 11 }, { deck: FOR_YOU });
    assert.equal(!badRating.ok && badRating.error.code, "invalid_rating");
    assert.equal(await rowOf(U.id, ref), null);
    assert.equal((await eventsOf(U.id, ref)).length, 0);

    must(await library.watchlistTitle(U.id, ref)); // put on a list elsewhere (a title card)
    const stale = await library.passTitle(U.id, ref, deckCard());
    assert.equal(!stale.ok && stale.error.code, "wrong_state");
    const seenRef = title();
    must(await library.markSeen(U.id, seenRef, { rating: 7 }));
    const seenAgain = await library.markSeen(U.id, seenRef, { rating: 9 }, { deck: FOR_YOU });
    assert.equal(!seenAgain.ok && seenAgain.error.code, "wrong_state");
    assert.equal((await eventsOf(U.id, ref)).length, 0);
    assert.equal((await eventsOf(U.id, seenRef)).length, 0);
  });

  // 4. A retry of a landed sort is refused by the deck's guard and logs no second row.
  await check("a retried sort is refused and the log keeps one row", async () => {
    const ref = title();
    must(await library.passTitle(U.id, ref, deckCard()));
    const retry = await library.passTitle(U.id, ref, deckCard());
    assert.equal(!retry.ok && retry.error.code, "wrong_state");
    assert.equal((await eventsOf(U.id, ref)).length, 1);
  });

  // 5. Races: taps on one title at once log exactly the sorts that landed, the last matching the row that stands,
  //    even when two land in the same millisecond. Taps on different titles at once each log their own.
  await check("sorts of one title at once log one row per sort that landed, and sorts of many titles each log one", async () => {
    for (let round = 0; round < 8; round++) {
      const ref = title();
      const results = await Promise.all([
        library.passTitle(U.id, ref, deckCard()),
        library.watchlistTitle(U.id, ref, deckCard()),
        library.markSeen(U.id, ref, { rating: 9 }, { deck: FOR_YOU }),
      ]);
      // Pass and Watchlist race under the on-no-list guard, so at most one of them lands. Seen it moves a title off
      // another list, so it lands too, before or after that one: one or two sorts, and one row for each.
      const landed = results.flatMap((r) => (r.ok && r.value.current ? [r.value.current] : []));
      assert.ok(landed.length === 1 || landed.length === 2, `round ${round}: ${landed.length} landed`);
      const events = await eventsOf(U.id, ref);
      const asKey = (status: string, at: Date) => `${status}@${at.getTime()}`;
      assert.deepEqual(
        events.map((e) => asKey(e.status, e.sortedAt)).sort(),
        landed.map((c) => asKey(c.status, c.updatedAt)).sort(),
        `round ${round}: one row per landed sort`,
      );
      const row = await rowOf(U.id, ref);
      assert.equal(events.at(-1)!.status, row!.status);
      assert.equal(events.at(-1)!.sortedAt.getTime(), row!.updatedAt.getTime());
    }
    const many = Array.from({ length: 8 }, () => title());
    await Promise.all(many.map((ref) => library.skipTitle(U.id, ref, deckCard())));
    for (const ref of many) assert.equal((await eventsOf(U.id, ref)).length, 1);
  });

  // 6. Undo of a Discover sort deletes its row, in the same statement as the restore.
  await check("an Undo of a Discover sort leaves no row in the log, its outcome as a Date or through JSON", async () => {
    const ref = title();
    const outcome = must(await library.watchlistTitle(U.id, ref, deckCard()));
    must(await library.restoreTitleState(U.id, ref, outcome));
    assert.equal(await rowOf(U.id, ref), null);
    assert.equal((await eventsOf(U.id, ref)).length, 0);
    // Through JSON, as the screen sends it.
    const again = must(await library.passTitle(U.id, ref, deckCard()));
    must(await library.restoreTitleState(U.id, ref, JSON.parse(JSON.stringify(again))));
    assert.equal((await eventsOf(U.id, ref)).length, 0);
  });

  // 7. An Undo refused because a later save changed the title leaves the sort counted: it stood.
  await check("an Undo refused after a later save leaves the sort's row", async () => {
    const ref = title();
    const pass = must(await library.passTitle(U.id, ref, deckCard()));
    must(await library.moveTitle(U.id, ref, { from: "passed", to: "watchlist" }));
    const undo = await library.restoreTitleState(U.id, ref, pass);
    assert.equal(!undo.ok && undo.error.code, "wrong_state");
    assert.equal((await eventsOf(U.id, ref)).length, 1);
  });

  // 8. Seen it with a rating, then an edit of the rating from Lists: no new row, and the row keeps the rating the
  //    sort wrote. The Undo of a sheet's two Saves (the edit's current, the first Save's previous) deletes the row.
  await check("a rating edit logs nothing new, its Undo keeps the row, and the Undo of a sheet's two Saves deletes it", async () => {
    const ref = title();
    const seen = must(await library.markSeen(U.id, ref, { rating: 6 }, { deck: FOR_YOU }));
    const edit = must(await library.updateRatingReview(U.id, ref, { rating: 9 }, { rating: 6 }));
    const events = await eventsOf(U.id, ref);
    assert.equal(events.length, 1);
    assert.equal(events[0].rating, 6);
    // The edit's own Undo (Lists) is not a sort's: the row stays.
    must(await library.restoreTitleState(U.id, ref, edit));
    assert.equal((await eventsOf(U.id, ref)).length, 1);
    // A sheet's second Save: the Undo carries the first Save's previous and the edit's current.
    const edit2 = must(await library.updateRatingReview(U.id, ref, { rating: 9.5 }, { rating: 6 }));
    must(await library.restoreTitleState(U.id, ref, { previous: seen.previous, current: edit2.current }));
    assert.equal(await rowOf(U.id, ref), null);
    assert.equal((await eventsOf(U.id, ref)).length, 0);
  });

  // 8b. The same with an edit that changes nothing (issue 38): its Undo keeps the sort's row, and the Undo of a sheet
  //     whose second Save changed nothing deletes it.
  await check("an edit that changes nothing, and its Undo, leave the sort's row for the sheet's Undo to delete", async () => {
    const ref = title();
    const seen = must(await library.markSeen(U.id, ref, { rating: 6 }, { deck: FOR_YOU }));
    const same = must(await library.updateRatingReview(U.id, ref, { rating: 6, review: "" }, { rating: 6 }));
    must(await library.restoreTitleState(U.id, ref, same));
    assert.equal((await eventsOf(U.id, ref)).length, 1);
    must(await library.restoreTitleState(U.id, ref, { previous: seen.previous, current: same.current }));
    assert.equal(await rowOf(U.id, ref), null);
    assert.equal((await eventsOf(U.id, ref)).length, 0);
  });

  // 9. A Skip whose time ran out comes back, is sorted again, and is undone: only the second sort's row goes.
  await check("a returned Skip sorted again logs a second row, and its Undo deletes only that one", async () => {
    const ref = title();
    const longAgo = new Date(Date.now() - (SKIP_DAYS + 2) * 24 * 60 * 60 * 1000);
    must(await library.skipTitle(U.id, ref, { ...deckCard(), now: longAgo }));
    const pass = must(await library.passTitle(U.id, ref, deckCard(BLEND_POPULAR)));
    assert.deepEqual(
      (await eventsOf(U.id, ref)).map((e) => e.status),
      ["skipped", "passed"],
    );
    must(await library.restoreTitleState(U.id, ref, pass));
    const left = await eventsOf(U.id, ref);
    assert.deepEqual(
      left.map((e) => e.status),
      ["skipped"],
    );
    assert.equal(left[0].sortedAt.getTime(), longAgo.getTime());
    assert.equal((await rowOf(U.id, ref))?.status, "skipped");
  });

  // 9b. A stale Discover card's tap over a Skip made elsewhere that isn't due back (issue 99): the same, by outcome
  //     and by write id. Skip over Skip included.
  await check("a stale card's tap over a Skip not due back logs a second row, and its Undo deletes only that one and puts the Skip back", async () => {
    for (const [i, sort] of [library.passTitle, library.watchlistTitle, library.skipTitle].entries()) {
      for (const byId of [false, true]) {
        const ref = title();
        const earlier = new Date(Date.now() - 24 * 60 * 60 * 1000);
        must(await library.skipTitle(U.id, ref, { ...deckCard(), now: earlier }));
        const skipped = await rowOf(U.id, ref);
        const writeId = `over-skip-${i}-${ref.tmdbId}`;
        const out = must(await sort(U.id, ref, { ...deckCard(BLEND_POPULAR), ...(byId ? { writeId } : {}) }));
        assert.deepEqual(
          (await eventsOf(U.id, ref)).map((e) => e.status),
          ["skipped", out.current!.status],
        );
        must(byId ? await library.undoWrite(U.id, ref, writeId) : await library.restoreTitleState(U.id, ref, out));
        const left = await eventsOf(U.id, ref);
        assert.equal(left.length, 1);
        assert.equal(left[0].sortedAt.getTime(), earlier.getTime());
        assert.deepEqual(await rowOf(U.id, ref), skipped);
      }
    }
  });

  // 10. Undoing a Lists action on a title the deck sorted keeps the deck's row. So does removing it from a list.
  await check("a Lists move, its Undo, and a removal leave the deck's row", async () => {
    const ref = title();
    must(await library.passTitle(U.id, ref, deckCard()));
    const move = must(await library.moveTitle(U.id, ref, { from: "passed", to: "watchlist" }));
    must(await library.restoreTitleState(U.id, ref, move));
    must(await library.removeTitle(U.id, ref));
    assert.equal((await eventsOf(U.id, ref)).length, 1);
  });

  // 11. The table's own checks refuse what core would.
  await check("the table refuses a pool that isn't the mode, unknown modes and pools, a rating without Seen, and an unknown user", async () => {
    const ref = title();
    const insert = (fields: Record<string, unknown>) =>
      db.insert(deckSortEvents).values({
        userId: U.id,
        ...ref,
        mode: "for_you",
        source: "for_you",
        status: "passed",
        rating: null,
        sortedAt: new Date(),
        ...fields,
      } as never);
    await assert.rejects(insert({ source: "popular" }));
    await assert.rejects(insert({ mode: "box_office", source: "popular" }));
    await assert.rejects(insert({ mode: "blend", source: "blend" }));
    await assert.rejects(insert({ status: "seen" }));
    await assert.rejects(insert({ rating: 7 }));
    await assert.rejects(insert({ userId: `itest-ds-ghost-${runId}` }));
  });

  // 12. A sort with a write id logs the id, and an Undo by that id deletes exactly its row (issue 337).
  await check("a sort with a write id logs it, and its Undo by that id deletes only that row", async () => {
    const ref = title();
    const first = randomUUID();
    must(await library.skipTitle(U.id, ref, { ...deckCard(), writeId: first, now: new Date(Date.now() - (SKIP_DAYS + 1) * 86_400_000) }));
    const id = randomUUID();
    must(await library.passTitle(U.id, ref, { ...deckCard(), writeId: id }));
    const logged = await eventsOf(U.id, ref);
    assert.deepEqual(
      logged.map((e) => [e.status, e.writeId]),
      [
        ["skipped", first],
        ["passed", id],
      ],
    );
    must(await library.undoWrite(U.id, ref, id));
    assert.deepEqual((await eventsOf(U.id, ref)).map((e) => e.writeId), [first], "only the undone sort's row went");
    // Sent again, the Undo deletes nothing more.
    must(await library.undoWrite(U.id, ref, id));
    assert.equal((await eventsOf(U.id, ref)).length, 1);
  });

  // 13. An Undo that lands before its sort: the sort writes nothing, so it logs nothing. Seen it too.
  await check("a sort whose Undo landed first writes and logs nothing", async () => {
    const ref = title("tv");
    const id = randomUUID();
    must(await library.undoWrite(U.id, ref, id));
    const late = await library.markSeen(U.id, ref, { rating: 7 }, { deck: FOR_YOU, writeId: id });
    assert.deepEqual(late, { ok: false, error: { code: "write_undone" } });
    assert.equal((await eventsOf(U.id, ref)).length, 0);
    assert.equal(await rowOf(U.id, ref), null);
  });

  // 14. A sort and its Undo sent at once, many times, in both orders: never a log row left, never a row changed.
  await check("a sort and its Undo sent at once leave no title row and no log row, in either order, retries included", async () => {
    for (let i = 0; i < 20; i++) {
      const ref = title();
      const id = randomUUID();
      const sort = () => library.watchlistTitle(U.id, ref, { ...deckCard(BLEND_POPULAR), writeId: id });
      const undo = () => library.undoWrite(U.id, ref, id);
      const [u] = i % 2 === 0 ? await Promise.all([undo(), sort()]) : (await Promise.all([sort(), undo()])).reverse();
      assert.equal(u.ok, true, `run ${i}: the Undo is never refused`);
      // Retries of both change nothing either.
      await sort();
      await undo();
      assert.equal(await rowOf(U.id, ref), null, `run ${i}: no title row`);
      assert.equal((await eventsOf(U.id, ref)).length, 0, `run ${i}: no log row`);
    }
  });

  // 15. The Seen it sheet's second Save (an edit with the sort's write id): the Undo by id deletes the sort's row.
  await check("an Undo by write id after the Seen it sheet's second Save deletes the sort's row", async () => {
    const ref = title();
    const id = randomUUID();
    must(await library.markSeen(U.id, ref, { rating: 6 }, { deck: FOR_YOU, writeId: id }));
    const edit = must(await library.updateRatingReview(U.id, ref, { rating: 9 }, { rating: 6 }, { writeId: id }));
    assert.equal(edit.current?.rating, 9, "the edit wrote (issue 368: not the sort's answer sent again)");
    assert.equal((await eventsOf(U.id, ref)).length, 1, "the edit logs nothing new");
    must(await library.undoWrite(U.id, ref, id));
    assert.equal((await eventsOf(U.id, ref)).length, 0);
    assert.equal(await rowOf(U.id, ref), null);
  });

  // 15b. Two accounts sort one title at the same instant, with the same write id: each Undo deletes only its own
  //      account's row, by outcome and by write id.
  await check("an Undo, by outcome or by write id, leaves another account's row for the same title", async () => {
    for (const byId of [false, true]) {
      const ref = title();
      const options = { ...deckCard(), now: new Date(), writeId: randomUUID() };
      const mine = must(await library.passTitle(U.id, ref, options));
      must(await library.passTitle(OTHER.id, ref, options));
      const theirs = await eventsOf(OTHER.id, ref);
      assert.equal(theirs.length, 1);
      must(byId ? await library.undoWrite(U.id, ref, options.writeId) : await library.restoreTitleState(U.id, ref, mine));
      assert.equal((await eventsOf(U.id, ref)).length, 0);
      assert.deepEqual(await eventsOf(OTHER.id, ref), theirs, byId ? "by write id" : "by outcome");
    }
  });

  // 16. Deleting the account deletes its log, and its write ids (issue 337).
  await check("deleting the account leaves none of its sort log and none of its write ids", async () => {
    const ref = title();
    must(await library.passTitle(GONE.id, ref, deckCard()));
    must(await library.passTitle(GONE.id, title(), { ...deckCard(), writeId: randomUUID() }));
    must(await library.undoWrite(GONE.id, title(), randomUUID()));
    assert.equal((await eventsOf(GONE.id)).length, 2);
    assert.equal((await db.select().from(titleWrites).where(eq(titleWrites.userId, GONE.id))).length, 2);
    assert.equal(await deleteAccount(GONE.id), true);
    assert.equal((await eventsOf(GONE.id)).length, 0);
    assert.equal((await db.select().from(titleWrites).where(eq(titleWrites.userId, GONE.id))).length, 0);
  });

  return { users: ALL, checks };
}

/**
 * Runs every check against potato_dev, stopping at the first that fails. It
 * reads the URL from .env.development.local alone, refuses any URL whose
 * database is not potato_dev, and checks current_database() over the same
 * connection before writing anything. It uses throwaway test users and
 * deletes them at the end, which deletes their title rows and sort log rows.
 */
async function main() {
  const REQUIRED_DATABASE = "potato_dev";
  const env = parseEnv(readFileSync(".env.development.local", "utf8"));
  const url = env.DATABASE_URL;
  if (!url) throw new Error(".env.development.local has no DATABASE_URL");
  if (decodeURIComponent(new URL(url).pathname.replace(/^\//, "")) !== REQUIRED_DATABASE) {
    console.error(`Refusing to run: .env.development.local does not name "${REQUIRED_DATABASE}".`);
    process.exit(1);
  }
  process.env.DATABASE_URL = url;
  process.env.BLOB_READ_WRITE_TOKEN = env.BLOB_READ_WRITE_TOKEN ?? "";

  const db = getDb();
  const live = (await db.execute<{ name: string }>(sql`select current_database() as name`)).rows[0]?.name;
  if (live !== REQUIRED_DATABASE) {
    console.error(`Refusing to run: connected to "${live}", not "${REQUIRED_DATABASE}".`);
    process.exit(1);
  }
  console.log(`Connected to ${live}.`);

  const list = await deckSortChecks(db, async (userId) => {
    if (process.env.BLOB_READ_WRITE_TOKEN) return deleteAccount(userId);
    console.log("  (no dev blob token: deleting the user row directly, so the cascade is checked but not deleteAccount)");
    return (await db.delete(users).where(eq(users.id, userId)).returning({ id: users.id })).length > 0;
  });
  await db.insert(users).values(list.users);
  try {
    for (const [i, check] of list.checks.entries()) {
      await check.run();
      console.log(`  ok ${i + 1}: ${check.name}`);
    }
  } finally {
    const ids = list.users.map((u) => u.id);
    await db.delete(users).where(inArray(users.id, ids));
    const left = await db.select({ id: deckSortEvents.userId }).from(deckSortEvents).where(inArray(deckSortEvents.userId, ids));
    assert.equal(left.length, 0, "test sort log rows left behind");
    console.log("Cleaned up the test users, their title rows, and their sort log.");
  }
  console.log(`All ${list.checks.length} deck sort log checks passed.`);
}

if (import.meta.main) await main();
