"use server";
// Server actions for the Friends tab (issue 224). Thin glue (CLAUDE.md rule
// 3): each one resolves the user from the session cookie, never from client
// input, calls core, and words core's typed errors for the screen. Every
// check, the `friends` flag included, lives in core.
import {
  actOnFriend,
  getFriends,
  searchPeople,
  type FriendsOverview,
  type FriendTarget,
  type PairAction,
  type Person,
} from "@/core/friends";
import type { CoreError, Result } from "@/core/result";
import { getCurrentUserForRequest } from "@/lib/current-user";

export type ActionResult<T> = { ok: true; value: T } | { ok: false; error: string };

const SIGNED_OUT = "You're signed out. Sign in again.";
const GENERIC = "Couldn't do that. Try again.";

/** Presentation only: the words the screen shows for each core error. */
function messageFor(error: CoreError): string {
  switch (error.code) {
    case "invalid_user":
    case "unknown_user":
      return SIGNED_OUT;
    case "person_not_found":
      // Also when their username now belongs to someone else (a rename).
      return "That person can't be found anymore.";
    case "username_required":
      return "Pick a username first.";
    case "invalid_people_query":
      return "Type at least 2 letters.";
    case "feature_off":
      // The expected refusal for an account without the flag: the usual
      // wording, which names no feature, and nothing logged.
      return GENERIC;
    default:
      console.error("friends action rejected:", error);
      return GENERIC;
  }
}

async function run<T>(fn: (userId: string) => Promise<Result<T>>): Promise<ActionResult<T>> {
  const user = await getCurrentUserForRequest();
  if (!user) return { ok: false, error: SIGNED_OUT };
  try {
    const result = await fn(user.id);
    return result.ok ? result : { ok: false, error: messageFor(result.error) };
  } catch (err) {
    console.error("friends action failed:", err);
    return { ok: false, error: GENERIC };
  }
}

/** People a search finds, each with where they stand with you. */
export async function searchPeopleAction(query: string): Promise<ActionResult<Person[]>> {
  return run((userId) => searchPeople(userId, query));
}

/**
 * Sends, cancels, accepts, declines, or unfriends the person `target` names
 * (their username and key, as the screen got them), then reads the Friends
 * screen again. Returns where that person stands with you now, and the screen.
 */
export async function friendAction(
  target: FriendTarget,
  action: PairAction,
): Promise<ActionResult<{ relation: Person["relation"]; overview: FriendsOverview }>> {
  return run(async (userId) => {
    const done = await actOnFriend(userId, target, action);
    if (!done.ok) return done;
    const overview = await getFriends(userId);
    if (!overview.ok) return overview;
    return { ok: true, value: { relation: done.value, overview: overview.value } };
  });
}

/** The Friends screen read again: for a pull back to the tab. */
export async function reloadFriendsAction(): Promise<ActionResult<FriendsOverview>> {
  return run((userId) => getFriends(userId));
}
