import { addToWatchlistAction, type ActionResult } from "@/app/(app)/lists/saves";
import type { ActionOutcome } from "@/core/library";
import { handleJsonPost } from "@/lib/json-post";

// Passed to Watchlist on the Lists tab. Thin glue (CLAUDE.md rule 3), like
// POST /api/lists/seen. Core moves the title only while it is on the Passed
// list.
//
// A route rather than a server action because of issue 113, for the reason
// /api/lists/seen gives.
//
//   POST /api/lists/watchlist   { title: { mediaType, tmdbId } }
//
// 200 ActionResult<ActionOutcome>   saved, or refused with the message the screen shows
// 400, 403, 413, 415                refused before saving (src/lib/json-post): not JSON, cross-site, too big, not sent as JSON
export const dynamic = "force-dynamic";
// Telling friends waits about two minutes after the response (lib/tell-friends.ts).
export const maxDuration = 180;

const NOT_SAVED: ActionResult<ActionOutcome> = { ok: false, error: "Couldn't save that. Try again." };

type Args = Parameters<typeof addToWatchlistAction>;

export function POST(request: Request): Promise<Response> {
  return handleJsonPost(request, NOT_SAVED, ({ title }) => addToWatchlistAction(title as Args[0]));
}
