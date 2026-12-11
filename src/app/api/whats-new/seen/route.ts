import { markNotesSeen } from "@/core/whats-new";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { handleJsonPost } from "@/lib/json-post";

// Records that the signed-in user closed the What's-new screen (issue 231).
// Thin glue (CLAUDE.md rule 3): it resolves the user from the session cookie
// and passes the ids to core, which records only the notes that user is being
// shown.
//
// A route rather than a server action: an app left open across a deploy can't
// call the new deployment's server actions, and this close must still save.
//
//   POST /api/whats-new/seen   { ids: ["note-id", ...] }
//
// 200 { ok: true }    recorded, or nothing to record. The answer is the same
//                     whether or not an id names a note, so it tells nothing
//                     about notes the user is not shown.
// 200 { ok: false }   signed out, not a list of ids, or the save failed
//                     (logged). The screen has closed already, and shows
//                     again on the next load.
// 400 / 403 / 413 / 415   { ok: false }: the request failed json-post's checks.
export const dynamic = "force-dynamic";

export type SeenResponse = { ok: boolean };

export async function POST(request: Request): Promise<Response> {
  return handleJsonPost<SeenResponse>(request, { ok: false }, async (fields) => {
    const user = await getCurrentUserForRequest();
    if (!user) return { ok: false };
    try {
      const result = await markNotesSeen(user.id, fields.ids);
      return { ok: result.ok };
    } catch (err) {
      console.error("whats-new: could not record closed notes:", err);
      return { ok: false };
    }
  });
}
