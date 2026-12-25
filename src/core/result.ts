// The result type every core function with user-facing input returns. Callers
// (the UI, the API, a future MCP) get a result they can switch on instead of a
// thrown exception. Anything thrown is a bug or an outage (a bad connection, a
// broken invariant), never bad input.

import type { TitleStatus } from "./types";
import type { FeedbackProblem } from "./feedback/rule";
import type { DisplayNameProblem } from "./friends/rule";
import type { PhotoProblem } from "./photos/rule";
import type { UsernameProblem } from "./usernames/rule";

export type CoreError =
  /** The user id is empty or not a string. */
  | { code: "invalid_user" }
  /** No user has this id. */
  | { code: "unknown_user" }
  /** The media type is not movie or tv, or the TMDB ID is not a positive integer that fits the database. */
  | { code: "invalid_title"; message: string }
  /** The rating is not 0.5 to 10 in half steps. */
  | { code: "invalid_rating"; rating: unknown }
  /** The review is not a string or null, is too long, or holds a character the database cannot store. */
  | { code: "invalid_review"; message: string }
  /** The edit names no field to change. */
  | { code: "empty_patch" }
  /** The move is not one the lists allow. */
  | { code: "invalid_move"; message: string }
  /** The title has no row for this user. */
  | { code: "not_found" }
  /**
   * The title's row is not in the state this action applies to: a list move
   * from the wrong list, a rating edit on a title that is not seen, or an undo
   * whose row has changed since the action it would undo. `status` is where
   * the title is now. `expected` lists the statuses that would have worked
   * (empty when the action needed the title on no list: Pass, Skip, or
   * Watchlist on a card that showed it on none, issues 83 and 97, where a
   * skipped title also counts as on no list). A refusal reads the row again and
   * words this from the row as it is then (issue 172). If the title left the
   * expected state and came back before that read, `status` can be one of
   * `expected`: true of the row now, and trying again would work.
   */
  | { code: "wrong_state"; status: TitleStatus; expected: TitleStatus[] }
  /**
   * The title is Seen, as the action expected, but its rating or review is not
   * the one the caller showed: it changed since (another device, the AI
   * connection). Read the title again, show it, and ask again before retrying.
   * An undo of a Seen row (restoreTitleState) also returns it when the row is
   * still Seen but was edited at all since the undo's state, even if later
   * edits put the same rating and review back: its updated_at is newer, so
   * the undo must not touch it (issue 94).
   */
  | { code: "stale_value"; status: "seen" }
  /**
   * A state passed to restoreTitleState is malformed or names another title,
   * or carries a date no action could have returned: a string with no
   * explicit offset, a string naming a day, time, or offset that does not
   * exist (2026-02-30, hour 24, +24:00: issue 172), or a date before
   * UNDO_DATE_FLOOR (2026-01-01) or too far past the server's clock
   * (library/validate.ts). `message` names the field and the rule it broke.
   */
  | { code: "invalid_snapshot"; message: string }
  /**
   * A write id (issue 337) is not 1 to 64 letters, digits, dashes, or underscores, or it was used before for
   * another title. `message` says which.
   */
  | { code: "invalid_write_id"; message: string }
  /**
   * The card write's write id was undone before the write reached the server (undoWrite, issue 337), so the write
   * saved nothing. Expected when a sort and its Undo are sent back to back: the title is as the Undo left it.
   */
  | { code: "write_undone" }
  /** A list status, sort, cursor, limit, or filter is invalid. */
  | { code: "invalid_list_query"; message: string }
  /** A filter needs title metadata and no details lookup was passed. */
  | { code: "details_lookup_required" }
  /** A settings value is invalid. */
  | { code: "invalid_settings"; message: string }
  /** A deck request's mode, filters, or cursor is invalid, or the cursor belongs to another user, mode, filters, country, or services. */
  | { code: "invalid_deck_query"; message: string }
  /** A search query is not a string or is too long, or the page is not a whole number in TMDB's range. */
  | { code: "invalid_search_query"; message: string }
  /** TMDB has no title with this (media type, TMDB ID). */
  | { code: "unknown_title" }
  /** The country is well formed, but TMDB has no streaming data for it. */
  | { code: "unknown_country"; country: string }
  /** The change saves more streaming services than one user may keep. */
  | { code: "too_many_services"; max: number }
  /** The username breaks the rule in usernames/rule.ts. `reason` says how. */
  | { code: "invalid_username"; reason: UsernameProblem }
  /** Another user holds this username. The user keeps the one they had, if any. */
  | { code: "username_taken" }
  /** The display name breaks the rule in friends/rule.ts. `reason` says how. */
  | { code: "invalid_display_name"; reason: DisplayNameProblem }
  /** The "find me by name" setting is not true or false. */
  | { code: "invalid_findable" }
  /** A people search is not a string, or too short or too long (friends/rule.ts). */
  | { code: "invalid_people_query"; message: string }
  /** The user has no username yet, and this Friends action needs one. */
  | { code: "username_required" }
  /**
   * No one who can be friended has this username: nobody holds it, it is the
   * user's own, or its holder does not have the Friends feature.
   */
  | { code: "person_not_found" }
  /** The notifications setting is not true or false (notifications, issue 369). */
  | { code: "invalid_notifications" }
  /** A device's push subscription is malformed, or its address is not a push service's (notifications/rule.ts). */
  | { code: "invalid_device" }
  /** A Friends action that is not send, cancel, accept, decline, or unfriend. */
  | { code: "invalid_friend_action" }
  /** The What's-new notes to record as closed are not a list of strings, or the list is too long (whats-new). */
  | { code: "invalid_note_ids" }
  /** An upload is not a photo the app takes (photos/image.ts). `reason` says how. */
  | { code: "invalid_photo"; reason: PhotoProblem }
  /** The account has uploaded as many photos as it may in a day (photos/rule.ts, PHOTO_UPLOADS_PER_DAY). */
  | { code: "too_many_photos" }
  /** A feedback report is not text the app takes (feedback/rule.ts). `reason` says how. */
  | { code: "invalid_feedback"; reason: FeedbackProblem }
  /** The account has sent as many feedback reports as it may in a day (feedback/rule.ts, FEEDBACK_PER_DAY). */
  | { code: "too_much_feedback" }
  /** No photo with this id that this reader may see: none, removed, replaced, or not theirs to see. */
  | { code: "photo_not_found" }
  /** The photo store can't be reached, or is not set up here (no token: CI, previews). */
  | { code: "photos_unavailable" }
  /**
   * The action belongs to a feature whose flag is off for this account
   * (core/flags, issue 230). Callers answer as if the feature did not exist:
   * a page or route is not found, and no wording names the feature.
   */
  | { code: "feature_off" };

export type Result<T> = { ok: true; value: T } | { ok: false; error: CoreError };

export function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}

export function fail<T = never>(error: CoreError): Result<T> {
  return { ok: false, error };
}

/** A user id is a non-empty string (Better Auth's text ids). */
export function validateUserId(userId: unknown): Result<string> {
  return typeof userId === "string" && userId.length > 0 ? ok(userId) : fail({ code: "invalid_user" });
}
