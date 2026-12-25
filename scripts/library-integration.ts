// Integration checks for the library core against the real database schema.
//
// They run in two places, from the one list libraryChecks() makes:
//   - `bun run test:db` runs every check, against potato_dev and never
//     production (main, below).
//   - `bun run test`, in CI too, runs them on a Postgres inside the test
//     process, all but the ones that need two statements at the same moment
//     (library-integration.test.ts).
//
// Importing this file reads no environment variable or file, opens no
// connection, and runs no check.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { inArray, sql } from "drizzle-orm";
import { PostgresCacheStore } from "../src/core/cache";
import { createVisibilityCheck, rowVisible } from "../src/core/deck/build-deck";
import { SKIP_DAYS } from "../src/core/deck/constants";
import * as lib from "../src/core/library";
import * as lists from "../src/core/lists";
import { getDb, type Db } from "../src/db/client";
import { users } from "../src/db/schema";

type TitleRecord = import("../src/core/library").TitleRecord;
type TitleId = import("../src/core/types").TitleId;
type DeckFilters = import("../src/core/types").DeckFilters;
type ListSort = import("../src/core/library").ListSort;

/** One check. Each stands alone: it needs only the list's users, so it passes in any order. */
export interface Check {
  section: string;
  name: string;
  run: () => Promise<void>;
}

/**
 * The checks, and the users that must exist before any of them runs. `db` is
 * the database the checks look at directly. The library reaches it through
 * getDb(), so the caller makes sure the two are the same.
 */
