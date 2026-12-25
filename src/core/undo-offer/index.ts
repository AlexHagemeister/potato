// The rules for which Undo is on offer after a failure (issues 44, 176, 211, 336). Pure functions with no imports,
// so browser code can import this file by its own path without reaching the database (#278), and the AI connection
// can apply the same rules (VISION invariant 7). The screens keep only the toasts and timers.
//
// A failed tap never costs the Undo of the tap before it (VISION invariant 2): the tap took that Undo down, the
// save failed, so nothing changed and the Undo comes back. The title card and the deck apply this rule with one
// real difference, so each has its own function: undoAfterFailedTap is the card's, undoAfterFailedSort the deck's
// (see each for why they differ). undoAfterFailedUndo is shared by both, and by the Lists tab (issue 212): an Undo
// whose own request got no answer is offered again. deckUndoVerdict is the deck's reading of an Undo sent by write id, which leaves at the tap without
// waiting for its sort's answer (issue 338).

/**
 * The title card's rule (title-screen.tsx, issue 44 item 1). The toast to show after a tap's save failed: the one
 * that was up when the tap was made, as a new toast (a new id, so it gets a full window of its own), or null when
 * none was. It matters most after Remove rating, whose Undo is the only way back to the rating and review.
 *
 * Not after a stale refusal: the kept Undo is for this same title, which changed elsewhere, so core would refuse
 * that Undo too (its compare-and-set needs the row the earlier action left). The card shows where the title really
 * is: at once from the row read after the refusal, or, when that read failed, once the card's own read of it lands.
 * The deck differs here: see undoAfterFailedSort.
 *
 * A save that failed here may still have reached the server (a dropped connection). The Undo offered again is then
 * refused by the same compare-and-set, and changes nothing.
 */
export function undoAfterFailedTap<T extends { id: number }>(kept: T | null, failure: { stale?: boolean }, nextId: () => number): T | null {
  if (!kept || failure.stale) return null;
  return { ...kept, id: nextId() };
}

/**
 * The toast to show after an Undo failed (issues 176 and 211): the Undo just tapped, as a new toast with the same
 * stored outcome, when it can be tried again: its request got no answer at all (`unanswered`, a dropped
 * connection), or the server's own fault (a thrown error, never a core refusal) stopped it (`retry`, set only in a
 * catch for the server's own fault: the deck's `saves.ts`, and the Lists tab's `run`), so that message always has an
 * Undo behind it. Either way the first try may have written or not: a thrown error can follow a commit. Trying again
 * is safe either way, by the compare-and-set below. After Remove rating, that Undo is the only way
 * back to the rating and review. Null when the server refused it: because the title changed, or bad input, it
 * would be refused the same way again.
 *
 * Trying again is safe even when the first request did reach the server and its answer was lost. The row is then
 * already the one the Undo restores, no longer the one the action left, so core's compare-and-set refuses the second
 * Undo as a change made since. One known gap (issue 193): the Undo of a removal (Remove rating on the card, or Remove
 * in Lists) has no row to compare, only "no row now". If the first Undo landed and the row was then removed again
 * elsewhere before the retry, the retry puts the removed row back, undoing a removal nobody asked to undo. A late
 * first request does the same. Nothing is lost (the row comes back with its rating and review), and it takes a second
 * removal elsewhere while the Undo is on offer (seconds, or on the title card until it is tapped or dismissed, issue
 * 199), so this is accepted and documented for now; issue 193 holds the options for closing it.
 *
 * The deck's Undo (its client store's undoLastSort) and the Lists tab's (lists-screen's undoer) use this rule too.
 * The deck's Undo never restores a removal: the deck's actions only write a row. A deck sort's Undo names the sort's write id (issue 338), so the retry of one
 * that landed is not refused: core undoes a write once, and answers the second try with the row as it is.
 */
export function undoAfterFailedUndo<T extends { id: number }>(
  spent: T,
  failure: { unanswered?: boolean; retry?: boolean },
  nextId: () => number,
): T | null {
  return failure.unanswered || failure.retry ? { ...spent, id: nextId() } : null;
}

/** A sort the deck holds while its Undo is on offer: the sort whose Undo its toast replaced, if any. */
interface DisplacingSort<T> {
  displaced: T | null;
}

/** What the deck does with its Undo after one of its sorts failed to save. */
export type AfterFailedSort<T> =
  /** The failed sort was the one on offer, and its toast replaced `undo`'s: that Undo is on offer again. */
  | { kind: "offer"; undo: T }
  /** The failed sort was the one on offer and replaced none: no Undo is on offer. */
  | { kind: "drop" }
  /** A newer sort `from` replaced the failed one's toast: it can no longer bring the failed sort's Undo back. */
  | { kind: "forget"; from: T }
  /** The failed sort's Undo had already gone (spent, run out, or replaced by a sort that replaced it in turn). */
  | { kind: "none" };

