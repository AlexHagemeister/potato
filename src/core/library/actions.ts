// The writes behind the four card buttons and the Lists tab (CLAUDE.md rules
// 2 and 3, VISION invariants 2, 3, and 7). Each function takes the user id
// explicitly: the app layer resolves the session, so the UI, the API, and a
// future AI connection all call the same code.
//
// Each write is a single SQL statement (built by withPrevious). Its first CTE
// reads the row as it was and the next one writes, and both see the same
// snapshot, so the previous state comes back atomically with no transaction
// (the Neon HTTP driver has none). The read takes no row lock: a lock taken in
// the same statement as the write depends on which CTE the planner runs
// first. So when two writes on the same user's same title overlap (two
// devices tapping the same title within the few milliseconds one statement
// takes), the one that lands second can return a stale `previous`: the row
// both statements first saw, not the row the other write left and this one
// replaced.
//
// Undo never discards a change made after its action: restoreTitleState is a
// compare-and-set that refuses to touch a row that is no longer the action's
// `current`. (The one gap is a removal undone twice, issue 193: see
// restoreTitleState.) It does not repair a stale `previous`. Undoing the second of two
// overlapping writes puts back the row from before both, so the first write's
// change, which the second had already replaced, stays lost (issue 22).
//
// A write made from a Discover card (options.deck) also logs the sort to
// deck_sort_events, as one more CTE of the same statement (issue 284), and an
// Undo deletes what it logged the same way. The log can't disagree with
// title_status: it lands exactly when the write does.
//
// Timestamps come from the caller's clock (`now`), at millisecond precision,
// so a state read back into JavaScript matches the stored value exactly. That
// is what lets undo compare updated_at.

import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/db/client";
import { rowVisible } from "../deck/build-deck";
import { FOREIGN_KEY_VIOLATION, pgErrorCode } from "../pg-error";
import { fail, ok, validateUserId, type Result } from "../result";
import type { TitleId, TitleStatus } from "../types";
import { getTitleState } from "./queries";
import { recordFromJson } from "./rows";
import {
  cardGuardFor,
  columnsFor,
  planMove,
  planRatingReviewPatch,
  planShownRatingReview,
  REPLACEABLE,
  seenRefused,
  type CardGuard,
  type CardIntent,
  type StatusColumns,
} from "./transitions";
import {
  NEW_REVIEW_VISIBILITY,
  type ActionOptions,
  type ActionOutcome,
  type DeckOptions,
  type DeckSortContext,
  type MoveRequest,
  type RatingReviewPatch,
  type ShownRatingReview,
  type SortOptions,
  type TitleRecord,
  type UndoInput,
} from "./types";
import { parseTitleRecord, validateDeckContext, validateTitleRef } from "./validate";

type Outcome = Result<ActionOutcome>;

const iso = (d: Date | null) => (d === null ? null : d.toISOString());

function pk(userId: string, ref: TitleId): SQL {
  return sql`user_id = ${userId} and media_type = ${ref.mediaType} and tmdb_id = ${ref.tmdbId}`;
}

/**
 * Runs one write as a single statement that also returns the row as it was.
 * `write` is an insert, update, or delete on this title's row, ending in
 * `returning *`. Returns the row before (`before`) and what the write
 * returned (`written`, null when it touched no row).
 *
 * `also` is one more data-modifying CTE, written to run only when `up` returned
 * a row (logDeckSort, unlogDeckSorts). It is part of the same statement, so it
 * lands exactly when the write does: a write that fails or is refused leaves
 * it undone too. Postgres runs a data-modifying CTE whether or not the final
 * select reads it.
 */
async function withPrevious(
  userId: string,
  ref: TitleId,
  write: SQL,
  also: SQL | null = null,
): Promise<{ before: TitleRecord | null; written: TitleRecord | null }> {
  const result = await getDb().execute(sql`
    with prev as (
      select * from title_status where ${pk(userId, ref)}
    ), up as (
      ${write}
    )${also === null ? sql`` : sql`, also as (
      ${also}
    )`}
    select (select row_to_json(prev) from prev) as previous,
           (select row_to_json(up) from up) as current`);
  const row = (result.rows[0] ?? {}) as { previous?: unknown; current?: unknown };
  return { before: recordFromJson(row.previous), written: recordFromJson(row.current) };
}

