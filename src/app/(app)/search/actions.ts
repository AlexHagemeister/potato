"use server";

// The Search tab's one server action. Thin glue (CLAUDE.md rule 3): it
// resolves the user from the session cookie, never from client input, and
// calls core, which checks the titles. It reads; it writes nothing.
//
// A server action rather than a route: it is a small read the screen makes
// after Back from a title card. It is not ordered behind a save that card
// still has on its way (a review walk saw it answered first), so the screen
// shows no status for that title while the save is on its way, and reads it
// again once the save settles (library-changes).

import { getSearchStatuses, type SearchStatus } from "@/core/search";
import { getCurrentUserForRequest } from "@/lib/current-user";

/** Null when the read failed (signed out, bad input, the database): the screen then searches afresh. */
export async function readSearchStatuses(titles: unknown): Promise<SearchStatus[] | null> {
  const user = await getCurrentUserForRequest();
  if (!user) return null;
  try {
    const result = await getSearchStatuses(user.id, titles);
    if (result.ok) return result.value;
    console.error("search: getSearchStatuses refused:", result.error);
    return null;
  } catch (err) {
    console.error("search: getSearchStatuses failed:", err);
    return null;
  }
}
