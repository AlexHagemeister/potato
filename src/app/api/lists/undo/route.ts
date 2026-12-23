import { undoAction, type ActionResult } from "@/app/(app)/lists/saves";
import type { ActionOutcome } from "@/core/library";
import { handleJsonPost, REVIEW_BODY_LIMIT } from "@/lib/json-post";

// Undo on the Lists tab: of a move, an edit, or a removal. Thin glue
// (CLAUDE.md rule 3), like POST /api/lists/seen. `outcome` is the answer of
// the save it undoes. Core checks it and puts the title back only if nothing
// changed it since (its compare-and-set).
//
// A route rather than a server action because of issue 113, for the reason
// /api/lists/seen gives.
//
//   POST /api/lists/undo   { title: { mediaType, tmdbId }, outcome: { previous, current } }
//
// 200 ActionResult<ActionOutcome>   undone, or refused with the message the screen shows
// 400, 403, 413, 415                refused before undoing (src/lib/json-post): not JSON, cross-site, too big, not sent as JSON
export const dynamic = "force-dynamic";
// Telling friends waits about two minutes after the response (lib/tell-friends.ts).
export const maxDuration = 180;

const NOT_UNDONE: ActionResult<ActionOutcome> = { ok: false, error: "Couldn't undo. Try again." };

type Args = Parameters<typeof undoAction>;

export function POST(request: Request): Promise<Response> {
  return handleJsonPost(request, NOT_UNDONE, ({ title, outcome }) => undoAction(title as Args[0], outcome as Args[1]), REVIEW_BODY_LIMIT);
}
