import { describe, expect, test } from "bun:test";
import { IDLE, isMainScreen, PULL_OPEN, PULL_SLOP, PULL_HOLD, PULL_RESISTANCE, holdsScroll, pullDropped, pullStep, revealFor, type Pull, type PullDirection, type PullEvent } from "./gesture";

/** Runs the events from idle, and says whether any step fired and where it ended. */
function run(events: PullEvent[], direction: PullDirection = "down"): { state: Pull; fired: boolean } {
  let state: Pull = IDLE;
  let fired = false;
  for (const event of events) {
    const step = pullStep(state, event, direction);
    state = step.next;
    fired ||= step.fire;
  }
  return { state, fired };
}

const start = (canPull = true, x = 100, y = 100): PullEvent => ({ kind: "start", x, y, canPull, fingers: 1 });
const move = (y: number, x = 100, atTop = true): PullEvent => ({ kind: "move", x, y, atTop });
const end = (atTop = true, fingers = 0): PullEvent => ({ kind: "end", atTop, fingers });

describe("pull down to open", () => {
  test("a pull far enough at the top opens on release", () => {
    expect(run([start(), move(110 + PULL_SLOP), move(100 + PULL_OPEN), end()]).fired).toBe(true);
  });

  test("it opens on the release, not during the pull", () => {
    const { state, fired } = run([start(), move(100 + PULL_OPEN + 40)]);
    expect(fired).toBe(false);
    expect(state.kind).toBe("pulling");
  });

  test("a short pull does nothing", () => {
    expect(run([start(), move(100 + PULL_OPEN - 1), end()]).fired).toBe(false);
  });

  test("pulling back up before letting go does nothing", () => {
    expect(run([start(), move(100 + PULL_OPEN + 20), move(120), end()]).fired).toBe(false);
  });

  test("a touch that may not pull (scrolled down, a sheet open, not a main screen) never opens", () => {
    expect(run([start(false), move(100 + PULL_OPEN * 2), end()]).fired).toBe(false);
  });

  test("a scroll up (finger moving up) is left to the browser for the whole touch", () => {
    const { state, fired } = run([start(), move(100 - PULL_SLOP - 1), move(100 + PULL_OPEN * 2)]);
    expect(state.kind).toBe("ignored");
    expect(fired).toBe(false);
  });

  test("a sideways drag (a row of posters) is not a pull", () => {
    expect(run([start(), move(100 + PULL_SLOP + 2, 100 + PULL_SLOP * 3), move(100 + PULL_OPEN * 2, 100 + PULL_SLOP * 3), end()]).fired).toBe(
      false,
    );
  });

  test("a jitter under the slop decides nothing yet", () => {
    expect(run([start(), move(100 + PULL_SLOP - 1)]).state.kind).toBe("deciding");
  });

  test("the scroller leaving its top ends the pull", () => {
    expect(run([start(), move(100 + PULL_SLOP + 5), move(100 + PULL_OPEN + 10, 100, false), move(100 + PULL_OPEN + 20), end()]).fired).toBe(
      false,
    );
  });

  test("not at the top when the direction is decided: not a pull", () => {
    expect(run([start(), move(100 + PULL_SLOP + 5, 100, false), move(100 + PULL_OPEN * 2), end()]).fired).toBe(false);
  });

  test("released after the content scrolled away from the top: no open", () => {
    expect(run([start(), move(100 + PULL_OPEN + 10), end(false)]).fired).toBe(false);
  });

  test("a second finger ends the pull, and the touch stays ignored until every finger is up", () => {
    let state: Pull = IDLE;
    state = pullStep(state, start()).next;
    state = pullStep(state, move(100 + PULL_OPEN + 10)).next;
    state = pullStep(state, { kind: "start", x: 200, y: 200, canPull: true, fingers: 2 }).next;
    expect(state.kind).toBe("ignored");
    const lift = pullStep(state, end(true, 1));
    expect(lift.fire).toBe(false);
    expect(lift.next.kind).toBe("ignored");
    const last = pullStep(lift.next, end(true, 0));
    expect(last.fire).toBe(false);
    expect(last.next).toEqual(IDLE);
    // And the next touch starts fresh.
    expect(run([start(), move(100 + PULL_OPEN + 1), end()]).fired).toBe(true);
  });

  test("a touch the browser cancels never opens", () => {
    expect(run([start(), move(100 + PULL_OPEN + 10), { kind: "cancel" }, end()]).fired).toBe(false);
  });

  test("a touch that starts with two fingers is ignored", () => {
    expect(run([{ kind: "start", x: 1, y: 1, canPull: true, fingers: 2 }, move(100 + PULL_OPEN * 2), end()]).fired).toBe(false);
  });
});

