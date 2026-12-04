import { describe, expect, test } from "bun:test";
import { adjustHandoff, type HandoffState } from "./deck-handoff";

/** Plays a run of renders, each the deck waiting or showing a card, and returns the state after each. */
function play(renders: (string | "loading")[]): HandoffState[] {
  let state: HandoffState = { wasLoading: true, run: 0, hand: null };
  return renders.map((r) => {
    state = adjustHandoff(state, r === "loading", r === "loading" ? null : r);
    return state;
  });
}

describe("the handoff from the loading card to the card", () => {
  test("a wait ending on a card starts the handoff for that card", () => {
    const [, arrived] = play(["loading", "a"]);
    expect(arrived.hand).toEqual({ key: "a", step: "hold" });
  });

  test("a sort during the handoff, then Undo: the card comes back with a cut, not the handoff again", () => {
    const states = play(["loading", "a", "b", "a"]);
    expect(states[2].hand).toBeNull();
    expect(states[3].hand).toBeNull();
  });

  test("a card after a sort never gets a handoff, and a new wait counts a new run", () => {
    const states = play(["loading", "a", "b", "c", "loading", "d"]);
    expect(states.slice(2, 4).map((s) => s.hand)).toEqual([null, null]);
    expect(states[4].run).toBe(states[3].run + 1);
    expect(states[5].hand).toEqual({ key: "d", step: "hold" });
  });

  test("a wait ending on no card (an error, an end state) starts nothing", () => {
    let state: HandoffState = { wasLoading: true, run: 0, hand: null };
    state = adjustHandoff(state, false, null);
    expect(state.hand).toBeNull();
  });

  test("nothing changes, the same state comes back, so a render sets nothing", () => {
    const state: HandoffState = { wasLoading: false, run: 1, hand: { key: "a", step: "flip" } };
    expect(adjustHandoff(state, false, "a")).toBe(state);
  });
});
