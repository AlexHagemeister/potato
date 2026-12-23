import { after } from "next/server";
import type { ActionOutcome, Result } from "@/core/library";
import { tellFriendsAboutTitle, worthTelling } from "@/core/notifications";
import type { TitleId } from "@/core/types";

/**
 * After a title's save: tells the user's friends, when it is worth telling (core/notifications/titles.ts), once the
 * response is sent. It then waits about two minutes there, so a route that calls this sets maxDuration to 180.
 * Returns the save's result as it came. Outside a request (a unit test) after() throws, and nobody is told.
 */
export function tellFriendsOfSave(userId: string, ref: TitleId, result: Result<ActionOutcome>): Result<ActionOutcome> {
  if (result.ok && worthTelling(result.value)) {
    try {
      after(() => tellFriendsAboutTitle(userId, { mediaType: ref.mediaType, tmdbId: ref.tmdbId }));
    } catch (error) {
      console.warn("notifications: a save outside a request tells nobody:", error instanceof Error ? error.name : error);
    }
  }
  return result;
}