/** Turns a foreign-key violation on user_id into a typed error. Anything else is rethrown. */
async function guardUser(write: () => Promise<Outcome>): Promise<Outcome> {
  try {
    return await write();
  } catch (error) {
    if (pgErrorCode(error) === FOREIGN_KEY_VIOLATION) return fail({ code: "unknown_user" });
    throw error;
  }
}

function checkIds(userId: unknown, ref: unknown): Result<{ userId: string; ref: TitleId }> {
  const u = validateUserId(userId);
  if (!u.ok) return u;
  const r = validateTitleRef(ref);
  if (!r.ok) return r;
  return ok({ userId: u.value, ref: r.value });
}

/** The typed error for a guarded write that changed nothing: the row is gone, or somewhere else. */
function conflict(before: TitleRecord | null, expected: TitleRecord["status"][]): Outcome {
  if (!before) return fail({ code: "not_found" });
  return fail({ code: "wrong_state", status: before.status, expected });
}

/**
 * The row to word a refusal from: the title's row as it is now, read once
 * more after the write changed nothing (issue 172). The statement's snapshot
 * (`before`) is the row it first saw, and another write may have landed
 * between that snapshot and the guarded write, so a refusal worded from it
 * can name where the title was, not where it is (an undo of a rating edit
 * that overlaps a removal would say stale_value for a title on no list).
 *
 * The refusal is already the answer, so a failed read never turns it into an
 * outage: it falls back to the snapshot, the wording before this read
 * existed, and logs that it did (with no user id, title, or row in the line,
 * only the error), as the core logs a dependency it works around. The read
 * changes nothing.
 */
async function rowNow(userId: string, ref: TitleId, before: TitleRecord | null): Promise<TitleRecord | null> {
  try {
    const now = await getTitleState(userId, ref);
    if (now.ok) return now.value;
    console.warn(`library: refusal re-read was refused (${now.error.code}), worded from the snapshot`);
    return before;
  } catch (err) {
    console.warn("library: refusal re-read failed, worded from the snapshot:", err);
    return before;
  }
}

/**
 * A SQL condition: the row's status is one of `allowed`. An empty set allows
 * no existing row at all (only a title on no list), since `in ()` is not SQL.
 */
function statusIn(column: SQL, allowed: readonly TitleStatus[]): SQL {
  if (allowed.length === 0) return sql`false`;
  const list = sql.join(
    allowed.map((s) => sql`${s}`),
    sql`, `,
  );
  return sql`${column} in (${list})`;
}

/**
 * The SQL twin of a card guard: which existing row (`t`) the write may
 * replace. `on_no_list` is the deck's hiding rule (rowVisible) for a row that
 * exists: only a Skip whose return time is `now` or earlier. The integration
 * checks compare it with rowVisible row by row.
 */
function guardSql(guard: CardGuard, now: Date): SQL {
  return guard === "on_no_list"
    ? sql`t.status = 'skipped' and t.skip_until <= ${now.toISOString()}`
    : statusIn(sql`t.status`, REPLACEABLE);
}

/**
 * One upsert under the composite primary key. A title has one row per user,
 * so writing a status moves the title off whatever list it was on (VISION
 * invariant 3). created_at keeps the first time the user acted on the title.
 * A write to Seen sets the review's visibility (StatusColumns.reviewVisibility).
 * Any other write leaves it: a new row takes the column's default.
 *
 * It changes an existing row only while the card guard allows that row.
 * Otherwise it writes nothing and returns no row. The condition sits in ON
 * CONFLICT DO UPDATE, which Postgres checks against the row it has locked, so
 * it holds even against a write landing at the same instant.
 */
function upsertWrite(userId: string, ref: TitleId, c: StatusColumns, now: Date, cardGuard: CardGuard): SQL {
  const guard = sql`where ${guardSql(cardGuard, now)}`;
  return sql`
    insert into title_status as t
      (user_id, media_type, tmdb_id, status, rating, review, review_visibility, skip_until, created_at, updated_at)
    values
      (${userId}, ${ref.mediaType}, ${ref.tmdbId}, ${c.status}, ${c.rating}, ${c.review},
       ${c.reviewVisibility === null ? sql`default` : sql`${c.reviewVisibility}`},
       ${iso(c.skipUntil)}, ${now.toISOString()}, ${now.toISOString()})
    on conflict (user_id, media_type, tmdb_id) do update set
      status = excluded.status,
      rating = excluded.rating,
      review = excluded.review,
      review_visibility = coalesce(${c.reviewVisibility}::text, t.review_visibility),
      skip_until = excluded.skip_until,
      updated_at = excluded.updated_at
    ${guard}
    returning t.*`;
}

