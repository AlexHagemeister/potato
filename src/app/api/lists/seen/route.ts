import { markSeenAction, type ActionResult } from "@/app/(app)/lists/saves";
import type { ActionOutcome } from "@/core/library";
import { handleJsonPost, REVIEW_BODY_LIMIT } from "@/lib/json-post";

// Watchlist to Seen on the Lists tab, with the rating and the optional
// review. Thin glue (CLAUDE.md rule 3), like POST /api/deck/sort: it reads
// the body and calls the function that resolves the user from the session
// cookie, calls core, and words core's refusals. Core checks the title, the
// rating, and the review, and moves the title only while it is on the
// Watchlist.
//
// A route rather than a server action because of issue 113: a save sent as a
// server action could wait in the browser behind another one, and was lost
// if the page closed meanwhile.
//
//   POST /api/lists/seen   { title: { mediaType, tmdbId }, rating, review: string, writeId?: string }
//
// `writeId` is the sheet's own id (issue 366), the same on each of its Saves: one sent again after a Save that
// landed with no answer gets that Save's answer, so its Undo still goes back to the Watchlist.
//
// 200 ActionResult<ActionOutcome>   saved, or refused with the message the screen shows
// 400, 403, 413, 415                refused before saving (src/lib/json-post): not JSON, cross-site, too big, not sent as JSON
export const dynamic = "force-dynamic";
// Telling friends waits about two minutes after the response (lib/tell-friends.ts).
export const maxDuration = 180;

const NOT_SAVED: ActionResult<ActionOutcome> = { ok: false, error: "Couldn't save that. Try again." };

type Args = Parameters<typeof markSeenAction>;

export function POST(request: Request): Promise<Response> {
  return handleJsonPost(request, NOT_SAVED, ({ title, rating, review, writeId }) =>
    markSeenAction(title as Args[0], rating as Args[1], review as Args[2], writeId as Args[3]),
    REVIEW_BODY_LIMIT,
  );
}
