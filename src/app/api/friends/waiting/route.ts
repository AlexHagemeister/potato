import { countWaitingRequests } from "@/core/friends";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { notFoundResponse, requestFlags } from "@/lib/request-flags";

// How many friend requests wait for the signed-in user's answer: the dot on the Friends tab. Thin glue (CLAUDE.md
// rule 3): the reader comes from the session cookie, never from client input, and core decides what counts
// (countWaitingRequests in src/core/friends/friends.ts: the same people the Friends screen lists as requests).
//
// A GET route rather than a server action, like /api/friends/titles: the tab asks for it on its own, after the page
// is up and when the app comes back to the foreground, and a server action would queue behind card taps. The shell
// layout does not read it, so no page load waits on it.
//
//   GET /api/friends/waiting
//
// 200 { ok: true, count }     requests waiting (0 when none)
// 401 { ok: false, error }    signed_out: no session, or the user row is gone
// 404 (empty)                 the flag is off for this account, and every other method for everyone
//                             (requestFlags.route, issue 262). Nothing of the feature is in the answer.
//                             OPTIONS on Vercel answers 204 (empty) instead, as an unknown path does there (issue 344).
// 503 { ok: false, error }    unavailable: the database failed. The dot stays as it was.
export const dynamic = "force-dynamic";

export type WaitingRequestsResponse = { ok: true; count: number } | { ok: false; error: "signed_out" | "unavailable" };

function reply(body: WaitingRequestsResponse, status: number): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// requestFlags.route reads the flag before read runs: with it off, a signed-out caller included, an empty 404.
async function read(): Promise<Response> {
  const user = await getCurrentUserForRequest();
  if (!user) return reply({ ok: false, error: "signed_out" }, 401);
  try {
    const result = await countWaitingRequests(user.id);
    if (result.ok) return reply({ ok: true, count: result.value }, 200);
    // The flag went off between the check above and core's own: the same empty 404.
    if (result.error.code === "feature_off") return notFoundResponse();
    if (result.error.code === "unknown_user" || result.error.code === "invalid_user") {
      return reply({ ok: false, error: "signed_out" }, 401);
    }
    console.error("waiting requests: the read was refused:", result.error);
    return reply({ ok: false, error: "unavailable" }, 503);
  } catch (err) {
    console.error("waiting requests: the read failed:", err);
    return reply({ ok: false, error: "unavailable" }, 503);
  }
}

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = requestFlags.route("friends", { GET: read });