/**
 * The refusal when an `on_no_list` guard holds (issue 83): the title is on a
 * list, or skipped until later, so the error names where it is. The guard
 * refused the row it locked, which is not always the row the statement's
 * snapshot saw: another write may have landed in between, moving the title to
 * another list or putting a row where there was none (issue 100). So one more
 * read finds where the title is now. If the row is gone or showable again by
 * then, the title changed again meanwhile: nothing was saved, and the result
 * is not_found, so the caller can try again.
 */
async function onNoListRefused(userId: string, ref: TitleId, now: Date): Promise<Outcome> {
  const row = await getTitleState(userId, ref);
  if (!row.ok) return row;
  if (row.value && !rowVisible(ref, row.value, now)) {
    return fail({ code: "wrong_state", status: row.value.status, expected: [] });
  }
  return fail({ code: "not_found" });
}

/**
 * The sort log's insert (issue 284): one deck_sort_events row for the row the write returned, with the deck context
 * the card came with. Its status and rating are the ones written, and sorted_at is the row's updated_at, the write's
 * own `now`. `from up` makes it insert nothing when the write wrote nothing. A retry of a sort that landed logs no
 * second row because the deck's guards refuse the retry (a Discover card's on-no-list guard, Seen it's refusal of a
 * Seen title), so nothing is written to log.
 */
function logDeckSort(deck: DeckSortContext): SQL {
  return sql`insert into deck_sort_events (user_id, media_type, tmdb_id, mode, source, status, rating, sorted_at)
    select user_id, media_type, tmdb_id, ${deck.mode}, ${deck.source}, status, rating, updated_at from up`;
}

/**
 * The sort log's side of an Undo (issue 284): deletes the deck_sort_events rows of the write being undone, only when
 * the restore wrote (`exists up`), so an Undo that is refused leaves the log as it was. Deleted rather than logged as
 * undone, so every row in the log is a sort that stood: a reader counts rows, with nothing to pair up.
 *
 * Which rows: this title's, stamped after the row the Undo puts back (`previous.updatedAt`) and no later than the row
 * it undoes (`current.updatedAt`). When there was no row before, from the moment `current` was created. A window,
 * not the one instant `current.updatedAt`, because a Seen it sheet's second Save is an edit: its Undo carries the
 * edit's updated_at, while the sort was logged at the first Save's. Any other row the user has for the title is
 * outside the window: an older sort is at or before `previous.updatedAt`, and a later write would have changed
 * `current`, so the Undo's compare-and-set would have refused. One gap, of the kind issue 22 names: when two writes
 * on one title land in the same millisecond (two devices at once) and the second is undone, the window is empty and
 * the undone sort stays logged.
 *
 * A second gap, for a caller no screen is today: a redo (an Undo's own result passed back as an Undo) of the Undo of
 * a removal. The removal's Undo puts the row back with its old created_at, so the redo arrives as `previous: null`
 * and that row, which is the same data, byte for byte, as the Undo of a Discover sort that created the row. The redo
 * then deletes the row's standing sort, while the removal itself left it logged. Matching created_at can't tell the
 * two apart, and telling them apart would take a marker on title_status for this one case. Should a screen ever offer
 * a redo, give the log its own Undo token rather than this window.
 */
function unlogDeckSorts(userId: string, ref: TitleId, previous: TitleRecord | null, current: TitleRecord): SQL {
  const from = previous
    ? sql`sorted_at > ${previous.updatedAt.toISOString()}`
    : sql`sorted_at >= ${current.createdAt.toISOString()}`;
  return sql`delete from deck_sort_events
    where ${pk(userId, ref)} and ${from} and sorted_at <= ${current.updatedAt.toISOString()}
      and exists (select 1 from up)`;
}

