import { getDeck, type DeckPage } from "@/core/deck-service";
import { deckChoiceFromParams, toDeckFilters } from "@/core/filters";
import { measure } from "@/core/timing";
import { withDeferredCacheWrites } from "@/core/tmdb";
import type { DiscoveryMode } from "@/core/types";
import { deferAfterResponse } from "@/lib/after-response";
import { getCurrentUserForRequest } from "@/lib/current-user";

// One page of the signed-in user's deck, for the Discover screen. Thin glue
// (CLAUDE.md rule 3): it resolves the user from the session cookie, passes the
// query to core, and turns the result into a status code. Core validates the
// mode and the cursor, and turns the filter choice into the deck's filters.
//
// A GET route rather than a server action on purpose: Next.js runs a page's
// server actions one at a time, so a page fetch sent as an action would wait
// behind every card tap, and every tap behind the fetch.
//
//   GET /api/deck?cursor=<nextCursor>&shuffle=<seed>&mode=<mode>&type=&genre=&era=&mine=
//
// The filter parameters are core's filter choice (filterChoiceToParams in
// src/core/filters). A cursor only works with the mode and filters it came
// from: anything else is invalid_deck_query. `shuffle` names the deal of a
// first page (a call without a cursor), so the client can ask for the same
// deal again. Core checks it and ignores it beside a cursor.
//
// 200 { ok: true, page }      a DeckPage (cards, locked, or no_seeds)
// 400 { ok: false, error }    invalid_deck_query: a bad mode, a bad shuffle seed, or a stale cursor. Start again without a cursor.
// 401 { ok: false, error }    signed_out: no session, or the user row is gone
// 503 { ok: false, error }    unavailable: TMDB (or the database) failed. Retry later.
export const dynamic = "force-dynamic";

export type DeckResponse =
  | { ok: true; page: DeckPage }
  | { ok: false; error: "invalid_deck_query" | "signed_out" | "unavailable" };

function reply(body: DeckResponse, status: number): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// Each call prints one timing line (src/core/timing, issue 292), the session read and every refusal included.
// TMDB cache writes land after the response (issue 291), so a cold deal doesn't wait on them.
export function GET(request: Request): Promise<Response> {
  return measure("deck", () => withDeferredCacheWrites(deferAfterResponse, () => deckPage(request)), {
    status: (response) => response.status,
  });
}

async function deckPage(request: Request): Promise<Response> {
  const user = await getCurrentUserForRequest();
  if (!user) return reply({ ok: false, error: "signed_out" }, 401);

  const params = new URL(request.url).searchParams;
  const cursor = params.get("cursor");
  // Unknown filter values fall back to "any". The mode stays raw, so core can refuse an unknown one.
  const { mode, filters } = deckChoiceFromParams(params);

  try {
    const result = await getDeck(user.id, {
      cursor: cursor || null,
      shuffleSeed: params.get("shuffle") || null,
      // Core rejects an unknown mode with invalid_deck_query.
      ...(mode ? { mode: mode as DiscoveryMode } : {}),
      // Era presets resolve against the server's clock, so "Recent" stays recent.
      filters: toDeckFilters(filters, new Date()),
    });
    if (result.ok) return reply({ ok: true, page: result.value }, 200);
    if (result.error.code === "invalid_deck_query") return reply({ ok: false, error: "invalid_deck_query" }, 400);
    // The session outlived its user row: the client reloads to the sign-in screen.
    if (result.error.code === "unknown_user" || result.error.code === "invalid_user") {
      return reply({ ok: false, error: "signed_out" }, 401);
    }
    // Any other refusal (an error code added later) reads as a failure to retry.
    console.error("deck: getDeck refused:", result.error);
    return reply({ ok: false, error: "unavailable" }, 503);
  } catch (err) {
    // getDeck throws when TMDB is down (every list or details lookup failed).
    console.error("deck: getDeck failed:", err);
    return reply({ ok: false, error: "unavailable" }, 503);
  }
}
