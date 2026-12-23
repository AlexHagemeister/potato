import { removeRatingAction, type ActionResult } from "@/app/(app)/lists/saves";
import type { ActionOutcome } from "@/core/library";
import { handleJsonPost, REVIEW_BODY_LIMIT } from "@/lib/json-post";

// Remove rating and review, confirmed in the Edit rating sheet (issue 43).
// Thin glue (CLAUDE.md rule 3), like POST /api/lists/seen. `rating` and
// `review` are what the sheet showed: core removes them only while the title
// still has exactly those, so a removal never erases a rating or review the
// user did not see.
//
// A route rather than a server action because of issue 113, for the reason
// /api/lists/seen gives.
//
//   POST /api/lists/rating/remove   { title: { mediaType, tmdbId }, rating, review: string | null }
//
// 200 ActionResult<ActionOutcome>   removed, or refused with the message the screen shows
// 400, 403, 413, 415                refused before removing (src/lib/json-post): not JSON, cross-site, too big, not sent as JSON
export const dynamic = "force-dynamic";
// Telling friends waits about two minutes after the response (lib/tell-friends.ts).
export const maxDuration = 180;

const NOT_REMOVED: ActionResult<ActionOutcome> = { ok: false, error: "Couldn't remove. Try again." };

type Args = Parameters<typeof removeRatingAction>;

export function POST(request: Request): Promise<Response> {
  return handleJsonPost(request, NOT_REMOVED, ({ title, rating, review }) =>
    removeRatingAction(title as Args[0], rating as Args[1], review as Args[2]),
    REVIEW_BODY_LIMIT,
  );
}
