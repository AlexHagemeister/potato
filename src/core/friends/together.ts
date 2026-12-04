// Watch together (issue 285, part of issue 221): the titles on your Watchlist
// that are also on a friend's Watchlist, each with those friends. The Friends
// tab lists them below the friends area, so seeing that a friend wants the
// same thing becomes a reason to watch it together.
//
// The rules, here in core so the app and the future AI connection get the
// same answers (CLAUDE.md architecture rule 3, VISION invariant 7):
//
//   - Only your friends, as of this read. The store finds them with the same
//     statement every friend read uses (postgres.ts, friendsOf): the two
//     accounts' row is `friends` and the friend has the `friends` feature and
//     a username. A pending request, a declined one, a stranger, and someone
//     who unfriended you a moment ago are not in it. A friend without the
//     feature counts nowhere else (their lists, their ratings), so not here
//     either.
//   - Only Watchlist rows, yours and theirs. Seen, Passed, and Skipped say
//     nothing here, and a friend never sees your skipped titles (VISION
//     § Friends).
//   - The order: titles shared with the most friends first, since those are
//     the likeliest to get a group together; then the ones you added most
//     recently, since that is what you want to watch now; then by title id,
//     so the same lists read the same order every time. Within a title, its
//     friends go by name.
//   - At most MAX_SHARED_TITLES titles, cut by title (never by friend, so a
//     row always lists every friend it is shared with). A cap and no paging:
//     the section is a few rows to scroll past, not a list to page through,
//     and the cap keeps one read's poster lookup bounded.
//   - A friend is named by username, display name, and photo id. No account
//     id and no email leaves core.
//   - Nothing here writes.
//
// With the flag off for the reader, the read answers `feature_off` before it
// touches a table.
//
// Pure: no database, no TMDB, and no framework. The app binds the real store
// and the cached TMDB lookup in index.ts.
import { ok, validateUserId, type Result } from "../result";
import { formatTitleKey } from "../title-id";
import type { TitleId } from "../types";

/** The most titles one read returns. */
export const MAX_SHARED_TITLES = 50;

/** A friend a title is shared with. */
export interface SharedWith {
  username: string;
  /** Their display name: the one they picked, else the name on their Google account. */
  name: string;
  /** Their profile photo's id (core/photos), or null for their default picture. */
  photo: string | null;
}

/** A title on your Watchlist and on at least one friend's, ready to display. */
export interface SharedTitle extends TitleId {
  /** From TMDB. Null when it is unknown (TMDB has no such title, or is down with nothing cached): the row still shows. */
  title: string | null;
  year: number | null;
  /** A thumbnail-size poster URL, or null. */
  posterUrl: string | null;
  /** By name. Never empty. */
  friends: SharedWith[];
}

/** One title as the store reads it: already ordered, capped, and with its friends by name. */
export interface SharedTitleRow extends TitleId {
  friends: SharedWith[];
}

export interface WatchTogetherStore {
  /**
   * Up to `limit` titles on the user's Watchlist that are on the Watchlist of at least one of the user's friends
   * (friendsOf), in the order the header describes, each with those friends by name.
   */
  sharedWatchlist(userId: string, released: boolean, limit: number): Promise<SharedTitleRow[]>;
}

/** Display details for many titles, keyed by formatTitleKey. A title missing from the map is unknown. */
export type SharedTitleLookup = (
  refs: readonly TitleId[],
) => Promise<ReadonlyMap<string, { title: string; year: number | null; posterUrl: string | null }>>;

export interface WatchTogetherApi {
  /** The titles on both your Watchlist and a friend's, with those friends. No friends, or nothing shared: an empty list. */
  getWatchTogether(userId: unknown): Promise<Result<SharedTitle[]>>;
}

export function createWatchTogether(deps: {
  /** Ok when the Friends flag is on for this account, otherwise `feature_off`. */
  requireFlag: (userId: unknown) => Promise<Result<null>>;
  /** Whether the Friends flag is released to every account. */
  isReleased: () => Promise<boolean>;
  store: WatchTogetherStore;
  lookup: SharedTitleLookup;
}): WatchTogetherApi {
  const { requireFlag, isReleased, store, lookup } = deps;

  async function getWatchTogether(userId: unknown): Promise<Result<SharedTitle[]>> {
    const allowed = await requireFlag(userId);
    if (!allowed.ok) return allowed;
    const u = validateUserId(userId);
    if (!u.ok) return u;

    const rows = await store.sharedWatchlist(u.value, await isReleased(), MAX_SHARED_TITLES);
    if (rows.length === 0) return ok([]);
    // One batched lookup through the TMDB module's cache. A failed lookup leaves the details unknown: the rows still
    // show, since who shares them comes from the database.
    let info: Awaited<ReturnType<SharedTitleLookup>> = new Map();
    try {
      info = await lookup(rows.map(({ mediaType, tmdbId }) => ({ mediaType, tmdbId })));
    } catch (err) {
      console.error("watch together: title lookup failed:", err);
    }
    return ok(
      rows.slice(0, MAX_SHARED_TITLES).map((row) => {
        const found = info.get(formatTitleKey(row));
        return {
          mediaType: row.mediaType,
          tmdbId: row.tmdbId,
          title: found?.title ?? null,
          year: found?.year ?? null,
          posterUrl: found?.posterUrl ?? null,
          friends: row.friends.map(({ username, name, photo }) => ({ username, name, photo })),
        };
      }),
    );
  }

  return { getWatchTogether };
}