describe("pull up to close", () => {
  test("a pull up far enough closes on release, wherever the scroller is", () => {
    expect(run([start(), move(100 - PULL_SLOP - 1, 100, false), move(100 - PULL_OPEN), end(false)], "up").fired).toBe(true);
  });

  test("a pull down there does nothing", () => {
    expect(run([start(), move(100 + PULL_OPEN * 2), end()], "up").fired).toBe(false);
  });

  test("a short pull up does nothing", () => {
    expect(run([start(), move(100 - PULL_OPEN + 1), end()], "up").fired).toBe(false);
  });

  test("not where it may (the box has text): nothing", () => {
    expect(run([start(false), move(100 - PULL_OPEN * 2), end()], "up").fired).toBe(false);
  });
});

describe("holdsScroll", () => {
  const deciding: Pull = { kind: "deciding", x: 100, y: 100 };
  test("a jitter or a slightly dragged tap is left alone", () => {
    expect(holdsScroll(deciding, 100, 101)).toBe(false);
    expect(holdsScroll(deciding, 100, 100 + PULL_HOLD - 1)).toBe(false);
    expect(holdsScroll(deciding, 100, 98)).toBe(false);
  });
  test("a touch heading down past the hold is held, and so is a pull", () => {
    expect(holdsScroll(deciding, 100, 100 + PULL_HOLD)).toBe(true);
    expect(holdsScroll(deciding, 100 + PULL_HOLD * 2, 100 + PULL_HOLD)).toBe(false);
    expect(holdsScroll({ kind: "pulling", x: 0, y: 0, distance: 30 }, 0, 0)).toBe(true);
    expect(holdsScroll(IDLE, 0, 50)).toBe(false);
    expect(holdsScroll({ kind: "ignored" }, 0, 50)).toBe(false);
  });
});

describe("pullDropped", () => {
  test("a second finger mid-pull drops the pull, so the screen goes back", () => {
    let state: Pull = IDLE;
    state = pullStep(state, { kind: "start", x: 0, y: 100, canPull: true, fingers: 1 }).next;
    state = pullStep(state, { kind: "move", x: 0, y: 100 + PULL_OPEN, atTop: true }).next;
    const second = pullStep(state, { kind: "start", x: 50, y: 50, canPull: true, fingers: 2 }).next;
    expect(pullDropped(state, second)).toBe(true);
  });
  test("the same for a pull up", () => {
    let state: Pull = IDLE;
    state = pullStep(state, { kind: "start", x: 0, y: 300, canPull: true, fingers: 1 }, "up").next;
    state = pullStep(state, { kind: "move", x: 0, y: 300 - PULL_OPEN, atTop: true }, "up").next;
    expect(pullDropped(state, pullStep(state, { kind: "start", x: 50, y: 50, canPull: true, fingers: 2 }, "up").next)).toBe(true);
  });
  test("a release or a pull still under way is not a drop", () => {
    const pulling: Pull = { kind: "pulling", x: 0, y: 0, distance: 30 };
    expect(pullDropped(pulling, IDLE)).toBe(false);
    expect(pullDropped(pulling, { ...pulling, distance: 40 })).toBe(false);
    expect(pullDropped({ kind: "deciding", x: 0, y: 0 }, { kind: "ignored" })).toBe(false);
  });
});

describe("revealFor", () => {
  const at = (distance: number): Pull => ({ kind: "pulling", x: 0, y: 0, distance });
  test("nothing moves unless a pull is under way", () => {
    expect(revealFor(IDLE, 100)).toBe(0);
    expect(revealFor({ kind: "deciding", x: 0, y: 0 }, 100)).toBe(0);
    expect(revealFor({ kind: "ignored" }, 100)).toBe(0);
  });
  test("the finger leads by the slop, then the screen follows it one to one", () => {
    expect(revealFor(at(PULL_SLOP), 100)).toBe(0);
    expect(revealFor(at(PULL_SLOP + 30), 100)).toBe(30);
    expect(revealFor(at(PULL_SLOP + 100), 100)).toBe(100);
  });
  test("past the bar's height the pull meets resistance", () => {
    expect(revealFor(at(PULL_SLOP + 150), 100)).toBe(100 + 50 * PULL_RESISTANCE);
    expect(revealFor(at(PULL_SLOP + 300), 100)).toBeLessThan(300);
  });
  test("a release that opens search has already shown some of the bar", () => {
    expect(revealFor(at(PULL_OPEN), 115)).toBeGreaterThan(0);
  });
});

describe("isMainScreen", () => {
  test("the four tab screens", () => {
    for (const path of ["/", "/lists", "/friends", "/profile"]) expect(isMainScreen(path)).toBe(true);
  });

  test("not a title card, a friend's lists, or the Search page", () => {
    for (const path of ["/title/movie/1", "/friends/someone", "/search", "/lists/x"]) expect(isMainScreen(path)).toBe(false);
  });
});
