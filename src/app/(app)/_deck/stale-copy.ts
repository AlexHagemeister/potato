// Words for a rating sheet's save refused because the title changed since it opened, shared by the card's Seen it and
// the Lists tab, so the same refusal reads the same on both (issues 74 and 79). Used by both
// screens' save modules (_deck/saves.ts, lists/saves.ts).

/** A title marked Seen while a card or a sheet was open: on another device, or on this one (issue 111). */
export const ALREADY_SEEN = "this title was marked Seen since you opened this";

/** Seen it, or Watchlist to Seen, refused because the title is Seen already. */
export const STALE_SEEN = `Not saved: ${ALREADY_SEEN}, and its rating stays.`;

/** Added when the sheet holds a review the user typed, so it is still there to copy. */
export const COPY_REVIEW = "Copy your review if you want to keep it.";
