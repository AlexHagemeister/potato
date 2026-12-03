// When the app's ask for a username (ask.ts) is on screen, and in which shape.
// Pure and free of server code, so the shell's ask can import it in the
// browser. ask.ts decides whether an ask is due on this app start; this
// decides when, within that start, it shows.
//
//   - One layer at a time: nothing while the home-screen prompt has yet to
//     have its chance or is up, or while What's new is waiting or up.
//   - Never on the Friends tab, which asks by itself.
//   - The setup step, and the sheet a reminder's button opens, are a modal
//     bottom sheet over whatever tab is open.
//   - The reminder sits on the deck's card, over the top of the poster, and
//     scrolls with it, so it never covers the title, the IMDb rating (VISION
//     invariant 5), or the four buttons. So it shows only on Discover, while a
//     card is there.
//   - An ask counts as asked (markUsernameAsked) the first time it shows on
//     screen, not when the server says it is due: something else can be in
//     front until then.

import type { AskKind } from "./ask";

/** How the ask looks on screen. */
export type AskShape = "sheet" | "reminder";

/** What the screen is doing, as far as the ask needs to know it. */
export interface AskScreen {
  /** The home-screen prompt has had its chance and is closed, and no What's-new note is waiting or up. */
  clear: boolean;
  /** The Friends tab is open. */
  onFriends: boolean;
  /** Discover is open. */
  onDiscover: boolean;
  /** The deck has a card on screen. */
  cardOnScreen: boolean;
  /** The reminder's button was tapped. */
  picking: boolean;
}

/** The shape the ask takes on screen now, or null for none. */
export function askToShow(kind: AskKind, screen: AskScreen): AskShape | null {
  if (!screen.clear || screen.onFriends) return null;
  if (kind === "setup" || screen.picking) return "sheet";
  return screen.onDiscover && screen.cardOnScreen ? "reminder" : null;
}
