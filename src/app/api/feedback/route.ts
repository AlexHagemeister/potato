import { sendFeedback } from "@/core/feedback";
import { pgErrorCode } from "@/core/pg-error";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { FEEDBACK_BODY_LIMIT, handleJsonPost } from "@/lib/json-post";

// Stores a feedback report from the signed-in user (issue 255). Thin glue
// (CLAUDE.md rule 3): it resolves the user from the session cookie and calls
// core, which checks the text, keeps the screen as a path only, stamps the
// version, and holds the daily cap (core/feedback).
//
// For every signed-in account, with no flag. A route rather than a server
// action, like /api/whats-new/seen: an app left open across a deploy can't
// call the new deployment's server actions, and a report about a stale app
// is exactly the kind that must still arrive.
//
//   POST /api/feedback   { text: string, screen?: string, source?: "profile" | "prompt" }
//
// source is where it was written: Profile's row (the default) or the weekly
// prompt (issue 317). Anything else is stored as "profile".
//
// 200 { ok: true }                        stored.
// 200 { ok: false, error: "signed_out" }  no session. Nothing stored.
// 200 { ok: false, error: "empty" | "too_long" | "invalid" }
//                                         the text was refused. Nothing stored.
// 200 { ok: false, error: "too_many" }    the account's day is full.
// 200 { ok: false, error: "failed" }      the save failed (logged). Try again.
// 400 / 403 / 413 / 415  { ok: false, error: "failed" }: the request failed json-post's checks.
export const dynamic = "force-dynamic";

export type FeedbackError = "signed_out" | "empty" | "too_long" | "invalid" | "too_many" | "failed";
export type FeedbackResponse = { ok: true } | { ok: false; error: FeedbackError };

/** The error's class name only (NeonDbError, TypeError, ...), never its message. */
function errorKind(err: unknown): string {
  return err instanceof Error ? err.name : typeof err;
}

export async function POST(request: Request): Promise<Response> {
  return handleJsonPost<FeedbackResponse>(request, { ok: false, error: "failed" }, async (fields) => {
    const user = await getCurrentUserForRequest();
    if (!user) return { ok: false, error: "signed_out" };
    try {
      const result = await sendFeedback(user.id, { text: fields.text, screen: fields.screen, source: fields.source });
      if (result.ok) return { ok: true };
      const { error } = result;
      if (error.code === "invalid_feedback") {
        return { ok: false, error: error.reason === "empty" || error.reason === "too_long" ? error.reason : "invalid" };
      }
      if (error.code === "too_much_feedback") return { ok: false, error: "too_many" };
      console.error("feedback: the report was refused:", error.code);
      return { ok: false, error: "failed" };
    } catch (err) {
      // Never the error itself: a failed query's message carries its parameters, the user id and the whole report,
      // and people were told their words go only to Alex. The Postgres code and the error's kind are enough to start.
      console.error(`feedback: could not store the report (${errorKind(err)}, postgres code ${pgErrorCode(err) ?? "none"})`);
      return { ok: false, error: "failed" };
    }
  }, FEEDBACK_BODY_LIMIT);
}
