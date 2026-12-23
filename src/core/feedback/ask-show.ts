// When the app's ask for feedback (ask.ts) comes on screen. Pure and free of
// server code, so the shell's prompt can import it in the browser. ask.ts
// decides whether an ask is due on this app start; this decides when, within
// that start, it shows.
//
//   - One layer at a time: nothing while the home-screen prompt has yet to
//     have its chance or is up, while What's new is waiting or up, while the
//     shell's other layer (the username ask) is to come or up, while
//     first-run onboarding's hints are running, or on a start that asks for
//     notifications (issue 369).
//   - Never mid-sort: only on Discover, with a card on screen, while Seen it's
//     rating sheet is closed and no Undo is on its way. So it comes up between
//     cards, never over a sort someone has started, and on a start that is
//     usually before the first card is sorted.
//   - Once up, it stays until it is closed or sent: nothing that changes
//     underneath takes it down (the prompt holds it).
//   - It is claimed (claimFeedbackAsk) the first time it may show, not when
//     the server says it is due: something else can be in front until then.
//     It shows only if the claim counts, and once the claim is in, when this
//     rule still holds.

/** What the screen is doing, as far as the ask needs to know it. */
export interface FeedbackAskScreen {
  /** Nothing else is waiting or up: the home-screen prompt, What's new, the other layer, onboarding's hints, the ask for notifications. */
  clear: boolean;
  /** Discover is open. */
  onDiscover: boolean;
  /** The deck has a card on screen. */
  cardOnScreen: boolean;
  /** A sort is under way: Seen it's sheet is open, or an Undo is on its way. */
  sorting: boolean;
}

/** Whether the ask may come on screen now. */
export function feedbackAskShows(screen: FeedbackAskScreen): boolean {
  return screen.clear && screen.onDiscover && screen.cardOnScreen && !screen.sorting;
}
