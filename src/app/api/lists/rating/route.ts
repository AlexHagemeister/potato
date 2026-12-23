import { editRatingAction, type ActionResult } from "@/app/(app)/lists/saves";
import type { ActionOutcome } from "@/core/library";
import { handleJsonPost, REVIEW_BODY_LIMIT } from "@/lib/json-post";

// Edit rating, from the Lists tab or a Seen title's card. Thin glue
// (CLAUDE.md rule 3), like POST /api/lists/seen. `shown` is the rating and
// review the sheet opened with: core saves the edit only while the title
// still has exactly those (issue 103), so the edit never overwrites a rating
// or review the user did not see.
//
// A route rather than a server action because of issue 113, for the reason
// /api/lists/seen gives.
//
//   POST /api/lists/rating   { title: { mediaType, tmdbId }, rating, review: string, shown: { rating, review: string | null }, writeId?: string }
//
// `writeId` is the Edit rating sheet's own id (issue 368), sent with its first Save: one sent again after a Save that
// landed with no answer gets that Save's answer, so its Undo still goes back to the rating the sheet opened with.
//
// 200 ActionResult<ActionOutcome>   saved, or refused with the message the screen shows
// 400, 403, 413, 415                refused before saving (src/lib/json-post): not JSON, cross-site, too big, not sent as JSON
export const dynamic = "force-dynamic";
// Telling friends waits about two minutes after the response (lib/tell-friends.ts).
export const maxDuration = 180;

const NOT_SAVED: ActionResult<ActionOutcome> = { ok: false, error: "Couldn't save that. Try again." };

type Args = Parameters<typeof editRatingAction>;

export function POST(request: Request): Promise<Response> {
  return handleJsonPost(request, NOT_SAVED, ({ title, rating, review, shown, writeId }) =>
    editRatingAction(title as Args[0], rating as Args[1], review as Args[2], shown as Args[3], writeId as Args[4]),
    REVIEW_BODY_LIMIT,
  );
}
