import { sortDeckCardAction, type DeckActionResult } from "@/app/(app)/_deck/saves";
import { handleJsonPost } from "@/lib/json-post";

// Pass, Skip, or Watchlist on a Discover card. Thin glue (CLAUDE.md rule 3):
// it reads the body and calls the function (_deck/saves.ts) that resolves the
// user from the session cookie, calls core, and words core's refusals. Core checks the title and the sort, and keeps its
// compare-and-set rules (issues 74 and 83).
//
// A route rather than a server action because of issue 106: Next.js runs a
// page's server actions one at a time, so taps faster than the saves queued
// in the browser, and a reload or a closed home-screen app dropped the queue.
// The deck sends each sort the moment it is tapped, with fetch's keepalive,
// so the request outlives the page.
//
//   POST /api/deck/sort   { kind: "pass" | "skip" | "watchlist", title: { mediaType, tmdbId }, deck?: { mode, source }, writeId?: string }
//
// `deck` is the deck the card was dealt from, which core logs the sort with (issue 284). A client from before it
// sends none, and the sort saves with nothing logged. `writeId` is the tap's own id, which its Undo names
// (POST /api/deck/undo, issue 338). A sort whose Undo arrived first writes nothing and answers `undone`.
//
// 200 DeckActionResult      saved, or refused with the message the screen shows
// 400, 403, 413, 415        refused before saving (src/lib/json-post): not JSON, cross-site, too big, not sent as JSON
export const dynamic = "force-dynamic";
// Telling friends waits about two minutes after the response (lib/tell-friends.ts).
export const maxDuration = 180;

const NOT_SAVED: DeckActionResult = { ok: false, error: "Couldn't save. Try again." };

type SortArgs = Parameters<typeof sortDeckCardAction>;

export function POST(request: Request): Promise<Response> {
  // Core refuses an unknown kind or a malformed title, and the function words it. A malformed deck context saves without logging.
  return handleJsonPost(request, NOT_SAVED, ({ kind, title, deck, writeId }) =>
    sortDeckCardAction(kind as SortArgs[0], title as SortArgs[1], deck as SortArgs[2], writeId as SortArgs[3]),
  );
}
