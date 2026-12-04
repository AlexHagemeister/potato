import { markFeedbackAsked } from "@/core/feedback";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { handleJsonPost } from "@/lib/json-post";

// Records that the app has just asked the signed-in user for feedback (issue
// 317), which starts the week before the next ask on every device. Thin glue
// (CLAUDE.md rule 3): it resolves the user from the session cookie and calls
// core, which owns the rule (core/feedback/ask.ts).
//
// A route rather than a server action, like /api/username/asked: an app left
// open across a deploy can't call the new deployment's server actions.
//
//   POST /api/feedback/asked   {}
//
// 200 { ok: true }    recorded.
// 200 { ok: false }   signed out, or the save failed (logged). The ask then
//                     comes up again on the next start.
// 400 / 403 / 415     { ok: false }: the request failed json-post's checks.
export const dynamic = "force-dynamic";

export type FeedbackAskedResponse = { ok: boolean };

export async function POST(request: Request): Promise<Response> {
  return handleJsonPost<FeedbackAskedResponse>(request, { ok: false }, async () => {
    const user = await getCurrentUserForRequest();
    if (!user) return { ok: false };
    try {
      const result = await markFeedbackAsked(user.id);
      if (!result.ok) console.error("feedback: could not record the ask:", result.error.code);
      return { ok: result.ok };
    } catch (err) {
      console.error(`feedback: could not record the ask (${err instanceof Error ? err.name : typeof err})`);
      return { ok: false };
    }
  });
}
