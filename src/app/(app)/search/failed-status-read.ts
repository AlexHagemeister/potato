// What Search does when a status read of its rows fails (search-screen.tsx), kept apart so the rule has a unit test.

/**
 * `start_over`: search again from the first page and scroll to the top, as a fresh visit does. `keep`: leave the rows
 * and the scroll position as they are, and send the same read again once the connection comes back (the browser's
 * `online` event, issue 266): the titles changed since show no status until then, and the titles only asked to be read
 * again (a few seconds after a write settled, issue 197) keep the status they showed.
 *
 * Starting over is only for when the change log no longer reaches back to the rows (`lost`), so the screen can't
 * say which statuses to read. A failed read keeps the rows, whether it was the one full read of rows kept for Back or
 * a re-read of the titles changed since (a card write that settled, often one that failed with no connection, so this
 * read fails too). Starting over then would throw away the rows and the scroll position, and the search would most
 * likely fail as well, leaving an error where the rows were (issue 187's review, finding 1). A title changed since
 * shows no status until a later read lands. A title asked to be read again keeps its status, which may be the one from
 * before a write whose answer was lost (issue 197). The later read comes when the connection comes back, or sooner
 * with the next change or ask on this page. A connection that never drops (Wi-Fi with no internet) sends no `online`
 * event, so there the later read waits for the next change or ask.
 */
export function afterFailedStatusRead(read: { lost: boolean }): "start_over" | "keep" {
  return read.lost ? "start_over" : "keep";
}
