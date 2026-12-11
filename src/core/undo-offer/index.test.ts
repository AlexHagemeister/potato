import { describe, expect, test } from "bun:test";
import { deckUndoVerdict, undoAfterFailedSort, undoAfterFailedTap, undoAfterFailedUndo } from "./index";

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
});

describe("deckUndoVerdict (issue 338): an Undo sent at the tap, read beside its sort", () => {
  const ok = { ok: true };
  const changed = { ok: false, stale: true };

  test("the Undo landed: undone, whatever the sort answered, or before it has", () => {
    for (const sort of [undefined, null, ok, changed, { ok: false }]) expect(deckUndoVerdict(ok, sort)).toBe("undone");
  });

  test("no answer, or the server's own fault: offered again while the sort may have written", () => {
    for (const sort of [undefined, null, ok, { ok: false, unanswered: true }]) {
      expect(deckUndoVerdict(null, sort)).toBe("try_again");
      expect(deckUndoVerdict({ ok: false, retry: true }, sort)).toBe("try_again");
    }
  });

  test("the sort answered that its Undo reached the server first: undone, however the Undo's request fared", () => {
    // The Undo's own answer was lost, or is still on its way past its wait (review of #351, finding 1).
    const undone = { ok: false, undone: true };
    for (const undo of [null, { ok: false, retry: true }, changed, { ok: false }]) {
      expect(deckUndoVerdict(undo, undone)).toBe("undone");
    }
  });

  test("the sort was refused with an answer: nothing was written, however the Undo's request fared", () => {
    // A failed save ("Couldn't save. Try again.") or a stale card: the card must not be taken out for an Undo that
    // got no answer (review of #351, finding 1).
    for (const sort of [{ ok: false }, changed]) {
      for (const undo of [null, { ok: false, retry: true }, changed, { ok: false }]) {
        expect(deckUndoVerdict(undo, sort)).toBe("nothing_written");
      }
    }
  });

  test("refused because the title changed, the sort still on its way: ask again once it answers", () => {
    expect(deckUndoVerdict(changed, undefined)).toBe("ask_sort");
  });

  test("refused because the title changed, beside a sort that wrote nothing: nothing was written, nothing to say", () => {
    // A sort its guard refused (the card was stale), or any other refusal, races its Undo to a wrong_state.
    expect(deckUndoVerdict(changed, changed)).toBe("nothing_written");
    expect(deckUndoVerdict(changed, { ok: false })).toBe("nothing_written");
  });

  test("refused because the title changed, beside a sort that wrote, or whose answer was lost: the sort stands", () => {
    expect(deckUndoVerdict(changed, ok)).toBe("stands");
    expect(deckUndoVerdict(changed, null)).toBe("stands");
    expect(deckUndoVerdict(changed, { ok: false, unanswered: true })).toBe("stands");
  });

  test("any other refusal, beside a sort that wrote or is still on its way: the sort stands", () => {
    for (const sort of [undefined, null, ok]) expect(deckUndoVerdict({ ok: false }, sort)).toBe("stands");
  });
});
