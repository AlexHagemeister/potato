import { describe, expect, test } from "bun:test";
import type { ActionOutcome, TitleRecord } from "@/core/library/types";
import { failedUndoToast, settleSave } from "./settle";

const record = (status: TitleRecord["status"]): TitleRecord => ({
  mediaType: "movie",
  tmdbId: 550,
  status,
  rating: null,
  review: null,
  reviewVisibility: "friends",
  skipUntil: null,
  createdAt: new Date("2026-12-01T00:00:00Z"),
  updatedAt: new Date("2026-12-01T00:00:00Z"),
});
const moved: ActionOutcome = { previous: record("passed"), current: record("watchlist") };
const words = { failed: "Couldn't save. Try again.", slow: "No answer yet." };

describe("settleSave (issue 212)", () => {
  test("an answer that saved is done, with its outcome, and needs no read", () => {
    const { result, settled, catchUp } = settleSave({ ok: true, value: moved }, { slow: false, words });
    expect(result).toEqual({ ok: true, value: moved });
    expect(settled).toEqual({ kind: "done", outcome: moved });
    expect(catchUp).toBe(false);
  });

  test("a late answer that saved is done too", () => {
    expect(settleSave({ ok: true, value: moved }, { slow: true, words }).settled.kind).toBe("done");
  });

  test("a refusal wrote nothing: refused, its own words, no read", () => {
    const refusal = { ok: false as const, error: "You're signed out. Sign in again to save." };
    const { result, settled, catchUp } = settleSave(refusal, { slow: false, words });
    expect(result).toEqual(refusal);
    expect(settled).toEqual({ kind: "refused" });
    expect(catchUp).toBe(false);
  });

  test("a stale refusal is refused too: the screen's own stale handling reads the lists", () => {
    const { settled, catchUp } = settleSave({ ok: false, error: "changed", stale: true }, { slow: false, words });
    expect(settled).toEqual({ kind: "refused" });
    expect(catchUp).toBe(false);
  });

  test("the server's own fault (retry) may have written: unknown, and the lists are read", () => {
    const fault = { ok: false as const, error: "Couldn't save. Try again.", retry: true };
    const { result, settled, catchUp } = settleSave(fault, { slow: false, words });
    expect(result).toEqual(fault);
    expect(settled).toEqual({ kind: "unknown" });
    expect(catchUp).toBe(true);
  });

  test("no answer before the wait ran out: unknown, unanswered, and the lists are read", () => {
    const { result, settled, catchUp } = settleSave(null, { slow: false, words });
    expect(result).toEqual({ ok: false, error: words.failed, unanswered: true });
    expect(settled).toEqual({ kind: "unknown" });
    expect(catchUp).toBe(true);
  });

  test("no answer by the time the wait ran out: says so, unknown, and the lists are read", () => {
    const { result, settled, catchUp } = settleSave(null, { slow: true, words });
    expect(result).toEqual({ ok: false, error: words.slow, unanswered: true });
    expect(settled).toEqual({ kind: "unknown" });
    expect(catchUp).toBe(true);
  });
});

describe("failedUndoToast (VISION invariant 2)", () => {
  const failure = { id: 9, message: "Couldn't undo. Check your connection." };
  test("with no toast up, the failure shows", () => {
    expect(failedUndoToast(null, 4, failure)).toBe(failure);
  });
  test("a toast that went up after the Undo was tapped stays, with its own Undo", () => {
    const newer = { id: 6, message: "Moved to Watchlist" };
    expect(failedUndoToast(newer, 4, failure)).toBe(newer);
  });
  test("a toast from before the tap is replaced", () => {
    const older = { id: 3, message: "Rating saved" };
    expect(failedUndoToast(older, 4, failure)).toBe(failure);
  });
});
