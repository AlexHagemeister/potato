// Friends' ratings and reviews of a title (issue 229, part of issue 221): what
// the card shows below your own review.
//
// The rules, here in core so the app and the future AI connection get the
// same answers (CLAUDE.md architecture rule 3, VISION invariant 7):
//
//   - Only your friends, as of this read. The store finds them with the same
//     statement findFriend uses (postgres.ts, friendsOf): the two accounts'
//     row is `friends` and both have the `friends` feature. A request not
//     accepted, a declined one, a stranger, and someone who unfriended you a
//     moment ago are not in it. Nothing a client sends stands in for that.
//   - Only titles on their Seen list. A Watchlist, Passed, or Skipped row
//     says nothing here.
//   - The rating always shows: it is what their Seen list already shows you.
//     The review's text shows only when its visibility is "friends"
//     (CLAUDE.md rule 6). A "private" review reads as no review, and its
//     text never leaves the database.
//   - A friend is named by username and display name. No account id and no
//     email leaves core.
//   - One read takes up to MAX_TITLES_PER_READ titles, so a screen that
//     holds several cards (the deck) asks once for all of them.
//   - Nothing here writes.
//
// With the flag off for the reader, the read answers `feature_off` before it
// checks the input or touches a table.
//
// Pure: no database and no framework, so a screen can import the shapes and
// the reader of a JSON answer (readTitleFriends). The app binds the real
// store in index.ts.
import { validateRating, validateTitleRef } from "../library/validate";
import { fail, ok, validateUserId, type Result } from "../result";
import { PHOTO_ID } from "../photos/rule";
import { formatTitleKey, titleIdError } from "../title-id";
import type { TitleId } from "../types";

/** The most titles one read takes. More is refused, not cut short. */
export const MAX_TITLES_PER_READ = 24;

/** One friend's rating of a title, and their review when they wrote one their friends may read. */
export interface FriendOnTitle {
  username: string;
  /** Their display name: the one they picked, else the name on their Google account. */
  name: string;
  /** Their profile photo's id (core/photos, issue 223), or null: they have none, and show their default picture. */
  photo: string | null;
  rating: number;
  review: string | null;
}

/** A title and the friends who have it on their Seen list. */
export interface TitleFriends extends TitleId {
  /** Friends with a review first, then by name. Never empty. */
  friends: FriendOnTitle[];
}

/** One Seen row of one friend, as the store reads it. */
export interface FriendRatingRow extends TitleId, FriendOnTitle {}

export interface FriendRatingStore {
  /**
   * The Seen rows the user's friends hold for these titles. A friend is an
   * account whose row with the user is `friends` right now and that has the
   * feature (everyone when `released`, else those with a grant). `review` is
   * null unless the row's visibility is "friends".
   */
  ratingsOnTitles(userId: string, refs: readonly TitleId[], released: boolean): Promise<FriendRatingRow[]>;
}

export interface FriendsOnTitlesApi {
  /**
   * For each of `refs` that at least one friend has on Seen: the title and
   * those friends. A title no friend has seen is left out, so no friends at
   * all is an empty list. Errors: `invalid_title` (not a list of at most
   * MAX_TITLES_PER_READ titles).
   */
  getFriendsOnTitles(userId: unknown, refs: unknown): Promise<Result<TitleFriends[]>>;
}

function byReviewThenName(a: FriendOnTitle, b: FriendOnTitle): number {
  return (
    Number(b.review !== null) - Number(a.review !== null) ||
    a.name.localeCompare(b.name, "en", { sensitivity: "base" }) ||
    a.username.localeCompare(b.username)
  );
}

export function createFriendsOnTitles(deps: {
  /** Ok when the Friends flag is on for this account, otherwise `feature_off`. */
  requireFlag: (userId: unknown) => Promise<Result<null>>;
  /** Whether the Friends flag is released to every account. */
  isReleased: () => Promise<boolean>;
  store: FriendRatingStore;
}): FriendsOnTitlesApi {
  const { requireFlag, isReleased, store } = deps;

  async function getFriendsOnTitles(userId: unknown, refs: unknown): Promise<Result<TitleFriends[]>> {
    const allowed = await requireFlag(userId);
    if (!allowed.ok) return allowed;
    const u = validateUserId(userId);
    if (!u.ok) return u;
    if (!Array.isArray(refs)) return fail({ code: "invalid_title", message: "titles must be a list" });
    if (refs.length > MAX_TITLES_PER_READ) {
      return fail({ code: "invalid_title", message: `at most ${MAX_TITLES_PER_READ} titles in one read` });
    }
    const wanted = new Map<string, TitleId>();
    for (const ref of refs) {
      const valid = validateTitleRef(ref);
      if (!valid.ok) return valid;
      wanted.set(formatTitleKey(valid.value), valid.value);
    }
    if (wanted.size === 0) return ok([]);

    const rows = await store.ratingsOnTitles(u.value, [...wanted.values()], await isReleased());
    const byTitle = new Map<string, TitleFriends>();
    for (const row of rows) {
      const key = formatTitleKey(row);
      const ref = wanted.get(key);
      // The store answers only for the titles asked.
      if (!ref) continue;
      let title = byTitle.get(key);
      if (!title) byTitle.set(key, (title = { ...ref, friends: [] }));
      title.friends.push({ username: row.username, name: row.name, photo: row.photo, rating: row.rating, review: row.review });
    }
    // In the order asked, so the same question gets the same answer.
    const out: TitleFriends[] = [];
    for (const key of wanted.keys()) {
      const title = byTitle.get(key);
      if (title) out.push({ ...title, friends: title.friends.sort(byReviewThenName) });
    }
    return ok(out);
  }

  return { getFriendsOnTitles };
}

/**
 * An answer of getFriendsOnTitles after a trip through JSON, or undefined
 * when it is not one. Checked, not cast (the rule of issue 129): a phone can
 * run an older client than the server, so an answer in a shape this client
 * doesn't know reads as no answer. Fields it doesn't know are left out.
 */
export function readTitleFriends(value: unknown): TitleFriends[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: TitleFriends[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null || titleIdError(item) !== null) return undefined;
    const { mediaType, tmdbId } = item as TitleId;
    const list = (item as { friends?: unknown }).friends;
    if (!Array.isArray(list)) return undefined;
    const friends: FriendOnTitle[] = [];
    for (const f of list) {
      if (typeof f !== "object" || f === null) return undefined;
      const { username, name, photo, rating, review } = f as Record<string, unknown>;
      if (typeof username !== "string" || typeof name !== "string") return undefined;
      if (!validateRating(rating).ok) return undefined;
      if (review !== null && typeof review !== "string") return undefined;
      // A photo is an id or nothing. An answer from a server before photos has none: the default picture shows.
      if (photo !== undefined && photo !== null && (typeof photo !== "string" || !PHOTO_ID.test(photo))) return undefined;
      friends.push({ username, name, photo: photo ?? null, rating: rating as number, review });
    }
    if (friends.length > 0) out.push({ mediaType, tmdbId, friends });
  }
  return out;
}
