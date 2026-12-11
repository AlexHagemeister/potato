// Pure input checks. The database enforces the same rules with CHECK
// constraints. Checking here too turns bad input into a typed error the
// caller can show, instead of a constraint violation.

import { REVIEW_VISIBILITIES, TITLE_STATUSES } from "@/db/constants";
import { fail, ok, type Result } from "../result";
import { titleIdError, type TitleId } from "../title-id";
import { DISCOVERY_MODES, type TitleStatus } from "../types";
import {
  RATING_MAX,
  RATING_MIN,
  REVIEW_MAX_LENGTH,
  type DeckSortContext,
  type ReviewVisibility,
  type TitleRecord,
} from "./types";

/** True for 0.5 to 10 in half steps, the scale title_status_rating_scale_check enforces. */
export function isValidRating(rating: unknown): rating is number {
  return (
    typeof rating === "number" &&
    Number.isFinite(rating) &&
    rating >= RATING_MIN &&
    rating <= RATING_MAX &&
    Number.isInteger(rating * 2)
  );
}

export function validateRating(rating: unknown): Result<number> {
  return isValidRating(rating) ? ok(rating) : fail({ code: "invalid_rating", rating });
}

/** Why review text cannot be stored, or null when it can. */
function reviewTextError(review: string): string | null {
  if (review.length > REVIEW_MAX_LENGTH) return `review is longer than ${REVIEW_MAX_LENGTH} characters`;
  // Postgres text cannot hold a NUL character, so the write would fail.
  if (review.includes("\u0000")) return "review contains a NUL character";
  return null;
}

/**
 * Normalizes a review. Undefined and null mean no review. A review that is
 * empty or only whitespace also becomes null, so a cleared text box never
 * leaves a blank review behind. Any other text is kept exactly as written.
 */
export function validateReview(review: unknown): Result<string | null> {
  if (review === undefined || review === null) return ok(null);
  if (typeof review !== "string") return fail({ code: "invalid_review", message: "review must be a string or null" });
  if (review.trim() === "") return ok(null);
  const error = reviewTextError(review);
  return error ? fail({ code: "invalid_review", message: error }) : ok(review);
}

/**
 * A save's deck context (issue 284). Undefined or null means none: the save logs nothing. Anything else must be a discovery
 * mode and the pool that dealt the card, the pool being the mode itself unless the mode is blend. The
 * deck_sort_events checks hold the same rule, and this is the one place in code that states it. A bad context is never
 * the user's problem: the log is for measuring, so the caller saves without logging and reports the problem (`problem`)
 * to the server log. Checking here first keeps a bad context from reaching the insert, where a check violation would
 * fail the whole statement and with it the save.
 */
export function validateDeckContext(
  deck: unknown,
): { ok: true; value: DeckSortContext | null } | { ok: false; problem: string } {
  if (deck === undefined || deck === null) return { ok: true, value: null };
  const bad = (problem: string) => ({ ok: false as const, problem });
  if (typeof deck !== "object" || deck === null) return bad("deck must be an object with mode and source");
  const { mode, source } = deck as Record<string, unknown>;
  const modes: readonly unknown[] = DISCOVERY_MODES;
  if (!modes.includes(mode)) return bad("deck.mode is not a discovery mode");
  if (source === "blend" || !modes.includes(source)) return bad("deck.source is not a pool");
  if (mode !== "blend" && source !== mode) return bad("deck.source must be deck.mode unless the mode is blend");
  // A fresh object, so nothing else the caller passed rides along into SQL.
  return { ok: true, value: { mode, source } as DeckSortContext };
}

/**
 * A client's write id (issue 337): 1 to 64 letters, digits, dashes, or underscores, which a random UUID is. The
 * title_writes_write_id_check constraint holds the same rule.
 */
const WRITE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function validateWriteId(writeId: unknown): Result<string> {
  if (typeof writeId === "string" && WRITE_ID.test(writeId)) return ok(writeId);
  return fail({ code: "invalid_write_id", message: "a write id is 1 to 64 letters, digits, dashes, or underscores" });
}