async function cardAction(
  userId: unknown,
  ref: unknown,
  intent: CardIntent,
  options: SortOptions | undefined,
): Promise<Outcome> {
  const ids = checkIds(userId, ref);
  if (!ids.ok) return ids;
  const now = options?.now ?? new Date();
  const columns = columnsFor(intent, now);
  if (!columns.ok) return columns;
  // A bad deck context never costs the user their save (issue 284): the sort saves with no log entry, and the reason
  // goes to the server log so a client sending bad contexts shows up there.
  const deck = validateDeckContext(options?.deck);
  if (!deck.ok) console.error("library: deck context ignored, the sort saves with no log entry:", deck.problem);
  const { userId: u, ref: r } = ids.value;
  const guard = cardGuardFor(intent, options?.shownOnNoList);
  const log = deck.ok && deck.value !== null ? logDeckSort(deck.value) : null;
  return guardUser(async () => {
    const { before, written } = await withPrevious(u, r, upsertWrite(u, r, columns.value, now, guard), log);
    if (written) return ok({ previous: before, current: written });
    // No row back means the guard refused the row it locked. Under REPLACEABLE that can only be a Seen row.
    return guard === "on_no_list" ? onNoListRefused(u, r, now) : fail(seenRefused());
  });
}

/**
 * Pass: the title goes to the Passed list. A Seen title is left exactly as it
 * is and the result is wrong_state (REPLACEABLE, issues 43 and 74): a button
 * never erases a rating or review. Watchlist and Skip work the same way. To
 * take a Seen title off the Seen list, use removeRatingReview first.
 *
 * With `shownOnNoList: true` (a Discover card, issue 83), a title on any list,
 * or skipped until later, is left exactly as it is too, and the result is
 * wrong_state naming where it is.
 */
export function passTitle(userId: string, ref: TitleId, options: SortOptions = {}): Promise<Outcome> {
  return cardAction(userId, ref, { status: "passed" }, options);
}

/** Watchlist: the title goes to the Watchlist. It refuses as passTitle does. */
export function watchlistTitle(userId: string, ref: TitleId, options: SortOptions = {}): Promise<Outcome> {
  return cardAction(userId, ref, { status: "watchlist" }, options);
}

/**
 * Skip: no list. The title returns to the deck SKIP_DAYS from now (VISION
 * invariant 1). It refuses as passTitle does.
 */
export function skipTitle(userId: string, ref: TitleId, options: SortOptions = {}): Promise<Outcome> {
  return cardAction(userId, ref, { status: "skipped" }, options);
}

/**
 * Seen it: the title goes to the Seen list with this rating (required) and an
 * optional review (left out, null, or blank means none). It moves a title
 * that is on no list or on another list (REPLACEABLE). A title already
 * Seen is left exactly as it is and the result is wrong_state, because its
 * review may have been written elsewhere (another device, the AI connection)
 * and the caller has not shown it. To change a Seen title's rating or
 * review, use updateRatingReview.
 */
export function markSeen(
  userId: string,
  ref: TitleId,
  input: { rating: number; review?: string | null },
  options: ActionOptions & DeckOptions = {},
): Promise<Outcome> {
  // Seen it ignores shownOnNoList (cardGuardFor): from any card it moves a title off another list.
  return cardAction(userId, ref, { status: "seen", rating: input?.rating, review: input?.review }, options);
}

/**
 * Runs an UPDATE guarded on the row's status and turns "no row changed" into not_found or wrong_state, worded from
 * the row as it is now (rowNow). If the title left `expected` and came back to it between the statement and that
 * read, the result is wrong_state with `expected` as its status: true of the row now, and trying again would work.
 */
async function guardedUpdate(userId: string, ref: TitleId, expected: TitleRecord["status"], set: SQL): Promise<Outcome> {
  const { before, written } = await withPrevious(
    userId,
    ref,
    sql`update title_status set ${set} where ${pk(userId, ref)} and status = ${expected} returning *`,
  );
  return written ? ok({ previous: before, current: written }) : conflict(await rowNow(userId, ref, before), [expected]);
}

/** A SQL condition: the row is Seen with exactly the rating and review the caller showed, compared as stored. */
function seenAsShown(shown: { rating: number; review: string | null }): SQL {
  return sql`status = 'seen' and rating = ${shown.rating} and review is not distinct from ${shown.review}::text`;
}

