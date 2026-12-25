// The saves behind the deck's four buttons and its Undo, on Discover and on a
// title card. Thin glue (CLAUDE.md rule 3): each resolves the user from the
// session cookie, never from client input, calls the library core, and words
// core's typed errors for the screen. Every check (the title, the rating, the
// review, the undo's compare-and-set) lives in core.
//
// A plain server module, not a server action file: the screens reach these
// functions through JSON routes (src/app/api/deck and src/app/api/title),
// each sent with fetch's keepalive the moment its button is tapped (issues 106
// and 113). Next.js sends a page's server actions one at a time, and the ones
// still waiting in the browser were lost when the page reloaded or closed.
// The screens keep two saves for one title in order themselves
// (title-saves.ts): the second leaves when the first has answered.

import {
  getTitleState,
  isChangedElsewhere,
  markSeen,
  passTitle,
  readChangedElsewhere,
  restoreTitleState,
  saveDeckChoice,
  skipTitle,
  watchlistTitle,
  type ActionOutcome,
  type CoreError,
  type DeckSortContext,
  type Result,
  type TitleRecord,
  type UndoInput,
  undoWrite,
} from "@/core/library";
import { noteSortedTitle } from "@/core/title-facts";
import type { TitleId, TitleStatus } from "@/core/types";
import { after } from "next/server";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { tellFriendsOfSave } from "@/lib/tell-friends";
import { ALREADY_SEEN, COPY_REVIEW, STALE_SEEN } from "./stale-copy";

export type SortKind = "pass" | "skip" | "watchlist" | "seen";

export type DeckActionResult =
  | { ok: true; outcome: ActionOutcome }
  /**
   * `stale` means the title changed elsewhere (another device, the AI connection) and nothing was saved, or for an
   * Undo, nothing was undone.
   * `current` is the title's row as it is now, when it could be read, so a card can show where the title is.
   * `retry` marks an Undo that the server's own fault (a thrown error, never an answered core error) stopped with
   * nothing written: it can be offered again (core's undoAfterFailedUndo, issue 211). Core's refusals are decided by their code
   * (invalid_snapshot, invalid_title, invalid_move, ...), come out the same on every try, and never carry it.
   * `undone` marks a Discover sort that reached the server after its own Undo (core's write_undone, issue 338): it
   * wrote nothing, as the user asked. Expected, not a failure: the screen shows nothing for it.
   */
  | { ok: false; error: string; stale?: boolean; retry?: boolean; undone?: boolean; current?: TitleRecord | null };

/**
 * A card write refused because the title is Seen already, marked elsewhere (issues 65 and 74). One message per
 * button, each true for that tap. A Seen title always has a rating but may have no review.
 */
const STALE_SORT: Record<Exclude<SortKind, "seen">, string> = {
  pass: `Not passed: ${ALREADY_SEEN}, so it stays on your Seen list.`,
  skip: `Not skipped: ${ALREADY_SEEN}, so it stays on your Seen list.`,
  watchlist: `Not added to your Watchlist: ${ALREADY_SEEN}, so it stays on your Seen list.`,
};
const STALE_SEEN_TYPED = `${STALE_SEEN} ${COPY_REVIEW}`;

/**
 * A tap refused because the title was put on a list elsewhere while a card that showed it on none was on screen
 * (issues 83 and 97). The notice says where it is. A Seen title keeps the button's own message above. "Skipped" is
 * only for a tap that landed and is sent again after a Skip elsewhere replaced it: a new tap goes over a Skip (99).
 */
const ALREADY_ON: Record<Exclude<TitleStatus, "seen">, string> = {
  watchlist: "Already on your Watchlist.",
  passed: "Already on your Passed list.",
  skipped: "Already skipped. It comes back to Discover later.",
};

const SIGNED_OUT = "You're signed out. Sign in again to save.";

/**
 * A tap refused because the title changed again while it was saving: core's not_found from a guard that locked a row
 * on a list, which was on none by the time it looked (issue 100). Nothing was saved and the title is on no list, so
 * the card comes back and the tap can be made again.
 */
const CHANGED_MEANWHILE = "Couldn't save: this title changed just now. Try again.";

const UNDO_TRY_AGAIN = "Couldn't undo. Try again.";
/** The words of a sort its Undo beat to the server. The deck shows nothing for it (`undone`). */
const WRITE_UNDONE = "Undone.";

/** Presentation only: the words the screen shows for each core error. */
function messageFor(error: CoreError, undo: boolean): string {
  switch (error.code) {
    case "invalid_user":
    case "unknown_user":
      return SIGNED_OUT;
    case "invalid_rating":
      return "Pick a rating from half a star to 10 stars.";
    case "invalid_review":
      return "That review can't be saved. Try shortening it.";
    case "write_undone":
      // Expected (issue 338): the sort's Undo reached the server first, so the sort wrote nothing. Never logged.
      return WRITE_UNDONE;
    case "wrong_state":
    case "stale_value":
    case "not_found":
      if (undo) return "Couldn't undo: this title changed since.";
      // A documented race, not a fault (core's onNoListRefused), so it is not logged as one.
      if (error.code === "not_found") return CHANGED_MEANWHILE;
      break;
  }
  console.error("deck action rejected:", error);
  return undo ? UNDO_TRY_AGAIN : "Couldn't save. Try again.";
}

