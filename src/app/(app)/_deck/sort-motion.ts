import type { SortKind } from "./saves";

/**
 * The motion of a sort on Discover (issue 332; DESIGN-PRINCIPLES.md, feedback and the gulf of evaluation): the card
 * leaves the way its button sends it, with that button's mark on it, and the next card is dealt in under it. The
 * directions are the landing's dealt deck's, which Alex approved (_landing/dealt-deck.tsx): Watchlist right, Pass left,
 * Skip down, Seen it up.
 *
 * Presentation only, and never in the way (VISION invariant 4): the store has already moved on when the motion starts.
 * What leaves is a ghost, a copy of the poster drawn over the stage, not the card itself, so the next card and the four
 * buttons are live at once, and a tap during the motion sorts the next card while the ghost finishes on its own.
 *
 * This is the pure part: what plays, from the card on top and the sorts made. The deck calls `settle` while rendering
 * (as it does adjustHandoff), so the frame where the next card first shows already holds its motion.
 */

/** A poster leaving the stage. `rating` is Seen it's, shown on its mark. */
export interface Ghost {
  id: number;
  key: string;
  kind: SortKind;
  posterUrl: string | null;
  title: string;
  rating: number | null;
}

/**
 * How the card on top arrives: dealt in under a ghost after a sort, or coming back the way a sort sent it (an Undo, or
 * a failed save putting it back).
 */
export type Arrival = { key: string; from: "deal" | SortKind };

export interface SortMotion {
  /** The card on top when this was last settled. */
  top: string | null;
  ghosts: Ghost[];
  /** The latest sorts, newest last: where each card went, so it can come back the same way. */
  departed: { key: string; kind: SortKind }[];
  /** A sort just took the card on top: the next card to show is dealt in. */
  dealing: boolean;
  arrival: Arrival | null;
  nextId: number;
}

/** Ghosts on screen at once. Taps faster than a ghost lasts drop the oldest. */
export const MAX_GHOSTS = 3;
/** Sorts remembered for a card coming back. An Undo reaches one sort back, a failed save a few. */
export const MAX_DEPARTED = 5;

export function initialMotion(top: string | null): SortMotion {
  return { top, ghosts: [], departed: [], dealing: false, arrival: null, nextId: 0 };
}

/** A sort was made: its card leaves as a ghost. When it was the card on top, the next card is dealt in. */
export function depart(m: SortMotion, ghost: Omit<Ghost, "id">): SortMotion {
  return {
    ...m,
    ghosts: [...m.ghosts, { ...ghost, id: m.nextId }].slice(-MAX_GHOSTS),
    departed: [...m.departed.filter((d) => d.key !== ghost.key), { key: ghost.key, kind: ghost.kind }].slice(-MAX_DEPARTED),
    dealing: m.dealing || ghost.key === m.top,
    nextId: m.nextId + 1,
  };
}

/**
 * The motion for this render, from the card on top now. A card that a sort sent away is on top again: its ghost goes
 * at once (one title is never on screen twice) and it comes back the way it left. While the loading card hands off to
 * a card (`handingOff`), that handoff owns the arrival, so nothing else plays. Returns `m` itself when nothing changes.
 */
export function settle(m: SortMotion, top: string | null, handingOff: boolean): SortMotion {
  if (top === m.top) return m;
  const back = top === null ? undefined : m.departed.find((d) => d.key === top);
  if (back && top !== null) {
    return {
      ...m,
      top,
      dealing: false,
      ghosts: m.ghosts.filter((g) => g.key !== top),
      departed: m.departed.filter((d) => d !== back),
      arrival: handingOff ? null : { key: top, from: back.kind },
    };
  }
  return { ...m, top, dealing: false, arrival: m.dealing && top !== null && !handingOff ? { key: top, from: "deal" } : null };
}

/** A ghost finished its motion. */
export function finish(m: SortMotion, id: number): SortMotion {
  return m.ghosts.some((g) => g.id === id) ? { ...m, ghosts: m.ghosts.filter((g) => g.id !== id) } : m;
}
