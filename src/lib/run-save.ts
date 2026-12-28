// The envelope every save of a title's row runs in, on Discover, a title card,
// and the Lists tab (_deck/saves.ts and lists/saves.ts), and the Lists tab's
// reads too (lists/actions.ts): who the user is, what a fault of the server's
// own answers, and telling friends of a save that landed. Each caller keeps
// only its own core call and its own words for core's refusals (issue 403).

import type { ActionOutcome, CoreError, Result, TitleRecord } from "@/core/library";
import type { TitleId } from "@/core/types";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { tellFriendsOfSave } from "@/lib/tell-friends";

export const SIGNED_OUT = "You're signed out. Sign in again to save.";

/**
 * A save that did not land, in words the screen shows.
 * `stale` means the title changed elsewhere (another device, the AI connection) and nothing was saved.
 * `current` is the title's row as it is now, when the caller wanted it and it could be read.
 * `retry` marks the server's own fault (a thrown error, never one of core's refusals, which come out the same on every
 * try): the save may have been written or not, since a throw can follow a commit, and an Undo can be offered again
 * (core's undoAfterFailedUndo, issues 211 and 212).
 */
export type SaveRefusal = { ok: false; error: string; stale?: boolean; retry?: boolean; current?: TitleRecord | null };

interface Envelope<R> {
  /** The words for one of core's refusals, as the signed-in user. Signed-out refusals never get here. */
  refused: (error: CoreError, userId: string) => R | Promise<R>;
  /** The words for the server's own fault. */
  outage: string;
  /** What the server log calls a fault. */
  logAs: string;
}

/**
 * Runs `write` as the user the session cookie names, never one from client input. No session, or core refusing the
 * user, answers signed out. A thrown error, the session read's included (a database read too, issue 41), answers
 * `outage` with `retry`.
 */
export async function runAsUser<T, R extends SaveRefusal = SaveRefusal>(
  write: (userId: string) => Promise<Result<T>>,
  { refused, outage, logAs }: Envelope<R>,
): Promise<{ ok: true; value: T } | SaveRefusal | R> {
  try {
    const user = await getCurrentUserForRequest();
    if (!user) return { ok: false, error: SIGNED_OUT };
    const result = await write(user.id);
    if (result.ok) return result;
    if (result.error.code === "invalid_user" || result.error.code === "unknown_user") return { ok: false, error: SIGNED_OUT };
    return await refused(result.error, user.id);
  } catch (err) {
    console.error(logAs, err);
    return { ok: false, error: outage, retry: true };
  }
}

/** runAsUser for a write to the title `ref`, which tells the user's friends once it lands (lib/tell-friends.ts). */
export function runSave<R extends SaveRefusal = SaveRefusal>(
  ref: TitleId,
  write: (userId: string) => Promise<Result<ActionOutcome>>,
  { undo = false, ...envelope }: Envelope<R> & { undo?: boolean },
): Promise<{ ok: true; value: ActionOutcome } | SaveRefusal | R> {
  return runAsUser(async (userId) => {
    const result = await write(userId);
    if (result.ok) tellFriendsOfSave(userId, ref, result, { undo });
    return result;
  }, envelope);
}
