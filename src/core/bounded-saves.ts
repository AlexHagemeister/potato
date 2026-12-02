// A time limit on how long the screen waits for a save (issue 41: a save that
// never answered left the rating sheet on "Saving…" for good). The limit is
// on the wait, not on the save: when it passes, the caller gets its controls
// back and says the save has no answer yet, and the save itself carries on.
// Whatever handles its answer still runs when the answer comes, so the screen
// then shows what the server really holds.
//
// The save is not called off at the limit, on purpose. It may already be
// running on the server, and stopping the request would only hide when it
// ends: a read made then could come before the save lands and show the state
// from before it.
//
// Tapping the same save again while the first is still on its way sends
// nothing new: the second tap waits on the first save, for a fresh limit. A
// second request would reach the server after the first one landed, and core
// would refuse it as a change made somewhere else, which it is not.
//
// That holds only while the first is still the newest save for its title
// (its `group`). Watchlist, Pass, Watchlist again is three saves: the third
// tap asks for something the second has since replaced, so it starts a save
// of its own. Waiting on the first would drop the user's last tap.
//
// Pure TypeScript with no I/O of its own. The timer can be passed in for tests.

export type Waited<R> = { timedOut: false; result: R } | { timedOut: true };

/** What a save is told about the waits on it. */
export interface SaveWait {
  /** A wait on this save ran out before it ended, so the screen has said it has no answer yet. */
  slow: boolean;
}

export interface BoundedSaves {
  /**
   * Starts the save named `signature`, or, when one with that signature is still on its way, waits on that one
   * instead and starts nothing. Resolves with the save's result, or as timed out once the limit passes. `start` gets
   * the save's SaveWait, whose `slow` it can read when the save ends, and must resolve, never reject.
   *
   * `group` names what the save changes (a title). With it, a save is waited on only while it is the newest one
   * started in its group: after a different save there, the same signature starts a new save.
   *
   * `onLate` is called with the result when the save ends with nobody waiting on it: every wait ran out. A save a
   * tap is still waiting on answers that tap, and no `onLate`. Of several taps' `onLate`, the newest is the one called.
   */
  run<R>(signature: string, start: (wait: SaveWait) => Promise<R>, onLate?: (result: R) => void, group?: string): Promise<Waited<R>>;
}

interface Timers {
  set: (fn: () => void, ms: number) => unknown;
  clear: (timer: unknown) => void;
}

const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

interface Running {
  wait: SaveWait;
  /** Taps waiting on the save now, each inside its limit. */
  waiters: Set<(result: unknown) => void>;
  onLate?: (result: unknown) => void;
}

export function boundedSaves(limitMs: number, timers: Timers = realTimers): BoundedSaves {
  const running = new Map<string, Running>();
  /** The newest save started in each group, while it is on its way. */
  const newest = new Map<string, Running>();

  return {
    run<R>(
      signature: string,
      start: (wait: SaveWait) => Promise<R>,
      onLate?: (result: R) => void,
      group?: string,
    ): Promise<Waited<R>> {
      let save = running.get(signature);
      // A different save was started for the same title since: this tap is a new save, not the old one again.
      if (save && group !== undefined && newest.get(group) !== save) save = undefined;
      if (!save) {
        const mine: Running = { wait: { slow: false }, waiters: new Set() };
        save = mine;
        // An older save with this signature carries on. It answers its own taps, and frees nothing of this one's.
        running.set(signature, mine);
        if (group !== undefined) newest.set(group, mine);
        const forget = () => {
          if (running.get(signature) === mine) running.delete(signature);
          if (group !== undefined && newest.get(group) === mine) newest.delete(group);
        };
        const ended = (result: unknown) => {
          forget();
          // Decided here, in one step: the taps waiting now get the result, or else the newest onLate does.
          const waiters = [...mine.waiters];
          mine.waiters.clear();
          if (waiters.length > 0) for (const answer of waiters) answer(result);
          else mine.onLate?.(result);
        };
        let started: Promise<R>;
        try {
          started = start(mine.wait);
        } catch (err) {
          started = Promise.reject(err);
        }
        // `start` must not reject. If it does, the save is forgotten, and a tap waiting on it runs out its limit.
        started.then(ended, forget);
      }
      const waitingOn = save;
      if (onLate) waitingOn.onLate = onLate as (result: unknown) => void;
      return new Promise<Waited<R>>((resolve) => {
        const answer = (result: unknown) => {
          timers.clear(timer);
          resolve({ timedOut: false, result: result as R });
        };
        const timer = timers.set(() => {
          waitingOn.waiters.delete(answer);
          waitingOn.wait.slow = true;
          resolve({ timedOut: true });
        }, limitMs);
        waitingOn.waiters.add(answer);
      });
    },
  };
}