/** titleIdError's rules (the one statement of them), returned as a typed error instead of thrown. */
export function validateTitleRef(ref: unknown): Result<TitleId> {
  const error = titleIdError(ref);
  if (error) return fail({ code: "invalid_title", message: error });
  const { mediaType, tmdbId } = ref as TitleId;
  // A fresh object, so nothing else the caller passed rides along into SQL.
  return ok({ mediaType, tmdbId });
}

/**
 * An ISO 8601 date-time with an explicit offset ("Z" or "+05:30"), the form
 * toISOString and JSON.stringify write. A string without an offset parses in
 * the host's local time zone, so it names no one moment (issue 27). The deck
 * engine holds the same pattern for skip_until (ISO_WITH_OFFSET in
 * ../deck/build-deck.ts): change both together.
 *
 * The groups are the calendar and clock fields, so isRealDateTime can check
 * them: JavaScript reads "2026-02-30T00:00:00Z" as March 2 rather than
 * refusing it (issue 172). The deck engine does not check them, so undo is
 * stricter than the deck there, and only there.
 */
const ISO_WITH_OFFSET = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-](\d{2}):(\d{2}))$/;

/** True when an ISO_WITH_OFFSET match names a real day, a real time of day, and a real offset. */
function isRealDateTime(m: RegExpExecArray): boolean {
  const [year, month, day, hour, minute, second = 0, offsetHour = 0, offsetMinute = 0] = m
    .slice(1)
    .map((part) => (part === undefined ? undefined : Number(part)));
  // Day 0 of the next month is this month's last. setUTCFullYear, not Date.UTC, which reads years 0 to 99 as 1900s.
  const lastDay = new Date(0);
  lastDay.setUTCFullYear(year!, month!, 0);
  const daysInMonth = lastDay.getUTCDate();
  return (
    month! >= 1 &&
    month! <= 12 &&
    day! >= 1 &&
    day! <= daysInMonth &&
    hour! <= 23 &&
    minute! <= 59 &&
    second <= 59 &&
    offsetHour <= 23 &&
    offsetMinute <= 59
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * No row is older than this: Potato's first commit is from November 2026. An
 * undo state dated earlier was not returned by an action.
 */
export const UNDO_DATE_FLOOR = new Date("2026-01-01T00:00:00.000Z");

/**
 * How far past the server's clock an undo state's createdAt or updatedAt may
 * be. Actions stamp rows from the server's clock, so a returned state is never
 * ahead of it by more than the drift between two servers. A day is far more
 * than that.
 */
export const UNDO_CLOCK_ALLOWANCE_MS = DAY_MS;

/**
 * How far past the server's clock an undo state's skipUntil may be. A Skip
 * sets it SKIP_DAYS ahead (two weeks today). A year leaves room to retune
 * SKIP_DAYS without refusing the undo of a Skip made before the change.
 */
export const UNDO_SKIP_ALLOWANCE_MS = 366 * DAY_MS;

/**
 * A date from an undo state: a Date, or a string with an explicit offset that
 * names a real calendar date and time. Anything else, or a date outside
 * `floor` to `ceiling`, is refused with the rule it broke (issue 172), so no
 * date an action could not have returned reaches the row, and a caller such
 * as the AI connection can tell which rule to fix.
 */
function toDate(value: unknown, floor: Date, ceiling: Date): { ok: true; date: Date } | { ok: false; rule: string } {
  let date: Date;
  if (value instanceof Date) {
    date = new Date(value.getTime());
  } else if (typeof value === "string") {
    const m = ISO_WITH_OFFSET.exec(value);
    if (!m) return { ok: false, rule: 'must be an ISO 8601 date-time with an explicit offset ("Z" or "+hh:mm"), as toISOString writes it' };
    if (!isRealDateTime(m)) return { ok: false, rule: "names a day, time, or offset that does not exist" };
    date = new Date(value);
  } else {
    return { ok: false, rule: "must be a Date or an ISO 8601 string" };
  }
  const time = date.getTime();
  if (Number.isNaN(time)) return { ok: false, rule: "names a day, time, or offset that does not exist" };
  if (time < floor.getTime()) return { ok: false, rule: `is before ${floor.toISOString()}, earlier than any action could have dated it` };
  if (time > ceiling.getTime()) return { ok: false, rule: "is further past the server's clock than any action could have dated it" };
  return { ok: true, date };
}

/**
 * Checks a state handed back for undo. It may have crossed JSON, so dates may
 * be ISO strings, each with an explicit offset as JSON.stringify writes them.
 * It must name the same title as `ref` and satisfy every rule the table's
 * CHECK constraints hold. Fields other than the record's own (a user id, say)
 * are ignored: the caller's user id always wins.
 *
 * Every date must lie between UNDO_DATE_FLOOR and a little past `now`, the
 * server's clock (issue 22): restoreTitleState writes these dates into the
 * row, and an action only ever returns dates its own clock stamped. A date
 * string must also name a real day and time (issue 172). The message of each
 * refusal names the field and the rule it broke.
 */
export function parseTitleRecord(input: unknown, ref: TitleId, now: Date): Result<TitleRecord> {
  const bad = (message: string) => fail<TitleRecord>({ code: "invalid_snapshot", message });
  if (typeof input !== "object" || input === null) return bad("state must be an object or null");
  const r = input as Record<string, unknown>;

  if (r.mediaType !== ref.mediaType || r.tmdbId !== ref.tmdbId) return bad("state names a different title");
  if (!(TITLE_STATUSES as readonly unknown[]).includes(r.status)) return bad(`invalid status ${JSON.stringify(r.status)}`);
  const status = r.status as TitleStatus;

  let rating: number | null = null;
  if (status === "seen") {
    if (!isValidRating(r.rating)) return bad(`a seen state needs a rating from ${RATING_MIN} to ${RATING_MAX} in half steps`);
    rating = r.rating;
  } else if (r.rating !== null && r.rating !== undefined) {
    return bad("only a seen state carries a rating");
  }

  let review: string | null = null;
  if (r.review !== null && r.review !== undefined) {
    if (status !== "seen") return bad("only a seen state carries a review");
    if (typeof r.review !== "string" || reviewTextError(r.review)) return bad("invalid review");
    review = r.review; // Exactly as stored: undo restores, it does not normalize.
  }

  // Any value the column allows, kept as given: undo puts the row back as it was, visibility included.
  if (!(REVIEW_VISIBILITIES as readonly unknown[]).includes(r.reviewVisibility)) {
    return bad(`invalid review visibility ${JSON.stringify(r.reviewVisibility)}`);
  }
  const reviewVisibility = r.reviewVisibility as ReviewVisibility;

  let skipUntil: Date | null = null;
  if (status === "skipped") {
    if (r.skipUntil === null || r.skipUntil === undefined) return bad("a skipped state needs a skipUntil");
    const parsed = toDate(r.skipUntil, UNDO_DATE_FLOOR, new Date(now.getTime() + UNDO_SKIP_ALLOWANCE_MS));
    if (!parsed.ok) return bad(`skipUntil ${parsed.rule}`);
    skipUntil = parsed.date;
  } else if (r.skipUntil !== null && r.skipUntil !== undefined) {
    return bad("only a skipped state carries skipUntil");
  }

  const stampCeiling = new Date(now.getTime() + UNDO_CLOCK_ALLOWANCE_MS);
  const created = toDate(r.createdAt, UNDO_DATE_FLOOR, stampCeiling);
  if (!created.ok) return bad(`createdAt ${created.rule}`);
  const updated = toDate(r.updatedAt, UNDO_DATE_FLOOR, stampCeiling);
  if (!updated.ok) return bad(`updatedAt ${updated.rule}`);
  const createdAt = created.date;
  const updatedAt = updated.date;

  return ok({
    mediaType: ref.mediaType,
    tmdbId: ref.tmdbId,
    status,
    rating,
    review,
    reviewVisibility,
    skipUntil,
    createdAt,
    updatedAt,
  });
}
