// When the Lists screen reads its rows again, and how much of each list it reads. Pure, so it is tested on its own;
// the screen (lists-screen.tsx) keeps the requests.

import type { ListSort } from "@/core/library/types";
// Not from "@/core/lists": that index also exports the server reads, which
// would put the database schema in the client bundle.
import type { ListRowsPage } from "@/core/lists";
import type { FilterChoice } from "@/core/filters";
import { LIST_STATUSES, type ListStatus } from "@/core/types";
import type { Lists } from "./shown";

/** How long a fresh render's server read can take: a title write that settled within it may be missing from its rows. */
export const FRESH_READ_MARGIN_MS = 15_000;

/**
 * What the screen does about title writes its rows may be missing, when a server render comes up on it:
 * - `placeholders`: hide the rows until they have been read again.
 * - `behind`: read them again behind the rows.
 * - `clear`: the render's read came after every write, so the rows are current and any stale mark is answered.
 * - `none`: nothing to do.
 */
export type CatchUp = "placeholders" | "behind" | "clear" | "none";

/**
 * Asked once for each render the screen shows, not once per mount: the Lists tab tapped while on Lists brings a fresh
 * render to the screen already up, and that render can have read before a save it then can't replay (a row past its
 * first page, issue 166).
 *
 * `restored`: the router's copy of a render shown before, over the rows kept in shown.ts. Those are stale only if marked,
 * or if a write was on its way. A fresh render may be older than any write that settled within its read's margin.
 */
export function catchUpFor(at: { restored: boolean; stale: boolean; msSinceWrite: number }): CatchUp {
  if (at.restored) return at.stale || at.msSinceWrite === 0 ? "placeholders" : "none";
  return at.msSinceWrite > FRESH_READ_MARGIN_MS ? "clear" : "behind";
}

/**
 * After a reload: the pages to fetch again for each list, from the fresh first
 * page's cursor, under the filters the reload used and the sort the page was read in.
 */
export type Refill = {
  filters: FilterChoice;
  jobs: Partial<Record<ListStatus, { cursor: string; sort: ListSort; have: number; want: number }>>;
  /** How many reloads in a row were for a row a refill missed (missedRow). */
  rereads: number;
};

/**
 * The pages a reload still has to fetch so each list shows as many rows as it did. `running` is the refill it
 * replaces: until that one finishes, the rows shown are fewer than it was bringing back (issue 38).
 */
export function refillJobs(shown: Lists, fresh: Lists, running: Refill | null): Refill["jobs"] {
  const jobs: Refill["jobs"] = {};
  for (const status of LIST_STATUSES) {
    const { rows, nextCursor: cursor, sort } = fresh[status];
    const want = Math.max(shown[status].rows.length, running?.jobs[status]?.want ?? 0);
    if (cursor && want > rows.length) jobs[status] = { cursor, sort, have: rows.length, want };
  }
  return jobs;
}

/**
 * Whether the list on screen, with `page` just added, is missing a row the server counts up to that page's end
 * (issue 205). Its place can move between two page reads: a title whose details lookup failed on one read sorts last
 * there, and before the cursor on the next, so no later page brings it. Reading the list from the top does.
 */
export const missedRow = (held: number, page: Pick<ListRowsPage, "through">) => page.through !== undefined && held < page.through;

/** The most reloads in a row for missed rows. Each one follows a changed read, so more than one is already rare. */
export const MAX_REREADS = 3;