/**
 * The refusal when a write guarded by seenAsShown changed nothing, worded
 * from the row as it is now (rowNow). Still Seen means the rating or review
 * is not the one shown, or was not when the write ran: say that
 * (stale_value), not "wrong state". Gone or on another list since is
 * not_found or wrong_state.
 */
async function shownRefused(userId: string, ref: TitleId, before: TitleRecord | null): Promise<Outcome> {
  const row = await rowNow(userId, ref, before);
  if (row?.status === "seen") return fail({ code: "stale_value", status: "seen" });
  return conflict(row, ["seen"]);
}

/**
 * Edits the rating, the review, or both, on a Seen title, at any time (VISION:
 * Your lists). An absent field stays as it is. A null or blank review clears it.
 *
 * `shown` is the rating and review the caller showed the user when they began
 * the edit (issue 103). The edit goes ahead only while the row is Seen with
 * exactly that rating and review, compared as stored (the review is not
 * trimmed). If either changed since (another device, the AI connection),
 * nothing changes and the result is stale_value. If the title is no longer
 * Seen, the result is wrong_state, or not_found when it is on no list. So an
 * edit never overwrites a rating or review the user did not see. The check is
 * the same one removeRatingReview makes.
 *
 * The review's visibility stays as it is, with one exception: a review
 * written on a row that had none is a new review, so it takes
 * NEW_REVIEW_VISIBILITY. Changing the words of a review, changing the rating,
 * or clearing the review never changes who may read it (issue 229).
 */
export async function updateRatingReview(
  userId: string,
  ref: TitleId,
  patch: RatingReviewPatch,
  shown: ShownRatingReview,
  options: ActionOptions = {},
): Promise<Outcome> {
  const ids = checkIds(userId, ref);
  if (!ids.ok) return ids;
  const planned = planRatingReviewPatch(patch);
  if (!planned.ok) return planned;
  const was = planShownRatingReview(shown);
  if (!was.ok) return was;
  const now = options.now ?? new Date();
  const sets: SQL[] = [];
  if (planned.value.rating !== undefined) sets.push(sql`rating = ${planned.value.rating}`);
  if ("review" in planned.value) sets.push(sql`review = ${planned.value.review ?? null}`);
  // In SET, `review` on the right is the row's review before this write.
  if (typeof planned.value.review === "string") {
    sets.push(sql`review_visibility = case when review is null then ${NEW_REVIEW_VISIBILITY} else review_visibility end`);
  }
  sets.push(sql`updated_at = ${now.toISOString()}`);
  const { userId: u, ref: r } = ids.value;
  const { before, written } = await withPrevious(
    u,
    r,
    sql`update title_status set ${sql.join(sets, sql`, `)} where ${pk(u, r)} and ${seenAsShown(was.value)} returning *`,
  );
  return written ? ok({ previous: before, current: written }) : shownRefused(u, r, before);
}

/**
 * A Lists-tab move: Watchlist to Seen (with a rating), or Passed to Watchlist.
 * The title must be on the `from` list now. Otherwise nothing changes and the
 * result says where it is (wrong_state) or that it is on no list (not_found).
 */
export async function moveTitle(
  userId: string,
  ref: TitleId,
  move: MoveRequest,
  options: ActionOptions = {},
): Promise<Outcome> {
  const ids = checkIds(userId, ref);
  if (!ids.ok) return ids;
  const planned = planMove(move);
  if (!planned.ok) return planned;
  const now = options.now ?? new Date();
  const c = planned.value.columns;
  const set = sql`status = ${c.status}, rating = ${c.rating}, review = ${c.review},
    review_visibility = coalesce(${c.reviewVisibility}::text, review_visibility),
    skip_until = ${iso(c.skipUntil)}, updated_at = ${now.toISOString()}`;
  return guardedUpdate(ids.value.userId, ids.value.ref, planned.value.from, set);
}

/**
 * Deletes the row, so the title is on no list and can come back to the deck.
 * Removing a title with no row is not an error: `previous` is null.
 *
 * A Seen title is left exactly as it is and the result is wrong_state
 * (REPLACEABLE): deleting its row would erase a rating and review the caller
 * never named. removeRatingReview is the way to take a Seen title off the
 * Seen list.
 */
