// What Search does when a status read of its rows fails (search-screen.tsx), kept apart so the rule has a unit test.

/**
 * `start_over`: search again from the first page and scroll to the top, as a fresh visit does. `keep`: leave the rows
 * and the scroll position as they are, with the titles that were to be read still showing no status.
 *
 * Starting over is for when the rows' statuses can't be trusted at all: the change log no longer reaches back to
 * them (`lost`), or they are rows kept for Back whose one full read failed (`recheck`). A failed re-read of only the
 * titles changed since (a card write that settled, often one that failed with no connection, so this read fails
 * too) keeps the rows: starting over then would throw away the rows and scroll position for one badge, and the search
 * would most likely fail as well (issue 187's review, finding 1).
 */
export function afterFailedStatusRead(read: { lost: boolean; recheck: boolean }): "start_over" | "keep" {
  return read.lost || read.recheck ? "start_over" : "keep";
}
