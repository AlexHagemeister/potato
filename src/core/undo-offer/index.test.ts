import { describe, expect, test } from "bun:test";
import { undoAfterFailedSort, undoAfterFailedTap, undoAfterFailedUndo } from "./index";

// A Remove rating's outcome: its Undo is the only way back to this rating and review.
const outcome = {
  previous: {
    mediaType: "movie",
    tmdbId: 603,
    status: "seen",
    rating: 8.5,
    review: "Écoute: still great.\nSecond line.",
    reviewVisibility: "private",
    skipUntil: null,
    createdAt: new Date("2026-10-01T12:00:00.000Z"),
    updatedAt: new Date("2026-10-03T08:30:15.123Z"),
  },
  current: null,
};
const kept = { id: 7, message: "Rating removed", outcome };
const next = () => 8;

describe("undoAfterFailedTap", () => {
  test("a failed save: the Undo that was up comes back as a new toast holding the very same outcome", () => {
    const back = undoAfterFailedTap(kept, { stale: false }, next);
    expect(back).toEqual({ id: 8, message: "Rating removed", outcome });
    // The same object, not a copy: nothing about what the Undo restores can have changed.
    expect(back?.outcome).toBe(outcome);
    expect(kept.id).toBe(7);
  });

  test("a failure with no stale flag (no connection, signed out) counts as a failed save", () => {
    expect(undoAfterFailedTap(kept, {}, next)?.id).toBe(8);
  });

  test("a stale refusal: nothing comes back, since the title changed elsewhere", () => {
    expect(undoAfterFailedTap(kept, { stale: true }, next)).toBeNull();
  });

  test("no Undo was up at the tap: none appears, and no id is used", () => {
    let used = 0;
    expect(undoAfterFailedTap(null, {}, () => ++used)).toBeNull();
    expect(undoAfterFailedTap(null, { stale: true }, () => ++used)).toBeNull();
    expect(used).toBe(0);
  });
});

describe("undoAfterFailedUndo", () => {
  test("no answer (a dropped connection): the Undo comes back as a new toast holding the very same outcome", () => {
    const back = undoAfterFailedUndo(kept, { unanswered: true }, next);
    expect(back).toEqual({ id: 8, message: "Rating removed", outcome });
    // The same outcome object: a second try sends exactly what the first did, and core's compare-and-set decides.
    expect(back?.outcome).toBe(outcome);
    expect(kept.id).toBe(7);
  });

  test("the server's own error with nothing written (retry): the Undo comes back with the same outcome", () => {
    const back = undoAfterFailedUndo(kept, { retry: true }, next);
    expect(back).toEqual({ id: 8, message: "Rating removed", outcome });
    expect(back?.outcome).toBe(outcome);
  });

  test("an answer that refused it: nothing comes back, and no id is used", () => {
    let used = 0;
    expect(undoAfterFailedUndo(kept, {}, () => ++used)).toBeNull();
    expect(used).toBe(0);
  });
});

describe("undoAfterFailedSort (the deck)", () => {
  interface Sort {
    name: string;
    displaced: Sort | null;
  }
  const sort = (name: string, displaced: Sort | null = null): Sort => ({ name, displaced });

  test("the failed sort is the one on offer: the Undo its toast replaced is offered again, the very same object", () => {
    const first = sort("first");
    const second = sort("second", first);
    const after = undoAfterFailedSort(second, second);
    expect(after).toEqual({ kind: "offer", undo: first });
    // Not a copy: the earlier sort may still be waiting for its own save, whose answer lands on this object.
    if (after.kind === "offer") expect(after.undo).toBe(first);
  });

  test("the failed sort is the one on offer and replaced none: no Undo is on offer", () => {
    const only = sort("only");
    expect(undoAfterFailedSort(only, only)).toEqual({ kind: "drop" });
  });

  test("a newer sort replaced the failed one: it forgets the failed sort, and its own Undo stays", () => {
    const first = sort("first");
    const second = sort("second", first);
    const after = undoAfterFailedSort(second, first);
    expect(after.kind).toBe("forget");
    if (after.kind === "forget") expect(after.from).toBe(second);
  });

  test("the failed sort's Undo had already gone: nothing changes", () => {
    const first = sort("first");
    const third = sort("third", sort("second"));
    expect(undoAfterFailedSort(third, first)).toEqual({ kind: "none" });
    expect(undoAfterFailedSort(null, first)).toEqual({ kind: "none" });
  });

  test("told apart by the sort, not by what it holds: an equal but different sort is not the one on offer", () => {
    const onOffer = sort("same card");
    expect(undoAfterFailedSort(onOffer, sort("same card"))).toEqual({ kind: "none" });
  });

  test("it takes no failure: a stale refusal brings the earlier Undo back as any failure does (another title)", () => {
    // The deck's difference from undoAfterFailedTap, which brings nothing back on a stale refusal. Its signature has
    // no failure to read, so whatever the refusal, the answer is the same.
    const first = sort("first");
    const second = sort("second", first);
    expect(undoAfterFailedSort.length).toBe(2);
    expect(undoAfterFailedSort(second, second)).toEqual({ kind: "offer", undo: first });
  });
});
