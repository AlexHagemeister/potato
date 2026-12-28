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
  type UndoInput,
  undoWrite,
} from "@/core/library";
import { noteSortedTitle } from "@/core/title-facts";
import type { TitleId, TitleStatus } from "@/core/types";
import { after } from "next/server";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { runSave, SIGNED_OUT, type SaveRefusal } from "@/lib/run-save";
import { ALREADY_SEEN, COPY_REVIEW, STALE_SEEN } from "./stale-copy";

export type SortKind = "pass" | "skip" | "watchlist" | "seen";

/**
 * A refusal as lib/run-save.ts words it. For an Undo, `stale` means nothing was undone, and `retry` that it can be
 * offered again (issue 211). On a save, `retry` means no answer: the save may have landed or not (core's mayHaveLanded).
 * `current` lets a card show where the title is.
 * `undone` marks a Discover sort that reached the server after its own Undo (core's write_undone, issue 338): it
 * wrote nothing, as the user asked. Expected, not a failure: the screen shows nothing for it.
 */
type DeckRefusal = SaveRefusal & { undone?: boolean };

export type DeckActionResult = { ok: true; outcome: ActionOutcome } | DeckRefusal;

/**
 * A card write refused because the title is Seen already, marked since the card was opened (issues 65 and 74). One
 * message per button, each true for that tap. A Seen title always has a rating but may have no review.
 */
const STALE_SORT: Record<Exclude<SortKind, "seen">, string> = {
  pass: `Not passed: ${ALREADY_SEEN}, so it stays on your Seen list.`,
  skip: `Not skipped: ${ALREADY_SEEN}, so it stays on your Seen list.`,
  watchlist: `Not added to your Watchlist: ${ALREADY_SEEN}, so it stays on your Seen list.`,
};
const STALE_SEEN_TYPED = `${STALE_SEEN} ${COPY_REVIEW}`;

/**
 * A Discover card's tap refused because the title was put on a list elsewhere while the card was on screen (issue
 * 83). The notice says where it is. A Seen title keeps the button's own message above. "Skipped" is only for a tap
 * that landed and is sent again after a Skip elsewhere replaced it: a new tap goes over a Skip (issue 99).
 */
const ALREADY_ON: Record<Exclude<TitleStatus, "seen">, string> = {
  watchlist: "Already on your Watchlist.",
  passed: "Already on your Passed list.",
  skipped: "Already skipped. It comes back to Discover later.",
};

/**
 * A Discover card's tap refused because the title changed again while the tap was saving: core's not_found from
 * a guard that locked a row on a list, which was on none by the time it looked (issue 100). Nothing was
 * saved and the title is on no list, so the card comes back and the tap can be made again.
 */
const CHANGED_MEANWHILE = "Couldn't save: this title changed just now. Try again.";

const SAVE_TRY_AGAIN = "Couldn't save. Try again.";
const UNDO_TRY_AGAIN = "Couldn't undo. Try again.";
/** The words of a sort its Undo beat to the server. The deck shows nothing for it (`undone`). */
const WRITE_UNDONE = "Undone.";

/** Presentation only: the words the screen shows for each core error. A signed-out one never gets here (lib/run-save.ts). */
function messageFor(error: CoreError, undo: boolean): string {
  switch (error.code) {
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
  return undo ? UNDO_TRY_AGAIN : SAVE_TRY_AGAIN;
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
 * Runs one write as the signed-in user (lib/run-save.ts). For a card write, core's wrong_state means the card was
 * stale: the title is Seen already, or, for a Discover card, on any list (issue 83). `card.stale` words it, and the
 * result can carry the title's row as it is now. Undo passes no `card` but `undoOf`: its wrong_state, stale_value,
 * or not_found means its own compare-and-set refused because the title changed since, which is stale too.
 */
async function run(
  fn: (userId: string) => Promise<Result<ActionOutcome>>,
  card: CardRefusal | null,
  undoOf: UndoRefusal | null = null,
): Promise<DeckActionResult> {
  const undo = card === null;
  // Every caller passes one of the two.
  const ref = (card?.ref ?? undoOf?.ref) as TitleId;
  const write = card
    ? async (userId: string) => {
        const result = await fn(userId);
        // After the response: a sorted title's facts for the For You ranker (issue 284).
        if (result.ok) after(() => noteSortedTitle(card.ref));
        return result;
      }
    : fn;
  const result = await runSave(ref, write, {
    undo,
    outage: undo ? UNDO_TRY_AGAIN : SAVE_TRY_AGAIN,
    logAs: "deck action failed:",
    refused: (error, userId) => refusal(error, userId, card, undoOf),
  });
  return result.ok ? { ok: true, outcome: result.value } : result;
}

/** The words for one of core's refusals, with the title's row as it is now when the screen wants it and it could be read. */
async function refusal(error: CoreError, userId: string, card: CardRefusal | null, undoOf: UndoRefusal | null): Promise<DeckRefusal> {
  if (card && error.code === "write_undone") return { ok: false, error: WRITE_UNDONE, undone: true };
  if (card && error.code === "wrong_state") {
    const message = card.stale(error.status);
    if (!card.readCurrent) return { ok: false, error: message, stale: true };
    const now = await getTitleState(userId, card.ref).catch(() => null);
    return { ok: false, error: message, stale: true, ...(now?.ok ? { current: now.value } : {}) };
  }
  if (undoOf && isChangedElsewhere(error)) {
    const message = messageFor(error, true);
    if (!undoOf.readCurrent) return { ok: false, error: message, stale: true };
    const changed = await readChangedElsewhere(userId, undoOf.ref, error);
    return { ok: false, error: message, stale: true, ...(changed?.current !== undefined ? { current: changed.current } : {}) };
  }
  // An answered core error is a refusal that comes out the same on every try, so it never sets `retry`. Only
  // runSave does: a fault of the server's own.
  return { ok: false, error: messageFor(error, card === null) };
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

/**
 * Pass, Skip, or Watchlist on a title card (Search, Lists). The card shows the list the title is on, so a tap
 * moves it from there. Core refuses to move a Seen title, so a card never erases a rating and review (issues 43
 * and 74). A Seen title's card shows no sort buttons, so a refusal here means the card is stale: the title was
 * marked Seen elsewhere.
 *
 * `writeId` is the tap's own id: the same button tapped again after a lost answer sends it again, and core answers with
 * the write that landed. A client from before it sends none, and each tap is a write of its own.
 */
export async function sortCardAction(kind: Exclude<SortKind, "seen">, ref: TitleId, writeId?: string): Promise<DeckActionResult> {
  return run((userId) => sortTitle(kind, userId, ref, false, undefined, writeId), {
    ref,
    // An unknown kind never gets here: sortTitle refuses it with invalid_move, not wrong_state.
    stale: () => STALE_SORT[kind],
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
    stale: (status) => (status === "seen" ? STALE_SORT[kind] : ALREADY_ON[status]),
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
