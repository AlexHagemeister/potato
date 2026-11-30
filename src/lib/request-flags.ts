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
// handler (offResponse), and in the feature's core functions (requireFlag),
// which also covers its server actions and the AI connection.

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
   * For a flagged route handler: null when the flag is on, otherwise the
   * response to return: status 404 with an empty body. Only the status is
   * promised. It is not byte-for-byte what an unknown path gets (Next answers
   * that with its HTML Not Found page), so a caller comparing bodies can tell
   * that a path exists. Nothing of the feature is in the answer.
   */
  offResponse(flag: Name): Promise<Response | null>;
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
    async offResponse(flag) {
      return (await isOn(flag)) ? null : new Response(null, { status: 404 });
    },
  };
}

/** The app's flags for the current request. */
export const requestFlags = createRequestFlags(flags, getCurrentUserForRequest);
