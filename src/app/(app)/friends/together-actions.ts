"use server";
// The server action behind Watch together on the Friends tab (issue 285). Thin glue (CLAUDE.md rule 3): it resolves
// the user from the session cookie, never from client input, and calls core, where every check lives.
import { getWatchTogether, type SharedTitle } from "@/core/friends";
import { withDeferredRefresh } from "@/core/tmdb";
import { deferAfterResponse } from "@/lib/after-response";
import { getCurrentUserForRequest } from "@/lib/current-user";

/** The titles on your Watchlist and a friend's, or null when they can't be read (signed out, a failure). */
export async function watchTogetherAction(): Promise<SharedTitle[] | null> {
  const user = await getCurrentUserForRequest();
  if (!user) return null;
  try {
    // Titles with expired details show their cached copy, and are refreshed after the response (issues 359 and 361).
    const result = await withDeferredRefresh(deferAfterResponse, () => getWatchTogether(user.id));
    if (result.ok) return result.value;
    console.error("watch together rejected:", result.error);
    return null;
  } catch (err) {
    console.error("watch together failed:", err);
    return null;
  }
}
