import { markUsernameAsked } from "@/core/usernames";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { handleJsonPost } from "@/lib/json-post";

// Records that the app has just asked the signed-in user for a username
// (issue 236), which starts the week before the next reminder on every
// device. Thin glue (CLAUDE.md rule 3): it resolves the user from the session
// cookie and calls core, which owns the rule (core/usernames/ask.ts).
//
// Part of Friends (issue 221).
//
// A route rather than a server action, like /api/whats-new/seen: an app left
// open across a deploy can't call the new deployment's server actions.
//
//   POST /api/username/asked   {}
//
// 200 { ok: true }    recorded.
// 200 { ok: false }   signed out, or the save failed (logged). The ask then
//                     comes up again on the next start.
// 400 / 403 / 413 / 415   { ok: false }: the request failed json-post's checks.
export const dynamic = "force-dynamic";

export type AskedResponse = { ok: boolean };

export async function POST(request: Request): Promise<Response> {
  return handleJsonPost<AskedResponse>(request, { ok: false }, async () => {
    const user = await getCurrentUserForRequest();
    if (!user) return { ok: false };
    try {
      const result = await markUsernameAsked(user.id);
      return { ok: result.ok };
    } catch (err) {
      console.error("usernames: could not record the ask:", err);
      return { ok: false };
    }
  });
}
