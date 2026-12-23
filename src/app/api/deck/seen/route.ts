import { markSeenAction, type DeckActionResult } from "@/app/(app)/_deck/saves";
import { handleJsonPost, REVIEW_BODY_LIMIT } from "@/lib/json-post";

// Seen it on a card, on Discover or on a title card, with the rating and the
// optional review. Thin glue (CLAUDE.md rule 3), like POST /api/deck/sort: it
// reads the body and calls the function that resolves the user from the
// session cookie, calls core, and words core's refusals. Core checks the
// title, the rating, and the review, and leaves a title that is Seen already
// exactly as it is (issue 65).
//
// A route rather than a server action because of issue 113, for the reason
// /api/deck/sort gives: a save sent as a server action could wait in the
// browser behind another one, and was lost if the page closed meanwhile.
//
//   POST /api/deck/seen   { title: { mediaType, tmdbId }, rating, review: string | null, deck?: { mode, source }, writeId?: string }
//
// `deck` comes only from a Discover card: the deck it was dealt from, which core logs the sort with (issue 284). A
// title card sends none, and nothing is logged. `writeId` is the sheet's own id (issue 366), the same on each of its
// Saves: one sent again after a Save that landed with no answer gets that Save's answer, so its Undo still works.
//
// 200 DeckActionResult      saved, or refused with the message the screen shows
// 400, 403, 413, 415        refused before saving (src/lib/json-post): not JSON, cross-site, too big, not sent as JSON
export const dynamic = "force-dynamic";
// Telling friends waits about two minutes after the response (lib/tell-friends.ts).
export const maxDuration = 180;

const NOT_SAVED: DeckActionResult = { ok: false, error: "Couldn't save. Try again." };

type Args = Parameters<typeof markSeenAction>;

export function POST(request: Request): Promise<Response> {
  return handleJsonPost(request, NOT_SAVED, ({ title, rating, review, deck, writeId }) =>
    markSeenAction(title as Args[0], rating as Args[1], review as Args[2], deck as Args[3], writeId as Args[4]),
    REVIEW_BODY_LIMIT,
  );
}
