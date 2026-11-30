import { describe, expect, test } from "bun:test";
import { boundedSaves, type SaveWait, type Waited } from "./bounded-saves";

const LIMIT = 1000;

/** Timers the test runs by hand. */
function fakeTimers() {
  let next = 0;
  const pending = new Map<number, () => void>();
  return {
    timers: {
      set: (fn: () => void) => {
        pending.set(++next, fn);
        return next;
      },
      clear: (timer: unknown) => void pending.delete(timer as number),
    },
    /** Runs out every wait now under way. */
    async runOut() {
      const due = [...pending.values()];
      pending.clear();
      for (const fn of due) fn();
      await ticks();
    },
    waiting: () => pending.size,
  };
}

async function ticks() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

/** One save whose answer the test releases by hand. */
function slowSave() {
  let release!: (result: string) => void;
  let seen: SaveWait | undefined;
  let starts = 0;
  const start = (wait: SaveWait) => {
    starts++;
    seen = wait;
    return new Promise<string>((resolve) => {
      release = resolve;
    });
  };
  return {
    start,
    starts: () => starts,
    wait: () => seen!,
    answer: async (result: string) => {
      release(result);
      await ticks();
    },
  };
}

describe("boundedSaves", () => {
  test("a save answered inside the limit resolves with its result, and its timer is cleared", async () => {
    const t = fakeTimers();
    const saves = boundedSaves(LIMIT, t.timers);
    const save = slowSave();
    const late: string[] = [];
    const waited = saves.run("a", save.start, (r) => late.push(r));
    await save.answer("saved");
    expect(await waited).toEqual({ timedOut: false, result: "saved" });
    expect(t.waiting()).toBe(0);
    expect(save.wait().slow).toBe(false);
    expect(late).toEqual([]);
  });

  test("past the limit the wait ends as timed out, and the save carries on to onLate", async () => {
    const t = fakeTimers();
    const saves = boundedSaves(LIMIT, t.timers);
    const save = slowSave();
    const late: string[] = [];
    const waited = saves.run("a", save.start, (r) => late.push(r));
    await t.runOut();
    expect(await waited).toEqual({ timedOut: true });
    expect(save.wait().slow).toBe(true);
    expect(late).toEqual([]);
    await save.answer("saved after all");
    expect(late).toEqual(["saved after all"]);
  });

  test("the same save made again while the first is on its way starts nothing and waits on the first", async () => {
    const t = fakeTimers();
    const saves = boundedSaves(LIMIT, t.timers);
    const save = slowSave();
    const late: string[] = [];
    const first = saves.run("a", save.start, (r) => late.push(`first ${r}`));
    await t.runOut();
    expect(await first).toEqual({ timedOut: true });
    const second = saves.run("a", save.start, (r) => late.push(`second ${r}`));
    expect(save.starts()).toBe(1);
    await save.answer("saved");
    // The second tap is waiting, so it gets the answer, and nothing counts as late.
    expect(await second).toEqual({ timedOut: false, result: "saved" });
    expect(late).toEqual([]);
  });

  test("when every wait ran out, the newest onLate is the one called, once", async () => {
    const t = fakeTimers();
    const saves = boundedSaves(LIMIT, t.timers);
    const save = slowSave();
    const late: string[] = [];
    const first = saves.run("a", save.start, (r) => late.push(`first ${r}`));
    await t.runOut();
    const second = saves.run("a", save.start, (r) => late.push(`second ${r}`));
    await t.runOut();
    expect(await first).toEqual({ timedOut: true });
    expect(await second).toEqual({ timedOut: true });
    await save.answer("saved");
    expect(late).toEqual(["second saved"]);
  });

  test("a different signature is a different save", async () => {
    const t = fakeTimers();
    const saves = boundedSaves(LIMIT, t.timers);
    const a = slowSave();
    const b = slowSave();
    const first = saves.run("a", a.start);
    const second = saves.run("b", b.start);
    expect(a.starts() + b.starts()).toBe(2);
    await b.answer("b");
    await a.answer("a");
    expect(await first).toEqual({ timedOut: false, result: "a" });
    expect(await second).toEqual({ timedOut: false, result: "b" });
  });

  test("once a save has ended, the same signature starts a new one", async () => {
    const t = fakeTimers();
    const saves = boundedSaves(LIMIT, t.timers);
    const save = slowSave();
    const first = saves.run("a", save.start);
    await save.answer("one");
    await first;
    const second = saves.run("a", save.start);
    expect(save.starts()).toBe(2);
    await save.answer("two");
    expect(await second).toEqual({ timedOut: false, result: "two" });
  });

  test("the same save made again after a different one for its title starts a new save: it does not wait on the old one", async () => {
    const t = fakeTimers();
    const saves = boundedSaves(LIMIT, t.timers);
    const watchlist = slowSave();
    const pass = slowSave();
    const again = slowSave();
    const late: string[] = [];
    // Watchlist, Pass, Watchlist again on one title, each tapped after the wait before it ran out.
    void saves.run("watchlist", watchlist.start, (r) => late.push(`first ${r}`), "movie:1");
    await t.runOut();
    void saves.run("pass", pass.start, undefined, "movie:1");
    await t.runOut();
    const third = saves.run("watchlist", again.start, (r) => late.push(`third ${r}`), "movie:1");
    expect([watchlist.starts(), pass.starts(), again.starts()]).toEqual([1, 1, 1]);
    // Each save answers its own taps: the first has none waiting, the third has its tap.
    await watchlist.answer("one");
    expect(late).toEqual(["first one"]);
    await again.answer("three");
    expect(await third).toEqual({ timedOut: false, result: "three" });
    expect(late).toEqual(["first one"]);
  });

  test("the same save made again while it is still the newest for its title waits on it", async () => {
    const t = fakeTimers();
    const saves = boundedSaves(LIMIT, t.timers);
    const pass = slowSave();
    const watchlist = slowSave();
    void saves.run("pass", pass.start, undefined, "movie:1");
    void saves.run("watchlist", watchlist.start, undefined, "movie:1");
    await t.runOut();
    const again = saves.run("watchlist", watchlist.start, undefined, "movie:1");
    expect(watchlist.starts()).toBe(1);
    await watchlist.answer("saved");
    expect(await again).toEqual({ timedOut: false, result: "saved" });
  });

  test("a save for another title in between changes nothing", async () => {
    const t = fakeTimers();
    const saves = boundedSaves(LIMIT, t.timers);
    const pass = slowSave();
    const other = slowSave();
    void saves.run("pass", pass.start, undefined, "movie:1");
    void saves.run("other", other.start, undefined, "movie:2");
    void saves.run("pass", pass.start, undefined, "movie:1");
    expect(pass.starts()).toBe(1);
  });

  test("the older save ending does not free the signature the newer one holds", async () => {
    const t = fakeTimers();
    const saves = boundedSaves(LIMIT, t.timers);
    const first = slowSave();
    const pass = slowSave();
    const second = slowSave();
    void saves.run("watchlist", first.start, undefined, "movie:1");
    void saves.run("pass", pass.start, undefined, "movie:1");
    void saves.run("watchlist", second.start, undefined, "movie:1");
    await first.answer("one");
    // Tapped once more: it waits on the second Watchlist, still the newest, and starts nothing.
    void saves.run("watchlist", second.start, undefined, "movie:1");
    expect(second.starts()).toBe(1);
  });

  test("a start that rejects leaves its tap to run out its limit, and frees the signature", async () => {
    const t = fakeTimers();
    const saves = boundedSaves(LIMIT, t.timers);
    const waited: Promise<Waited<string>> = saves.run("a", () => Promise.reject(new Error("boom")));
    await ticks();
    await t.runOut();
    expect(await waited).toEqual({ timedOut: true });
    const again = slowSave();
    void saves.run("a", again.start);
    expect(again.starts()).toBe(1);
  });
});
