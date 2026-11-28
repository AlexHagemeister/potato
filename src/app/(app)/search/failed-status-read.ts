// What Search does when a status read of its rows fails (search-screen.tsx), kept apart so the rule has a unit test.

/**
 * `start_over`: search again from the first page and scroll to the top, as a fresh visit does. `keep`: leave the rows
 * and the scroll position as they are, with the titles that were to be read still showing no status.
 *
 * Starting over is only for when the change log no longer reaches back to the rows (`lost`), so the screen can't
 * say which statuses to read. A failed read keeps the rows, whether it was the one full read of rows kept for Back or
 * a re-read of the titles changed since (a card write that settled, often one that failed with no connection, so this
 * read fails too). Starting over then would throw away the rows and the scroll position, and the search would most
 * likely fail as well, leaving an error where the rows were (issue 187's review, finding 1). No stale status can show:
 * the rows that were to be read show none until a later read lands, which the next change on this page sends.
 */
export function afterFailedStatusRead(read: { lost: boolean }): "start_over" | "keep" {
  return read.lost ? "start_over" : "keep";
}
