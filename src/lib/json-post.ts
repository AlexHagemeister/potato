import { MAX_FEEDBACK_LENGTH } from "@/core/feedback/rule";
import { REVIEW_MAX_LENGTH } from "@/core/library/types";
import { readCappedBody, TOO_BIG_HEADERS } from "./capped-body";

// HTTP glue for the app's own JSON POST routes (every save that touches a
// title's row, and the deck's choice save: issues 106 and 113): the checks a
// request must pass before its body reaches the route's handler, and the
// reply. No app logic: the handler calls core.
//
// The checks stand in for what Next.js server actions did for free (they
// refuse a cross-origin POST):
// - Sec-Fetch-Site "cross-site" or "same-site" is refused (403). The app only
//   ever calls these routes from its own pages ("same-origin"). A browser too
//   old to send the header is let through, and the next two checks still hold.
// - The body must be sent as JSON (415). A page on another site can't send
//   JSON without a CORS preflight, and the app answers none.
// - The body must fit the route's byte cap (413, issue 301): JSON_BODY_LIMIT
//   unless the route names a larger one because it carries text. The cap is
//   checked before anything is parsed, whatever Content-Length says.
// - The body must parse as JSON (400).
// The session cookie is also SameSite=Lax, so a cross-site request carries no
// session anyway.

/** Why a request was refused before its handler ran, or null when it may go on. */
export function jsonPostRefusal(headers: Headers): 403 | 415 | null {
  const site = headers.get("sec-fetch-site");
  if (site === "cross-site" || site === "same-site") return 403;
  if (!headers.get("content-type")?.startsWith("application/json")) return 415;
  return null;
}

function reply(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * The most bytes JSON.stringify writes for one UTF-16 unit of a string: six,
 * for a control character or a lone surrogate written as \uXXXX. The text
 * caps below allow it, so no text core would take is refused for its size.
 */
const WORST_JSON_BYTES_PER_UNIT = 6;

/** The cap for a body that is a title, a choice, or a list of ids: far above any real one (a few KB at most). */
export const JSON_BODY_LIMIT = 16 * 1024;

/**
 * The cap for a route that carries reviews: up to two of them (an Undo's
 * snapshots, or a rating edit's review and the one shown), each
 * REVIEW_MAX_LENGTH units at their worst, beside the rest of the body.
 */
export const REVIEW_BODY_LIMIT = JSON_BODY_LIMIT + 2 * REVIEW_MAX_LENGTH * WORST_JSON_BYTES_PER_UNIT;

/**
 * The cap for a feedback report: MAX_FEEDBACK_LENGTH code points (two units
 * each at most) at their worst, twice over for whitespace core trims, so a
 * report that is too long gets core's own "too long" and not this refusal.
 */
export const FEEDBACK_BODY_LIMIT = JSON_BODY_LIMIT + 4 * MAX_FEEDBACK_LENGTH * WORST_JSON_BYTES_PER_UNIT;

/**
 * Runs a JSON POST route: refuses a request that fails the checks above with
 * `refused` (the route's own failure reply), reading no more of the body
 * than `maxBytes`, and otherwise hands the body's
 * fields to `handle` and replies 200 with its result. A body that is not a
 * JSON object reaches `handle` as an empty object, so the handler's own
 * validation (core's) refuses it.
 */
export async function handleJsonPost<T>(
  request: Request,
  refused: T,
  handle: (fields: Record<string, unknown>) => Promise<T>,
  maxBytes: number = JSON_BODY_LIMIT,
): Promise<Response> {
  const refusal = jsonPostRefusal(request.headers);
  if (refusal) return reply(refused, refusal);
  let body: unknown;
  try {
    const bytes = await readCappedBody(request, maxBytes);
    if (bytes === "too_big") return Response.json(refused, { status: 413, headers: TOO_BIG_HEADERS });
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return reply(refused, 400);
  }
  const fields = typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  return reply(await handle(fields), 200);
}
