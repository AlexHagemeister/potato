// What a title card that has left the screen (Back, or a tap to another screen) does about a change the Lists rows
// kept for Back couldn't take (title-screen.tsx), kept apart so the rule has a unit test (issue 198).
//
// A router refresh with no connection is not a no-op: Next.js can't fetch the screen from the server, so it falls
// back to a full browser navigation, and with no connection that lands on the browser's own offline page, dropping
// the screen showing after the card left (on Back, the one just restored from the router's cache). So a refresh
// waits for the connection to come back.

/** What to do about the change: refresh the screen showing now, mark Lists to reload when it next mounts, or wait. */
export type LeaveRefresh = "refresh" | "mark_stale" | "refresh_when_online";

/**
 * `justLeft`: the card has just left the screen, and the screen showing after it left is refreshed from the
 * server, whatever it is (Lists marked stale first, by the caller, if it isn't the one showing). Otherwise a change
 * settled after the card left: only Lists, if it is the screen showing, is refreshed, since a refresh starts it over;
 * on any other screen Lists is marked to reload when Back next brings it up.
 *
 * `online` is the browser's own hint (navigator.onLine). With none, a refresh waits for the connection
 * (`refresh_when_online`), and then follows the rule for a change settled after leaving: a refresh then, long after
 * the card left, could start over a screen the user has moved on to, such as another card with its sheet open.
 */
export function afterLeaving(at: { justLeft: boolean; onLists: boolean; online: boolean }): LeaveRefresh {
  if (!at.justLeft && !at.onLists) return "mark_stale";
  return at.online ? "refresh" : "refresh_when_online";
}

/** What to do when the connection comes back after a refresh had to wait. */
export function whenBackOnline(at: { onLists: boolean }): LeaveRefresh {
  return afterLeaving({ justLeft: false, onLists: at.onLists, online: true });
}