/** How a card write words core's wrong_state (the title is somewhere the card didn't show), and whether to read the title's row for the screen. */
interface CardRefusal {
  ref: TitleId;
  /** The message for core's wrong_state, from the status the title has now. */
  stale: (status: TitleStatus) => string;
  /** The title card shows the row from the refusal. The deck drops the card, so it skips the read. */
  readCurrent: boolean;
}

/**
 * How an Undo's refusal is answered. Which refusals mean the title changed since the action it undoes is core's
 * rule (isChangedElsewhere), and so is the read after one (readChangedElsewhere).
 */
interface UndoRefusal {
  ref: TitleId;
  /** The title card shows the row from the refusal (issue 49). The deck takes the card out again, so it skips the read. */
  readCurrent: boolean;
}

/**
 * Runs one write as the signed-in user. For a card write, core's wrong_state means the card was stale: the title
 * is Seen already, or, for a card that showed it on no list, on any list (issues 83 and 97). `card.stale` words it,
 * and the result can carry the title's row as it is now. Undo passes no `card` but `undoOf`: its wrong_state, stale_value,
 * or not_found means its own compare-and-set refused because the title changed since, which is stale too.
 */
async function run(
  fn: (userId: string) => Promise<Result<ActionOutcome>>,
  card: CardRefusal | null,
  undoOf: UndoRefusal | null = null,
): Promise<DeckActionResult> {
  const undo = card === null;
  try {
    // The session read is a database read too, so it sits inside the try (issue 41).
    const user = await getCurrentUserForRequest();
    if (!user) return { ok: false, error: SIGNED_OUT };
    /** A stale refusal, with the title's row as it is now when it is wanted and could be read. */
    const staleResult = async (error: string, ref: TitleId, readCurrent: boolean): Promise<DeckActionResult> => {
      if (!readCurrent) return { ok: false, error, stale: true };
      const now = await getTitleState(user.id, ref).catch(() => null);
      return { ok: false, error, stale: true, ...(now?.ok ? { current: now.value } : {}) };
    };
    const result = await fn(user.id);
    if (result.ok) {
      // After the response: a sorted title's facts for the For You ranker (issue 284).
      if (card) after(() => noteSortedTitle(card.ref));
      const ref = card?.ref ?? undoOf?.ref;
      if (ref) tellFriendsOfSave(user.id, ref, result, { undo });
      return { ok: true, outcome: result.value };
    }
    if (card && result.error.code === "write_undone") return { ok: false, error: WRITE_UNDONE, undone: true };
    if (card && result.error.code === "wrong_state") {
      return staleResult(card.stale(result.error.status), card.ref, card.readCurrent);
    }
    if (undoOf && isChangedElsewhere(result.error)) {
      const error = messageFor(result.error, true);
      if (!undoOf.readCurrent) return { ok: false, error, stale: true };
      const changed = await readChangedElsewhere(user.id, undoOf.ref, result.error);
      return { ok: false, error, stale: true, ...(changed?.current !== undefined ? { current: changed.current } : {}) };
    }
    // An answered core error is a refusal that comes out the same on every try, so it never sets `retry`. Only the
    // catch below does: a fault of the server's own.
    return { ok: false, error: messageFor(result.error, undo) };
  } catch (err) {
    console.error("deck action failed:", err);
    return undo ? { ok: false, error: UNDO_TRY_AGAIN, retry: true } : { ok: false, error: "Couldn't save. Try again." };
  }
}

/**
 * One Pass, Skip, or Watchlist write in core. `deck` is a Discover card's deck context, which core logs the sort with.
 * `writeId` names the tap, so its Undo can name it too (issue 338). Core checks both.
 */
function sortTitle(
  kind: Exclude<SortKind, "seen">,
  userId: string,
  ref: TitleId,
  shownOnNoList: boolean,
  deck?: DeckSortContext,
  writeId?: string,
): Promise<Result<ActionOutcome>> {
  const options = { shownOnNoList, deck, ...(writeId === undefined ? {} : { writeId }) };
  switch (kind) {
    case "pass":
      return passTitle(userId, ref, options);
    case "skip":
      return skipTitle(userId, ref, options);
    case "watchlist":
      return watchlistTitle(userId, ref, options);
    default:
      return Promise.resolve({ ok: false, error: { code: "invalid_move", message: `unknown sort: ${String(kind)}` } });
  }
}

/** The words for a refused Pass, Skip, or Watchlist, from where the title is. */
const staleSort = (kind: Exclude<SortKind, "seen">) => (status: TitleStatus) =>
  // An unknown kind never gets here: sortTitle refuses it with invalid_move, not wrong_state.
  status === "seen" ? STALE_SORT[kind] : ALREADY_ON[status];

