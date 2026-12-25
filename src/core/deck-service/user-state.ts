// The user's state for one title, as the full card shows it. Pure (no database,
// no clock of its own), so the card screen can apply it to an action's outcome
// in the browser, and getCard applies it on the server.

import { rowVisible } from "../deck/build-deck";
import { LIST_STATUSES, type TitleId, type TitleStatus } from "../types";
import type { CardUserState } from "./types";

/** A title_status row, or the part of one the card needs. skipUntil may be a string once it has crossed JSON. */
export interface UserStateRow {
  status: TitleStatus;
  rating: number | null;
  review: string | null;
  skipUntil: Date | string | null;
}

/**
 * The status a title shows at `now` for its row, or null for untouched. This
 * is the one statement of the rule that a skip that has run out puts the title
 * back in the deck, so it shows as untouched: the card (cardUserState) and
 * Search's result rows both ask it. Whether a skip has run out is the deck's
 * own rule (rowVisible), so the deck, Search, and the card always agree. A
 * skip whose return time does not parse stays hidden in the deck, so it stays
 * "skipped" here.
 */
export function shownStatus(
  ref: TitleId,
  row: { status: TitleStatus; skipUntil?: Date | string | null } | null,
  now: Date,
): TitleStatus | null {
  if (!row) return null;
  return row.status === "skipped" && rowVisible(ref, row, now) ? null : row.status;
}

/** The card's user state for a title's row at `now`: none (null) while the title shows as untouched (shownStatus). */
export function cardUserState(ref: TitleId, row: UserStateRow | null, now: Date): CardUserState | null {
  const status = shownStatus(ref, row, now);
  if (!row || status === null) return null;
  return { status, rating: row.rating, review: row.review, skipUntil: returnDate(row.skipUntil) };
}

/**
 * Whether a card showing `state` shows its title on no list: untouched, or skipped (VISION: a Skip goes to no list). Its
 * Pass, Skip, and Watchlist then leave a title that is on a list by now where it is (SortOptions.shownOnNoList).
 */
export function showsOnNoList(state: CardUserState | null): boolean {
  const lists: readonly TitleStatus[] = LIST_STATUSES;
  return state === null || !lists.includes(state.status);
}

/** The return time as a Date, or null when it names no moment (an Invalid Date would break formatting). */
function returnDate(raw: Date | string | null): Date | null {
  if (raw === null) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}
