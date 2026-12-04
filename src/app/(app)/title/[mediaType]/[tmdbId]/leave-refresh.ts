// What a title card that has left the screen (Back, or a tap to another screen) does about a change the Lists rows
// kept for Back couldn't take (title-screen.tsx), kept apart so the rule has a unit test (issues 198 and 265).
//
// A router refresh does more than read the screen showing again: it also empties the router's cache of the screens
// kept for Back (Next.js invalidates its back/forward cache on every refresh), so the next Back has to fetch its
// screen from the server. With no connection Next.js can't, and falls back to a full browser navigation, which lands
// on the browser's own offline page. So a refresh waits for the connection to come back (issue 198), and a card left
// by a tap forward doesn't refresh at all (issue 265).

/**
 * What to do about the change: refresh the screen showing now, mark Lists to reload when it next mounts, wait for
 * the connection, or read the card's row again when Back brings it up (`read_on_return`).
 */
export type LeaveRefresh = "refresh" | "mark_stale" | "refresh_when_online" | "read_on_return";

/** How the card left: just now (by Back, or by a tap forward), or earlier, with a change that settled since. */
export type Leaving =
  | { justLeft: true; byBack: boolean; onLists: boolean; online: boolean }
  | { justLeft: false; onLists: boolean; online: boolean };

/**
 * `justLeft` and `byBack`: Back has just brought up a screen restored from the router's cache, older than the
 * change, so it is refreshed from the server, whatever it is (Lists marked stale first, by the caller, if it isn't
 * the one showing). The browser's Forward counts as Back: it too restores a kept screen.
 *
 * `justLeft` by a tap forward (a "You might also like" title, a tab): the screen showing was fetched from the server
 * just now, or is a tab the router kept for up to 30 seconds (issue 294), whose kept copy holds nothing the change
 * makes wrong: Lists reads its rows again when they are marked stale (marked by the caller, as soon as the change
 * landed), Search reads statuses itself, and Discover's deck drops titles sorted elsewhere when it comes back. So it
 * needs no refresh, and a refresh would only empty the cache of the screens kept for Back. What is stale is in that
 * cache: Lists (marked stale, as above) and the card's own kept screen, which reads its row again when Back brings it
 * up (`read_on_return`). Online or not.
 *
 * Otherwise a change settled after the card left: only Lists, if it is the screen showing, is refreshed, since a
 * refresh starts it over; on any other screen Lists is marked to reload when Back next brings it up.
 *
 * `online` is the browser's own hint (navigator.onLine). With none, a refresh waits for the connection
 * (`refresh_when_online`), and then follows the rule for a change settled after leaving: a refresh then, long after
 * the card left, could start over a screen the user has moved on to, such as another card with its sheet open.
 */
export function afterLeaving(at: Leaving): LeaveRefresh {
  if (at.justLeft && !at.byBack) return "read_on_return";
  if (!at.justLeft && !at.onLists) return "mark_stale";
  return at.online ? "refresh" : "refresh_when_online";
}

/** What to do when the connection comes back after a refresh had to wait. */
export function whenBackOnline(at: { onLists: boolean }): LeaveRefresh {
  return afterLeaving({ justLeft: false, onLists: at.onLists, online: true });
}
