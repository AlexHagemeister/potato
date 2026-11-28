// The title card's rule for the Undo on offer when a sort is tapped (issue 44 item 1). A tap takes the Undo toast
// down at once. If the tap's save then fails, nothing changed, so that Undo is offered again: a failed tap never
// costs the Undo of the tap before it (VISION invariant 2). It matters most after Remove rating, whose Undo is
// the only way back to the rating and review. An Undo whose own request got no answer is offered again too.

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
 * Undo as a change made since, and the card shows the row the server holds. One exception, older than this rule: the
 * Undo of a removal (Remove rating) has no row to compare, only "no row yet", so if the rating is removed again
 * elsewhere meanwhile, the retry puts it back (issue 193).
 */
export function undoAfterFailedUndo<T extends { id: number }>(spent: T, unanswered: boolean, nextId: () => number): T | null {
  return unanswered ? { ...spent, id: nextId() } : null;
}
