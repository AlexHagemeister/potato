// How the Lists tab reads the answer to one of its saves (issue 212): what the screen shows, what the rows kept for
// Back remember (shown.ts, finishSave), and whether the lists are read again. Pure, so it is tested on its own; the
// screen keeps only the request and the toast.

import type { ActionOutcome } from "@/core/library/types";
import type { ActionResult } from "./saves";

/**
 * What a save is known to have done:
 * - `done`: the server took it, with this outcome.
 * - `refused`: the server answered no. For an Undo that is one of core's refusals or a signed-out session: nothing
 *   was written, so the save it was undoing still stands. (The other saves don't mark the server's own fault, so it
 *   lands here too. For them `refused` and `unknown` differ only in the read the screen makes.)
 * - `unknown`: no answer came (a dropped connection, the request's time limit), or the server's own fault stopped an
 *   Undo (`retry`: a thrown error, which can follow a write that landed). It may have been written or not.
 */
export type Settled = { kind: "done"; outcome: ActionOutcome } | { kind: "refused" } | { kind: "unknown" };

/** A save's result as the screen handles it. `unanswered` marks a failure the screen made up because no answer came. */
export type WriteResult = ActionResult<ActionOutcome> & { unanswered?: boolean };

/** No answer came within the time the screen waits, so the save may well land: the words say so (title-saves.ts). */
export interface NoAnswerWords {
  /** No answer at all, before the screen's wait ran out. */
  failed: string;
  /** No answer by the time the screen's wait ran out. */
  slow: string;
}

/**
 * Reads a save's answer: `answer` is null when none came, and `slow` says whether the screen's wait ran out first.
 * `catchUp` asks for the lists to be read again, for every save whose fate is unknown: the screen can't show what
 * the server holds without reading it. Before issue 212 only a slow one did, so a fast lost answer left the lists
 * showing the title where it was until the next read.
 */
export function settleSave(
  answer: ActionResult<ActionOutcome> | null,
  { slow, words }: { slow: boolean; words: NoAnswerWords },
): { result: WriteResult; settled: Settled; catchUp: boolean } {
  if (answer === null) {
    return { result: { ok: false, error: slow ? words.slow : words.failed, unanswered: true }, settled: { kind: "unknown" }, catchUp: true };
  }
  if (answer.ok) return { result: answer, settled: { kind: "done", outcome: answer.value }, catchUp: false };
  if (answer.retry) return { result: answer, settled: { kind: "unknown" }, catchUp: true };
  return { result: answer, settled: { kind: "refused" }, catchUp: false };
}
