import { notFound } from "next/navigation";
import { flags, type Flags } from "@/core/flags";
import { getCurrentUserForRequest } from "@/lib/current-user";

// Next.js glue for feature flags (issue 230). The decision is core's
// (src/core/flags). This file only asks it about the current request's user,
// taken from the session cookie and never from client input.
//
// Nothing here is cached beyond the one session read per request, so a grant,
// a revoke, or a release shows on the next request.
//
// Where the checks go (the app shell's layout comment explains why): a
// layout does not re-run on client navigation and can't stop its page from
// rendering, so a layout check hides an entry point (a tab, a row) and
// nothing more. The refusal goes on each page (orNotFound), each route
// file (route), and in the feature's core functions (requireFlag), which also
// covers its server actions and the AI connection.

/** Every method a route file can answer. A flagged route file answers all of them (see route below). */
export const ROUTE_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;
export type RouteMethod = (typeof ROUTE_METHODS)[number];

/** One method's handler. Context is what Next passes second: { params } on a dynamic route. */
export type RouteHandler<Context> = (request: Request, context: Context) => Response | Promise<Response>;

/**
 * The empty 404 a flagged route gives wherever a path that never existed
 * would give 404: status 404, no body, not to be cached (Next's own 404 for
 * an unknown path is also no-store). Only the status and that header match:
 * Next answers an unknown path with its HTML Not Found page, so a caller
 * comparing bodies can still tell the two apart.
 */
export function notFoundResponse(): Response {
  return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
}

export interface RequestFlags<Name extends string> {
  /** Whether the flag is on for the signed-in user of this request. Use it to leave an entry point out of the UI. */
  isOn(flag: Name): Promise<boolean>;
  /**
   * For a flagged page: answers 404 unless the flag is on for this request's
   * user, so a direct link shows the app's Not Found screen. Under the app
   * shell the status can be 200 where an unknown path carries 404 (the shell
   * has started streaming), so the status can tell the two apart. Nothing of
   * the feature is shown. Call it before reading anything else.
   */
  orNotFound(flag: Name): Promise<void>;
  /**
   * For a flagged route file: the handlers to export, one for every method in
   * ROUTE_METHODS (issue 262). Give it the methods the route serves. Each of
   * those reads the flag first, before anything else is read or said, and
   * answers notFoundResponse() when it is off (a signed-out caller included).
   * Every other method answers notFoundResponse() for everyone, with no read.
   * HEAD follows GET when the route serves GET. Without this, Next answers an
   * unserved method 405 and OPTIONS 204, where a path that never existed
   * answers 404, so the method alone would tell a flag-off caller that the
   * route exists. Use it as the file's only method exports:
   *
   *   export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = requestFlags.route("your-flag", { GET: read });
   */
  route<Context = unknown>(
    flag: Name,
    handlers: Partial<Record<RouteMethod, RouteHandler<Context>>>,
  ): Record<RouteMethod, RouteHandler<Context>>;
}

export function createRequestFlags<Name extends string>(
  source: Flags<Name>,
  currentUser: () => Promise<{ id: string } | null>,
): RequestFlags<Name> {
  async function isOn(flag: Name): Promise<boolean> {
    const user = await currentUser();
    return source.isOn(user?.id ?? null, flag);
  }
  return {
    isOn,
    async orNotFound(flag) {
      if (!(await isOn(flag))) notFound();
    },
    route<Context>(flag: Name, handlers: Partial<Record<RouteMethod, RouteHandler<Context>>>) {
      const served = { ...handlers };
      if (!served.HEAD && served.GET) served.HEAD = served.GET;
      const out = {} as Record<RouteMethod, RouteHandler<Context>>;
      for (const method of ROUTE_METHODS) {
        const handler = served[method];
        out[method] = handler
          ? async (request, context) => ((await isOn(flag)) ? handler(request, context) : notFoundResponse())
          : async () => notFoundResponse();
      }
      return out;
    },
  };
}

/** The app's flags for the current request. */
export const requestFlags = createRequestFlags(flags, getCurrentUserForRequest);