export async function removeTitle(userId: string, ref: TitleId): Promise<Outcome> {
  const ids = checkIds(userId, ref);
  if (!ids.ok) return ids;
  const { userId: u, ref: r } = ids.value;
  const { before, written: deleted } = await withPrevious(
    u,
    r,
    sql`delete from title_status where ${pk(u, r)} and ${statusIn(sql`status`, REPLACEABLE)} returning *`,
  );
  if (!deleted && before) {
    // Nothing deleted, though the snapshot had a row. Either the guard refused a Seen row, or the row changed
    // between the snapshot and the delete: marked Seen (refused too) or deleted (already removed).
    if (before.status === "seen") return fail(seenRefused());
    const now = await getTitleState(u, r);
    if (!now.ok) return now;
    if (now.value?.status === "seen") return fail(seenRefused());
  }
  return ok({ previous: deleted, current: null });
}

/**
 * Removes a Seen title's rating and review, the one deliberate way to take a
 * title off the Seen list other than undoing the action that put it there
 * (Alex's ruling on issue 43, VISION invariants 6 and
 * 7). The row is deleted, so the title is on no list: it can come back to the
 * deck, and any card button sorts it from there.
 *
 * `shown` is the rating and review the caller showed the user before they
 * chose to remove them. The delete goes ahead only while the row is Seen with
 * exactly that rating and review, compared as stored (the review is not
 * trimmed). If either changed since (another device, the AI connection),
 * nothing changes and the result is stale_value. If the title is no longer
 * Seen, the result is wrong_state, or not_found when it is on no list. So a
 * removal never erases a rating or review the user did not see. Undo can also
 * take a title off the Seen list, under the same check (restoreTitleState).
 *
 * Undo (restoreTitleState) puts the row back exactly.
 */
export async function removeRatingReview(userId: string, ref: TitleId, shown: ShownRatingReview): Promise<Outcome> {
  const ids = checkIds(userId, ref);
  if (!ids.ok) return ids;
  const planned = planShownRatingReview(shown);
  if (!planned.ok) return planned;
  const { userId: u, ref: r } = ids.value;
  const { before, written: deleted } = await withPrevious(
    u,
    r,
    sql`delete from title_status where ${pk(u, r)} and ${seenAsShown(planned.value)} returning *`,
  );
  return deleted ? ok({ previous: deleted, current: null }) : shownRefused(u, r, before);
}

/** Parses one side of an undo input. Null stays null. `now` is the server's clock, which bounds the state's dates. */
function parseSide(input: unknown, ref: TitleId, now: Date): Result<TitleRecord | null> {
  return input === null ? ok(null) : parseTitleRecord(input, ref, now);
}

/**
 * Undo (VISION invariant 2). Takes the outcome an action returned (possibly
 * after a trip through JSON) and puts the row back to its `previous`,
 * timestamps included, or deletes it when `previous` is null.
 *
 * It is a compare-and-set: it changes the row only while the row is still the
 * outcome's `current` (same status and updated_at, or still absent when
 * `current` is null). When `current` is Seen, the row must also still hold
 * exactly its rating and review, so an undo built by hand can't take a title
 * off the Seen list without naming what it erases (issue 43). If the title
 * changed since (another device, a later edit, the AI connection), nothing
 * changes and the result is wrong_state (the row is somewhere else),
 * stale_value (`current` is Seen and the row is still Seen, but edited since
 * or holding another rating or review: issue 94), or not_found (the row is
 * gone). So a stale undo never discards a newer change, with one gap: the
 * undo of a removal. Its `current` is null, so there is no updated_at to
 * compare, and the only check is that no row exists now. An undo of a removal
 * that landed, sent again after the title was removed again elsewhere, puts
 * the row back a second time (issue 193, open). Each refusal is worded from
 * the row as it is now, not the statement's snapshot (issue 172).
 *
 * Each state's dates must be ones an action could have returned: a Date or a
 * string with an explicit offset that names a real day and time (issue 172),
 * no earlier than UNDO_DATE_FLOOR and no later than a little past the
 * server's clock (validate.ts, issues 22 and 27). Anything else is
 * invalid_snapshot, with a message naming the field and the rule, and nothing
 * changes.
 *
 * The result is itself an outcome, so passing it back redoes the action.
 *
 * An Undo that writes also deletes the sort log's rows of the write it undoes
 * (unlogDeckSorts, issue 284), in the same statement, so an undone Discover
 * sort is not counted. A redo (the result passed back) does not log the sort
 * again: it is not a sort made from a Discover card.
 */
