import { sortCardAction, type DeckActionResult } from "@/app/(app)/_deck/saves";
import { handleJsonPost } from "@/lib/json-post";

// Pass, Skip, or Watchlist on a title card (Search, Lists). Thin glue
// (CLAUDE.md rule 3), like POST /api/deck/sort: it reads the body and calls
// the function that resolves the user from the session cookie, calls core,
// and words core's refusals. Unlike a Discover card's sort, this one moves a
// title from the list it is on, and core refuses only a Seen title (issues 43
// and 74). Seen it on a title card is POST /api/deck/seen.
//
// A route rather than a server action because of issue 113, for the reason
// /api/deck/sort gives.
//
//   POST /api/title/sort   { kind: "pass" | "skip" | "watchlist", title: { mediaType, tmdbId }, writeId?: string }
//
// `writeId` is the tap's own id: sent again after a lost answer, it is answered as the first send was, and writes
// nothing. A client from before it sends none.
//
// 200 DeckActionResult      saved, or refused with the message the screen shows
// 400, 403, 413, 415        refused before saving (src/lib/json-post): not JSON, cross-site, too big, not sent as JSON
export const dynamic = "force-dynamic";
// Telling friends waits about two minutes after the response (lib/tell-friends.ts).
export const maxDuration = 180;

const NOT_SAVED: DeckActionResult = { ok: false, error: "Couldn't save. Try again." };

type Args = Parameters<typeof sortCardAction>;

export function POST(request: Request): Promise<Response> {
  // Core refuses an unknown kind or a malformed title, and the function words it.
  return handleJsonPost(request, NOT_SAVED, ({ kind, title, writeId }) =>
    sortCardAction(kind as Args[0], title as Args[1], writeId as Args[2]),
  );
}