/**
 * The deck's rule (its client store's sortCard, issue 44). The deck moves on at once, so a sort's toast replaces the
 * Undo of the sort before it while that sort's Undo is still on offer (`displaced`). If the newer sort's save fails,
 * the Undo its toast replaced is offered again, as a new toast with a full window, so a failed tap never costs the
 * Undo of the tap before it. Only while the failed sort is still the one on offer: not after its toast ran out (so
 * not when the save took longer than the toast to fail), its Undo was tapped, a newer sort was made, or the settings
 * or the user changed. A new mode, new filters, or a new deal in between change nothing here, as for any Undo (core's
 * deckInputChange): the earlier card comes back on top of the new deck. One sort deep: the deck clears a sort's own
 * `displaced` when a newer sort displaces it, so an Undo brought back brings nothing further back.
 *
 * It differs from the card's undoAfterFailedTap in two ways, both on purpose:
 * - It takes no failure: a stale refusal brings the earlier Undo back too. On the card the kept Undo is for the same
 *   title, which a stale refusal says changed elsewhere. Here the displaced Undo is for the sort before, almost always
 *   another card, so a refusal because this title changed says nothing about it. If its title did change meanwhile,
 *   core's compare-and-set refuses that Undo when it is tapped, and nothing is written.
 * - It returns the very sort object, never a copy, and the deck gives it its new toast id in place. A sort brought
 *   back may still be waiting for its own save: that save's answer is written onto the same object, and its own
 *   failure is told apart by identity (this function's `onOffer === failed`), so a copy would miss both.
 *
 * Every comparison here is by identity, not by card: a Seen it for the same card that landed late has an Undo of its
 * own, and a failure of a different sort of that card must not take it.
 */
export function undoAfterFailedSort<T extends DisplacingSort<T>>(onOffer: T | null, failed: T): AfterFailedSort<T> {
  if (onOffer === failed) return failed.displaced ? { kind: "offer", undo: failed.displaced } : { kind: "drop" };
  if (onOffer?.displaced === failed) return { kind: "forget", from: onOffer };
  return { kind: "none" };
}

/** An answer as deckUndoVerdict reads it: a sort's or an Undo's, as the deck's routes give them. */
export interface UndoPairAnswer {
  ok: boolean;
  /** Refused because the title changed since (core's isChangedElsewhere), or for a sort, because the card was stale. */
  stale?: boolean;
  /** The server's own fault stopped an Undo with nothing written. */
  retry?: boolean;
  /** No answer came for the sort, or only a server fault, so it may have written or not: read as null. */
  unanswered?: boolean;
  /** For a sort: its Undo reached the server first, so it wrote nothing and the Undo landed (core's write_undone). */
  undone?: boolean;
}

/**
 * What the deck does once an Undo it sent at the tap has answered (issue 338). Core orders the Undo and its sort,
 * whichever reaches the server first (undoWrite), so the deck sends the Undo without waiting for the sort. The only
 * wait left is the screen's: a refusal of the Undo is read beside the sort's answer.
 *
 * `undo` is the Undo's answer, or null when none came. `sort` is the sort's answer: undefined while it is still on
 * its way, null (or `unanswered`) when it got none.
 *
 * The sort's own answer is read first, since it can settle the pair whatever became of the Undo's request.
 *
 * - `undone`: the Undo landed (its answer says so, or the sort's `undone` does), so the title is as it was before
 *   the sort. The card stays back, unless the title's row keeps it out of the deck.
 * - `ask_sort`: the Undo was refused because the title changed. Read it again once the sort answers.
 * - `nothing_written`: the sort was refused with an answer, so it wrote nothing, however the Undo fared. A sort its
 *   guard refused can race its Undo to a wrong_state (the review of #345). Nothing changed, so the Undo has nothing
 *   to say: the sort's own answer decides where the card goes.
 * - `try_again`: no answer, or the server's own fault. The sort may stand, so the card leaves, and the same Undo is
 *   offered again (undoAfterFailedUndo), with the same write id.
 * - `stands`: refused, beside a sort that wrote or whose answer was lost. The sort stands: the card leaves and the
 *   refusal shows.
 */
export type DeckUndoVerdict = "undone" | "ask_sort" | "nothing_written" | "try_again" | "stands";

export function deckUndoVerdict(undo: UndoPairAnswer | null, sort: UndoPairAnswer | null | undefined): DeckUndoVerdict {
  if (undo?.ok || sort?.undone) return "undone";
  if (sort && !sort.ok && !sort.unanswered) return "nothing_written";
  if (undo === null || undo.retry) return "try_again";
  if (!undo.stale) return "stands";
  return sort === undefined ? "ask_sort" : "stands";
}
