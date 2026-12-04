"use server";
// The server action behind Watch together on the Friends tab (issue 285). Thin glue (CLAUDE.md rule 3): it resolves
// the user from the session cookie, never from client input, and calls core, where every check lives, the `friends`
// flag included. A file of its own so only the lazily loaded list (together-list.tsx) references it.
import { getWatchTogether, type SharedTitle } from "@/core/friends";
import { getCurrentUserForRequest } from "@/lib/current-user";

/** The titles on your Watchlist and a friend's, or null when they can't be read (signed out, flag off, a failure). */
export async function watchTogetherAction(): Promise<SharedTitle[] | null> {
  const user = await getCurrentUserForRequest();
  if (!user) return null;
  try {
    const result = await getWatchTogether(user.id);
    if (result.ok) return result.value;
    // feature_off is the expected refusal for an account without the flag: nothing logged.
    if (result.error.code !== "feature_off") console.error("watch together rejected:", result.error);
    return null;
  } catch (err) {
    console.error("watch together failed:", err);
    return null;
  }
}
