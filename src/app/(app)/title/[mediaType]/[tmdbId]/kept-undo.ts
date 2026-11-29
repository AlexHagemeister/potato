// The rules for the Undo on offer after a failure. undoAfterFailedTap is the title card's (issue 44 item 1): a tap
// takes the Undo toast down at once, and if the tap's save then fails, nothing changed, so that Undo is offered
// again: a failed tap never costs the Undo of the tap before it (VISION invariant 2). It matters most after Remove
// rating, whose Undo is the only way back to the rating and review. undoAfterFailedUndo is shared by the title card
// and the deck (`_deck/store.ts`, issue 176): an Undo whose own request got no answer is offered again.

/**
 * The toast to show after a sort's save failed: the one that was up when the sort was tapped, as a new toast (a
 * new id, so it gets a full window of its own), or null when none was.
 *
 * Not after a stale refusal: the title changed elsewhere, so core would refuse that Undo too (its compare-and-set
 * needs the row the earlier action left). The card shows where the title really is: at once from the row read after
 * the refusal, or, when that read failed, after the reload that follows the notice's dismissal.
 *
 * A save that failed here may still have reached the server (a dropped connection). The Undo offered again is then
 * refused by the same compare-and-set, and changes nothing.
 */
export function undoAfterFailedTap<T extends { id: number }>(kept: T | null, failure: { stale?: boolean }, nextId: () => number): T | null {
  if (!kept || failure.stale) return null;
  return { ...kept, id: nextId() };
}

/**
 * The toast to show after an Undo failed (issue 176): the Undo just tapped, as a new toast with the same stored
 * outcome, when its request got no answer at all (a dropped connection), so it can be tried again once the
 * connection is back. After Remove rating, that Undo is the only way back to the rating and review. Null when the
 * server answered: a refusal because the title changed, or bad input, would be refused the same way again. One
 * answered failure is not like that: the server's own error ("Couldn't undo. Try again."), after which nothing was
 * written and a retry would be as safe as here. It brings no Undo back either, by choice (PR 190, judgment call 5),
 * so that message asks for a retry the card no longer offers. Whether to offer it there too is open (issue 176).
 *
 * Trying again is safe even when the first request did reach the server and its answer was lost. The row is then
 * already the one the Undo restores, no longer the one the action left, so core's compare-and-set refuses the second
 * Undo as a change made since. One known gap (issue 193): the Undo of a removal (Remove rating on the card, or Remove
 * in Lists) has no row to compare, only "no row now". If the first Undo landed and the row was then removed again
 * elsewhere before the retry, the retry puts the removed row back, undoing a removal nobody asked to undo. A late
 * first request does the same. Nothing is lost (the row comes back with its rating and review), and the window is
 * seconds, so this is accepted and documented for now; issue 193 holds the options for closing it.
 *
 * The deck's Undo (`_deck/store.ts`, undoLastSort) uses this rule too. Its Undo never restores a removal: the deck's
 * actions only write a row.
 */
export function undoAfterFailedUndo<T extends { id: number }>(spent: T, unanswered: boolean, nextId: () => number): T | null {
  return unanswered ? { ...spent, id: nextId() } : null;
}