export async function libraryChecks(db: Db): Promise<{ users: (typeof users.$inferInsert)[]; checks: Check[] }> {
  const checks: Check[] = [];
  let heading = "";
  const section = (name: string) => {
    heading = name;
  };
  const check = async (name: string, run: () => Promise<void>) => {
    checks.push({ section: heading, name, run });
  };

  const runId = randomUUID().slice(0, 8);
  const A = `itest-a-${runId}`;
  const B = `itest-b-${runId}`;
  const GHOST = `itest-ghost-${runId}`; // never inserted

  let t = Date.UTC(2026, 10, 1, 12, 0, 0, 0);
  /** A strictly increasing clock, so every write has a distinct, known time. */
  const tick = () => new Date((t += 1_000));

  let titleSeq = 1000;
  const fresh = (mediaType: "movie" | "tv" = "movie"): TitleId => ({ mediaType, tmdbId: ++titleSeq });
  // Stands in for TMDB's country list, so country changes need no TMDB token or network.
  const watchRegions = async () => [
    { code: "GB", name: "United Kingdom" },
    { code: "US", name: "United States" },
  ];

  function unwrap<T>(r: { ok: true; value: T } | { ok: false; error: unknown }): T {
    if (!r.ok) throw new Error(`expected ok, got ${JSON.stringify(r.error)}`);
    return r.value;
  }
  const state = async (user: string, ref: TitleId) => unwrap(await lib.getTitleState(user, ref));
  async function rowCount(user: string, ref: TitleId): Promise<number> {
    const res = await db.execute(
      sql`select count(*)::int as n from title_status where user_id = ${user} and media_type = ${ref.mediaType} and tmdb_id = ${ref.tmdbId}`,
    );
    return (res.rows[0] as { n: number }).n;
  }

  /** An assert.rejects check that the database refused with this SQLSTATE and constraint, not some other error. */
  function sqlState(code: string, constraint: string) {
    return (error: unknown) => {
      for (let e: unknown = error, depth = 0; e && depth < 5; e = (e as { cause?: unknown }).cause, depth++) {
        const { code: c, constraint: k } = e as { code?: unknown; constraint?: unknown };
        if (c === code && k === constraint) return true;
      }
      throw new Error(`expected ${code} on ${constraint}, got: ${error instanceof Error ? error.message : String(error)}`);
    };
  }

  /** Runs an action, then undoes it, and checks the row is exactly as before (or gone, if there was none). */
  async function actThenUndo(
    ref: TitleId,
    act: () => Promise<{ ok: true; value: { previous: TitleRecord | null; current: TitleRecord | null } } | { ok: false; error: unknown }>,
  ) {
    const before = await state(A, ref);
    const outcome = unwrap(await act());
    assert.deepEqual(outcome.previous, before, "previous is the row as it was");
    assert.deepEqual(await state(A, ref), outcome.current, "current is the row as it is now");
    // The undo value crosses JSON, as it would through the API.
    const undo = unwrap(await lib.restoreTitleState(A, ref, JSON.parse(JSON.stringify(outcome))));
    assert.deepEqual(undo.previous, outcome.current, "undo reports the state it replaced");
    assert.deepEqual(await state(A, ref), before, "undo restores the row exactly, timestamps included");
    return outcome;
  }

  section("Card actions");

  await check("each card action on a new title creates one row; undo deletes it", async () => {
    for (const act of ["pass", "watchlist", "skip", "seen"] as const) {
      const ref = fresh();
      const now = tick();
      const outcome = await actThenUndo(ref, () =>
        act === "pass"
          ? lib.passTitle(A, ref, { now })
          : act === "watchlist"
            ? lib.watchlistTitle(A, ref, { now })
            : act === "skip"
              ? lib.skipTitle(A, ref, { now })
              : lib.markSeen(A, ref, { rating: 4.5, review: "Good." }, { now }),
      );
      assert.equal(outcome.previous, null);
      assert.equal(outcome.current?.createdAt.getTime(), now.getTime());
      assert.equal(await rowCount(A, ref), 0, `${act} undo leaves no row`);
    }
  });

  await check("skip sets skipUntil to exactly SKIP_DAYS after now", async () => {
    const ref = fresh();
    const now = tick();
    const { current } = unwrap(await lib.skipTitle(A, ref, { now }));
    assert.equal(current?.skipUntil?.getTime(), now.getTime() + SKIP_DAYS * 86_400_000);
    assert.equal(current?.rating, null);
  });

  await check("every transition between statuses keeps one row and undoes exactly", async () => {
    const actions = {
      passed: (ref: TitleId, now: Date) => lib.passTitle(A, ref, { now }),
      watchlist: (ref: TitleId, now: Date) => lib.watchlistTitle(A, ref, { now }),
      skipped: (ref: TitleId, now: Date) => lib.skipTitle(A, ref, { now }),
      seen: (ref: TitleId, now: Date) => lib.markSeen(A, ref, { rating: 3, review: "Fine." }, { now }),
    };
    const statuses = Object.keys(actions) as (keyof typeof actions)[];
    for (const from of statuses) {
      for (const to of statuses) {
        // No card button moves a Seen title (issues 43, 65, and 74), checked below.
        if (from === "seen") continue;
        const ref = fresh();
        const first = unwrap(await actions[from](ref, tick()));
        const outcome = await actThenUndo(ref, () => actions[to](ref, tick()));
        assert.equal(outcome.current?.status, to, `${from} -> ${to}`);
        assert.equal(await rowCount(A, ref), 1, `${from} -> ${to} keeps one row`);
        // created_at keeps the first action's time. Columns the new status does not use are cleared.
        assert.equal(outcome.current?.createdAt.getTime(), first.current?.createdAt.getTime());
        if (to !== "seen") assert.equal(outcome.current?.rating, null);
        if (to !== "seen") assert.equal(outcome.current?.review, null);
        if (to !== "skipped") assert.equal(outcome.current?.skipUntil, null);
      }
    }
  });

  await check("markSeen on a Seen title changes nothing and says where it is, whatever the review (issue 65)", async () => {
    const ref = fresh();
    unwrap(await lib.markSeen(A, ref, { rating: 2, review: "Old." }, { now: tick() }));
    const before = await state(A, ref);
    for (const review of [undefined, null, "", "   ", "New."]) {
      const r = await lib.markSeen(A, ref, { rating: 3, review }, { now: tick() });
      assert.deepEqual(
        r,
        { ok: false, error: { code: "wrong_state", status: "seen", expected: ["watchlist", "passed", "skipped"] } },
        `review ${JSON.stringify(review)}`,
      );
      assert.deepEqual(await state(A, ref), before, `review ${JSON.stringify(review)} leaves the row exactly as it was`);
    }
  });

  await check("two devices: a stale card's Seen it never erases or replaces a review written elsewhere (issue 65)", async () => {
    // The phone shows the title's card while it is on the Watchlist, or on no list. Another device then marks it
    // Seen with a review. The phone's card still shows the old state, and the user taps Seen it.
    for (const startOn of ["watchlist", "none"] as const) {
      for (const review of [null, "", "Stale take."]) {
        const ref = fresh();
        if (startOn === "watchlist") unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
        unwrap(
          startOn === "watchlist"
            ? await lib.moveTitle(A, ref, { from: "watchlist", to: "seen", rating: 5, review: "Elsewhere." }, { now: tick() })
            : await lib.markSeen(A, ref, { rating: 5, review: "Elsewhere." }, { now: tick() }),
        );
        const elsewhere = await state(A, ref);
        const r = await lib.markSeen(A, ref, { rating: 3, review }, { now: tick() });
        const label = `${startOn}, review ${JSON.stringify(review)}`;
        assert.equal(!r.ok && r.error.code, "wrong_state", label);
        assert.deepEqual(await state(A, ref), elsewhere, `${label}: the rating and review written elsewhere survive`);
        assert.equal((await state(A, ref))?.review, "Elsewhere.");
      }
    }
  });

  const NOT_SEEN = ["watchlist", "passed", "skipped"];
  const sorts = {
    pass: (ref: TitleId, opts: object) => lib.passTitle(A, ref, { now: tick(), ...opts }),
    skip: (ref: TitleId, opts: object) => lib.skipTitle(A, ref, { now: tick(), ...opts }),
    watchlist: (ref: TitleId, opts: object) => lib.watchlistTitle(A, ref, { now: tick(), ...opts }),
  };
  /** Puts a fresh title on `startOn` (or no list), then marks it Seen "elsewhere", as another device would. */
  async function seenElsewhere(startOn: "none" | "watchlist" | "passed" | "skipped"): Promise<TitleId> {
    const ref = fresh();
    if (startOn !== "none") unwrap(await sorts[startOn === "passed" ? "pass" : startOn === "skipped" ? "skip" : "watchlist"](ref, {}));
    unwrap(
      startOn === "watchlist"
        ? await lib.moveTitle(A, ref, { from: "watchlist", to: "seen", rating: 5, review: "Elsewhere." }, { now: tick() })
        : await lib.markSeen(A, ref, { rating: 5, review: "Elsewhere." }, { now: tick() }),
    );
    return ref;
  }

  await check("Pass, Skip, or Watchlist never erases a Seen title's rating and review, whatever the caller sends (issues 43 and 74)", async () => {
    // The phone's card shows the title on no list or another list. Another device marks it Seen with a review.
    // The phone's card then gets Pass, Skip, or Watchlist. The option PR 78 used to let a Seen card move the title
    // (seenShown) is gone: smuggled in as an extra field, it changes nothing.
    for (const startOn of ["none", "watchlist", "passed", "skipped"] as const) {
      for (const kind of Object.keys(sorts) as (keyof typeof sorts)[]) {
        for (const opts of [{}, { seenShown: false }, { seenShown: true }]) {
          const ref = await seenElsewhere(startOn);
          const elsewhere = await state(A, ref);
          const label = `${startOn}, ${kind}, ${JSON.stringify(opts)}`;
          const r = await sorts[kind](ref, opts);
          assert.deepEqual(r, { ok: false, error: { code: "wrong_state", status: "seen", expected: NOT_SEEN } }, label);
          assert.deepEqual(await state(A, ref), elsewhere, `${label}: the row written elsewhere survives exactly`);
          assert.equal((await state(A, ref))?.review, "Elsewhere.", label);
        }
      }
    }
  });

  await check("a smuggled seenShown never lets Seen it replace a Seen row", async () => {
    const ref = await seenElsewhere("none");
    const elsewhere = await state(A, ref);
    const r = await lib.markSeen(A, ref, { rating: 1, review: "Over it." }, { now: tick(), seenShown: true } as object);
    assert.deepEqual(r, { ok: false, error: { code: "wrong_state", status: "seen", expected: NOT_SEEN } });
    assert.deepEqual(await state(A, ref), elsewhere);
  });

  await check("Pass, Skip, and Watchlist still move a title that is not Seen, stale or not, and undo restores it", async () => {
    // A stale card that showed another list (or none) still re-sorts the title (PR 48, judgment call 5).
    for (const startOn of ["none", "watchlist", "passed", "skipped"] as const) {
      for (const kind of Object.keys(sorts) as (keyof typeof sorts)[]) {
        const ref = fresh();
        if (startOn !== "none") unwrap(await sorts[startOn === "passed" ? "pass" : startOn === "skipped" ? "skip" : "watchlist"](ref, {}));
        const out = await actThenUndo(ref, () => sorts[kind](ref, {}));
        assert.equal(out.current?.status, kind === "pass" ? "passed" : kind === "skip" ? "skipped" : "watchlist");
      }
    }
  });

  await check("two devices at the same instant: a refusal always says Seen, never not_found, and the Seen row survives", async () => {
    // The phone's card shows no list. Another device marks the title Seen while the phone's Pass is in flight.
    // Whichever lands first, the review survives, and a refused Pass reports where the title really is.
    let refused = 0;
    for (let i = 0; i < 30; i++) {
      const ref = fresh();
      const [, pass] = await Promise.all([lib.markSeen(A, ref, { rating: 5, review: "Elsewhere." }, { now: tick() }), sorts.pass(ref, {})]);
      const row = await state(A, ref);
      assert.equal(row?.status, "seen", `round ${i}`);
      assert.equal(row?.review, "Elsewhere.", `round ${i}`);
      if (!pass.ok) {
        refused++;
        assert.deepEqual(pass.error, { code: "wrong_state", status: "seen", expected: NOT_SEEN }, `round ${i}: ${JSON.stringify(pass.error)}`);
      }
    }
    console.log(`        (${refused} of 30 Passes landed after the Seen write and were refused)`);
  });

  // Issue 83, option A: a Discover card always showed its title on no list (shownOnNoList). If the title was put on
  // a list on another device while the card was on screen, the card's tap changes nothing and says where the title
  // is: the earlier choice wins. A Skip puts it on no list, so over a Skip the later tap wins (issue 99, 2B).
  const DECK = { shownOnNoList: true };
  const STATUS_OF = { pass: "passed", skip: "skipped", watchlist: "watchlist" } as const;
  /** Puts a fresh title where another device would: on a list, skipped until later, or Seen with a review. */
  async function sortedElsewhere(on: "watchlist" | "passed" | "skipped" | "seen"): Promise<TitleId> {
    const ref = fresh();
    if (on === "seen") unwrap(await lib.markSeen(A, ref, { rating: 4, review: "Elsewhere." }, { now: tick() }));
    else unwrap(await sorts[on === "passed" ? "pass" : on === "skipped" ? "skip" : "watchlist"](ref, {}));
    return ref;
  }

  await check("a deck tap on a title sorted elsewhere changes nothing and names where it is (issue 83)", async () => {
    for (const on of ["watchlist", "passed", "seen"] as const) {
      for (const kind of Object.keys(sorts) as (keyof typeof sorts)[]) {
        const ref = await sortedElsewhere(on);
        const elsewhere = await state(A, ref);
        const label = `${on}, ${kind}`;
        const r = await sorts[kind](ref, DECK);
        assert.deepEqual(r, { ok: false, error: { code: "wrong_state", status: on, expected: [] } }, label);
        assert.deepEqual(await state(A, ref), elsewhere, `${label}: the row written elsewhere survives exactly`);
      }
    }
  });

  await check("a deck tap on a title on no list sorts it, and undo deletes the row", async () => {
    for (const kind of Object.keys(sorts) as (keyof typeof sorts)[]) {
      const ref = fresh();
      const out = await actThenUndo(ref, () => sorts[kind](ref, DECK));
      assert.equal(out.previous, null);
      assert.equal(out.current?.status, STATUS_OF[kind], kind);
    }
  });

  await check("a deck tap on a returned Skip sorts it (the deck deals it again), and undo restores the Skip", async () => {
    for (const kind of Object.keys(sorts) as (keyof typeof sorts)[]) {
      const ref = fresh();
      const skipped = unwrap(await lib.skipTitle(A, ref, { now: tick() })).current!;
      // Exactly at its return time, and later.
      for (const late of [0, 60_000]) {
        const now = new Date(skipped.skipUntil!.getTime() + late);
        const write = () =>
          kind === "pass"
            ? lib.passTitle(A, ref, { now, ...DECK })
            : kind === "skip"
              ? lib.skipTitle(A, ref, { now, ...DECK })
              : lib.watchlistTitle(A, ref, { now, ...DECK });
        const out = await actThenUndo(ref, write);
        assert.equal(out.previous?.status, "skipped", `${kind}, +${late} ms`);
        assert.equal(out.current?.status, STATUS_OF[kind], `${kind}, +${late} ms`);
      }
    }
  });

  await check("a deck tap on a title skipped elsewhere and not due back goes through, and undo puts the Skip back exactly (issue 99)", async () => {
    const DAY = 86_400_000;
    for (const kind of Object.keys(sorts) as (keyof typeof sorts)[]) {
      // From the moment of the Skip to a millisecond before its return.
      for (const late of [0, 3 * DAY, SKIP_DAYS * DAY - 1]) {
        for (const by of ["outcome", "write id"] as const) {
          const label = `${kind}, ${late} ms after the Skip, undone by ${by}`;
          const ref = await sortedElsewhere("skipped");
          const skipped = (await state(A, ref))!;
          const now = new Date(skipped.updatedAt.getTime() + late);
          const id = `stale-${kind}-${late}-${ref.tmdbId}`;
          const out = unwrap(await sorts[kind](ref, { ...DECK, now, ...(by === "write id" ? { writeId: id } : {}) }));
          assert.deepEqual(out.previous, skipped, `${label}: previous is the Skip`);
          assert.equal(out.current?.status, STATUS_OF[kind], label);
          assert.equal(await rowCount(A, ref), 1, label);
          // A Skip over a Skip is a Skip made now: it comes back SKIP_DAYS from this tap.
          assert.equal(out.current?.skipUntil?.getTime() ?? null, kind === "skip" ? now.getTime() + SKIP_DAYS * DAY : null, label);
          unwrap(by === "write id" ? await lib.undoWrite(A, ref, id) : await lib.restoreTitleState(A, ref, JSON.parse(JSON.stringify(out))));
          assert.deepEqual(await state(A, ref), skipped, `${label}: the Skip is back, its return date and timestamps included`);
        }
      }
    }
  });

  await check("two devices at the same instant: a deck tap beats a Skip whichever lands first, and undo goes back to the row it replaced", async () => {
    let overSkip = 0;
    for (let i = 0; i < 30; i++) {
      const ref = fresh();
      const id = `race-skip-${ref.tmdbId}`;
      const [skip, pass] = await Promise.all([sorts.skip(ref, DECK), sorts.pass(ref, { ...DECK, writeId: id })]);
      assert.equal((await state(A, ref))?.status, "passed", `round ${i}`);
      const { previous } = unwrap(pass);
      if (skip.ok) {
        // The Skip landed first, so the Pass replaced it, and its Undo (from the row its own lock read) puts it back.
        overSkip++;
        assert.deepEqual(previous, skip.value.current, `round ${i}`);
      } else {
        assert.deepEqual(skip.error, { code: "wrong_state", status: "passed", expected: [] }, `round ${i}`);
        assert.equal(previous, null, `round ${i}`);
      }
      unwrap(await lib.undoWrite(A, ref, id));
      assert.deepEqual(await state(A, ref), previous, `round ${i}: undone`);
    }
    console.log(`        (${overSkip} of 30 Passes replaced the other device's Skip)`);
  });

  await check("a deck tap sent again with its write id after it landed answers as the first did, never 'already on your list'", async () => {
    // The first answer was lost, so the card still shows the title on no list and sends the same tap, same id.
    for (const start of ["none", "skipped"] as const) {
      for (const kind of Object.keys(sorts) as (keyof typeof sorts)[]) {
        const ref = start === "none" ? fresh() : await sortedElsewhere("skipped");
        const before = await state(A, ref);
        const options = { ...DECK, writeId: `resend-${ref.tmdbId}` };
        // Sent one after the other, and both at once.
        const first = unwrap(await sorts[kind](ref, options));
        const [again, third] = await Promise.all([sorts[kind](ref, options), sorts[kind](ref, options)]);
        for (const r of [again, third]) assert.deepEqual(unwrap(r), first, `${start}, ${kind}`);
        assert.deepEqual(await state(A, ref), first.current, `${start}, ${kind}: written once`);
        unwrap(await lib.restoreTitleState(A, ref, unwrap(again)));
        assert.deepEqual(await state(A, ref), before, `${start}, ${kind}: its Undo goes back to before the tap`);
      }
    }
  });

  await check("a title card tap sent again with its write id writes once from any list, and once replaced it is refused and writes nothing", async () => {
    for (const start of ["none", "watchlist", "passed", "skipped"] as const) {
      for (const kind of Object.keys(sorts) as (keyof typeof sorts)[]) {
        const ref = start === "none" ? fresh() : await sortedElsewhere(start);
        const before = await state(A, ref);
        const options = { writeId: `card-${ref.tmdbId}` };
        const first = unwrap(await sorts[kind](ref, options));
        const [again, third] = await Promise.all([sorts[kind](ref, options), sorts[kind](ref, options)]);
        for (const r of [again, third]) assert.deepEqual(unwrap(r), first, `${start}, ${kind}`);
        assert.deepEqual(await state(A, ref), first.current, `${start}, ${kind}: written once`);
        unwrap(await lib.restoreTitleState(A, ref, unwrap(again)));
        assert.deepEqual(await state(A, ref), before, `${start}, ${kind}: its Undo goes back to before the tap`);
        // Undone, so the id no longer names the title's last write: refused, and the title stays as it is.
        assert.equal((await sorts[kind](ref, options)).ok, false, `${start}, ${kind}: refused once undone`);
        assert.deepEqual(await state(A, ref), before, `${start}, ${kind}: the refusal wrote nothing`);
      }
    }
  });

  await check("two devices at the same instant: a refused deck tap names the list, never not_found, and the list wins", async () => {
    // The phone's Discover card shows a title on no list. Another device adds it to the Watchlist while the phone's
    // Pass is in flight. Whichever lands first, the title ends on the Watchlist.
    let refused = 0;
    for (let i = 0; i < 30; i++) {
      const ref = fresh();
      const [, pass] = await Promise.all([lib.watchlistTitle(A, ref, { now: tick() }), sorts.pass(ref, DECK)]);
      assert.equal((await state(A, ref))?.status, "watchlist", `round ${i}`);
      if (!pass.ok) {
        refused++;
        assert.deepEqual(pass.error, { code: "wrong_state", status: "watchlist", expected: [] }, `round ${i}: ${JSON.stringify(pass.error)}`);
      }
    }
    console.log(`        (${refused} of 30 deck Passes landed after the Watchlist write and were refused)`);
  });

  /**
   * Another device's write, held open: one statement that changes the row at once and commits `seconds` later, so
   * its row lock is held meanwhile. A statement that starts in between sees the old row in its snapshot, waits on
   * the lock, and is then checked against the new row. (The HTTP driver has no transactions to hold a lock with.)
   * It is async so the statement is sent at the call: a Drizzle query on its own waits for its first `await`.
   */
  const heldMove = async (ref: TitleId, to: "passed" | "watchlist", seconds: number) =>
    await db.execute(sql`
      update title_status set status = ${to}, updated_at = ${tick().toISOString()}
      where user_id = ${A} and media_type = ${ref.mediaType} and tmdb_id = ${ref.tmdbId}
      returning ${sql.raw(`pg_sleep(${seconds})`)}`);
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  await check("a refused deck tap names the list the title is on now, not the one its statement first saw (issue 100)", async () => {
    // The title is on one list. Another device's move to the other list is on its way when the phone's deck Skip
    // starts: the Skip sees the first list in its snapshot, waits, and is refused against the moved row.
    for (const [from, to] of [["watchlist", "passed"], ["passed", "watchlist"]] as const) {
      const ref = fresh();
      unwrap(await sorts[from === "passed" ? "pass" : "watchlist"](ref, {}));
      const held = heldMove(ref, to, 1.5);
      await pause(500);
      const tap = await sorts.skip(ref, DECK);
      await held;
      assert.equal((await state(A, ref))?.status, to, `${from} to ${to}: the move landed and the tap changed nothing`);
      assert.deepEqual(tap, { ok: false, error: { code: "wrong_state", status: to, expected: [] } }, `${from} to ${to}`);
    }
  });

  await check("a refused deck tap on a title removed right after says not_found or the list it left, never an older list (issue 100)", async () => {
    // As above, and a third write removes the title as soon as the move lands. The tap is refused against the Passed
    // row, and by the time it reads where the title is, the row is usually gone. If the removal wins the lock
    // first instead, the tap finds no row and sorts the title.
    const ref = fresh();
    unwrap(await sorts.watchlist(ref, {}));
    const held = heldMove(ref, "passed", 1.5);
    await pause(400);
    const tapping = sorts.pass(ref, DECK);
    await pause(400);
    const [tap, removed] = await Promise.all([tapping, lib.removeTitle(A, ref), held]);
    assert.equal(removed.ok, true);
    const row = await state(A, ref);
    if (tap.ok) {
      assert.deepEqual(row, tap.value.current, "the removal went first, so the tap sorted a title on no list");
      console.log("        (the removal won the lock first: the tap sorted the title)");
    } else {
      assert.equal(row, null, "the tap changed nothing and the removal landed");
      const gone = { code: "not_found" };
      const passed = { code: "wrong_state", status: "passed", expected: [] };
      assert.ok(
        [gone, passed].some((e) => JSON.stringify(e) === JSON.stringify(tap.error)),
        `expected not_found or wrong_state/passed, got ${JSON.stringify(tap.error)}`,
      );
      console.log(`        (the tap was refused with ${tap.error.code})`);
    }
  });

  await check("Seen it ignores shownOnNoList: it still moves a title off another list, and still refuses a Seen one", async () => {
    for (const on of ["watchlist", "passed", "skipped"] as const) {
      const ref = await sortedElsewhere(on);
      const out = await actThenUndo(ref, () => lib.markSeen(A, ref, { rating: 3 }, { now: tick(), ...DECK } as object));
      assert.equal(out.current?.status, "seen", on);
    }
    const ref = await sortedElsewhere("seen");
    const elsewhere = await state(A, ref);
    const r = await lib.markSeen(A, ref, { rating: 1 }, { now: tick(), ...DECK } as object);
    assert.deepEqual(r, { ok: false, error: { code: "wrong_state", status: "seen", expected: NOT_SEEN } });
    assert.deepEqual(await state(A, ref), elsewhere);
  });

  await check("markSeen still moves a title from no list or any other list, and undo restores the exact row", async () => {
    for (const from of ["none", "watchlist", "passed", "skipped"] as const) {
      const ref = fresh();
      if (from === "watchlist") unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
      if (from === "passed") unwrap(await lib.passTitle(A, ref, { now: tick() }));
      if (from === "skipped") unwrap(await lib.skipTitle(A, ref, { now: tick() }));
      for (const review of [undefined, null, "", "Mine."]) {
        const out = await actThenUndo(ref, () => lib.markSeen(A, ref, { rating: 4, review }, { now: tick() }));
        assert.equal(out.current?.status, "seen", `${from}, review ${JSON.stringify(review)}`);
        assert.equal(out.current?.review, review === "Mine." ? "Mine." : null);
      }
    }
  });

  await check("a deck tap writes on every title the deck shows, and what it refuses the deck hides (issue 100)", async () => {
    // The deck's hiding rule (rowVisible) is TypeScript and the tap's guard is SQL, so each row is put to both. They
    // differ on one row, on purpose: a Skip not due back is off the deck, and a stale card's tap still replaces it
    // (issue 99).
    const DAY = 86_400_000;
    for (const on of ["none", "watchlist", "passed", "seen", "skipped"] as const) {
      // A millisecond before a Skip's return, at it, and after it. The other rows have no return time.
      for (const late of [-1, 0, 30 * DAY]) {
        for (const kind of Object.keys(sorts) as (keyof typeof sorts)[]) {
          const ref = on === "none" ? fresh() : await sortedElsewhere(on);
          const row = await state(A, ref);
          const now = new Date((row?.updatedAt ?? tick()).getTime() + SKIP_DAYS * DAY + late);
          const label = `${on}, ${late} ms after the return time, ${kind}`;
          const visible = rowVisible(ref, row, now);
          assert.equal(visible, on === "none" || (on === "skipped" && late >= 0), `${label}: the deck's side`);
          const tap = await sorts[kind](ref, { ...DECK, now });
          assert.equal(tap.ok, visible || on === "skipped", `${label}: the tap's side`);
          if (!tap.ok) assert.deepEqual(await state(A, ref), row, `${label}: the refused tap changed nothing`);
        }
      }
    }
  });

  await check("a Seen title's review can still be cleared on purpose, through the edit path", async () => {
    const ref = fresh();
    unwrap(await lib.markSeen(A, ref, { rating: 4, review: "To clear." }, { now: tick() }));
    const out = await actThenUndo(ref, () => lib.updateRatingReview(A, ref, { rating: 4, review: null }, { rating: 4, review: "To clear." }, { now: tick() }));
    assert.equal(out.current?.review, null);
  });

  section("Removing a rating and review (issue 43)");

  await check("removeRatingReview with the rating and review shown deletes the row; undo restores it exactly", async () => {
    // From markSeen and from a Watchlist move, with and without a review. A shown review left out means none.
    const cases = [
      { via: "markSeen", rating: 4.5, review: "Loved it.", shown: "Loved it." },
      { via: "markSeen", rating: 0.5, review: null, shown: null },
      { via: "markSeen", rating: 2, review: null, shown: undefined },
      { via: "move", rating: 5, review: "Again.", shown: "Again." },
    ] as const;
    for (const c of cases) {
      const ref = fresh();
      if (c.via === "move") {
        unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
        unwrap(await lib.moveTitle(A, ref, { from: "watchlist", to: "seen", rating: c.rating, review: c.review }, { now: tick() }));
      } else {
        unwrap(await lib.markSeen(A, ref, { rating: c.rating, review: c.review }, { now: tick() }));
      }
      const label = JSON.stringify(c);
      const out = await actThenUndo(ref, async () => {
        const r = await lib.removeRatingReview(A, ref, { rating: c.rating, review: c.shown });
        assert.equal(await rowCount(A, ref), 0, `${label}: the row is gone`);
        return r;
      });
      assert.equal(out.current, null, label);
      assert.equal(out.previous?.review, c.review, label);
    }
  });

  await check("after a removal the title is on no list, so a card button sorts it again (the rewatch path)", async () => {
    const ref = await seenElsewhere("none");
    unwrap(await lib.removeRatingReview(A, ref, { rating: 5, review: "Elsewhere." }));
    const states = unwrap(await lib.getUserTitleStates(A));
    assert.equal(states.some((s) => s.mediaType === ref.mediaType && s.tmdbId === ref.tmdbId), false);
    const { current } = unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
    assert.equal(current?.status, "watchlist");
    assert.equal(current?.rating, null);
  });

  await check("removeRatingReview refuses when the rating or review differs from what was shown, changing nothing", async () => {
    const ref = await seenElsewhere("none"); // rated 5, "Elsewhere."
    const before = await state(A, ref);
    for (const shown of [
      { rating: 4.5, review: "Elsewhere." },
      { rating: 5, review: "Older take." },
      { rating: 5, review: null },
      { rating: 5 },
      { rating: 5, review: "elsewhere." },
    ]) {
      const r = await lib.removeRatingReview(A, ref, shown);
      // Its own code: the title is Seen as expected, but not with what was shown.
      assert.deepEqual(r, { ok: false, error: { code: "stale_value", status: "seen" } }, JSON.stringify(shown));
      assert.deepEqual(await state(A, ref), before, JSON.stringify(shown));
    }
    // A shown review that is null never matches a stored one, and a shown one never matches none. A blank shown
    // review is compared as it is, so it doesn't match none either.
    const bare = fresh();
    unwrap(await lib.markSeen(A, bare, { rating: 3 }, { now: tick() }));
    for (const review of ["Something.", "", "  "]) {
      const r = await lib.removeRatingReview(A, bare, { rating: 3, review });
      assert.equal(!r.ok && r.error.code, "stale_value", JSON.stringify(review));
    }
    assert.equal((await state(A, bare))?.status, "seen");
  });

  await check("a Seen row whose stored review is blank (put back by an undo) can be removed by showing it as stored", async () => {
    // No write stores a blank review, but restoreTitleState puts back whatever the undo carries.
    const ref = fresh();
    unwrap(await lib.markSeen(A, ref, { rating: 3, review: "Placeholder." }, { now: tick() }));
    const removed = unwrap(await lib.removeRatingReview(A, ref, { rating: 3, review: "Placeholder." }));
    const blank = JSON.parse(JSON.stringify(removed));
    blank.previous.review = "   ";
    unwrap(await lib.restoreTitleState(A, ref, blank));
    assert.equal((await state(A, ref))?.review, "   ");
    const none = await lib.removeRatingReview(A, ref, { rating: 3, review: null });
    assert.equal(!none.ok && none.error.code, "stale_value");
    unwrap(await lib.removeRatingReview(A, ref, { rating: 3, review: "   " }));
    assert.equal(await rowCount(A, ref), 0);
  });

  await check("two devices: a removal shown an older review never erases a newer one written elsewhere", async () => {
    const ref = fresh();
    unwrap(await lib.markSeen(A, ref, { rating: 3, review: "First take." }, { now: tick() })); // the phone shows this
    unwrap(await lib.updateRatingReview(A, ref, { rating: 4, review: "Rewatched, better." }, { rating: 3, review: "First take." }, { now: tick() })); // elsewhere
    const after = await state(A, ref);
    const r = await lib.removeRatingReview(A, ref, { rating: 3, review: "First take." });
    assert.equal(!r.ok && r.error.code, "stale_value");
    assert.deepEqual(await state(A, ref), after);
  });

  await check("two devices at the same instant: a removal and an edit never both land", async () => {
    // The phone removes what it showed while another device edits the review. Either the edit lands first and the
    // removal refuses, or the removal lands first and the edit finds no Seen row. The newer review is never erased.
    let editsFirst = 0;
    for (let i = 0; i < 20; i++) {
      const ref = fresh();
      unwrap(await lib.markSeen(A, ref, { rating: 3, review: "Shown." }, { now: tick() }));
      const [removed, edited] = await Promise.all([
        lib.removeRatingReview(A, ref, { rating: 3, review: "Shown." }),
        lib.updateRatingReview(A, ref, { review: "Newer." }, { rating: 3, review: "Shown." }, { now: tick() }),
      ]);
      assert.notEqual(removed.ok && edited.ok, true, `round ${i}: both landed`);
      const row = await state(A, ref);
      if (edited.ok) {
        editsFirst++;
        assert.equal(row?.review, "Newer.", `round ${i}`);
      } else {
        assert.ok(removed.ok, `round ${i}: one of the two lands`);
        assert.equal(row, null, `round ${i}`);
      }
    }
    console.log(`        (${editsFirst} of 20 edits landed first)`);
  });

  await check("removeRatingReview refuses a title that is not Seen, or on no list, changing nothing", async () => {
    assert.deepEqual(await lib.removeRatingReview(A, fresh(), { rating: 3 }), { ok: false, error: { code: "not_found" } });
    for (const kind of Object.keys(sorts) as (keyof typeof sorts)[]) {
      const ref = fresh();
      unwrap(await sorts[kind](ref, {}));
      const before = await state(A, ref);
      const r = await lib.removeRatingReview(A, ref, { rating: 3 });
      assert.deepEqual(r, { ok: false, error: { code: "wrong_state", status: before!.status, expected: ["seen"] } }, kind);
      assert.deepEqual(await state(A, ref), before, kind);
    }
  });

  await check("removeRatingReview needs the shown rating, and checks the shown review", async () => {
    const ref = await seenElsewhere("none");
    const before = await state(A, ref);
    for (const shown of [{}, null, { rating: 0 }, { review: "Elsewhere." }]) {
      const r = await lib.removeRatingReview(A, ref, shown as never);
      assert.equal(!r.ok && r.error.code, "invalid_rating", JSON.stringify(shown));
    }
    const bad = await lib.removeRatingReview(A, ref, { rating: 5, review: 42 } as never);
    assert.equal(!bad.ok && bad.error.code, "invalid_review");
    assert.deepEqual(await state(A, ref), before);
  });

  await check("removeTitle refuses a Seen title, so it can't erase a rating and review either", async () => {
    for (const startOn of ["none", "watchlist"] as const) {
      const ref = await seenElsewhere(startOn);
      const before = await state(A, ref);
      assert.deepEqual(await lib.removeTitle(A, ref), { ok: false, error: { code: "wrong_state", status: "seen", expected: NOT_SEEN } });
      assert.deepEqual(await state(A, ref), before);
    }
  });

  await check("two removeTitle calls at the same instant both succeed: a row that vanished is not called Seen", async () => {
    for (let i = 0; i < 20; i++) {
      const ref = fresh();
      unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
      const both = await Promise.all([lib.removeTitle(A, ref), lib.removeTitle(A, ref)]);
      for (const r of both) assert.ok(r.ok, `round ${i}: ${JSON.stringify(r)}`);
      assert.equal(both.filter((r) => r.ok && r.value.previous !== null).length, 1, `round ${i}: exactly one deleted the row`);
      assert.equal(await rowCount(A, ref), 0, `round ${i}`);
    }
  });

  await check("an undo built by hand can't take a title off the Seen list without its exact rating and review", async () => {
    // markSeen on a new title: undo deletes the row. Forge the current side with another rating or review.
    const made = fresh();
    const seen = JSON.parse(JSON.stringify(unwrap(await lib.markSeen(A, made, { rating: 4, review: "Mine." }, { now: tick() }))));
    const before = await state(A, made);
    for (const forged of [{ rating: 3 }, { review: "Other." }, { review: null }]) {
      const r = await lib.restoreTitleState(A, made, { ...seen, current: { ...seen.current, ...forged } });
      assert.deepEqual(r, { ok: false, error: { code: "stale_value", status: "seen" } }, JSON.stringify(forged));
      assert.deepEqual(await state(A, made), before, JSON.stringify(forged));
    }
    // Watchlist to Seen: undo moves the row back to Watchlist. Same check.
    const moved = fresh();
    unwrap(await lib.watchlistTitle(A, moved, { now: tick() }));
    const move = JSON.parse(
      JSON.stringify(unwrap(await lib.moveTitle(A, moved, { from: "watchlist", to: "seen", rating: 5, review: "Yes." }, { now: tick() }))),
    );
    const movedBefore = await state(A, moved);
    const r = await lib.restoreTitleState(A, moved, { ...move, current: { ...move.current, review: "No." } });
    assert.deepEqual(r, { ok: false, error: { code: "stale_value", status: "seen" } });
    assert.deepEqual(await state(A, moved), movedBefore);
    // The real undo values still work.
    unwrap(await lib.restoreTitleState(A, made, seen));
    assert.equal(await rowCount(A, made), 0);
    unwrap(await lib.restoreTitleState(A, moved, move));
    assert.equal((await state(A, moved))?.status, "watchlist");
  });

  await check("a removal, its undo, and the redo (the undo's result passed back) all pass the Seen value check", async () => {
    const ref = fresh();
    unwrap(await lib.markSeen(A, ref, { rating: 2.5, review: "Meh." }, { now: tick() }));
    const before = await state(A, ref);
    const removed = unwrap(await lib.removeRatingReview(A, ref, { rating: 2.5, review: "Meh." }));
    const undone = unwrap(await lib.restoreTitleState(A, ref, JSON.parse(JSON.stringify(removed))));
    assert.deepEqual(await state(A, ref), before);
    unwrap(await lib.restoreTitleState(A, ref, JSON.parse(JSON.stringify(undone))));
    assert.equal(await rowCount(A, ref), 0);
  });

  await check("markSeen with no review on a title that was not seen writes no review", async () => {
    const ref = fresh();
    unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
    const { current } = unwrap(await lib.markSeen(A, ref, { rating: 4 }, { now: tick() }));
    assert.equal(current?.review, null);
  });

  await check("a review with a NUL character is invalid_review, not a database error", async () => {
    const ref = fresh();
    const r = await lib.markSeen(A, ref, { rating: 4, review: "bad\u0000byte" });
    assert.equal(!r.ok && r.error.code, "invalid_review");
    assert.equal(await rowCount(A, ref), 0);
  });

  section("Rating bounds");

  await check("every half step from 0.5 to 10 stores exactly", async () => {
    for (let r = 0.5; r <= 10; r += 0.5) {
      const ref = fresh();
      unwrap(await lib.markSeen(A, ref, { rating: r }, { now: tick() }));
      assert.equal((await state(A, ref))?.rating, r);
    }
  });

  await check("off-scale ratings return invalid_rating and change nothing", async () => {
    const ref = fresh();
    unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
    const before = await state(A, ref);
    for (const rating of [0, 0.25, 10.5, 11, 3.3, -1, Number.NaN]) {
      const r = await lib.markSeen(A, ref, { rating });
      assert.equal(!r.ok && r.error.code, "invalid_rating", `rating ${rating}`);
    }
    assert.deepEqual(await state(A, ref), before);
  });

  await check("the database refuses an off-scale rating written around the core", async () => {
    const ref = fresh();
    await assert.rejects(
      db.execute(sql`insert into title_status (user_id, media_type, tmdb_id, status, rating)
        values (${A}, ${ref.mediaType}, ${ref.tmdbId}, 'seen', 10.5)`),
      sqlState("23514", "title_status_rating_scale_check"),
    );
    await assert.rejects(
      db.execute(sql`insert into title_status (user_id, media_type, tmdb_id, status, rating)
        values (${A}, ${ref.mediaType}, ${ref.tmdbId}, 'seen', 3.3)`),
      sqlState("23514", "title_status_rating_scale_check"),
    );
    assert.equal(await rowCount(A, ref), 0);
  });

  section("Review visibility (issue 229)");

  const visibility = async (ref: TitleId) => (await state(A, ref))?.reviewVisibility;
  /** A Seen row that holds 'private': what an Undo of a snapshot from before migration 0009 can put back. */
  const legacySeen = async (rating: number, review: string | null) => {
    const ref = fresh();
    const at = tick().toISOString();
    await db.execute(sql`insert into title_status (user_id, media_type, tmdb_id, status, rating, review, review_visibility, created_at, updated_at)
      values (${A}, ${ref.mediaType}, ${ref.tmdbId}, 'seen', ${rating}, ${review}, 'private', ${at}, ${at})`);
    assert.equal(await visibility(ref), "private");
    return ref;
  };

  /** A Watchlist row that holds 'private'. */
  const privateWatchlist = async () => {
    const ref = fresh();
    const at = tick().toISOString();
    await db.execute(sql`insert into title_status (user_id, media_type, tmdb_id, status, review_visibility, created_at, updated_at)
      values (${A}, ${ref.mediaType}, ${ref.tmdbId}, 'watchlist', 'private', ${at}, ${at})`);
    return ref;
  };

  await check("a row that becomes Seen is one friends may read, from no list, the Watchlist, or a list move; other writes leave it", async () => {
    const a = fresh();
    const seen = unwrap(await lib.markSeen(A, a, { rating: 8, review: "New." }, { now: tick() }));
    assert.equal(seen.current?.reviewVisibility, "friends");
    assert.equal(await visibility(a), "friends");

    const d = fresh();
    unwrap(await lib.watchlistTitle(A, d, { now: tick() }));
    assert.equal(await visibility(d), "friends", "a new row that is not Seen takes the column's default");

    // b and c start 'private', so a write that failed to set the visibility would show.
    const b = await privateWatchlist();
    for (const sort of [lib.passTitle, lib.skipTitle, lib.watchlistTitle]) {
      unwrap(await sort(A, b, { now: tick() }));
      assert.equal(await visibility(b), "private", "a write that is not to Seen leaves the visibility alone");
    }
    unwrap(await lib.markSeen(A, b, { rating: 7 }, { now: tick() }));
    assert.equal(await visibility(b), "friends", "Seen it from another list");

    const c = await privateWatchlist();
    const moved = unwrap(await lib.moveTitle(A, c, { from: "watchlist", to: "seen", rating: 6, review: "Moved." }, { now: tick() }));
    assert.equal(moved.current?.reviewVisibility, "friends");
    unwrap(await lib.restoreTitleState(A, c, JSON.parse(JSON.stringify(moved))));
    assert.deepEqual([(await state(A, c))?.status, await visibility(c)], ["watchlist", "private"], "undo puts the Watchlist row back as it was");
  });

  await check("an edit never changes who may read a review; only a review written where there was none is new", async () => {
    // A review that holds 'private' stays private through every edit of it.
    const old = await legacySeen(5, "Old.");
    unwrap(await lib.updateRatingReview(A, old, { review: "Old, edited." }, { rating: 5, review: "Old." }, { now: tick() }));
    assert.equal(await visibility(old), "private", "changing the words");
    unwrap(await lib.updateRatingReview(A, old, { rating: 6 }, { rating: 5, review: "Old, edited." }, { now: tick() }));
    assert.equal(await visibility(old), "private", "changing the rating");
    unwrap(await lib.updateRatingReview(A, old, { rating: 7, review: "Both." }, { rating: 6, review: "Old, edited." }, { now: tick() }));
    assert.equal(await visibility(old), "private", "changing both");
    unwrap(await lib.updateRatingReview(A, old, { review: null }, { rating: 7, review: "Both." }, { now: tick() }));
    assert.equal(await visibility(old), "private", "clearing it");
    // A review written on a row that has none is a new review.
    const written = unwrap(await lib.updateRatingReview(A, old, { review: "Written now." }, { rating: 7 }, { now: tick() }));
    assert.equal(written.current?.reviewVisibility, "friends");
    unwrap(await lib.restoreTitleState(A, old, JSON.parse(JSON.stringify(written))));
    assert.deepEqual([(await state(A, old))?.review, await visibility(old)], [null, "private"], "undo takes the review and its visibility back");

    const bare = await legacySeen(4, null);
    unwrap(await lib.updateRatingReview(A, bare, { rating: 4.5 }, { rating: 4 }, { now: tick() }));
    assert.equal(await visibility(bare), "private", "a rating edit on a row with no review");
    unwrap(await lib.updateRatingReview(A, bare, { review: "First words." }, { rating: 4.5 }, { now: tick() }));
    assert.equal(await visibility(bare), "friends");

    // A row friends may read stays that way through edits too.
    const open = fresh();
    unwrap(await lib.markSeen(A, open, { rating: 9, review: "Open." }, { now: tick() }));
    unwrap(await lib.updateRatingReview(A, open, { review: null }, { rating: 9, review: "Open." }, { now: tick() }));
    unwrap(await lib.updateRatingReview(A, open, { review: "Open again." }, { rating: 9 }, { now: tick() }));
    assert.equal(await visibility(open), "friends");
  });

  await check("undo puts a removed row back with the visibility it had, 'private' or 'friends'", async () => {
    const old = await legacySeen(5, "Keep me private.");
    const gone = unwrap(await lib.removeRatingReview(A, old, { rating: 5, review: "Keep me private." }));
    assert.equal(await rowCount(A, old), 0);
    unwrap(await lib.restoreTitleState(A, old, JSON.parse(JSON.stringify(gone))));
    assert.deepEqual([(await state(A, old))?.review, await visibility(old)], ["Keep me private.", "private"]);

    const open = fresh();
    unwrap(await lib.markSeen(A, open, { rating: 9, review: "Open." }, { now: tick() }));
    const removed = unwrap(await lib.removeRatingReview(A, open, { rating: 9, review: "Open." }));
    const back = unwrap(await lib.restoreTitleState(A, open, JSON.parse(JSON.stringify(removed))));
    assert.equal(back.current?.reviewVisibility, "friends");
    assert.equal(await visibility(open), "friends");
    // The redo and its undo keep it as well.
    unwrap(await lib.restoreTitleState(A, open, JSON.parse(JSON.stringify(back))));
    assert.equal(await rowCount(A, open), 0);
  });

  await check("an undo naming a visibility the column does not hold is invalid_snapshot, and the database refuses one written around the core", async () => {
    const ref = fresh();
    const seen = unwrap(await lib.markSeen(A, ref, { rating: 8 }, { now: tick() }));
    const forged = JSON.parse(JSON.stringify(seen));
    forged.current.reviewVisibility = "public";
    const refused = await lib.restoreTitleState(A, ref, forged);
    assert.equal(!refused.ok && refused.error.code, "invalid_snapshot");
    await assert.rejects(
      db.execute(sql`update title_status set review_visibility = 'public' where user_id = ${A} and media_type = ${ref.mediaType} and tmdb_id = ${ref.tmdbId}`),
      sqlState("23514", "title_status_review_visibility_check"),
    );
    assert.equal(await visibility(ref), "friends");
  });

  section("One row per title");

  await check("the primary key refuses a second row for the same title", async () => {
    const ref = fresh();
    unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
    await assert.rejects(
      db.execute(sql`insert into title_status (user_id, media_type, tmdb_id, status)
        values (${A}, ${ref.mediaType}, ${ref.tmdbId}, 'passed')`),
      sqlState("23505", "title_status_pkey"),
    );
    assert.equal(await rowCount(A, ref), 1);
  });

  await check("movie and tv with the same TMDB ID are different titles", async () => {
    const id = ++titleSeq;
    unwrap(await lib.watchlistTitle(A, { mediaType: "movie", tmdbId: id }, { now: tick() }));
    unwrap(await lib.passTitle(A, { mediaType: "tv", tmdbId: id }, { now: tick() }));
    assert.equal((await state(A, { mediaType: "movie", tmdbId: id }))?.status, "watchlist");
    assert.equal((await state(A, { mediaType: "tv", tmdbId: id }))?.status, "passed");
  });

  await check("moving, editing, removing, or undoing a movie leaves the series with the same TMDB ID as it was", async () => {
    const movie = fresh();
    const tv: TitleId = { mediaType: "tv", tmdbId: movie.tmdbId };
    unwrap(await lib.watchlistTitle(A, tv, { now: tick() }));
    const series = await state(A, tv);
    unwrap(await lib.watchlistTitle(A, movie, { now: tick() }));
    const shown = { rating: 6, review: "The movie." };
    await actThenUndo(movie, () => lib.moveTitle(A, movie, { from: "watchlist", to: "seen", ...shown }, { now: tick() }));
    await actThenUndo(movie, () => lib.removeTitle(A, movie));
    unwrap(await lib.markSeen(A, movie, shown, { now: tick() }));
    await actThenUndo(movie, () => lib.updateRatingReview(A, movie, { rating: 7 }, shown, { now: tick() }));
    unwrap(await lib.removeRatingReview(A, movie, shown));
    const id = randomUUID();
    unwrap(await lib.passTitle(A, movie, { now: tick(), writeId: id }));
    unwrap(await lib.undoWrite(A, movie, id));
    assert.equal(await rowCount(A, movie), 0);
    assert.deepEqual(await state(A, tv), series);
  });

  await check("one user's actions never touch another user's row", async () => {
    const ref = fresh();
    unwrap(await lib.watchlistTitle(B, ref, { now: tick() }));
    const bBefore = await state(B, ref);
    unwrap(await lib.markSeen(A, ref, { rating: 1 }, { now: tick() }));
    unwrap(await lib.removeRatingReview(A, ref, { rating: 1 }));
    unwrap(await lib.passTitle(A, ref, { now: tick() }));
    unwrap(await lib.removeTitle(A, ref));
    assert.deepEqual(await state(B, ref), bBefore);
  });

  section("Edits and moves");

  await check("updateRatingReview: rating only keeps the review; null clears it; undo restores", async () => {
    const ref = fresh();
    unwrap(await lib.markSeen(A, ref, { rating: 3, review: "First take." }, { now: tick() }));
    const shown = { rating: 3, review: "First take." };
    const r1 = await actThenUndo(ref, () => lib.updateRatingReview(A, ref, { rating: 4 }, shown, { now: tick() }));
    assert.equal(r1.current?.rating, 4);
    assert.equal(r1.current?.review, "First take.");
    const r2 = await actThenUndo(ref, () => lib.updateRatingReview(A, ref, { review: null }, shown, { now: tick() }));
    assert.equal(r2.current?.review, null);
    assert.equal(r2.current?.rating, 3);
    const r3 = await actThenUndo(ref, () => lib.updateRatingReview(A, ref, { review: "Better." }, shown, { now: tick() }));
    assert.equal(r3.current?.review, "Better.");
  });

  await check("updateRatingReview refuses a title that is not seen, or not there", async () => {
    const ref = fresh();
    const missing = await lib.updateRatingReview(A, ref, { rating: 4 }, { rating: 3 });
    assert.deepEqual(missing, { ok: false, error: { code: "not_found" } });
    unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
    const before = await state(A, ref);
    const wrong = await lib.updateRatingReview(A, ref, { rating: 4 }, { rating: 3 });
    assert.deepEqual(wrong, { ok: false, error: { code: "wrong_state", status: "watchlist", expected: ["seen"] } });
    assert.deepEqual(await state(A, ref), before);
    const bad = await lib.updateRatingReview(A, ref, { rating: 10.5 }, { rating: 3 });
    assert.equal(!bad.ok && bad.error.code, "invalid_rating");
  });

  await check("updateRatingReview refuses when the rating or review differs from what was shown, changing nothing (issue 103)", async () => {
    const ref = await seenElsewhere("none"); // rated 5, "Elsewhere."
    const before = await state(A, ref);
    for (const shown of [
      { rating: 4.5, review: "Elsewhere." },
      { rating: 5, review: "Older take." },
      { rating: 5, review: null },
      { rating: 5 },
      { rating: 5, review: "elsewhere." },
      { rating: 5, review: " Elsewhere." },
    ]) {
      const r = await lib.updateRatingReview(A, ref, { rating: 1, review: "Typed here." }, shown, { now: tick() });
      // Its own code: the title is Seen as expected, but not with what was shown.
      assert.deepEqual(r, { ok: false, error: { code: "stale_value", status: "seen" } }, JSON.stringify(shown));
      assert.deepEqual(await state(A, ref), before, JSON.stringify(shown));
    }
    // A shown review never matches none, blank included.
    const bare = fresh();
    unwrap(await lib.markSeen(A, bare, { rating: 3 }, { now: tick() }));
    for (const review of ["Something.", "", "  "]) {
      const r = await lib.updateRatingReview(A, bare, { review: "Typed." }, { rating: 3, review }, { now: tick() });
      assert.equal(!r.ok && r.error.code, "stale_value", JSON.stringify(review));
    }
    assert.equal((await state(A, bare))?.review, null);
    // What was shown is required, and checked the way a removal checks it: the AI connection names it too.
    for (const shown of [undefined, {}, { rating: 4.2 }, { review: "Elsewhere." }]) {
      const r = await lib.updateRatingReview(A, ref, { rating: 1 }, shown as never);
      assert.equal(!r.ok && r.error.code, "invalid_rating", JSON.stringify(shown));
    }
    const nul = await lib.updateRatingReview(A, ref, { rating: 1 }, { rating: 5, review: "a\u0000b" });
    assert.equal(!nul.ok && nul.error.code, "invalid_review");
    assert.deepEqual(await state(A, ref), before);
  });

  await check("two devices: an edit sheet refused once never overwrites a rating written elsewhere since (issue 103)", async () => {
    // The phone opens Edit rating on 4 stars, "Shown.". Another device removes it and puts it on the Watchlist, so
    // the phone's save is refused. The other device then marks it Seen with its own review. The phone's second
    // save still names what its sheet opened with, so it is refused too, and the newer row stands.
    const ref = fresh();
    const shown = { rating: 4, review: "Shown." };
    unwrap(await lib.markSeen(A, ref, shown, { now: tick() }));
    unwrap(await lib.removeRatingReview(A, ref, shown)); // elsewhere
    unwrap(await lib.watchlistTitle(A, ref, { now: tick() })); // elsewhere
    const first = await lib.updateRatingReview(A, ref, { rating: 1, review: "Typed here." }, shown, { now: tick() });
    assert.deepEqual(first, { ok: false, error: { code: "wrong_state", status: "watchlist", expected: ["seen"] } });
    unwrap(await lib.markSeen(A, ref, { rating: 5, review: "From the other device." }, { now: tick() })); // elsewhere
    const newer = await state(A, ref);
    const second = await lib.updateRatingReview(A, ref, { rating: 1, review: "Typed here." }, shown, { now: tick() });
    assert.deepEqual(second, { ok: false, error: { code: "stale_value", status: "seen" } });
    assert.deepEqual(await state(A, ref), newer);
    if (second.ok) return;
    assert.deepEqual(await lib.readChangedElsewhere(A, ref, second.error), { current: newer });
    // Opened again on the newer row, the edit lands.
    const reopened = { rating: 5, review: "From the other device." };
    const again = unwrap(await lib.updateRatingReview(A, ref, { rating: 1, review: "Typed here." }, reopened, { now: tick() }));
    assert.equal(again.current?.review, "Typed here.");
  });

  await check("two devices at the same instant: two edits shown the same row never both land (issue 103)", async () => {
    let firstWins = 0;
    for (let i = 0; i < 20; i++) {
      const ref = fresh();
      const shown = { rating: 3, review: "Shown." };
      unwrap(await lib.markSeen(A, ref, shown, { now: tick() }));
      const [a, b] = await Promise.all([
        lib.updateRatingReview(A, ref, { review: "Phone." }, shown, { now: tick() }),
        lib.updateRatingReview(A, ref, { review: "Laptop." }, shown, { now: tick() }),
      ]);
      assert.equal(a.ok !== b.ok, true, `round ${i}: exactly one lands`);
      const loser = a.ok ? b : a;
      assert.equal(!loser.ok && loser.error.code, "stale_value", `round ${i}`);
      assert.equal((await state(A, ref))?.review, a.ok ? "Phone." : "Laptop.", `round ${i}`);
      if (a.ok) firstWins++;
    }
    console.log(`        (${firstWins} of 20 won by the first edit)`);
  });

  await check("moveTitle Watchlist to Seen asks for a rating; undo restores", async () => {
    const ref = fresh();
    unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
    const noRating = await lib.moveTitle(A, ref, { from: "watchlist", to: "seen" } as never);
    assert.equal(!noRating.ok && noRating.error.code, "invalid_rating");
    const out = await actThenUndo(ref, () =>
      lib.moveTitle(A, ref, { from: "watchlist", to: "seen", rating: 5, review: "Worth it." }, { now: tick() }),
    );
    assert.equal(out.current?.status, "seen");
    assert.equal(out.current?.rating, 5);
    assert.equal(out.current?.review, "Worth it.");
  });

  await check("moveTitle Passed to Watchlist; undo restores", async () => {
    const ref = fresh();
    unwrap(await lib.passTitle(A, ref, { now: tick() }));
    const out = await actThenUndo(ref, () => lib.moveTitle(A, ref, { from: "passed", to: "watchlist" }, { now: tick() }));
    assert.equal(out.current?.status, "watchlist");
  });

  await check("moveTitle refuses a stale from-list, a missing title, and an unlisted move", async () => {
    const ref = fresh();
    assert.deepEqual(await lib.moveTitle(A, ref, { from: "passed", to: "watchlist" }), { ok: false, error: { code: "not_found" } });
    unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
    const before = await state(A, ref);
    assert.deepEqual(await lib.moveTitle(A, ref, { from: "passed", to: "watchlist" }), {
      ok: false,
      error: { code: "wrong_state", status: "watchlist", expected: ["passed"] },
    });
    const unlisted = await lib.moveTitle(A, ref, { from: "watchlist", to: "passed" } as never);
    assert.equal(!unlisted.ok && unlisted.error.code, "invalid_move");
    assert.deepEqual(await state(A, ref), before);
  });

  await check("a refused edit or Watchlist-to-Seen reads where the title is now (issue 79)", async () => {
    // Edit rating, after another device removed the rating and put the title on the Watchlist.
    const ref = fresh();
    unwrap(await lib.markSeen(A, ref, { rating: 4, review: "Shown." }, { now: tick() }));
    unwrap(await lib.removeRatingReview(A, ref, { rating: 4, review: "Shown." })); // elsewhere
    unwrap(await lib.watchlistTitle(A, ref, { now: tick() })); // elsewhere
    const before = await state(A, ref);
    const edit = await lib.updateRatingReview(A, ref, { rating: 2, review: "Typed here." }, { rating: 4, review: "Shown." });
    assert.equal(edit.ok, false);
    if (edit.ok) return;
    assert.deepEqual(await lib.readChangedElsewhere(A, ref, edit.error), { current: before });
    assert.deepEqual(await state(A, ref), before);

    // Edit rating, on no list now.
    const gone = fresh();
    const none = await lib.updateRatingReview(A, gone, { rating: 2 }, { rating: 4 });
    assert.equal(!none.ok && none.error.code, "not_found");
    if (none.ok) return;
    assert.deepEqual(await lib.readChangedElsewhere(A, gone, none.error), { current: null });

    // Watchlist to Seen, after another device marked it Seen: the row read carries that device's rating and review.
    const marked = fresh();
    unwrap(await lib.watchlistTitle(A, marked, { now: tick() }));
    unwrap(await lib.markSeen(A, marked, { rating: 5, review: "From the other device." }, { now: tick() })); // elsewhere
    const seenRow = await state(A, marked);
    const move = await lib.moveTitle(A, marked, { from: "watchlist", to: "seen", rating: 1, review: "Typed here." });
    assert.equal(move.ok, false);
    if (move.ok) return;
    assert.deepEqual(await lib.readChangedElsewhere(A, marked, move.error), { current: seenRow });
    assert.deepEqual(await state(A, marked), seenRow);

    // Bad input is not a change elsewhere: no read, null.
    const bad = await lib.updateRatingReview(A, marked, { rating: 10.5 }, { rating: 5, review: "From the other device." });
    assert.equal(bad.ok, false);
    if (bad.ok) return;
    assert.equal(await lib.readChangedElsewhere(A, marked, bad.error), null);
  });

  section("Remove and restore");

  await check("removeTitle deletes a row that is not Seen, the deck sees it gone, and undo brings it back exactly", async () => {
    for (const kind of Object.keys(sorts) as (keyof typeof sorts)[]) {
      const ref = fresh();
      unwrap(await sorts[kind](ref, {}));
      const out = await actThenUndo(ref, async () => {
        const r = await lib.removeTitle(A, ref);
        const states = unwrap(await lib.getUserTitleStates(A));
        assert.equal(states.some((s) => s.mediaType === ref.mediaType && s.tmdbId === ref.tmdbId), false);
        return r;
      });
      assert.equal(out.current, null);
      assert.equal(out.previous?.status, kind === "pass" ? "passed" : kind === "skip" ? "skipped" : "watchlist");
    }
  });

  await check("removing a title with no row is not an error", async () => {
    assert.deepEqual(unwrap(await lib.removeTitle(A, fresh())), { previous: null, current: null });
  });

  await check("undo of an undo redoes the action", async () => {
    const ref = fresh();
    unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
    const act = unwrap(await lib.passTitle(A, ref, { now: tick() }));
    const undo = unwrap(await lib.restoreTitleState(A, ref, act));
    unwrap(await lib.restoreTitleState(A, ref, undo));
    assert.deepEqual(await state(A, ref), act.current);
    // Redo of a remove's undo, too.
    const removed = unwrap(await lib.removeTitle(A, ref));
    const putBack = unwrap(await lib.restoreTitleState(A, ref, removed));
    unwrap(await lib.restoreTitleState(A, ref, putBack));
    assert.equal(await state(A, ref), null);
  });

  await check("restore refuses a state for another title and a malformed state, changing nothing", async () => {
    const ref = fresh();
    unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
    const act = unwrap(await lib.passTitle(A, ref, { now: tick() }));
    const before = await state(A, ref);
    const other = { previous: { ...act.previous!, tmdbId: ref.tmdbId + 1 }, current: act.current };
    assert.equal((await lib.restoreTitleState(A, ref, other)).ok, false);
    const malformed = { previous: { ...act.previous!, status: "seen" as const, rating: 10.5 }, current: act.current };
    assert.equal((await lib.restoreTitleState(A, ref, malformed)).ok, false);
    const noCurrent = { previous: act.previous } as never;
    assert.equal((await lib.restoreTitleState(A, ref, noCurrent)).ok, false);
    assert.deepEqual(await state(A, ref), before);
  });

  /** Each bad date, put in place of each date of a real undo, is invalid_snapshot and changes nothing. `stored` is the real date. */
  async function restoreRefusesDates(bad: [string, (stored: string) => unknown][]) {
    // A Watchlist row that a Pass replaced: undo would write `previous` back.
    const ref = fresh();
    unwrap(await lib.watchlistTitle(A, ref));
    const act = JSON.parse(JSON.stringify(unwrap(await lib.passTitle(A, ref))));
    const before = await state(A, ref);
    // A Skip that a Pass replaced: its skipUntil is checked too.
    const skipRef = fresh();
    unwrap(await lib.skipTitle(A, skipRef));
    const skipAct = JSON.parse(JSON.stringify(unwrap(await lib.passTitle(A, skipRef))));
    const skipBefore = await state(A, skipRef);
    const refusal = (r: Awaited<ReturnType<typeof lib.restoreTitleState>>) => (r.ok ? "ok" : r.error.code);
    for (const [name, make] of bad) {
      for (const side of ["previous", "current"] as const) {
        for (const field of ["createdAt", "updatedAt"] as const) {
          const forged = { ...act, [side]: { ...act[side], [field]: make(act[side][field]) } };
          assert.equal(refusal(await lib.restoreTitleState(A, ref, forged)), "invalid_snapshot", `${side}.${field} ${name}`);
          assert.deepEqual(await state(A, ref), before, `${side}.${field} ${name}: nothing changed`);
        }
      }
      // A week ahead is refused for createdAt and updatedAt, which the server's clock stamps. A skipUntil may be that far.
      if (name === "a week ahead of the clock") continue;
      const forged = { ...skipAct, previous: { ...skipAct.previous, skipUntil: make(skipAct.previous.skipUntil) } };
      assert.equal(refusal(await lib.restoreTitleState(A, skipRef, forged)), "invalid_snapshot", `previous.skipUntil ${name}`);
      assert.deepEqual(await state(A, skipRef), skipBefore, `previous.skipUntil ${name}: nothing changed`);
    }
    // The undo values the actions returned still work, and put both rows back exactly.
    unwrap(await lib.restoreTitleState(A, ref, act));
    assert.deepEqual(JSON.parse(JSON.stringify(await state(A, ref))), act.previous);
    unwrap(await lib.restoreTitleState(A, skipRef, skipAct));
    assert.deepEqual(JSON.parse(JSON.stringify(await state(A, skipRef))), skipAct.previous);
  }

  await check("restore refuses a date outside its bounds, changing nothing (issue 22)", () =>
    restoreRefusesDates([
      ["far in the future", () => "3000-01-01T00:00:00.000Z"],
      ["a week ahead of the clock", () => new Date(Date.now() + 7 * 86_400_000).toISOString()],
      ["two years ahead of the clock", () => new Date(Date.now() + 730 * 86_400_000).toISOString()],
      ["before Potato existed", () => "2025-12-31T23:59:59.999Z"],
      ["the year 0001", () => "0001-01-01T00:00:00.000Z"],
      ["a Date past the year 9999", () => new Date(8.64e15)],
    ]),
  );

  await check("restore refuses a date string with no offset, or not in ISO form, changing nothing (issue 27)", () =>
    restoreRefusesDates([
      ["no offset", (stored) => stored.replace(/Z$/, "")],
      ["a date with no time", (stored) => stored.slice(0, 10)],
      ["a space for the T", (stored) => stored.replace("T", " ")],
    ]),
  );

  await check("restore refuses a day or time that does not exist, changing nothing, and says so (issue 172)", async () => {
    await restoreRefusesDates([
      ["on February 30", () => "2026-02-30T00:00:00Z"],
      ["on April 31", () => "2026-04-31T12:00:00.000Z"],
      ["at hour 24", (stored) => stored.replace(/T\d{2}/, "T24")],
      ["with an offset of 24 hours", (stored) => stored.replace(/Z$/, "+24:00")],
    ]);
    const ref = fresh();
    unwrap(await lib.watchlistTitle(A, ref));
    const act = JSON.parse(JSON.stringify(unwrap(await lib.passTitle(A, ref))));
    const r = await lib.restoreTitleState(A, ref, { ...act, previous: { ...act.previous, createdAt: "2026-02-30T00:00:00Z" } });
    assert.deepEqual(r, { ok: false, error: { code: "invalid_snapshot", message: "createdAt names a day, time, or offset that does not exist" } });
    const noOffset = await lib.restoreTitleState(A, ref, { ...act, current: { ...act.current, updatedAt: act.current.updatedAt.replace(/Z$/, "") } });
    assert.equal(!noOffset.ok && noOffset.error.code === "invalid_snapshot" && noOffset.error.message.startsWith("updatedAt must be an ISO 8601 date-time with an explicit offset"), true);
    unwrap(await lib.restoreTitleState(A, ref, act));
  });

  await check("restore takes each date form an outcome can arrive in and puts a Seen row back exactly", async () => {
    /** The same instant written with a +05:30 offset. */
    const shiftOffset = (value: unknown): unknown => {
      if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T.*Z$/.test(value)) return value;
      return new Date(new Date(value).getTime() + 330 * 60_000).toISOString().replace(/Z$/, "+05:30");
    };
    const forms: [string, (outcome: { previous: TitleRecord | null; current: TitleRecord | null }) => unknown][] = [
      ["Date objects (a server action)", (o) => o],
      ["toJSON strings (a JSON response)", (o) => JSON.parse(JSON.stringify(o))],
      ["strings with a +00:00 offset", (o) => JSON.parse(JSON.stringify(o).replace(/(\.\d{3})Z"/g, '$1+00:00"'))],
      ["strings with another offset", (o) => JSON.parse(JSON.stringify(o), (_key, value) => shiftOffset(value))],
    ];
    for (const [name, form] of forms) {
      for (const clock of ["fixed", "real"] as const) {
        const at = () => (clock === "fixed" ? { now: tick() } : {});
        const ref = fresh();
        unwrap(await lib.watchlistTitle(A, ref, at()));
        unwrap(await lib.moveTitle(A, ref, { from: "watchlist", to: "seen", rating: 8.5, review: "  Kept as typed. " }, at()));
        const seen = await state(A, ref);
        const edit = unwrap(await lib.updateRatingReview(A, ref, { rating: 2, review: null }, { rating: 8.5, review: "  Kept as typed. " }, at()));
        assert.deepEqual(edit.previous, seen);
        const undone = await lib.restoreTitleState(A, ref, form(edit) as never);
        assert.equal(undone.ok, true, `${name}, ${clock} clock: ${JSON.stringify(undone)}`);
        assert.deepEqual(await state(A, ref), seen, `${name}, ${clock} clock: rating, review, and both dates are back exactly`);
      }
    }
  });

  await check("the database writes every date in a returned row with an explicit offset (issue 27)", async () => {
    // rows.ts reads these strings with new Date, which is only safe while each carries its offset.
    const ref = fresh();
    unwrap(await lib.skipTitle(A, ref, { now: tick() }));
    const res = await db.execute(
      sql`select row_to_json(t) as row from title_status t where user_id = ${A} and media_type = ${ref.mediaType} and tmdb_id = ${ref.tmdbId}`,
    );
    const raw = (res.rows[0] as { row: unknown }).row;
    const row = (typeof raw === "string" ? JSON.parse(raw) : raw) as Record<string, unknown>;
    for (const column of ["created_at", "updated_at", "skip_until"]) {
      assert.match(String(row[column]), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/, column);
    }
  });

  section("Stale undo (compare-and-set)");

  await check("undo works with the default clock (no now passed), as the app will call it", async () => {
    const ref = fresh();
    await actThenUndo(ref, () => lib.watchlistTitle(A, ref));
    unwrap(await lib.watchlistTitle(A, ref));
    await actThenUndo(ref, () => lib.moveTitle(A, ref, { from: "watchlist", to: "seen", rating: 3 }));
    unwrap(await lib.markSeen(A, ref, { rating: 3 }));
    await actThenUndo(ref, () => lib.updateRatingReview(A, ref, { review: "Fine." }, { rating: 3 }));
    await actThenUndo(ref, () => lib.removeRatingReview(A, ref, { rating: 3 }));
    unwrap(await lib.removeRatingReview(A, ref, { rating: 3 }));
    unwrap(await lib.passTitle(A, ref));
    await actThenUndo(ref, () => lib.removeTitle(A, ref));
  });

  await check("a stale undo of a change refuses to overwrite a later edit", async () => {
    const ref = fresh();
    unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
    const seen = unwrap(await lib.markSeen(A, ref, { rating: 4 }, { now: tick() })); // undo entry held on the phone
    unwrap(await lib.updateRatingReview(A, ref, { rating: 5, review: "Rewatched." }, { rating: 4 }, { now: tick() })); // elsewhere
    const after = await state(A, ref);
    const r = await lib.restoreTitleState(A, ref, JSON.parse(JSON.stringify(seen)));
    // Still Seen, changed since: stale_value, not a wrong_state that names Seen as both where it is and what was expected (issue 94).
    assert.deepEqual(r, { ok: false, error: { code: "stale_value", status: "seen" } });
    assert.deepEqual(await state(A, ref), after, "the later rating and review survive");
    // The same when later edits put the old rating and review back: the row is still a newer one.
    unwrap(await lib.updateRatingReview(A, ref, { rating: 4, review: null }, { rating: 5, review: "Rewatched." }, { now: tick() }));
    const sameValues = await state(A, ref);
    assert.deepEqual(await lib.restoreTitleState(A, ref, seen), { ok: false, error: { code: "stale_value", status: "seen" } });
    assert.deepEqual(await state(A, ref), sameValues);
  });

  await check("a stale undo refuses a row that is on the same list again, by a later write", async () => {
    // Passed, moved off, and passed again: the row says Passed as the first Pass left it, but it is not that Pass.
    for (const startOn of ["none", "watchlist"] as const) {
      const ref = fresh();
      if (startOn === "watchlist") unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
      const first = unwrap(await lib.passTitle(A, ref, { now: tick() }));
      unwrap(await lib.moveTitle(A, ref, { from: "passed", to: "watchlist" }, { now: tick() }));
      unwrap(await lib.passTitle(A, ref, { now: tick() }));
      const after = await state(A, ref);
      const r = await lib.restoreTitleState(A, ref, first);
      assert.deepEqual(r, { ok: false, error: { code: "wrong_state", status: "passed", expected: ["passed"] } }, startOn);
      assert.deepEqual(await state(A, ref), after, startOn);
    }
  });

  await check("a stale undo of a first action refuses to delete a row edited since", async () => {
    const ref = fresh();
    const first = unwrap(await lib.markSeen(A, ref, { rating: 3 }, { now: tick() })); // previous: null
    unwrap(await lib.updateRatingReview(A, ref, { review: "Added later." }, { rating: 3 }, { now: tick() }));
    const after = await state(A, ref);
    const r = await lib.restoreTitleState(A, ref, first);
    assert.deepEqual(r, { ok: false, error: { code: "stale_value", status: "seen" } });
    assert.deepEqual(await state(A, ref), after);
  });

  await check("a stale undo of a status change refuses a row that moved to another list", async () => {
    const ref = fresh();
    unwrap(await lib.passTitle(A, ref, { now: tick() }));
    const toWatchlist = unwrap(await lib.moveTitle(A, ref, { from: "passed", to: "watchlist" }, { now: tick() }));
    unwrap(await lib.skipTitle(A, ref, { now: tick() }));
    const after = await state(A, ref);
    const r = await lib.restoreTitleState(A, ref, toWatchlist);
    assert.deepEqual(r, { ok: false, error: { code: "wrong_state", status: "skipped", expected: ["watchlist"] } });
    assert.deepEqual(await state(A, ref), after);
  });

  await check("a stale undo is wrong_state, not stale_value, unless the row was Seen then and is Seen now", async () => {
    // The undo's row was Seen, and the title has left Seen since.
    const left = fresh();
    const seen = unwrap(await lib.markSeen(A, left, { rating: 4, review: "Once." }, { now: tick() }));
    unwrap(await lib.removeRatingReview(A, left, { rating: 4, review: "Once." }));
    unwrap(await lib.watchlistTitle(A, left, { now: tick() }));
    const leftAfter = await state(A, left);
    assert.deepEqual(await lib.restoreTitleState(A, left, seen), {
      ok: false,
      error: { code: "wrong_state", status: "watchlist", expected: ["seen"] },
    });
    assert.deepEqual(await state(A, left), leftAfter);
    // The undo's row was on the Watchlist, and the title is Seen now.
    const became = fresh();
    const listed = unwrap(await lib.watchlistTitle(A, became, { now: tick() }));
    unwrap(await lib.markSeen(A, became, { rating: 5, review: "Later." }, { now: tick() }));
    const becameAfter = await state(A, became);
    assert.deepEqual(await lib.restoreTitleState(A, became, listed), {
      ok: false,
      error: { code: "wrong_state", status: "seen", expected: ["watchlist"] },
    });
    assert.deepEqual(await state(A, became), becameAfter, "the rating and review written since survive");
  });

  await check("a stale undo of a removal refuses to overwrite a row added back since", async () => {
    const ref = fresh();
    unwrap(await lib.markSeen(A, ref, { rating: 2, review: "Meh." }, { now: tick() }));
    const removed = unwrap(await lib.removeRatingReview(A, ref, { rating: 2, review: "Meh." }));
    unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
    const after = await state(A, ref);
    const r = await lib.restoreTitleState(A, ref, removed);
    assert.deepEqual(r, { ok: false, error: { code: "wrong_state", status: "watchlist", expected: [] } });
    assert.deepEqual(await state(A, ref), after);
  });

  await check("a stale undo whose row was removed since returns not_found and creates nothing", async () => {
    const ref = fresh();
    unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
    const passed = unwrap(await lib.passTitle(A, ref, { now: tick() }));
    unwrap(await lib.removeTitle(A, ref));
    assert.deepEqual(await lib.restoreTitleState(A, ref, passed), { ok: false, error: { code: "not_found" } });
    assert.equal(await rowCount(A, ref), 0);
  });

  section("Refusals say where the title is now, not where the statement first saw it (issue 172)");

  /** Another device's removal, held open like heldMove: it deletes the row at once and commits `seconds` later. */
  const heldDelete = async (ref: TitleId, seconds: number) =>
    await db.execute(sql`
      delete from title_status
      where user_id = ${A} and media_type = ${ref.mediaType} and tmdb_id = ${ref.tmdbId}
      returning ${sql.raw(`pg_sleep(${seconds})`)}`);
  /** Another device's Watchlist tap on a title on no list, held open the same way. */
  const heldInsert = async (ref: TitleId, seconds: number) => {
    const at = tick().toISOString();
    return await db.execute(sql`
      insert into title_status (user_id, media_type, tmdb_id, status, created_at, updated_at)
      values (${A}, ${ref.mediaType}, ${ref.tmdbId}, 'watchlist', ${at}, ${at})
      returning ${sql.raw(`pg_sleep(${seconds})`)}`);
  };
  /** Runs `write` while `held` holds the title's row lock: the write's snapshot sees the row as it was before `held`. */
  async function overlapping<T>(held: () => Promise<unknown>, write: () => Promise<T>): Promise<T> {
    const holding = held();
    // The head start for the held statement to take its row lock. If it ever loses the race, the write under test
    // lands first and the check fails loudly (an ok result where a refusal is asserted), never passes wrongly.
    await pause(500);
    try {
      return await write();
    } finally {
      await holding; // Even if the write threw, so the next check never starts under a held lock.
    }
  }

  await check("an edit that overlaps a removal elsewhere says not_found, not stale_value", async () => {
    const ref = fresh();
    unwrap(await lib.markSeen(A, ref, { rating: 4, review: "Shown." }, { now: tick() }));
    const r = await overlapping(
      () => heldDelete(ref, 1.5),
      () => lib.updateRatingReview(A, ref, { rating: 2 }, { rating: 4, review: "Shown." }, { now: tick() }),
    );
    assert.deepEqual(r, { ok: false, error: { code: "not_found" } });
    assert.equal(await rowCount(A, ref), 0, "the removal landed and the edit wrote nothing");
  });

  await check("a removal that overlaps a removal elsewhere says not_found, not stale_value", async () => {
    const ref = fresh();
    unwrap(await lib.markSeen(A, ref, { rating: 4, review: null }, { now: tick() }));
    const r = await overlapping(
      () => heldDelete(ref, 1.5),
      () => lib.removeRatingReview(A, ref, { rating: 4, review: null }),
    );
    assert.deepEqual(r, { ok: false, error: { code: "not_found" } });
    assert.equal(await rowCount(A, ref), 0);
  });

  await check("the undo of a rating edit that overlaps a removal elsewhere says not_found, not stale_value (the issue's example)", async () => {
    const ref = fresh();
    unwrap(await lib.markSeen(A, ref, { rating: 4, review: "Before." }, { now: tick() }));
    const edit = unwrap(await lib.updateRatingReview(A, ref, { rating: 6 }, { rating: 4, review: "Before." }, { now: tick() }));
    const r = await overlapping(
      () => heldDelete(ref, 1.5),
      () => lib.restoreTitleState(A, ref, JSON.parse(JSON.stringify(edit))),
    );
    assert.deepEqual(r, { ok: false, error: { code: "not_found" } });
    assert.equal(await rowCount(A, ref), 0, "the undo wrote nothing");
  });

  await check("a Watchlist-to-Seen move that overlaps a move elsewhere names the list the title is on now", async () => {
    const ref = fresh();
    unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
    const r = await overlapping(
      () => heldMove(ref, "passed", 1.5),
      () => lib.moveTitle(A, ref, { from: "watchlist", to: "seen", rating: 7 }, { now: tick() }),
    );
    assert.deepEqual(r, { ok: false, error: { code: "wrong_state", status: "passed", expected: ["watchlist"] } });
    assert.equal((await state(A, ref))?.status, "passed", "the move elsewhere landed and this one wrote nothing");
  });

  await check("the undo of a status change that overlaps a move elsewhere names the list the title is on now", async () => {
    // The undo of a Passed-to-Watchlist move, while another device puts the title back on Passed.
    const ref = fresh();
    unwrap(await lib.passTitle(A, ref, { now: tick() }));
    const moved = unwrap(await lib.moveTitle(A, ref, { from: "passed", to: "watchlist" }, { now: tick() }));
    const r = await overlapping(
      () => heldMove(ref, "passed", 1.5),
      () => lib.restoreTitleState(A, ref, JSON.parse(JSON.stringify(moved))),
    );
    assert.deepEqual(r, { ok: false, error: { code: "wrong_state", status: "passed", expected: ["watchlist"] } });
    const now = await state(A, ref);
    assert.equal(now?.status, "passed");
    assert.notEqual(now?.updatedAt.getTime(), moved.previous?.updatedAt.getTime(), "the row is the other device's, not the undo's");
  });

  await check("the undo of a removal that overlaps a Watchlist tap elsewhere names the Watchlist, not not_found", async () => {
    const ref = fresh();
    unwrap(await lib.markSeen(A, ref, { rating: 8, review: "Kept." }, { now: tick() }));
    const removed = unwrap(await lib.removeRatingReview(A, ref, { rating: 8, review: "Kept." }));
    const r = await overlapping(
      () => heldInsert(ref, 1.5),
      () => lib.restoreTitleState(A, ref, JSON.parse(JSON.stringify(removed))),
    );
    assert.deepEqual(r, { ok: false, error: { code: "wrong_state", status: "watchlist", expected: [] } });
    const now = await state(A, ref);
    assert.equal(now?.status, "watchlist", "the tap elsewhere landed; the undo put nothing back");
    assert.equal(now?.rating, null);
  });

  await check("a refusal with no overlap is worded as before: the row now and the snapshot agree", async () => {
    const ref = fresh();
    unwrap(await lib.markSeen(A, ref, { rating: 4, review: "Here." }, { now: tick() }));
    assert.deepEqual(await lib.updateRatingReview(A, ref, { rating: 2 }, { rating: 5, review: "Here." }), {
      ok: false,
      error: { code: "stale_value", status: "seen" },
    });
    assert.deepEqual(await lib.removeRatingReview(A, ref, { rating: 4, review: "Not here." }), {
      ok: false,
      error: { code: "stale_value", status: "seen" },
    });
    assert.deepEqual(await lib.moveTitle(A, ref, { from: "passed", to: "watchlist" }), {
      ok: false,
      error: { code: "wrong_state", status: "seen", expected: ["passed"] },
    });
  });

  section("Undo by write id (issue 337)");

  const wid = () => randomUUID();
  /** The row's raw write mark, straight from the table. */
  async function markOf(user: string, ref: TitleId): Promise<{ write_id: string | null; write_previous: unknown } | null> {
    const res = await db.execute(
      sql`select write_id, write_previous from title_status where user_id = ${user} and media_type = ${ref.mediaType} and tmdb_id = ${ref.tmdbId}`,
    );
    return (res.rows[0] as { write_id: string | null; write_previous: unknown } | undefined) ?? null;
  }
  const code = (r: { ok: boolean; error?: { code: string } } | { ok: true }) => (r.ok ? "ok" : (r as { error: { code: string } }).error.code);

  await check("each card write with a write id, undone by that id, puts the title back exactly (a new title: no row)", async () => {
    for (const act of ["pass", "watchlist", "skip", "seen"] as const) {
      const ref = fresh();
      const id = wid();
      const options = { now: tick(), writeId: id };
      const outcome = unwrap(
        await (act === "pass"
          ? lib.passTitle(A, ref, { ...options, shownOnNoList: true })
          : act === "watchlist"
            ? lib.watchlistTitle(A, ref, { ...options, shownOnNoList: true })
            : act === "skip"
              ? lib.skipTitle(A, ref, { ...options, shownOnNoList: true })
              : lib.markSeen(A, ref, { rating: 7.5, review: "Fine." }, options)),
      );
      assert.equal(outcome.previous, null, `${act}: previous`);
      assert.deepEqual(await state(A, ref), outcome.current, `${act}: current is the row now`);
      assert.equal((await markOf(A, ref))?.write_id, id, `${act}: the row carries the write id`);
      const undone = unwrap(await lib.undoWrite(A, ref, id));
      assert.deepEqual(undone, { previous: outcome.current, current: null }, `${act}: the undo's answer`);
      assert.equal(await rowCount(A, ref), 0, `${act}: no row left`);
    }
  });

  await check("a write id write over an existing row returns that row as previous, and its undo puts it back exactly", async () => {
    // Each starting row a card write may replace: Watchlist, Passed, a Skip not yet returned, and (from a Discover
    // card) a returned Skip.
    const starts: [string, (ref: TitleId) => Promise<unknown>, boolean][] = [
      ["watchlist", (ref) => lib.watchlistTitle(A, ref, { now: tick() }), false],
      ["passed", (ref) => lib.passTitle(A, ref, { now: tick() }), false],
      ["skipped", (ref) => lib.skipTitle(A, ref, { now: tick() }), false],
      ["returned skip", (ref) => lib.skipTitle(A, ref, { now: new Date(t - (SKIP_DAYS + 1) * 86_400_000) }), true],
    ];
    for (const [name, start, deck] of starts) {
      const ref = fresh();
      await start(ref);
      const before = await state(A, ref);
      const id = wid();
      const outcome = unwrap(await lib.passTitle(A, ref, { now: tick(), writeId: id, shownOnNoList: deck }));
      assert.deepEqual(outcome.previous, before, `${name}: previous is the row the write replaced`);
      const undone = unwrap(await lib.undoWrite(A, ref, id));
      assert.deepEqual(undone.previous, outcome.current, `${name}: the undo reports the row it replaced`);
      assert.deepEqual(undone.current, before, `${name}: and the row it put back`);
      assert.deepEqual(await state(A, ref), before, `${name}: the row is back exactly, timestamps included`);
      assert.deepEqual(await markOf(A, ref), { write_id: null, write_previous: null }, `${name}: no write mark left`);
    }
  });

  await check("Seen it over a Watchlist row, with a write id, is undone back to the Watchlist row and its visibility", async () => {
    const ref = fresh();
    unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
    // A visibility no write makes today, so a restore that dropped the column would show.
    await db.execute(
      sql`update title_status set review_visibility = 'private' where user_id = ${A} and media_type = ${ref.mediaType} and tmdb_id = ${ref.tmdbId}`,
    );
    const before = await state(A, ref);
    const id = wid();
    unwrap(await lib.markSeen(A, ref, { rating: 9, review: "Great." }, { now: tick(), writeId: id }));
    unwrap(await lib.undoWrite(A, ref, id));
    assert.deepEqual(await state(A, ref), before);
  });

  await check("an Undo that reaches the server before its sort makes the sort a no-op", async () => {
    for (const existing of [false, true]) {
      const ref = fresh();
      if (existing) unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
      const before = await state(A, ref);
      const id = wid();
      const early = unwrap(await lib.undoWrite(A, ref, id));
      assert.deepEqual(early, { previous: before, current: before }, "the early Undo changes nothing and says so");
      const late = await lib.passTitle(A, ref, { now: tick(), writeId: id });
      assert.deepEqual(late, { ok: false, error: { code: "write_undone" } }, "the sort that arrives after is refused");
      assert.deepEqual(await state(A, ref), before, "the title is as it was before the sort");
      // The same sort sent again is refused the same way, and the Undo sent again still changes nothing.
      assert.deepEqual(await lib.passTitle(A, ref, { now: tick(), writeId: id }), late);
      assert.deepEqual(unwrap(await lib.undoWrite(A, ref, id)), { previous: before, current: before });
      assert.deepEqual(await state(A, ref), before);
    }
  });

  await check("a list move or a rating edit whose Undo reached the server first writes nothing", async () => {
    const listed = fresh();
    unwrap(await lib.watchlistTitle(A, listed, { now: tick() }));
    const watchlist = await state(A, listed);
    const moveId = wid();
    unwrap(await lib.undoWrite(A, listed, moveId));
    const move = await lib.moveTitle(A, listed, { from: "watchlist", to: "seen", rating: 7 }, { now: tick(), writeId: moveId });
    assert.deepEqual(move, { ok: false, error: { code: "write_undone" } });
    assert.deepEqual(await state(A, listed), watchlist);

    const seen = fresh();
    const shown = { rating: 5, review: "Shown." };
    unwrap(await lib.markSeen(A, seen, shown, { now: tick() }));
    const before = await state(A, seen);
    const editId = wid();
    unwrap(await lib.undoWrite(A, seen, editId));
    const edit = await lib.updateRatingReview(A, seen, { rating: 9, review: null }, shown, { now: tick(), writeId: editId });
    assert.deepEqual(edit, { ok: false, error: { code: "write_undone" } });
    assert.deepEqual(await state(A, seen), before);
  });

  await check("an Undo by write id of a rating edit puts back the rating, the review, and who may read it", async () => {
    const ref = await legacySeen(7.5, "Private words.");
    const before = await state(A, ref);
    // Clearing the review and writing another makes it one friends may read.
    unwrap(await lib.updateRatingReview(A, ref, { review: null }, { rating: 7.5, review: "Private words." }, { now: tick() }));
    const cleared = await state(A, ref);
    const id = wid();
    unwrap(await lib.updateRatingReview(A, ref, { rating: 9, review: "Open words." }, { rating: 7.5 }, { now: tick(), writeId: id }));
    assert.equal(await visibility(ref), "friends");
    unwrap(await lib.undoWrite(A, ref, id));
    assert.deepEqual(await state(A, ref), cleared);
    const id2 = wid();
    const ref2 = await legacySeen(7.5, "Private words.");
    unwrap(await lib.updateRatingReview(A, ref2, { rating: 9, review: null }, { rating: 7.5, review: "Private words." }, { now: tick(), writeId: id2 }));
    const undone = unwrap(await lib.undoWrite(A, ref2, id2));
    assert.deepEqual(
      [undone.current?.rating, undone.current?.review, undone.current?.reviewVisibility],
      [before?.rating, before?.review, before?.reviewVisibility],
    );
  });

  await check("an Undo by write id after a later write is refused, and the later write stands", async () => {
    type Later = [string, (ref: TitleId) => Promise<unknown>, string];
    const laters: Later[] = [
      ["a card write with no write id", (ref) => lib.watchlistTitle(A, ref, { now: tick() }), "wrong_state"],
      ["a card write with another write id", (ref) => lib.skipTitle(A, ref, { now: tick(), writeId: wid() }), "wrong_state"],
      ["a list move", (ref) => lib.moveTitle(A, ref, { from: "passed", to: "watchlist" }, { now: tick() }), "wrong_state"],
      ["a removal", (ref) => lib.removeTitle(A, ref), "not_found"],
    ];
    for (const [name, later, expected] of laters) {
      const ref = fresh();
      const id = wid();
      unwrap(await lib.passTitle(A, ref, { now: tick(), writeId: id }));
      await later(ref);
      const after = await state(A, ref);
      const r = await lib.undoWrite(A, ref, id);
      assert.equal(code(r), expected, name);
      assert.deepEqual(await state(A, ref), after, `${name}: the later write stands`);
    }
    // A rating edit after Seen it, sent with no write id, and an Undo by the sort's outcome.
    const ref = fresh();
    const id = wid();
    unwrap(await lib.markSeen(A, ref, { rating: 6 }, { now: tick(), writeId: id }));
    unwrap(await lib.updateRatingReview(A, ref, { rating: 7 }, { rating: 6 }, { now: tick() }));
    const edited = await state(A, ref);
    assert.equal(code(await lib.undoWrite(A, ref, id)), "wrong_state", "a rating edit");
    assert.deepEqual(await state(A, ref), edited);
    const ref2 = fresh();
    const id2 = wid();
    const sort = unwrap(await lib.passTitle(A, ref2, { now: tick(), writeId: id2 }));
    unwrap(await lib.restoreTitleState(A, ref2, JSON.parse(JSON.stringify(sort))));
    assert.equal(await rowCount(A, ref2), 0, "the Undo by outcome undid the sort");
    assert.equal(code(await lib.undoWrite(A, ref2, id2)), "not_found", "an Undo by outcome came first");
    // A restore by outcome that puts a row back clears the mark too.
    const ref3 = fresh();
    unwrap(await lib.watchlistTitle(A, ref3, { now: tick() }));
    const id3 = wid();
    const sort3 = unwrap(await lib.passTitle(A, ref3, { now: tick(), writeId: id3 }));
    unwrap(await lib.restoreTitleState(A, ref3, JSON.parse(JSON.stringify(sort3))));
    assert.deepEqual(await markOf(A, ref3), { write_id: null, write_previous: null }, "Undo by outcome clears the mark");
    assert.equal(code(await lib.undoWrite(A, ref3, id3)), "wrong_state");
  });

  await check("an edit that changes nothing leaves the row exactly as it was, updated_at and write mark included (issue 38)", async () => {
    const rows: { seen: { rating: number; review?: string }; patches: { rating?: number; review?: string | null }[] }[] = [
      // Lists sends both fields, and "" when there is no review.
      { seen: { rating: 6 }, patches: [{ rating: 6, review: "" }, { rating: 6, review: null }, { review: "  " }, { rating: 6 }] },
      { seen: { rating: 6, review: "Same." }, patches: [{ rating: 6, review: "Same." }, { review: "Same." }, { rating: 6 }] },
    ];
    for (const { seen, patches } of rows) {
      const ref = fresh();
      const id = wid();
      unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
      const start = await state(A, ref);
      unwrap(await lib.markSeen(A, ref, seen, { now: tick(), writeId: id }));
      const before = await state(A, ref);
      const mark = await markOf(A, ref);
      for (const patch of patches) {
        const label = JSON.stringify(patch);
        const r = unwrap(await lib.updateRatingReview(A, ref, patch, seen, { now: tick() }));
        assert.deepEqual(await state(A, ref), before, `${label}: the row is as it was`);
        assert.deepEqual(r, { previous: before, current: before }, `${label}: the answer says nothing changed`);
        assert.deepEqual(await markOf(A, ref), mark, `${label}: the write mark is as it was`);
      }
      // Nothing was written after the sort, so its Undo by write id still works.
      unwrap(await lib.undoWrite(A, ref, id));
      assert.deepEqual(await state(A, ref), start);
      // The Undo the screen offers after such an edit leaves the rating as it was.
      const ref2 = fresh();
      unwrap(await lib.markSeen(A, ref2, seen, { now: tick() }));
      await actThenUndo(ref2, () => lib.updateRatingReview(A, ref2, patches[0], seen, { now: tick() }));
    }
  });

  await check("an unchanged edit from a stale sheet is still refused, changing nothing (issues 38 and 103)", async () => {
    const shown = { rating: 4, review: "Shown." };
    const elsewhere: [string, (ref: TitleId) => Promise<unknown>, object][] = [
      ["edited", (ref) => lib.updateRatingReview(A, ref, { rating: 5 }, shown, { now: tick() }), { code: "stale_value", status: "seen" }],
      ["removed", (ref) => lib.removeRatingReview(A, ref, shown), { code: "not_found" }],
      [
        "moved",
        async (ref) => {
          unwrap(await lib.removeRatingReview(A, ref, shown));
          unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
        },
        { code: "wrong_state", status: "watchlist", expected: ["seen"] },
      ],
    ];
    for (const [name, change, error] of elsewhere) {
      const ref = fresh();
      unwrap(await lib.markSeen(A, ref, shown, { now: tick() }));
      await change(ref);
      const now = await state(A, ref);
      assert.deepEqual(await lib.updateRatingReview(A, ref, shown, shown, { now: tick() }), { ok: false, error }, name);
      assert.deepEqual(await state(A, ref), now, name);
    }
  });

  await check("the Seen it sheet's second Save, sent with the sort's write id, is undone with the sort", async () => {
    const ref = fresh();
    unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
    const before = await state(A, ref);
    const id = wid();
    const sort = unwrap(await lib.markSeen(A, ref, { rating: 6, review: "First." }, { now: tick(), writeId: id }));
    const edit = unwrap(
      await lib.updateRatingReview(A, ref, { rating: 8, review: "Second." }, { rating: 6, review: "First." }, { now: tick(), writeId: id }),
    );
    // It is an edit, not the sort's answer sent again (issue 368): it wrote, and its previous is the row it replaced.
    assert.deepEqual([edit.current?.rating, edit.current?.review], [8, "Second."]);
    assert.deepEqual(edit.previous, sort.current);
    assert.equal((await markOf(A, ref))?.write_id, id, "the edit keeps the sort's write id");
    const undone = unwrap(await lib.undoWrite(A, ref, id));
    assert.deepEqual(undone.previous, edit.current);
    assert.deepEqual(await state(A, ref), before, "back to the Watchlist row from before the first Save");
    // An edit naming a new write id marks the row with that id instead (issue 368), so the sort's id no longer
    // undoes it.
    const ref2 = fresh();
    const id2 = wid();
    const seen2 = unwrap(await lib.markSeen(A, ref2, { rating: 6 }, { now: tick(), writeId: id2 }));
    const id3 = wid();
    unwrap(await lib.updateRatingReview(A, ref2, { rating: 8 }, { rating: 6 }, { now: tick(), writeId: id3 }));
    assert.equal((await markOf(A, ref2))?.write_id, id3);
    assert.equal(code(await lib.undoWrite(A, ref2, id2)), "wrong_state");
    assert.deepEqual(unwrap(await lib.undoWrite(A, ref2, id3)).current, seen2.current, "the edit's own id undoes the edit");
  });

  await check("two Undos of one write: one puts the title back, the other answers with no change", async () => {
    // One after the other.
    const ref = fresh();
    const id = wid();
    unwrap(await lib.passTitle(A, ref, { now: tick(), writeId: id }));
    unwrap(await lib.undoWrite(A, ref, id));
    assert.deepEqual(unwrap(await lib.undoWrite(A, ref, id)), { previous: null, current: null });
    assert.equal(await rowCount(A, ref), 0);
    // At once, over an existing row, many times.
    for (let i = 0; i < 10; i++) {
      const ref2 = fresh();
      unwrap(await lib.watchlistTitle(A, ref2, { now: tick() }));
      const before = await state(A, ref2);
      const id2 = wid();
      unwrap(await lib.passTitle(A, ref2, { now: tick(), writeId: id2 }));
      const [x, y] = await Promise.all([lib.undoWrite(A, ref2, id2), lib.undoWrite(A, ref2, id2)]);
      const answers = [unwrap(x), unwrap(y)];
      const changed = answers.filter((a) => a.previous?.status === "passed");
      assert.equal(changed.length, 1, "exactly one of the two put the title back");
      assert.ok(answers.every((a) => a.current?.status === "watchlist"), "both answer with the title as it is now");
      assert.deepEqual(await state(A, ref2), before);
    }
  });

  await check("a sort and its Undo sent at once always end with the title as it was before the sort", async () => {
    for (let i = 0; i < 20; i++) {
      const ref = fresh();
      const existing = i % 2 === 1;
      if (existing) unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
      const before = await state(A, ref);
      const id = wid();
      const sortFirst = i % 4 < 2;
      const sort = () => lib.passTitle(A, ref, { now: tick(), writeId: id });
      const undo = () => lib.undoWrite(A, ref, id);
      const [s, u] = sortFirst ? await Promise.all([sort(), undo()]) : (await Promise.all([undo(), sort()])).reverse();
      assert.ok(s.ok || code(s) === "write_undone", `the sort lands or is refused as undone, got ${code(s)}`);
      assert.ok(u.ok, `the Undo is never refused, got ${code(u)}`);
      assert.deepEqual(await state(A, ref), before, `run ${i}: the title is as it was`);
      // Whatever order they landed in, sending either again changes nothing.
      await sort();
      await undo();
      assert.deepEqual(await state(A, ref), before, `run ${i}: and stays so`);
    }
  });

  await check("the same sort sent twice writes once and answers the same both times", async () => {
    const ref = fresh();
    unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
    const id = wid();
    const first = unwrap(await lib.passTitle(A, ref, { now: tick(), writeId: id }));
    const again = unwrap(await lib.passTitle(A, ref, { now: tick(), writeId: id }));
    assert.deepEqual(again, first);
    assert.deepEqual(await state(A, ref), first.current, "the second send wrote nothing");
    // After a later write, a retry of the first is refused where the title is now, and writes nothing.
    unwrap(await lib.skipTitle(A, ref, { now: tick() }));
    const skipped = await state(A, ref);
    assert.equal(code(await lib.passTitle(A, ref, { now: tick(), writeId: id })), "wrong_state");
    assert.deepEqual(await state(A, ref), skipped);
  });

  await check("an Undo whose restore never ran (marked undone, row still the sort's) is completed by sending it again", async () => {
    // As if the first try marked the id undone and then failed before its second statement.
    const ref = fresh();
    unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
    const before = await state(A, ref);
    const id = wid();
    unwrap(await lib.passTitle(A, ref, { now: tick(), writeId: id }));
    await db.execute(sql`update title_writes set undone_at = now() where user_id = ${A} and write_id = ${id}`);
    const undone = unwrap(await lib.undoWrite(A, ref, id));
    assert.equal(undone.previous?.status, "passed", "this try put the title back");
    assert.deepEqual(await state(A, ref), before);
  });

  await check("an Undo by outcome of a Discover sort sent with a write id still deletes its log row", async () => {
    const ref = fresh();
    const sort = unwrap(
      await lib.passTitle(A, ref, { now: tick(), writeId: wid(), shownOnNoList: true, deck: { mode: "popular", source: "popular" } }),
    );
    const logged = async () =>
      (
        await db.execute(
          sql`select count(*)::int as n from deck_sort_events where user_id = ${A} and media_type = ${ref.mediaType} and tmdb_id = ${ref.tmdbId}`,
        )
      ).rows[0] as { n: number };
    assert.equal((await logged()).n, 1);
    unwrap(await lib.restoreTitleState(A, ref, JSON.parse(JSON.stringify(sort))));
    assert.equal((await logged()).n, 0);
  });

  await check("deleting a user deletes its write ids, a sort's and an early Undo's", async () => {
    const C = `itest-c-${runId}`;
    await db.insert(users).values({ id: C, name: "Integration C", email: `${C}@example.invalid` });
    unwrap(await lib.passTitle(C, fresh(), { now: tick(), writeId: wid() }));
    unwrap(await lib.undoWrite(C, fresh(), wid()));
    const count = async () =>
      ((await db.execute(sql`select count(*)::int as n from title_writes where user_id = ${C}`)).rows[0] as { n: number }).n;
    assert.equal(await count(), 2);
    await db.delete(users).where(inArray(users.id, [C]));
    assert.equal(await count(), 0);
  });

  await check("a write id names one title and one user", async () => {
    const ref = fresh();
    const other = fresh();
    const id = wid();
    unwrap(await lib.passTitle(A, ref, { now: tick(), writeId: id }));
    const wrong = { ok: false, error: { code: "invalid_write_id", message: "this write id was used for another title" } };
    assert.deepEqual(await lib.passTitle(A, other, { now: tick(), writeId: id }), wrong, "a sort of another title");
    assert.deepEqual(await lib.undoWrite(A, other, id), wrong, "an Undo of another title");
    assert.equal(await rowCount(A, other), 0);
    assert.equal((await state(A, ref))?.status, "passed", "the first title is untouched");
    // Another user's write id with the same value is theirs alone.
    unwrap(await lib.passTitle(B, ref, { now: tick(), writeId: id }));
    unwrap(await lib.undoWrite(B, ref, id));
    assert.equal(await rowCount(B, ref), 0);
    assert.equal((await state(A, ref))?.status, "passed", "B's Undo left A's row");
  });

  await check("a malformed write id is refused before anything is written", async () => {
    for (const bad of ["", "a b", "x".repeat(65), "é", 42, null]) {
      const ref = fresh();
      const r = await lib.passTitle(A, ref, { now: tick(), writeId: bad as string });
      assert.equal(code(r), "invalid_write_id", JSON.stringify(bad));
      assert.equal(code(await lib.undoWrite(A, ref, bad as string)), "invalid_write_id", JSON.stringify(bad));
      assert.equal(await rowCount(A, ref), 0);
    }
    const res = await db.execute(sql`select count(*)::int as n from title_writes where user_id = ${A} and write_id = ''`);
    assert.equal((res.rows[0] as { n: number }).n, 0);
  });

  const writeIdRows = async (user: string, id: string) =>
    ((await db.execute(sql`select count(*)::int as n from title_writes where user_id = ${user} and write_id = ${id}`)).rows[0] as { n: number }).n;

  await check("a sort its guard refused gives its write id back, so the same tap sent again writes once the title allows", async () => {
    // A Discover card whose title went on a list meanwhile (on_no_list), then came off it.
    const ref = fresh();
    unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
    const id = wid();
    assert.equal(code(await lib.passTitle(A, ref, { now: tick(), writeId: id, shownOnNoList: true })), "wrong_state");
    assert.equal(await writeIdRows(A, id), 0, "the refused sort's claim is gone");
    unwrap(await lib.removeTitle(A, ref));
    const retry = unwrap(await lib.passTitle(A, ref, { now: tick(), writeId: id, shownOnNoList: true }));
    assert.equal(retry.current?.status, "passed", "the same id writes on the retry");
    unwrap(await lib.undoWrite(A, ref, id));
    assert.equal(await rowCount(A, ref), 0, "and its Undo by that id undoes it");
    // A Seen title (replaceable guard): refused, and the id given back too.
    const ref2 = fresh();
    unwrap(await lib.markSeen(A, ref2, { rating: 5 }, { now: tick() }));
    const seen = await state(A, ref2);
    const id2 = wid();
    assert.equal(code(await lib.passTitle(A, ref2, { now: tick(), writeId: id2 })), "wrong_state");
    assert.equal(await writeIdRows(A, id2), 0);
    // An Undo of the refused tap changes nothing and says so, and the tap sent after it writes nothing.
    assert.deepEqual(unwrap(await lib.undoWrite(A, ref2, id2)), { previous: seen, current: seen });
    assert.deepEqual(await lib.passTitle(A, ref2, { now: tick(), writeId: id2 }), { ok: false, error: { code: "write_undone" } });
    assert.deepEqual(await state(A, ref2), seen);
  });

  await check("a Watchlist-to-Seen move sent again with its write id answers as the first did; its Undo goes back to the Watchlist (issue 366)", async () => {
    const ref = fresh();
    unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
    const watchlist = await state(A, ref);
    const id = wid();
    const move = { from: "watchlist", to: "seen", rating: 7, review: "" } as const;
    const first = unwrap(await lib.moveTitle(A, ref, move, { now: tick(), writeId: id }));
    assert.deepEqual(first.previous, watchlist);
    // Its answer was lost. The sheet's next Save, another rating, sent with the same id: the first send's answer, and
    // nothing written.
    const again = unwrap(await lib.moveTitle(A, ref, { ...move, rating: 9 }, { now: tick(), writeId: id }));
    assert.deepEqual(again, first);
    assert.deepEqual(await state(A, ref), first.current);
    // The sheet edits that row. The Undo of previous (the Watchlist row) and the edit's row puts the Watchlist back.
    const edit = unwrap(await lib.updateRatingReview(A, ref, { rating: 9, review: "" }, { rating: 7, review: null }, { now: tick() }));
    unwrap(await lib.restoreTitleState(A, ref, { previous: again.previous, current: edit.current }));
    assert.deepEqual(await state(A, ref), watchlist);
    // A move its guard refused gives its id back, and a different id finds the title Seen and is refused.
    const ref2 = fresh();
    const id2 = wid();
    assert.equal(code(await lib.moveTitle(A, ref2, move, { now: tick(), writeId: id2 })), "not_found");
    assert.equal(await writeIdRows(A, id2), 0);
    unwrap(await lib.watchlistTitle(A, ref2, { now: tick() }));
    unwrap(await lib.moveTitle(A, ref2, move, { now: tick(), writeId: id2 }));
    assert.deepEqual(await lib.moveTitle(A, ref2, move, { now: tick(), writeId: wid() }), {
      ok: false,
      error: { code: "wrong_state", status: "seen", expected: ["watchlist"] },
    });
    const ref3Ghost = fresh();
    // An unknown user is unknown_user, with a write id (its claim) as without one it is not_found.
    assert.equal(code(await lib.moveTitle(GHOST, ref3Ghost, move, { now: tick(), writeId: wid() })), "unknown_user");
    // A move with no write id clears the mark, as before.
    const ref3 = fresh();
    unwrap(await lib.watchlistTitle(A, ref3, { now: tick() }));
    unwrap(await lib.moveTitle(A, ref3, move, { now: tick() }));
    assert.deepEqual(await markOf(A, ref3), { write_id: null, write_previous: null });
  });

  await check("an Edit rating sent again with its write id after it landed writes nothing and answers as the first did; its Undo goes back to the rating shown (issue 368)", async () => {
    const ref = fresh();
    unwrap(await lib.markSeen(A, ref, { rating: 5, review: "Fine." }, { now: tick() }));
    const opened = await state(A, ref);
    const shown = { rating: 5, review: "Fine." };
    const id = wid();
    const first = unwrap(await lib.updateRatingReview(A, ref, { rating: 7, review: "Fine." }, shown, { now: tick(), writeId: id }));
    assert.deepEqual(first.previous, opened);
    // Its answer was lost. The sheet's next Save, another rating, sent with the same id and the same shown: the first
    // send's answer, and nothing written. The same rating again, and a Save back to the rating shown (an edit that
    // changes nothing, which claims nothing), answer the same way.
    for (const patch of [{ rating: 9, review: "Fine." }, { rating: 7, review: "Fine." }, shown]) {
      assert.deepEqual(unwrap(await lib.updateRatingReview(A, ref, patch, shown, { now: tick(), writeId: id })), first, JSON.stringify(patch));
      assert.deepEqual(await state(A, ref), first.current);
    }
    // The sheet edits that row with no id, which clears the mark. The Undo of previous and the edit's row puts 5 back.
    const edit = unwrap(await lib.updateRatingReview(A, ref, { rating: 9, review: "Fine." }, { rating: 7, review: "Fine." }, { now: tick() }));
    assert.deepEqual(await markOf(A, ref), { write_id: null, write_previous: null });
    unwrap(await lib.restoreTitleState(A, ref, { previous: first.previous, current: edit.current }));
    assert.deepEqual(await state(A, ref), opened);
    // The id after that writes nothing: it is no longer the row's, so it is refused as the row now says.
    assert.deepEqual(await lib.updateRatingReview(A, ref, { rating: 9, review: "Fine." }, shown, { now: tick(), writeId: id }), {
      ok: false,
      error: { code: "stale_value", status: "seen" },
    });
    assert.deepEqual(await state(A, ref), opened);
    // An edit refused as stale gives its id back, so the same id saves once the title allows it.
    const ref2 = fresh();
    unwrap(await lib.markSeen(A, ref2, { rating: 3 }, { now: tick() }));
    const id2 = wid();
    assert.equal(code(await lib.updateRatingReview(A, ref2, { rating: 7 }, { rating: 5 }, { now: tick(), writeId: id2 })), "stale_value");
    assert.equal(await writeIdRows(A, id2), 0);
    unwrap(await lib.updateRatingReview(A, ref2, { rating: 5 }, { rating: 3 }, { now: tick() }));
    unwrap(await lib.updateRatingReview(A, ref2, { rating: 7 }, { rating: 5 }, { now: tick(), writeId: id2 }));
    assert.equal((await markOf(A, ref2))?.write_id, id2);
    // An edit that changes nothing claims nothing and leaves the mark as it is.
    const mark = await markOf(A, ref2);
    const id3 = wid();
    unwrap(await lib.updateRatingReview(A, ref2, { rating: 7 }, { rating: 7 }, { now: tick(), writeId: id3 }));
    assert.equal(await writeIdRows(A, id3), 0);
    assert.deepEqual(await markOf(A, ref2), mark);
    // An unknown user is unknown_user with a write id (its claim), as moveTitle's is.
    assert.equal(code(await lib.updateRatingReview(GHOST, fresh(), { rating: 7 }, { rating: 5 }, { now: tick(), writeId: wid() })), "unknown_user");
  });

  await check("a sort sent again after a half-done Undo finishes the Undo before it answers write_undone", async () => {
    const ref = fresh();
    unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
    const before = await state(A, ref);
    const id = wid();
    unwrap(await lib.passTitle(A, ref, { now: tick(), writeId: id }));
    // The Undo's first statement landed, its second never ran.
    await db.execute(sql`update title_writes set undone_at = now() where user_id = ${A} and write_id = ${id}`);
    assert.deepEqual(await lib.passTitle(A, ref, { now: tick(), writeId: id }), { ok: false, error: { code: "write_undone" } });
    assert.deepEqual(await state(A, ref), before, "write_undone is true: the title is back");
    assert.deepEqual(await markOf(A, ref), { write_id: null, write_previous: null });
  });

  await check("a write id still marked on its row outlives the prune, so a late Undo restores and a late resend writes nothing", async () => {
    const ref = fresh();
    unwrap(await lib.watchlistTitle(A, ref, { now: tick() }));
    const before = await state(A, ref);
    const id = wid();
    const first = unwrap(await lib.passTitle(A, ref, { now: tick(), writeId: id }));
    const old = new Date(Date.now() - (lib.WRITE_ID_TTL_DAYS + 1) * 86_400_000);
    await db.execute(sql`update title_writes set created_at = ${old.toISOString()} where user_id = ${A} and write_id = ${id}`);
    unwrap(await lib.passTitle(A, fresh(), { now: tick(), writeId: wid() })); // prunes A's old, unmarked ids
    assert.equal(await writeIdRows(A, id), 1, "kept: its sort still stands");
    assert.deepEqual(unwrap(await lib.passTitle(A, ref, { now: tick(), writeId: id })), first, "a late resend answers as the first did");
    assert.deepEqual(await state(A, ref), first.current, "and writes nothing");
    // Even with its title_writes row gone (deleted by hand here), the row's own mark lets a late Undo restore.
    await db.execute(sql`delete from title_writes where user_id = ${A} and write_id = ${id}`);
    const undone = unwrap(await lib.undoWrite(A, ref, id));
    assert.equal(undone.previous?.status, "passed");
    assert.deepEqual(await state(A, ref), before, "the late Undo put the title back");
    // The Undo left its mark, so a resend after it writes nothing.
    assert.deepEqual(await lib.passTitle(A, ref, { now: tick(), writeId: id }), { ok: false, error: { code: "write_undone" } });
    assert.deepEqual(await state(A, ref), before);
  });

  await check("an old Undo-first mark is pruned by a sort, and the prune never meets the id the sort claims", async () => {
    const ref = fresh();
    const id = wid();
    unwrap(await lib.undoWrite(A, ref, id));
    const old = new Date(Date.now() - (lib.WRITE_ID_TTL_DAYS + 1) * 86_400_000);
    await db.execute(sql`update title_writes set created_at = ${old.toISOString()} where user_id = ${A} and write_id = ${id}`);
    // The sort with that same id: the claim conflicts with the old row, which this statement's prune leaves alone.
    assert.deepEqual(await lib.passTitle(A, ref, { now: tick(), writeId: id }), { ok: false, error: { code: "write_undone" } });
    assert.equal(await rowCount(A, ref), 0);
    unwrap(await lib.passTitle(A, fresh(), { now: tick(), writeId: wid() }));
    assert.equal(await writeIdRows(A, id), 0, "another sort prunes it");
  });

  await check("write ids older than WRITE_ID_TTL_DAYS are pruned by the user's next sort", async () => {
    const old = new Date(Date.now() - (lib.WRITE_ID_TTL_DAYS + 1) * 86_400_000);
    const recent = new Date(Date.now() - (lib.WRITE_ID_TTL_DAYS - 1) * 86_400_000);
    const ref = fresh();
    const oldId = wid();
    const recentId = wid();
    await db.execute(sql`insert into title_writes (user_id, write_id, media_type, tmdb_id, created_at, sort_at)
      values (${A}, ${oldId}, ${ref.mediaType}, ${ref.tmdbId}, ${old.toISOString()}, ${old.toISOString()}),
             (${A}, ${recentId}, ${ref.mediaType}, ${ref.tmdbId}, ${recent.toISOString()}, ${recent.toISOString()}),
             (${B}, ${oldId}, ${ref.mediaType}, ${ref.tmdbId}, ${old.toISOString()}, ${old.toISOString()})`);
    unwrap(await lib.passTitle(A, fresh(), { now: tick(), writeId: wid() }));
    const left = await db.execute(
      sql`select user_id, write_id from title_writes where write_id in (${oldId}, ${recentId}) order by user_id, write_id`,
    );
    const rows = (left.rows as { user_id: string; write_id: string }[]).map((r) => `${r.user_id === A ? "A" : "B"} ${r.write_id === oldId ? "old" : "recent"}`);
    assert.deepEqual(rows.sort(), ["A recent", "B old"], "A's old id went, A's recent one and B's stayed");
  });

  await check("the table refuses a malformed write id, an unknown user, and a restore with no undo", async () => {
    const ref = fresh();
    const insert = (fields: { user?: string; id?: string; restored?: boolean }) =>
      db.execute(sql`insert into title_writes (user_id, write_id, media_type, tmdb_id, created_at, restored_at)
        values (${fields.user ?? A}, ${fields.id ?? wid()}, ${ref.mediaType}, ${ref.tmdbId}, now(),
                ${fields.restored ? sql`now()` : sql`null`})`);
    await assert.rejects(insert({ id: "a b" }), sqlState("23514", "title_writes_write_id_check"));
    await assert.rejects(insert({ user: GHOST }), sqlState("23503", "title_writes_user_id_users_id_fk"));
    await assert.rejects(insert({ restored: true }), sqlState("23514", "title_writes_restored_after_undone_check"));
  });

  section("Queries");

  await check("getUserTitleStates and getTitleStatesFor return the deck's fields as selected: skipUntil is null but on skipped rows (issue 26)", async () => {
    const refs = { watchlist: fresh(), passed: fresh(), seen: fresh(), skipped: fresh() };
    unwrap(await lib.watchlistTitle(B, refs.watchlist, { now: tick() }));
    unwrap(await lib.passTitle(B, refs.passed, { now: tick() }));
    unwrap(await lib.markSeen(B, refs.seen, { rating: 6 }, { now: tick() }));
    unwrap(await lib.skipTitle(B, refs.skipped, { now: tick() }));
    const all = unwrap(await lib.getUserTitleStates(B));
    const some = unwrap(await lib.getTitleStatesFor(B, Object.values(refs)));
    assert.equal(some.length, 4);
    for (const s of [...all, ...some]) {
      assert.deepEqual(Object.keys(s).sort(), ["mediaType", "skipUntil", "status", "tmdbId"]);
      if (s.status === "skipped") assert.ok(s.skipUntil instanceof Date, "a skipped row carries its return time");
      else assert.equal(s.skipUntil, null, `${s.status} carries no return time`);
    }
    for (const [status, ref] of Object.entries(refs)) {
      for (const list of [all, some]) assert.equal(list.find((s) => s.tmdbId === ref.tmdbId)?.status, status);
    }
    // What the deck does with them: every one of these is hidden, the skip until its return time.
    const visible = createVisibilityCheck(all, new Date(t));
    for (const ref of Object.values(refs)) assert.equal(visible(ref), false, `${ref.tmdbId} is off the deck`);
  });

  await check("hasAnyTitleRow: false until the user has a row, true on any list or skipped, false again once removed (issue 171)", async () => {
    const C = `itest-c-${runId}`;
    await db.insert(users).values({ id: C, name: "Integration C", email: `${C}@example.invalid` });
    try {
      assert.deepEqual(await lib.hasAnyTitleRow(C), { ok: true, value: false });
      for (const act of ["watchlist", "pass", "skip", "seen"] as const) {
        const ref = fresh();
        if (act === "watchlist") unwrap(await lib.watchlistTitle(C, ref, { now: tick() }));
        if (act === "pass") unwrap(await lib.passTitle(C, ref, { now: tick() }));
        if (act === "skip") unwrap(await lib.skipTitle(C, ref, { now: tick() }));
        if (act === "seen") unwrap(await lib.markSeen(C, ref, { rating: 5 }, { now: tick() }));
        assert.deepEqual(await lib.hasAnyTitleRow(C), { ok: true, value: true }, act);
        if (act === "seen") unwrap(await lib.removeRatingReview(C, ref, { rating: 5 }));
        else unwrap(await lib.removeTitle(C, ref));
        assert.deepEqual(await lib.hasAnyTitleRow(C), { ok: true, value: false }, `${act}, removed`);
      }
      // Another user's rows never count, and an unknown or bad user id is not a throw.
      unwrap(await lib.watchlistTitle(A, fresh(), { now: tick() }));
      assert.equal(unwrap(await lib.hasAnyTitleRow(A)), true);
      assert.deepEqual(await lib.hasAnyTitleRow(C), { ok: true, value: false });
      assert.deepEqual(await lib.hasAnyTitleRow(GHOST), { ok: true, value: false });
      assert.deepEqual(await lib.hasAnyTitleRow(""), { ok: false, error: { code: "invalid_user" } });
    } finally {
      await db.delete(users).where(inArray(users.id, [C]));
    }
  });

  await check("nothing one account reads or undoes reaches another account's rows", async () => {
    // B has every kind of row. A has none, and asks for B's titles by name.
    const ref = { watchlist: fresh(), passed: fresh(), seen: fresh(), skipped: fresh() };
    const id = wid();
    unwrap(await lib.watchlistTitle(B, ref.watchlist, { now: tick() }));
    // Over a row, so B's Undo would put one back. A Pass on no row would only try the Undo's delete.
    unwrap(await lib.watchlistTitle(B, ref.passed, { now: tick() }));
    const passed = unwrap(await lib.passTitle(B, ref.passed, { now: tick(), writeId: id }));
    const seen = unwrap(await lib.markSeen(B, ref.seen, { rating: 9, review: "B's words." }, { now: tick() }));
    unwrap(await lib.skipTitle(B, ref.skipped, { now: tick() }));
    const refs = Object.values(ref);
    const rowsOfB = async () => Promise.all(refs.map((r) => state(B, r)));
    const before = await rowsOfB();

    const N = `itest-none-${runId}`;
    await db.insert(users).values({ id: N, name: "Integration None", email: `${N}@example.invalid` });
    try {
      for (const r of refs) assert.equal(await state(N, r), null);
      assert.deepEqual(unwrap(await lib.getUserTitleStates(N)), []);
      assert.deepEqual(unwrap(await lib.getUserTasteRows(N)), []);
      assert.deepEqual(unwrap(await lib.getTitleStatesFor(N, refs)), []);
      assert.equal(unwrap(await lib.getRatedCount(N)), 0);
      assert.deepEqual(unwrap(await lib.getTopRatedSeen(N, ["movie", "tv"], 10)), []);
      for (const list of ["watchlist", "passed", "seen"] as const) assert.deepEqual(unwrap(await lib.getList(N, list)).entries, [], list);

      // B's own answers and write id, sent by the other account.
      assert.equal(code(await lib.restoreTitleState(N, ref.passed, passed)), "not_found");
      assert.equal(code(await lib.restoreTitleState(N, ref.seen, seen)), "not_found");
      assert.deepEqual(unwrap(await lib.undoWrite(N, ref.passed, id)), { previous: null, current: null });
      assert.equal(code(await lib.updateRatingReview(N, ref.seen, { rating: 1 }, { rating: 9, review: "B's words." })), "not_found");
      assert.equal(code(await lib.removeRatingReview(N, ref.seen, { rating: 9, review: "B's words." })), "not_found");
      assert.equal(code(await lib.moveTitle(N, ref.watchlist, { from: "watchlist", to: "seen", rating: 1 })), "not_found");
      assert.deepEqual(unwrap(await lib.removeTitle(N, ref.watchlist)), { previous: null, current: null });
      assert.deepEqual(await rowsOfB(), before);
      // The write id is still B's to undo.
      unwrap(await lib.undoWrite(B, ref.passed, id));
      assert.deepEqual(await state(B, ref.passed), passed.previous);
    } finally {
      await db.delete(users).where(inArray(users.id, [N]));
    }
  });

  await check("two accounts that sorted one title with one write id each undo their own, and are told of their own row", async () => {
    // A read that forgot the account would find A's row first (written first), or B's (last). B undoes first, while
    // both rows are where they were written, so either way one of the two would be told of the other's row.
    const ref = fresh();
    const id = wid();
    const sorted = new Map<string, { previous: TitleRecord | null; current: TitleRecord | null }>();
    for (const user of [A, B]) {
      unwrap(await lib.watchlistTitle(user, ref, { now: tick() }));
      sorted.set(user, unwrap(await lib.markSeen(user, ref, { rating: user === A ? 3 : 9, review: `${user}'s words.` }, { now: tick(), writeId: id })));
    }
    for (const user of [B, A]) {
      const { previous, current } = sorted.get(user)!;
      assert.deepEqual(unwrap(await lib.undoWrite(user, ref, id)), { previous: current, current: previous });
      assert.deepEqual(await state(user, ref), previous);
      if (user === B) assert.deepEqual(await state(A, ref), sorted.get(A)!.current);
    }
  });

  await check("deleting an account deletes its title rows and nobody else's", async () => {
    const G = `itest-gone-${runId}`;
    await db.insert(users).values({ id: G, name: "Integration Gone", email: `${G}@example.invalid` });
    const ref = fresh();
    for (const user of [G, B]) unwrap(await lib.markSeen(user, ref, { rating: 8, review: "Mine." }, { now: tick() }));
    unwrap(await lib.skipTitle(G, fresh(), { now: tick() }));
    const kept = await state(B, ref);
    await db.delete(users).where(inArray(users.id, [G]));
    assert.deepEqual(await lib.hasAnyTitleRow(G), { ok: true, value: false });
    assert.deepEqual(await state(B, ref), kept);
  });

  await check("getTitleStatesFor answers for movies and series together, and tells a movie from the series with the same TMDB ID", async () => {
    const movie = fresh();
    const series = fresh("tv");
    unwrap(await lib.passTitle(A, movie, { now: tick() }));
    unwrap(await lib.watchlistTitle(A, series, { now: tick() }));
    assert.deepEqual(unwrap(await lib.getTitleStatesFor(A, [{ mediaType: "tv", tmdbId: movie.tmdbId }])), []);
    const both = unwrap(await lib.getTitleStatesFor(A, [movie, series]));
    assert.deepEqual(both.map((s) => `${s.mediaType} ${s.tmdbId} ${s.status}`).sort(), [`movie ${movie.tmdbId} passed`, `tv ${series.tmdbId} watchlist`]);
  });

  await check("getTopRatedSeen: Seen titles alone, best first, then the latest change, within the types, the limit, and the minimum", async () => {
    const T = `itest-top-${runId}`;
    await db.insert(users).values({ id: T, name: "Integration Top", email: `${T}@example.invalid` });
    try {
      const [low, high, tiedLater, series] = [fresh(), fresh(), fresh(), fresh("tv")];
      for (const [ref, rating] of [[low, 3], [high, 9], [tiedLater, 9], [series, 10]] as const) {
        unwrap(await lib.markSeen(T, ref, { rating }, { now: tick() }));
      }
      unwrap(await lib.watchlistTitle(T, fresh(), { now: tick() }));
      const top = async (...args: [("movie" | "tv")[], number, number?]) => unwrap(await lib.getTopRatedSeen(T, ...args));
      assert.deepEqual(await top(["movie", "tv"], 10), [series, tiedLater, high, low]);
      assert.deepEqual(await top(["movie"], 10), [tiedLater, high, low]);
      assert.deepEqual(await top(["movie", "tv"], 2), [series, tiedLater]);
      assert.deepEqual(await top(["movie", "tv"], 10, 9), [series, tiedLater, high], "the minimum itself counts");
      // The For You ranker reads the same rows with their ratings, and the Watchlist one with none.
      const taste = unwrap(await lib.getUserTasteRows(T));
      assert.deepEqual(taste.map((r) => r.rating).sort(), [10, 3, 9, 9, null]);
    } finally {
      await db.delete(users).where(inArray(users.id, [T]));
    }
  });

  await check("getRatedCount counts seen rows only", async () => {
    const before = unwrap(await lib.getRatedCount(B));
    unwrap(await lib.markSeen(B, fresh(), { rating: 4 }, { now: tick() }));
    unwrap(await lib.watchlistTitle(B, fresh(), { now: tick() }));
    assert.equal(unwrap(await lib.getRatedCount(B)), before + 1);
  });

  await check("getTitleState is null for an untouched title", async () => {
    assert.equal(await state(A, fresh()), null);
  });

  await check("getList pages a list in order with no repeats, and carries timestamps, rating, review", async () => {
    const C = `itest-c-${runId}`;
    await db.insert(users).values({ id: C, name: "Integration C", email: `${C}@example.invalid` });
    try {
      const refs = [fresh(), fresh(), fresh(), fresh(), fresh()];
      for (const [i, ref] of refs.entries()) unwrap(await lib.markSeen(C, ref, { rating: (i % 3) + 1, review: `R${i}` }, { now: tick() }));
      unwrap(await lib.watchlistTitle(C, fresh(), { now: tick() }));
      const got: number[] = [];
      let cursor: string | null = null;
      do {
        const page: Awaited<ReturnType<typeof lib.getList>> = await lib.getList(C, "seen", { limit: 2, cursor });
        const p = unwrap(page);
        got.push(...p.entries.map((e) => e.tmdbId));
        for (const e of p.entries) assert.ok(e.createdAt instanceof Date && e.rating !== null && e.review?.startsWith("R"));
        cursor = p.nextCursor;
      } while (cursor);
      assert.deepEqual(got, refs.map((r) => r.tmdbId).reverse(), "newest change first");
      const byRating = unwrap(await lib.getList(C, "seen", { sort: "rating_desc" })).entries.map((e) => e.rating);
      assert.deepEqual(byRating, [3, 2, 2, 1, 1]);
      assert.equal(unwrap(await lib.getList(C, "watchlist")).entries.length, 1);
      assert.equal(unwrap(await lib.getList(C, "passed")).entries.length, 0);
    } finally {
      await db.delete(users).where(inArray(users.id, [C]));
    }
  });

  await check("getList filters with the deck's matchesFilters through a details lookup", async () => {
    const D = `itest-d-${runId}`;
    await db.insert(users).values({ id: D, name: "Integration D", email: `${D}@example.invalid` });
    try {
      const sciFiOnNetflix = fresh("tv");
      const sciFiElsewhere = fresh("tv");
      const drama = fresh("movie");
      for (const ref of [sciFiOnNetflix, sciFiElsewhere, drama]) unwrap(await lib.watchlistTitle(D, ref, { now: tick() }));
      unwrap(await lib.updateUserSettings(D, { providerIds: [8] }));
      const meta = new Map([
        [sciFiOnNetflix.tmdbId, { genreIds: [10765], year: 2023, providerIds: [8] }],
        [sciFiElsewhere.tmdbId, { genreIds: [10765], year: 2023, providerIds: [337] }],
        [drama.tmdbId, { genreIds: [18], year: 2001, providerIds: [8] }],
      ]);
      let lookups = 0;
      const countries: (string | undefined)[] = [];
      const lookupDetails = async (refs: readonly TitleId[], context?: { country?: string }) => {
        lookups++;
        countries.push(context?.country);
        return new Map(
          refs.map((r) => [
            `${r.mediaType}:${r.tmdbId}`,
            { ...r, title: "x", popularity: 1, tmdbVoteAverage: 7, tmdbVoteCount: 10, ...meta.get(r.tmdbId)! },
          ]),
        );
      };
      const needs = await lib.getList(D, "watchlist", { filters: { genreIds: [10765] } });
      assert.deepEqual(needs, { ok: false, error: { code: "details_lookup_required" } });
      const page = unwrap(
        await lib.getList(D, "watchlist", { filters: { genreIds: [10765], era: { fromYear: 2020 }, onMyServices: true }, lookupDetails }),
      );
      assert.deepEqual(page.entries.map((e) => e.tmdbId), [sciFiOnNetflix.tmdbId]);
      assert.equal(page.entries[0]?.details?.year, 2023);
      assert.equal(lookups, 1, "one batched lookup");
      assert.deepEqual(countries, ["US"], "on my services passes the user's country to the lookup");
      const genreOnly = unwrap(await lib.getList(D, "watchlist", { filters: { genreIds: [10765] }, lookupDetails }));
      assert.equal(genreOnly.entries.length, 2);
      assert.deepEqual(countries, ["US", undefined], "no country without on my services");
      // A minimum IMDb rating asks the lookup for ratings, and keeps only the rows rated at or above it.
      const contexts: unknown[] = [];
      const ratedLookup = async (refs: readonly TitleId[], context?: { country?: string; imdbRatings?: boolean }) => {
        contexts.push(context);
        return new Map(
          refs.map((r) => [
            `${r.mediaType}:${r.tmdbId}`,
            {
              ...r,
              title: "x",
              popularity: 1,
              tmdbVoteAverage: 9,
              tmdbVoteCount: 10,
              ...meta.get(r.tmdbId)!,
              ...(r.tmdbId === sciFiOnNetflix.tmdbId ? { imdb: { rating: 8.1, votes: 5000 } } : {}),
            },
          ]),
        );
      };
      const rated = unwrap(await lib.getList(D, "watchlist", { filters: { minImdbRating: 7.5 }, lookupDetails: ratedLookup }));
      assert.deepEqual(rated.entries.map((e) => e.tmdbId), [sciFiOnNetflix.tmdbId]);
      assert.deepEqual(contexts, [{ imdbRatings: true }], "a minimum IMDb rating asks the lookup for ratings");
      const tvOnly = unwrap(await lib.getList(D, "watchlist", { filters: { mediaTypes: ["tv"] } }));
      assert.equal(tvOnly.entries.length, 2, "media type needs no lookup");
      unwrap(await lib.updateUserSettings(D, { providerIds: [] }));
      const noServices = unwrap(await lib.getList(D, "watchlist", { filters: { onMyServices: true }, lookupDetails }));
      assert.deepEqual(noServices, { status: "watchlist", entries: [], nextCursor: null });
      assert.equal(lookups, 2, "no services: nothing can match, so no lookup");
    } finally {
      await db.delete(users).where(inArray(users.id, [D]));
    }
  });

  await check("getList sorts the whole list by IMDb rating, year, or title, with a title missing a value last both ways", async () => {
    const E = `itest-e-${runId}`;
    await db.insert(users).values({ id: E, name: "Integration E", email: `${E}@example.invalid` });
    try {
      // Created in id order, so the newest change is the last one.
      const [high, low, tied, unrated, failed] = [fresh(), fresh(), fresh(), fresh(), fresh()];
      for (const ref of [high, low, tied, unrated, failed]) unwrap(await lib.watchlistTitle(E, ref, { now: tick() }));
      const meta = new Map<number, { title: string; year: number | null; imdb?: { rating: number; votes: number } }>([
        [high.tmdbId, { title: "Brazil", year: 1985, imdb: { rating: 8.1, votes: 9 } }],
        [low.tmdbId, { title: "alien", year: 1979, imdb: { rating: 6, votes: 9 } }],
        [tied.tmdbId, { title: "Élan", year: 1985, imdb: { rating: 8.1, votes: 9 } }],
        [unrated.tmdbId, { title: "Zardoz", year: null }],
        // `failed` is left out of every answer, as a TMDB lookup that failed for it would be.
      ]);
      const calls: { refs: number; context: unknown }[] = [];
      const lookupDetails = async (refs: readonly TitleId[], context?: { country?: string; imdbRatings?: boolean }) => {
        calls.push({ refs: refs.length, context });
        return new Map(
          refs
            .filter((r) => meta.has(r.tmdbId))
            .map((r) => [
              `${r.mediaType}:${r.tmdbId}`,
              { ...r, genreIds: [], popularity: 1, tmdbVoteAverage: 7, tmdbVoteCount: 10, ...meta.get(r.tmdbId)! },
            ]),
        );
      };
      const order = async (sort: ListSort, options: { limit?: number; filters?: DeckFilters } = {}) => {
        const got: number[] = [];
        let cursor: string | null = null;
        do {
          const page: Awaited<ReturnType<typeof lib.getList>> = await lib.getList(E, "watchlist", { ...options, sort, cursor, lookupDetails });
          const p = unwrap(page);
          got.push(...p.entries.map((e) => e.tmdbId));
          cursor = p.nextCursor;
        } while (cursor);
        return got;
      };
      const id = (...refs: TitleId[]) => refs.map((r) => r.tmdbId);

      assert.deepEqual(await lib.getList(E, "watchlist", { sort: "imdb_desc" }), { ok: false, error: { code: "details_lookup_required" } });
      assert.deepEqual(await order("imdb_desc"), id(high, tied, low, unrated, failed));
      assert.deepEqual(calls.at(-1), { refs: 5, context: { imdbRatings: true } }, "one lookup over the whole list, asking for IMDb ratings");
      assert.deepEqual(await order("imdb_asc"), id(low, high, tied, unrated, failed));
      assert.deepEqual(await order("year_desc"), id(high, tied, low, unrated, failed));
      assert.deepEqual(calls.at(-1), { refs: 5, context: undefined }, "a year sort reads no IMDb ratings");
      assert.deepEqual(await order("year_asc"), id(low, high, tied, unrated, failed));
      assert.deepEqual(await order("title_asc"), id(low, high, tied, unrated, failed));
      assert.deepEqual(await order("title_desc"), id(unrated, tied, high, low, failed));
      for (const sort of ["imdb_desc", "imdb_asc", "year_desc", "year_asc", "title_asc", "title_desc"] as const) {
        for (const limit of [1, 2]) {
          const before = calls.length;
          assert.deepEqual(await order(sort, { limit }), await order(sort), `${sort} paged by ${limit} neither repeats nor loses a row`);
          assert.ok(calls.slice(before).every((c) => c.refs === 5), "each page sorts the whole list");
        }
      }
      // With a filter: only the matching rows, in the sort's order.
      assert.deepEqual(await order("imdb_asc", { filters: { minImdbRating: 7 } }), id(high, tied));
      assert.deepEqual(await order("title_desc", { filters: { era: { toYear: 1980 } } }), id(low));
      // The default sort still looks up only the page it shows.
      const first = unwrap(await lib.getList(E, "watchlist", { limit: 2, lookupDetails }));
      assert.deepEqual(first.entries.map((e) => e.tmdbId), id(failed, unrated), "newest change first");
      assert.deepEqual(calls.at(-1), { refs: 2, context: undefined }, "the default sort looks up the page alone");
      // A cursor from one sort is refused under another.
      const imdbPage = unwrap(await lib.getList(E, "watchlist", { sort: "imdb_desc", limit: 1, lookupDetails }));
      const crossed = await lib.getList(E, "watchlist", { sort: "year_desc", cursor: imdbPage.nextCursor, lookupDetails });
      assert.equal(crossed.ok, false);
      // IMDb ratings that can't be read fail the IMDb sort, never sort every title last as unrated.
      const ratingsDown = async (refs: readonly TitleId[], context?: { country?: string; imdbRatings?: boolean }) => {
        if (context?.imdbRatings) throw new Error("IMDb ratings are not loaded");
        return lookupDetails(refs, context);
      };
      await assert.rejects(lib.getList(E, "watchlist", { sort: "imdb_desc", lookupDetails: ratingsDown }), /not loaded/);
      assert.deepEqual(unwrap(await lib.getList(E, "watchlist", { sort: "year_desc", lookupDetails: ratingsDown })).entries.length, 5, "a year sort reads no ratings, so it still loads");
    } finally {
      await db.delete(users).where(inArray(users.id, [E]));
    }
  });

  section("Settings");

  await check("getUserSettings creates the default row, update changes only the named fields", async () => {
    const s0 = unwrap(await lib.getUserSettings(A));
    assert.equal(s0.country, "US");
    assert.deepEqual(s0.providerIds, []);
    const s1 = unwrap(await lib.updateUserSettings(A, { country: "gb" }, { watchRegions }));
    assert.equal(s1.country, "GB");
    assert.deepEqual(s1.providerIds, []);
    const s2 = unwrap(await lib.updateUserSettings(A, { providerIds: [8, 337, 8] }));
    assert.equal(s2.country, "GB");
    assert.deepEqual(s2.providerIds, [8, 337]);
    assert.deepEqual(unwrap(await lib.getUserSettings(A)).providerIds, [8, 337]);
    const bad = await lib.updateUserSettings(A, { country: "Great Britain" });
    assert.equal(!bad.ok && bad.error.code, "invalid_settings");
  });

  await check("a country TMDB has no data for and too many services are refused, and nothing changes", async () => {
    const before = unwrap(await lib.getUserSettings(A));
    const zz = await lib.updateUserSettings(A, { country: "ZZ" }, { watchRegions });
    assert.deepEqual(zz, { ok: false, error: { code: "unknown_country", country: "ZZ" } });
    const many = Array.from({ length: lib.MAX_PROVIDER_IDS + 1 }, (_, i) => i + 1);
    const tooMany = await lib.updateUserSettings(A, { providerIds: many });
    assert.deepEqual(tooMany, { ok: false, error: { code: "too_many_services", max: lib.MAX_PROVIDER_IDS } });
    const after = unwrap(await lib.getUserSettings(A));
    assert.equal(after.country, before.country);
    assert.deepEqual(after.providerIds, before.providerIds);
  });

  await check("deck choice: default until saved, saved normalized, survives other settings writes, bad input changes nothing", async () => {
    const D = `itest-deck-choice-${runId}`;
    await db.insert(users).values({ id: D, name: "Integration Deck Choice", email: `${D}@example.invalid` });
    try {
      // No settings row yet: the read creates it and gives the default.
      assert.deepEqual(unwrap(await lib.getDeckChoice(D)), { mode: "blend", filters: { type: "all", genres: [], era: "any", minRating: "any", onMyServices: false } });
      const choice = { mode: "top_rated", filters: { type: "tv", genres: ["scifi", "nosuchgenre"], era: "recent", minRating: "7.5", onMyServices: true } };
      const saved = unwrap(await lib.saveDeckChoice(D, choice));
      assert.deepEqual(saved, { mode: "top_rated", filters: { type: "tv", genres: ["scifi"], era: "recent", minRating: "7.5", onMyServices: true } });
      assert.deepEqual(unwrap(await lib.getDeckChoice(D)), saved);
      // A settings change keeps the choice, and the choice keeps the settings.
      unwrap(await lib.updateUserSettings(D, { providerIds: [8] }));
      assert.deepEqual(unwrap(await lib.getDeckChoice(D)), saved);
      // One read gives both (Discover's page).
      const both = unwrap(await lib.getUserSettings(D));
      assert.deepEqual(both.providerIds, [8]);
      assert.deepEqual(both.deckChoice, saved);
      const bad = await lib.saveDeckChoice(D, { mode: "box_office", filters: {} });
      assert.equal(!bad.ok && bad.error.code, "invalid_settings");
      assert.deepEqual(unwrap(await lib.getDeckChoice(D)), saved);
      assert.deepEqual(await lib.saveDeckChoice(GHOST, saved), { ok: false, error: { code: "unknown_user" } });
    } finally {
      await db.delete(users).where(inArray(users.id, [D]));
    }
  });

  section("Lists tab rows");

  await check("getListRows: each list's rows, newest change first, with metadata or null fallbacks", async () => {
    const W = `itest-lists-${runId}`;
    await db.insert(users).values({ id: W, name: "Integration Lists", email: `${W}@example.invalid` });
    try {
      const known = fresh();
      const unknown = fresh("tv");
      const passed = fresh();
      const seen = fresh();
      unwrap(await lib.watchlistTitle(W, known, { now: tick() }));
      unwrap(await lib.watchlistTitle(W, unknown, { now: tick() }));
      unwrap(await lib.passTitle(W, passed, { now: tick() }));
      unwrap(await lib.markSeen(W, seen, { rating: 3.5, review: "Fine." }, { now: tick() }));
      const asked: string[][] = [];
      const lookup = async (refs: readonly TitleId[]) => {
        asked.push(refs.map((r) => `${r.mediaType}:${r.tmdbId}`));
        const key = `${known.mediaType}:${known.tmdbId}`;
        return new Map(
          refs.some((r) => r.mediaType === known.mediaType && r.tmdbId === known.tmdbId)
            ? [[key, { ...known, title: "Known", year: 2001, posterPath: "/p.jpg" } as never]]
            : [],
        );
      };
      const all = unwrap(await lists.getAllLists(W, { lookup }));
      assert.deepEqual(
        all.watchlist.rows.map((r) => [r.mediaType, r.tmdbId, r.title, r.year, r.posterUrl]),
        [
          [unknown.mediaType, unknown.tmdbId, null, null, null],
          [known.mediaType, known.tmdbId, "Known", 2001, "https://image.tmdb.org/t/p/w185/p.jpg"],
        ],
      );
      assert.deepEqual(all.passed.rows.map((r) => r.tmdbId), [passed.tmdbId]);
      assert.deepEqual(all.seen.rows.map((r) => [r.tmdbId, r.rating, r.review]), [[seen.tmdbId, 3.5, "Fine."]]);
      assert.equal(all.watchlist.nextCursor, null);
      assert.equal(asked.length, 3, "one lookup per non-empty list");

      // Watchlist to Seen, then Passed to Watchlist: each list reflects the move.
      unwrap(await lib.moveTitle(W, known, { from: "watchlist", to: "seen", rating: 4.5, review: "Great." }, { now: tick() }));
      unwrap(await lib.moveTitle(W, passed, { from: "passed", to: "watchlist" }, { now: tick() }));
      const after = unwrap(await lists.getAllLists(W, { lookup }));
      assert.deepEqual(after.watchlist.rows.map((r) => r.tmdbId), [passed.tmdbId, unknown.tmdbId]);
      assert.deepEqual(after.seen.rows.map((r) => [r.tmdbId, r.rating, r.review, r.title]), [
        [known.tmdbId, 4.5, "Great.", "Known"],
        [seen.tmdbId, 3.5, "Fine.", null],
      ]);
      assert.deepEqual(after.passed.rows, []);
    } finally {
      await db.delete(users).where(inArray(users.id, [W]));
    }
  });

  await check("getListRows pages at LISTS_PAGE_SIZE and follows the cursor", async () => {
    const P = `itest-paging-${runId}`;
    await db.insert(users).values({ id: P, name: "Integration Paging", email: `${P}@example.invalid` });
    try {
      const total = lists.LISTS_PAGE_SIZE + 3;
      for (let i = 0; i < total; i++) unwrap(await lib.passTitle(P, fresh(), { now: tick() }));
      const lookup = async () => new Map();
      const first = unwrap(await lists.getListRows(P, "passed", { lookup }));
      assert.equal(first.rows.length, lists.LISTS_PAGE_SIZE);
      assert.notEqual(first.nextCursor, null);
      const second = unwrap(await lists.getListRows(P, "passed", { lookup, cursor: first.nextCursor }));
      assert.equal(second.rows.length, 3);
      assert.equal(second.nextCursor, null);
      const ids = new Set([...first.rows, ...second.rows].map((r) => r.tmdbId));
      assert.equal(ids.size, total, "no row repeats across pages");
    } finally {
      await db.delete(users).where(inArray(users.id, [P]));
    }
  });

  await check("PostgresCacheStore.getMany reads many keys in one statement; missing keys are absent", async () => {
    const store = new PostgresCacheStore();
    const k1 = `itest:${runId}:one`;
    const k2 = `itest:${runId}:two`;
    const expires = new Date(Date.UTC(2030, 0, 1));
    try {
      await store.set(k1, { n: 1 }, expires);
      await store.set(k2, { n: 2 }, expires);
      const got = await store.getMany([k1, k2, `itest:${runId}:missing`, k1]);
      assert.deepEqual([...got.keys()].sort(), [k1, k2]);
      assert.deepEqual(got.get(k2), { data: { n: 2 }, expiresAt: expires });
      assert.equal((await store.getMany([])).size, 0);
    } finally {
      await db.execute(sql`delete from tmdb_cache where key in (${k1}, ${k2})`);
    }
  });

  await check("PostgresCacheStore.deleteExpiredBefore deletes rows expiring strictly before the cutoff, up to the limit", async () => {
    // The delete is table-wide, and potato_dev is shared: another test:db run
    // at the same time (or a killed run's leftovers) has rows below the same
    // cutoff, and either run may delete the other's. So the checks are on this
    // run's own keys and on bounds that hold whoever deletes what, never on
    // exact table-wide counts.
    const store = new PostgresCacheStore();
    const key = (name: string) => `itest:${runId}:purge-${name}`;
    const cutoff = new Date(Date.UTC(2001, 0, 1));
    const old = [key("old-1"), key("old-2"), key("old-3")];
    const kept: [string, Date][] = [
      [key("at-cutoff"), cutoff],
      [key("after-cutoff"), new Date(Date.UTC(2001, 0, 2))],
      [key("fresh"), new Date(Date.UTC(2030, 0, 1))],
    ];
    const present = async (keys: string[]) => [...(await store.getMany(keys)).keys()].sort();
    try {
      const writeOld = () => Promise.all(old.map((k, i) => store.set(k, { k }, new Date(Date.UTC(2000, 0, i + 1)))));
      await writeOld();
      for (const [k, expires] of kept) await store.set(k, { k }, expires);

      // The driver's count is real: with a limit of 1 and an eligible row
      // present, it is exactly 1. A count of 0 has two innocent causes on the
      // shared database: another run emptied the eligible set first, or another
      // run's delete picked the same oldest row in the same instant and won it
      // (every run's oldest row has the same expiry, issue 169). So retry a few
      // times after a short random pause, writing this run's old rows again if
      // they are all gone. A count that stays 0 through every try, with rows
      // eligible each time, means the count is wrong.
      let first = await store.deleteExpiredBefore(cutoff, 1);
      for (let retry = 0; retry < 5 && first === 0; retry++) {
        await new Promise((resolve) => setTimeout(resolve, 10 + Math.random() * 40));
        if ((await present(old)).length === 0) await writeOld();
        first = await store.deleteExpiredBefore(cutoff, 1);
      }
      assert.equal(first, 1, "limit 1 with eligible rows present deletes exactly 1, and says so");

      // Drain the rest. Each run stays within its limit.
      for (let i = 0; i < 100; i++) {
        const n = await store.deleteExpiredBefore(cutoff, 10);
        assert.ok(n >= 0 && n <= 10, `a run deletes at most its limit (got ${n})`);
        if (n === 0) break;
      }
      assert.deepEqual(await present(old), [], "every row of this run expiring before the cutoff is gone");
      assert.deepEqual(await present(kept.map(([k]) => k)), kept.map(([k]) => k).sort(), "the row at the cutoff, after it and the fresh one all stay");
    } finally {
      await db.execute(sql`delete from tmdb_cache where key like ${`itest:${runId}:purge-%`}`);
    }
  });

  section("Unknown users and bad input");

  await check("writes for a user id with no users row return unknown_user", async () => {
    assert.deepEqual(await lib.watchlistTitle(GHOST, fresh()), { ok: false, error: { code: "unknown_user" } });
    assert.deepEqual(await lib.getUserSettings(GHOST), { ok: false, error: { code: "unknown_user" } });
    assert.deepEqual(await lib.updateUserSettings(GHOST, { country: "US" }, { watchRegions }), { ok: false, error: { code: "unknown_user" } });
  });

  await check("a bad title or user id is a typed error before any query", async () => {
    const r1 = await lib.passTitle(A, { mediaType: "film", tmdbId: 1 } as never);
    assert.equal(!r1.ok && r1.error.code, "invalid_title");
    const r2 = await lib.passTitle("", fresh());
    assert.equal(!r2.ok && r2.error.code, "invalid_user");
    const r3 = await lib.passTitle(A, { mediaType: "movie", tmdbId: 3_000_000_000 });
    assert.equal(!r3.ok && r3.error.code, "invalid_title");
    const r4 = await lib.getTitleState(A, { mediaType: "tv", tmdbId: 2_147_483_648 });
    assert.equal(!r4.ok && r4.error.code, "invalid_title");
  });

  await check("malformed list options and filters are invalid_list_query, not a throw", async () => {
    const bad: unknown[] = [
      "not an object",
      { filters: "x" },
      { filters: { mediaTypes: "movie" } },
      { filters: { genreIds: ["18"] } },
      { filters: { era: 2020 } },
      { filters: { era: { fromYear: "2020" } } },
      { filters: { onMyServices: "yes" } },
      { lookupDetails: "not a function" },
    ];
    for (const options of bad) {
      const r = await lib.getList(A, "watchlist", options as never);
      assert.equal(!r.ok && r.error.code, "invalid_list_query", JSON.stringify(options));
    }
    assert.equal((await lib.getList(A, "watchlist", null)).ok, true);
  });

  await check("a country that only becomes two ASCII letters when uppercased is invalid_settings", async () => {
    for (const country of ["ß", "ıt"]) {
      const r = await lib.updateUserSettings(A, { country });
      assert.equal(!r.ok && r.error.code, "invalid_settings", country);
    }
  });

  return {
    users: [
      { id: A, name: "Integration A", email: `${A}@example.invalid` },
      { id: B, name: "Integration B", email: `${B}@example.invalid` },
    ],
    checks,
  };
}

/**
 * Runs every check against potato_dev. It reads the URL from
 * .env.development.local alone (Bun's automatic .env loading is off, since
 * .env.local points at production), refuses any URL whose database is not
 * potato_dev, and checks current_database() over the same connection before
 * writing anything. It creates two throwaway users and deletes them at the
 * end (their rows cascade).
 */
async function main() {
  const REQUIRED_DATABASE = "potato_dev";
  const env = parseEnv(readFileSync(".env.development.local", "utf8"));
  const url = env.DATABASE_URL;
  if (!url) throw new Error(".env.development.local has no DATABASE_URL");
  const database = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
  if (database !== REQUIRED_DATABASE) {
    console.error(`Refusing to run: expected database "${REQUIRED_DATABASE}", found "${database}".`);
    process.exit(1);
  }
  process.env.DATABASE_URL = url;

  const db = getDb();
  const [{ current_database: live }] = (await db.execute(sql`select current_database()`)).rows as [{ current_database: string }];
  if (live !== REQUIRED_DATABASE) {
    console.error(`Refusing to run: connected to "${live}", not "${REQUIRED_DATABASE}".`);
    process.exit(1);
  }
  console.log(`Connected to ${live}.`);

  const list = await libraryChecks(db);
  const ids = list.users.map((u) => u.id);
  let failed = 0;
  let section = "";
  await db.insert(users).values(list.users);
  try {
    for (const check of list.checks) {
      if (check.section !== section) console.log((section = check.section));
      try {
        await check.run();
        console.log(`  pass  ${check.name}`);
      } catch (error) {
        failed++;
        console.log(`  FAIL  ${check.name}\n        ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  } finally {
    await db.delete(users).where(inArray(users.id, ids));
    const left = await db.execute(sql`select count(*)::int as n from title_status where user_id in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`);
    console.log(`Cleaned up test users (title_status rows left: ${(left.rows[0] as { n: number }).n}).`);
  }
  console.log(`\n${list.checks.length - failed} passed, ${failed} failed.`);
  process.exit(failed ? 1 : 0);
}

if (import.meta.main) await main();
