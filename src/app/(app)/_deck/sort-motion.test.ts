import { describe, expect, test } from "bun:test";
import type { SortKind } from "./saves";
import { depart, finish, initialMotion, MAX_DEPARTED, MAX_GHOSTS, settle, type SortMotion } from "./sort-motion";

const ghostOf = (key: string, kind: SortKind, rating: number | null = null) => ({ key, kind, posterUrl: null, title: key, rating });

/** A tap on the card on top: the ghost and the store's move to the next card land in one render. */
function sortTop(m: SortMotion, kind: SortKind, next: string | null, handingOff = false): SortMotion {
  return settle(depart(m, ghostOf(m.top!, kind)), next, handingOff);
}

describe("the motion of a sort", () => {
  test("a sort sends a ghost away and deals the next card in", () => {
    const m = sortTop(initialMotion("a"), "pass", "b");
    expect(m.ghosts.map((g) => [g.key, g.kind])).toEqual([["a", "pass"]]);
    expect(m.arrival).toEqual({ key: "b", from: "deal" });
    expect(m.top).toBe("b");
  });

  test("taps faster than the motion: each card leaves, the oldest ghosts drop past the cap, the last card dealt is the one on top", () => {
    let m = initialMotion("c0");
    for (let i = 1; i <= MAX_GHOSTS + 2; i++) m = sortTop(m, "watchlist", `c${i}`);
    expect(m.ghosts).toHaveLength(MAX_GHOSTS);
    expect(m.ghosts.at(-1)?.key).toBe(`c${MAX_GHOSTS + 1}`);
    expect(m.arrival).toEqual({ key: `c${MAX_GHOSTS + 2}`, from: "deal" });
  });

  test("Undo mid-motion: the ghost goes at once and the card comes back the way it left", () => {
    let m = sortTop(initialMotion("a"), "skip", "b");
    m = settle(m, "a", false);
    expect(m.ghosts).toEqual([]);
    expect(m.arrival).toEqual({ key: "a", from: "skip" });
    expect(m.departed.some((d) => d.key === "a")).toBe(false);
  });

  test("Undo after the ghost finished still brings the card back the same way", () => {
    let m = sortTop(initialMotion("a"), "pass", "b");
    m = finish(m, m.ghosts[0].id);
    expect(m.ghosts).toEqual([]);
    expect(settle(m, "a", false).arrival).toEqual({ key: "a", from: "pass" });
  });

  test("a failed save two sorts back puts that card back on top: only its ghost goes", () => {
    let m = sortTop(initialMotion("a"), "pass", "b");
    m = sortTop(m, "watchlist", "c");
    m = settle(m, "a", false);
    expect(m.ghosts.map((g) => g.key)).toEqual(["b"]);
    expect(m.arrival).toEqual({ key: "a", from: "pass" });
  });

  test("the last card sorted: no card to deal, and the loading card's handoff owns the next arrival", () => {
    let m = sortTop(initialMotion("a"), "pass", null);
    expect(m.arrival).toBeNull();
    expect(m.ghosts).toHaveLength(1);
    // The deck delivers a card after the wait: the handoff plays, not a deal.
    m = settle(m, "b", true);
    expect(m.arrival).toBeNull();
  });

  test("Undo of the last card while the deck waits: the handoff owns the arrival, the ghost still goes", () => {
    let m = sortTop(initialMotion("a"), "skip", null);
    m = settle(m, "a", true);
    expect(m.arrival).toBeNull();
    expect(m.ghosts).toEqual([]);
  });

  test("Seen it: the card has left behind the sheet before its save resolves, so its ghost deals nothing", () => {
    let m = settle(initialMotion("a"), "b", false);
    expect(m.arrival).toBeNull();
    m = depart(m, ghostOf("a", "seen", 8.5));
    expect(m.ghosts[0]).toMatchObject({ key: "a", kind: "seen", rating: 8.5 });
    expect(settle(m, "b", false)).toBe(m);
    // And its Undo brings it back from above.
    expect(settle(m, "a", false).arrival).toEqual({ key: "a", from: "seen" });
  });

  test("a new card without a sort (new filters, a refetch) arrives with no motion", () => {
    let m = sortTop(initialMotion("a"), "pass", "b");
    m = settle(m, "x", false);
    expect(m.arrival).toBeNull();
  });

  test("only the latest sorts are remembered", () => {
    let m = initialMotion("c0");
    for (let i = 1; i <= MAX_DEPARTED + 1; i++) m = sortTop(m, "pass", `c${i}`);
    expect(settle(m, "c0", false).arrival).toBeNull();
    expect(settle(m, "c1", false).arrival).toEqual({ key: "c1", from: "pass" });
  });

  test("nothing changes: the same object", () => {
    const m = sortTop(initialMotion("a"), "pass", "b");
    expect(settle(m, "b", false)).toBe(m);
    expect(finish(m, 999)).toBe(m);
  });
});
