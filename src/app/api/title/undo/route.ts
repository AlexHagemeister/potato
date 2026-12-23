import { undoCardSortAction, type DeckActionResult } from "@/app/(app)/_deck/saves";
import { handleJsonPost, REVIEW_BODY_LIMIT } from "@/lib/json-post";

// Undo on a title card (Search, Lists). Thin glue (CLAUDE.md rule 3), like
// POST /api/deck/undo, and the same undo in core. The one difference: a
// refusal because the title changed since carries the title's row as it is
// now, so the card can show where it really is (issue 49).
//
// A route rather than a server action because of issue 113, for the reason
// /api/deck/sort gives.
//
//   POST /api/title/undo   { title: { mediaType, tmdbId }, outcome: { previous, current } }
//
// 200 DeckActionResult      undone, or refused with the message the screen shows
// 400, 403, 413, 415        refused before undoing (src/lib/json-post): not JSON, cross-site, too big, not sent as JSON
export const dynamic = "force-dynamic";
// Telling friends waits about two minutes after the response (lib/tell-friends.ts).
export const maxDuration = 180;

const NOT_UNDONE: DeckActionResult = { ok: false, error: "Couldn't undo. Try again." };

type Args = Parameters<typeof undoCardSortAction>;

export function POST(request: Request): Promise<Response> {
  return handleJsonPost(request, NOT_UNDONE, ({ title, outcome }) => undoCardSortAction(title as Args[0], outcome as Args[1]), REVIEW_BODY_LIMIT);
}