/**
 * Pass, Skip, or Watchlist on a title card (Search, Lists). A card that showed the list the title is on moves it
 * from there. Core refuses to move a Seen title, so a card never erases a rating and review (issues 43 and 74). A
 * Seen title's card shows no sort buttons, so that refusal means the card is stale: the title was marked Seen elsewhere.
 *
 * `shownOnNoList` (strictly true) says the card showed the title on no list. Core then leaves a title that is on any
 * list by now where it is, as for a Discover card (issue 97), and the answer carries its row, so the card shows it.
 * `writeId` is that tap's own id: the same tap sent again after it landed with no answer gets its answer. A client
 * from before them sends neither, and its tap moves the title from any list but Seen.
 */
export async function sortCardAction(
  kind: Exclude<SortKind, "seen">,
  ref: TitleId,
  shownOnNoList?: boolean,
  writeId?: string,
): Promise<DeckActionResult> {
  return run((userId) => sortTitle(kind, userId, ref, shownOnNoList === true, undefined, writeId), {
    ref,
    stale: staleSort(kind),
    readCurrent: true,
  });
}

/**
 * Pass, Skip, or Watchlist on a Discover card, which always shows its title on no list. If the title was put on a
 * list elsewhere while the card was on screen, core leaves it where it is (Alex's ruling on issue 83: the earlier
 * choice wins), and the notice says where it is. Over a Skip made elsewhere, this later tap wins (issue 99).
 *
 * `deck` is the deck the card was dealt from (its mode and pool), which core logs the sort with (issue 284). Core
 * checks it. A client from before it sends none, and the sort saves as before with nothing logged.
 *
 * `writeId` is the tap's own id (issue 338), which its Undo names (undoDeckWriteAction). If the Undo reached the
 * server first, the sort writes nothing and answers `undone`. A client from before it sends none, and its Undo sends
 * the sort's outcome instead (undoSortAction).
 */
export async function sortDeckCardAction(
  kind: Exclude<SortKind, "seen">,
  ref: TitleId,
  deck?: DeckSortContext,
  writeId?: string,
): Promise<DeckActionResult> {
  return run((userId) => sortTitle(kind, userId, ref, true, deck, writeId), {
    ref,
    stale: staleSort(kind),
    readCurrent: false,
  });
}

/**
 * Seen it, with the rating and the optional review. Core validates both. On a Discover card `deck` is the deck it was
 * dealt from, which core logs the sort with (issue 284). A title card sends none, and nothing is logged. `writeId` is
 * the sheet's own id (issue 366): a Save sent again after one that landed with no answer gets that one's answer.
 */
export async function markSeenAction(
  ref: TitleId,
  rating: number,
  review: string | null,
  deck?: DeckSortContext,
  writeId?: string,
): Promise<DeckActionResult> {
  const typed = typeof review === "string" && review.trim() !== "";
  const options = { deck, ...(writeId === undefined ? {} : { writeId }) };
  return run((userId) => markSeen(userId, ref, { rating, review }, options), {
    ref,
    stale: () => (typed ? STALE_SEEN_TYPED : STALE_SEEN),
    readCurrent: true,
  });
}

/**
 * Undo on Discover: puts the title back the way it was before the sort, if nothing changed it since. A refusal
 * because it changed is `stale`. The deck takes the card out again either way, so it skips the read.
 */
export async function undoSortAction(ref: TitleId, outcome: UndoInput): Promise<DeckActionResult> {
  return run((userId) => restoreTitleState(userId, ref, outcome), null, { ref, readCurrent: false });
}

/**
 * Undo on Discover by the sort's write id (issue 338), sent the moment Undo is tapped, before the sort has answered.
 * Core puts the title back if the sort landed, or makes the sort write nothing when it lands after, and refuses as
 * stale when the title changed since. The deck takes the card out again on a refusal, so it skips the read.
 */
export async function undoDeckWriteAction(ref: TitleId, writeId: string): Promise<DeckActionResult> {
  return run((userId) => undoWrite(userId, ref, writeId), null, { ref, readCurrent: false });
}

/**
 * Undo on a title card (Search, Lists). The same undo, but a refusal because the title changed since carries the
 * title's row as it is now, so the card can show where it really is instead of the state it held before the Undo
 * (issue 49).
 */
export async function undoCardSortAction(ref: TitleId, outcome: UndoInput): Promise<DeckActionResult> {
  return run((userId) => restoreTitleState(userId, ref, outcome), null, { ref, readCurrent: true });
}

/** Saves the Discover mode and filters to the profile, so they follow the user across devices. Core validates the choice. */
export async function saveDeckChoiceAction(choice: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  const failed = { ok: false as const, error: "Couldn't save your mode and filters. Try again." };
  try {
    const user = await getCurrentUserForRequest();
    if (!user) return { ok: false, error: SIGNED_OUT };
    const result = await saveDeckChoice(user.id, choice);
    if (result.ok) return { ok: true };
    if (result.error.code === "unknown_user" || result.error.code === "invalid_user") return { ok: false, error: SIGNED_OUT };
    console.error("deck choice rejected:", result.error);
    return failed;
  } catch (err) {
    console.error("deck choice save failed:", err);
    return failed;
  }
}