export async function restoreTitleState(userId: string, ref: TitleId, undo: UndoInput): Promise<Outcome> {
  const ids = checkIds(userId, ref);
  if (!ids.ok) return ids;
  const { userId: u, ref: r } = ids.value;
  if (typeof undo !== "object" || undo === null || !("previous" in undo) || !("current" in undo)) {
    return fail({ code: "invalid_snapshot", message: "undo needs the action's previous and current states" });
  }
  // The server's own clock, never one the caller passes: it bounds the dates the caller's states may carry.
  const now = new Date();
  const parsedPrevious = parseSide(undo.previous, r, now);
  if (!parsedPrevious.ok) return parsedPrevious;
  const parsedCurrent = parseSide(undo.current, r, now);
  if (!parsedCurrent.ok) return parsedCurrent;
  const p = parsedPrevious.value;
  const c = parsedCurrent.value;

  // The action made no change (removing a title that had no row): nothing to undo.
  if (!p && !c) return ok({ previous: null, current: null });

  // Only the row the action left behind may be changed. A Seen row must also still hold the exact rating and
  // review the action returned, so an undo input built by hand can't erase ones the caller never named (issue 43).
  const isCurrent = c
    ? c.status === "seen"
      ? sql`status = 'seen' and updated_at = ${c.updatedAt.toISOString()}
            and rating = ${c.rating} and review is not distinct from ${c.review}::text`
      : sql`status = ${c.status} and updated_at = ${c.updatedAt.toISOString()}`
    : null;
  /**
   * The refusal when the row is no longer the action's `current`, worded from the row as it is now (rowNow, issue
   * 172). Still Seen, as `current` was, means the row was edited since or holds another rating or review:
   * stale_value, as shownRefused says it (issue 94).
   */
  const refused = async (before: TitleRecord | null, current: TitleRecord): Promise<Outcome> => {
    const row = await rowNow(u, r, before);
    return row?.status === "seen" && current.status === "seen"
      ? fail({ code: "stale_value", status: "seen" })
      : conflict(row, [current.status]);
  };

  return guardUser(async () => {
    if (!p && c && isCurrent) {
      // The action created the row: delete it, if it is still that row.
      const { before, written } = await withPrevious(
        u,
        r,
        sql`delete from title_status where ${pk(u, r)} and ${isCurrent} returning *`,
        unlogDeckSorts(u, r, null, c),
      );
      return written ? ok({ previous: written, current: null }) : refused(before, c);
    }

    if (p && !c) {
      // The action removed the row: put it back, if nothing has taken its place.
      const { before, written } = await withPrevious(
        u,
        r,
        sql`insert into title_status
              (user_id, media_type, tmdb_id, status, rating, review, review_visibility,
               skip_until, created_at, updated_at)
            values
              (${u}, ${r.mediaType}, ${r.tmdbId}, ${p.status}, ${p.rating}, ${p.review}, ${p.reviewVisibility},
               ${iso(p.skipUntil)}, ${p.createdAt.toISOString()}, ${p.updatedAt.toISOString()})
            on conflict (user_id, media_type, tmdb_id) do nothing
            returning *`,
      );
      // Refused: a row was there when the insert ran. Word it from the row now, so one that moved says where it is.
      // If that blocking row was removed again before the re-read, the answer is not_found: the title is on no
      // list, which is the state this undo needs, so trying the same undo again works (and puts the row back).
      return written ? ok({ previous: null, current: written }) : conflict(await rowNow(u, r, before), []);
    }

    // The action changed the row: set every column back, if it is still that row.
    const prior = p!;
    const { before, written } = await withPrevious(
      u,
      r,
      sql`update title_status set
            status = ${prior.status},
            rating = ${prior.rating},
            review = ${prior.review},
            review_visibility = ${prior.reviewVisibility},
            skip_until = ${iso(prior.skipUntil)},
            created_at = ${prior.createdAt.toISOString()},
            updated_at = ${prior.updatedAt.toISOString()}
          where ${pk(u, r)} and ${isCurrent}
          returning *`,
      unlogDeckSorts(u, r, prior, c!),
    );
    return written ? ok({ previous: before, current: written }) : refused(before, c!);
  });
}
