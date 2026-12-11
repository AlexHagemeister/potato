import { getFriendsOnTitles, MAX_TITLES_PER_READ, type TitleFriends } from "@/core/friends";
import { parseTitleKey } from "@/core/title-id";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { notFoundResponse, requestFlags } from "@/lib/request-flags";

// The signed-in user's friends' ratings and reviews of some titles, for the
// Reviews section of a card (issue 229), behind the `friends` flag. Thin glue
// (CLAUDE.md rule 3): it resolves the reader from the session cookie, never
// from client input, and calls core, which checks on every call who the
// reader's friends are right now and what of theirs a friend may read.
//
// A GET route rather than a server action, like /api/similar: the section
// loads after the card is up, and a server action would queue behind card
// taps. One call takes several titles, so the deck asks once for the card on
// screen and the ones queued behind it.
//
//   GET /api/friends/titles?titles=<mediaType>:<tmdbId>,<mediaType>:<tmdbId>,...
//
// 200 { ok: true, titles }    TitleFriends[]: only the titles a friend has on Seen (often none)
// 400 { ok: false, error }    invalid: a title key does not parse, or more than MAX_TITLES_PER_READ titles
// 401 { ok: false, error }    signed_out: no session, or the user row is gone
// 404 (empty)                 the flag is off for this account, and every other method for everyone
//                             (requestFlags.route, issue 262). Nothing of the feature is in the answer.
//                             OPTIONS on Vercel answers 204 (empty) instead, as an unknown path does there (issue 344).
// 503 { ok: false, error }    unavailable: the database failed. The card shows nothing extra.
export const dynamic = "force-dynamic";

export type FriendsOnTitlesResponse =
  | { ok: true; titles: TitleFriends[] }
  | { ok: false; error: "invalid" | "signed_out" | "unavailable" };

function reply(body: FriendsOnTitlesResponse, status: number): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// requestFlags.route reads the flag before read runs: with it off, a signed-out caller included, an empty 404.
async function read(request: Request): Promise<Response> {
  const user = await getCurrentUserForRequest();
  if (!user) return reply({ ok: false, error: "signed_out" }, 401);

  const raw = new URL(request.url).searchParams.get("titles") ?? "";
  const keys = raw === "" ? [] : raw.split(",");
  if (keys.length > MAX_TITLES_PER_READ) return reply({ ok: false, error: "invalid" }, 400);
  const refs = keys.map(parseTitleKey);
  if (refs.some((ref) => ref === null)) return reply({ ok: false, error: "invalid" }, 400);

  try {
    const result = await getFriendsOnTitles(user.id, refs);
    if (result.ok) return reply({ ok: true, titles: result.value }, 200);
    // The flag went off between the check above and core's own: the same empty 404.
    if (result.error.code === "feature_off") return notFoundResponse();
    if (result.error.code === "invalid_title") return reply({ ok: false, error: "invalid" }, 400);
    if (result.error.code === "unknown_user" || result.error.code === "invalid_user") {
      return reply({ ok: false, error: "signed_out" }, 401);
    }
    console.error("friends on titles: the read was refused:", result.error);
    return reply({ ok: false, error: "unavailable" }, 503);
  } catch (err) {
    console.error("friends on titles: the read failed:", err);
    return reply({ ok: false, error: "unavailable" }, 503);
  }
}

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = requestFlags.route("friends", { GET: read });
