// The pull that opens search (issue 252), as a pure step function: the
// browser's touch events go in, and out comes the pull's state and whether a
// release opens (or closes) search. revealFor turns a pull into how far the
// screen slides down to show the search bar above it. The listener in
// pull-search.tsx only measures the screen and feeds this, so every rule of
// the gesture is here and unit-tested.
//
// The same steps run both ways: down on a main screen opens search, and up on
// search's empty box closes it.
//
// Rules:
//   - A pull can only start where it may: on a main screen, inside its
//     scroller, at the scroller's very top, with no sheet or menu open, with
//     one finger. The caller decides that at touchstart (`canPull`), never
//     later: a list scrolled down whose finger then drags down is a scroll,
//     even once it reaches the top.
//   - The direction is decided once the finger has moved PULL_SLOP pixels.
//     Only a move mostly along the pull's direction is a pull. Anything else
//     (sideways, the other way) is left to the browser for the rest of the
//     touch.
//   - A pull down stops being one the moment the scroller leaves its top (the
//     finger went back up and the content scrolled).
//   - The release opens search when the pull went PULL_OPEN pixels or more
//     and the scroller is still at its top.

/** How far the finger moves before the gesture decides what it is. */
export const PULL_SLOP = 10;

/** How far a pull must go for its release to open search. */
export const PULL_OPEN = 72;

export type PullDirection = "down" | "up";

export type Pull =
  | { kind: "idle" }
  /** A finger is down where a pull may start, and hasn't moved far enough to tell what it is. */
  | { kind: "deciding"; x: number; y: number }
  /** A pull: `distance` is how far along its direction the finger is from where it started (never below 0). */
  | { kind: "pulling"; x: number; y: number; distance: number }
  /** Not a pull, until every finger is up. */
  | { kind: "ignored" };

export type PullEvent =
  /** `canPull`: this touch may start a pull (see the rules above). `fingers`: how many are down now. */
  | { kind: "start"; x: number; y: number; canPull: boolean; fingers: number }
  /** `atTop`: the scroller is at its top now. */
  | { kind: "move"; x: number; y: number; atTop: boolean }
  /** `fingers`: how many are still down. `atTop`: the scroller is at its top now. */
  | { kind: "end"; atTop: boolean; fingers: number }
  /** The browser took the touch (touchcancel). */
  | { kind: "cancel" };

export const IDLE: Pull = { kind: "idle" };

/** The next state, and whether this step is a release that opens (for "down") or closes (for "up") search. */
export function pullStep(state: Pull, event: PullEvent, direction: PullDirection = "down"): { next: Pull; fire: boolean } {
  const sign = direction === "down" ? 1 : -1;
  switch (event.kind) {
    case "start":
      // A second finger ends any pull: two fingers are a zoom or a scroll, never this.
      if (state.kind !== "idle" || event.fingers !== 1 || !event.canPull) return { next: { kind: "ignored" }, fire: false };
      return { next: { kind: "deciding", x: event.x, y: event.y }, fire: false };

    case "move": {
      if (state.kind !== "deciding" && state.kind !== "pulling") return { next: state, fire: false };
      const along = (event.y - state.y) * sign;
      const across = Math.abs(event.x - state.x);
      if (state.kind === "deciding") {
        if (Math.max(Math.abs(along), across) < PULL_SLOP) return { next: state, fire: false };
        if (along <= across || (direction === "down" && !event.atTop)) return { next: { kind: "ignored" }, fire: false };
        return { next: { kind: "pulling", x: state.x, y: state.y, distance: along }, fire: false };
      }
      if (direction === "down" && !event.atTop) return { next: { kind: "ignored" }, fire: false };
      return { next: { ...state, distance: Math.max(0, along) }, fire: false };
    }

    case "end": {
      const fire = state.kind === "pulling" && state.distance >= PULL_OPEN && (direction === "up" || event.atTop);
      // Another finger still down: wait for it, and that touch is not a pull.
      if (event.fingers > 0) return { next: { kind: "ignored" }, fire: false };
      return { next: IDLE, fire };
    }

    case "cancel":
      return { next: IDLE, fire: false };
  }
}

/**
 * How far a touch at the top must move down, while the gesture is still deciding, before the browser's own scroll is
 * held back (so its bounce doesn't move the screen a second time). Below this, a jitter at the start of an upward flick
 * or a slightly dragged tap is left alone.
 */
export const PULL_HOLD = 4;

/** Whether a touchmove at this point should hold back the browser's scroll: a pull, or a pull about to be decided. */
export function holdsScroll(state: Pull, x: number, y: number): boolean {
  if (state.kind === "pulling") return true;
  if (state.kind !== "deciding") return false;
  const down = y - state.y;
  return down >= PULL_HOLD && down >= Math.abs(x - state.x);
}

/** Whether this step ended a pull without its release: a second finger, a scroll, a cancel. The screen must go back. */
export function pullDropped(before: Pull, after: Pull): boolean {
  return before.kind === "pulling" && after.kind !== "pulling" && after.kind !== "idle";
}

/** Past the bar's own height, the screen moves this much per pixel of finger: the pull meets some resistance. */
export const PULL_RESISTANCE = 0.4;

/**
 * How far down the screen sits for a pull, in pixels, with `bar` the height of the search bar it reveals. The finger
 * leads by PULL_SLOP (the gesture waits that long to decide what it is), then the screen follows it one to one until
 * the bar is fully out, and moves slower past that.
 */
export function revealFor(state: Pull, bar: number): number {
  if (state.kind !== "pulling") return 0;
  const followed = Math.max(0, state.distance - PULL_SLOP);
  return followed <= bar ? followed : bar + (followed - bar) * PULL_RESISTANCE;
}

/** The four tab screens answer the pull (issue 252). A title card, a friend's lists, and the Search page do not. */
export function isMainScreen(pathname: string): boolean {
  return pathname === "/" || pathname === "/lists" || pathname === "/friends" || pathname === "/profile";
}
