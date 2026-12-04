// The pure rules of Friends (issue 224): what a display name may be, how a
// search query is read, and how a username is suggested from a name. No
// database and no framework, so a screen can run the same checks before it
// asks the server, and the server runs them again.
//
// The database holds the display-name rule too (friend_profiles_display_name_check
// in src/db/schema.ts). Change both together.
import { fail, ok, type Result } from "../result";
import { USERNAME_MAX_LENGTH, USERNAME_MIN_LENGTH, validateUsername } from "../usernames/rule";

export const DISPLAY_NAME_MAX_LENGTH = 40;
/** A search shorter than this (after a leading @ and spaces are dropped) is refused. */
export const SEARCH_MIN_LENGTH = 2;
/** A search longer than this is refused. Longer than any name or username can be. */
export const SEARCH_MAX_LENGTH = 60;
/** A search shows at most this many people, and has no next page. */
export const SEARCH_MAX_RESULTS = 20;
/**
 * The strip at the top of the Friends tab shows at most this many friends, the newest friendships first (issue 227).
 * Five fit one row on a phone, next to the All control. Newest, not alphabetical: the strip then shows the people you
 * just added (the ones you're likeliest to want to look at), and doesn't repeat the top of the All list.
 */
export const RECENT_FRIENDS_MAX = 5;

/** Why a display name was refused. */
export type DisplayNameProblem = "not_text" | "empty" | "too_long" | "bad_characters";

// Control characters (left after white space is made spaces), and the
// invisible marks that flip text direction, which can make a name read
// backwards. Emoji (joiners included), accents, and every script are fine.
const BAD_CHARACTERS = /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;
// What doesn't show on screen: spaces, format marks, Unicode's default-
// ignorable characters (which take in variation selectors, the Hangul
// fillers, and the Khmer inherent vowels), and the blank Braille pattern.
// A name of only these looks blank.
const INVISIBLE = /[\p{Z}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/gu;

/**
 * Checks a display name and returns it as it will be saved: spaces at either
 * end dropped and every run of spaces inside made one space. 1 to 40
 * characters (counted as Postgres counts them, by code point).
 */
export function validateDisplayName(input: unknown): Result<string> {
  const bad = (reason: DisplayNameProblem) => fail<string>({ code: "invalid_display_name", reason });
  if (typeof input !== "string") return bad("not_text");
  // Tabs and line breaks are white space, made one space like any other run.
  const value = input.replace(/\s+/gu, " ").trim();
  if (BAD_CHARACTERS.test(value)) return bad("bad_characters");
  if (value.replace(INVISIBLE, "").length === 0) return bad("empty");
  if ([...value].length > DISPLAY_NAME_MAX_LENGTH) return bad("too_long");
  return ok(value);
}

/** A search query, read. */
export interface PeopleQuery {
  /** The query lowercased, with a leading @ and extra spaces dropped. */
  text: string;
  /** The query when it could be a whole username, else null. Matches only that exact username. */
  exactUsername: string | null;
  /** True when the query could be the start of a username (only a to z, digits, underscores). */
  usernameLike: boolean;
}

/**
 * Reads a search query: drops spaces at the ends and one leading @, makes
 * runs of spaces one, and lowercases it. Refused when it is not a string, or
 * is shorter than SEARCH_MIN_LENGTH or longer than SEARCH_MAX_LENGTH after that.
 */
export function readPeopleQuery(input: unknown): Result<PeopleQuery> {
  if (typeof input !== "string" || input.length > SEARCH_MAX_LENGTH * 4) {
    return fail({ code: "invalid_people_query", message: "query must be a string" });
  }
  const text = input.replace(/\s+/gu, " ").trim().replace(/^@/, "").trim().toLowerCase();
  const length = [...text].length;
  if (length < SEARCH_MIN_LENGTH) return fail({ code: "invalid_people_query", message: "query too short" });
  if (length > SEARCH_MAX_LENGTH) return fail({ code: "invalid_people_query", message: "query too long" });
  const usernameLike = /^[a-z0-9_]+$/.test(text);
  return ok({ text, exactUsername: validateUsername(text).ok ? text : null, usernameLike });
}

/** Escapes a value for a LIKE pattern with `\` as the escape character. `_` is a username character and a wildcard. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * A username to offer someone who has none yet, made from their name: accents
 * dropped, lowercased, each run of anything else made one underscore, cut to
 * the longest a username can be. "José María O'Neil" becomes
 * "jose_maria_o_neil". Null when nothing usable is left (a name in another
 * script, or only symbols). It is only a suggestion: nothing checks here
 * whether someone holds it.
 */
export function suggestUsername(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const base = name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, USERNAME_MAX_LENGTH)
    .replace(/_+$/, "");
  if (base.length < USERNAME_MIN_LENGTH) return null;
  return validateUsername(base).ok ? base : null;
}
