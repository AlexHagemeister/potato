import { claimFeedbackAsk } from "@/core/feedback";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { handleJsonPost } from "@/lib/json-post";

// Claims the ask for feedback the app is about to show the signed-in user
// (issue 317). It counts, and is recorded, only when no ask counted in the
// last week, on any page or device: a page open since before another one
// asked must not ask again. Thin glue (CLAUDE.md rule 3): it resolves the
// user from the session cookie and calls core, which owns the rule
// (core/feedback/ask.ts).
//
// A route rather than a server action, like /api/username/asked: an app left
// open across a deploy can't call the new deployment's server actions.
//
//   POST /api/feedback/asked   {}
//
// 200 { ok: true, counts: true }    recorded: show the ask.
// 200 { ok: true, counts: false }   asked within the week elsewhere: don't.
// 200 { ok: false, counts: false }  signed out, or the save failed (logged).
//                                   Not shown. It comes up on a later start.
// 400 / 403 / 415                   { ok: false, counts: false }: the request
//                                   failed json-post's checks.
export const dynamic = "force-dynamic";

export type FeedbackAskedResponse = { ok: boolean; counts: boolean };

const NO: FeedbackAskedResponse = { ok: false, counts: false };

export async function POST(request: Request): Promise<Response> {
  return handleJsonPost<FeedbackAskedResponse>(request, NO, async () => {
    const user = await getCurrentUserForRequest();
    if (!user) return NO;
    try {
      const result = await claimFeedbackAsk(user.id);
      if (result.ok) return { ok: true, counts: result.value.counts };
      console.error("feedback: could not record the ask:", result.error.code);
      return NO;
    } catch (err) {
      console.error(`feedback: could not record the ask (${err instanceof Error ? err.name : typeof err})`);
      return NO;
    }
  });
}
