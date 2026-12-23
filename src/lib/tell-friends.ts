import { after } from "next/server";
import type { ActionOutcome, Result } from "@/core/library";
import { tellFriendsAboutTitle, worthTelling } from "@/core/notifications";
import type { TitleId } from "@/core/types";

/**
 * After any change to a title of the user's, an Undo included: tells their friends what is worth telling, once the
 * user has been quiet for a while (core/notifications/titles.ts). It starts when the response is sent and can wait
 * about two minutes, so every route that calls this sets maxDuration to 180. Returns the result as it came. Outside
 * a request (a unit test) after() throws, and nobody is told. An Undo is never news itself: it puts back what was there.
 */
export function tellFriendsOfSave(userId: string, ref: TitleId, result: Result<ActionOutcome>, { undo = false } = {}): Result<ActionOutcome> {
  if (result.ok) {
    const saved = !undo && worthTelling(result.value) ? { mediaType: ref.mediaType, tmdbId: ref.tmdbId } : null;
    try {
      after(() => tellFriendsAboutTitle(userId, saved));
    } catch (error) {
      console.warn("notifications: a save outside a request tells nobody:", error instanceof Error ? error.name : error);
    }
  }
  return result;
}
