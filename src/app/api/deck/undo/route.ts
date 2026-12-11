import { undoSortAction, type DeckActionResult } from "@/app/(app)/_deck/saves";
import { handleJsonPost, REVIEW_BODY_LIMIT } from "@/lib/json-post";

// Undo on Discover. Thin glue (CLAUDE.md rule 3), like POST /api/deck/sort:
// it reads the body and calls the function that resolves the user from the
// session cookie, calls core, and words core's refusals. `outcome` is the
// answer of the sort it undoes, as that answer came. Core checks it and puts
// the title back only if nothing changed it since (its compare-and-set).
//
// A route rather than a server action because of issue 113, for the reason
// /api/deck/sort gives.
//
//   POST /api/deck/undo   { title: { mediaType, tmdbId }, outcome: { previous, current } }
//
// 200 DeckActionResult      undone, or refused with the message the screen shows
// 400, 403, 413, 415        refused before undoing (src/lib/json-post): not JSON, cross-site, too big, not sent as JSON
export const dynamic = "force-dynamic";

const NOT_UNDONE: DeckActionResult = { ok: false, error: "Couldn't undo. Try again." };

type Args = Parameters<typeof undoSortAction>;

export function POST(request: Request): Promise<Response> {
  return handleJsonPost(request, NOT_UNDONE, ({ title, outcome }) => undoSortAction(title as Args[0], outcome as Args[1]), REVIEW_BODY_LIMIT);
}
