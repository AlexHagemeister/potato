// Whether titles a deck page could not use mean TMDB is out, so the page must not move past them. Both deals ask it
// (service.ts and for-you.ts).

import type { TmdbClient } from "../tmdb/client";
import { DETAILS_OUTAGE_MIN_FAILURES } from "./constants";

/**
 * The check for one getDeck call: `failed` of the `total` titles it looked up can't be used. Most of them failing is an
 * outage when there are at least DETAILS_OUTAGE_MIN_FAILURES. Fewer can be titles TMDB always fails on, so then it asks
 * TMDB whether it answers at all, at most once per call.
 */
export function outageCheck(tmdb: Pick<TmdbClient, "isAnswering">): (failed: number, total: number) => Promise<boolean> {
  let answering: Promise<boolean> | undefined;
  return async (failed, total) => {
    if (failed * 2 <= total) return false;
    return failed >= DETAILS_OUTAGE_MIN_FAILURES || !(await (answering ??= tmdb.isAnswering()));
  };
}
