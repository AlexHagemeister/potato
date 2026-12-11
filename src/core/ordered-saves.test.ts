import { describe, expect, test } from "bun:test";
import { orderedSaves } from "./ordered-saves";

/** Sends whose answers the test releases by hand, in any order. */
function harness() {
  const lane = orderedSaves();
  const sent: { name: string; answer: (value?: string) => Promise<void>; fail: () => Promise<void> }[] = [];
  const results: string[] = [];
  function save(key: string, name: string) {
    return lane
      .send(
        key,
        () =>
          new Promise<string>((resolve, reject) => {
            sent.push({
              name,
              answer: async (value = name) => {
                resolve(value);
                await ticks();
              },
              fail: async () => {
                reject(new Error(name));
                await ticks();
              },
            });
          }),
      )
      .then(
        (value) => results.push(`ok ${value}`),
        (err: Error) => results.push(`failed ${err.message}`),
      );
  }
  /** A save sent with sendAtOnce: one core orders by itself (an Undo by write id, issue 338). */
  function saveAtOnce(key: string, name: string) {
    return lane
      .sendAtOnce(
        key,
        () =>
          new Promise<string>((resolve) => {
            sent.push({
              name,
              answer: async (value = name) => {
                resolve(value);
                await ticks();
              },
              fail: async () => {
                resolve(`no answer ${name}`);
                await ticks();
              },
            });
          }),
      )
      .then((value) => results.push(`ok ${value}`));
  }
  return { lane, save, saveAtOnce, sent, results, names: () => sent.map((s) => s.name) };
}

/** Lets pending handlers (the next send) run. */
async function ticks() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

describe("orderedSaves", () => {
  test("the first save for a title leaves inside the call that made it", () => {
    const h = harness();
    void h.save("movie:1", "move");
    // No tick has passed: a page closed right after the tap has already sent it.
    expect(h.names()).toEqual(["move"]);
  });

  test("a second save for the same title leaves only when the first has answered", async () => {
    const h = harness();
    void h.save("movie:1", "move");
    void h.save("movie:1", "undo");
    await ticks();
    expect(h.names()).toEqual(["move"]);
    await h.sent[0].answer();
    expect(h.names()).toEqual(["move", "undo"]);
    await h.sent[1].answer();
    expect(h.results).toEqual(["ok move", "ok undo"]);
  });

  test("three saves for one title leave one at a time, in the order made", async () => {
    const h = harness();
    void h.save("movie:1", "a");
    void h.save("movie:1", "b");
    void h.save("movie:1", "c");
    await h.sent[0].answer();
    expect(h.names()).toEqual(["a", "b"]);
    await h.sent[1].answer();
    expect(h.names()).toEqual(["a", "b", "c"]);
  });

  test("saves for different titles leave at once, together", () => {
    const h = harness();
    void h.save("movie:1", "one");
    void h.save("movie:2", "two");
    void h.save("tv:1", "three");
    expect(h.names()).toEqual(["one", "two", "three"]);
  });

  test("a save that failed with no answer still lets the next one leave", async () => {
    const h = harness();
    void h.save("movie:1", "move");
    void h.save("movie:1", "undo");
    await h.sent[0].fail();
    expect(h.names()).toEqual(["move", "undo"]);
    await h.sent[1].answer();
    expect(h.results).toEqual(["failed move", "ok undo"]);
  });

  test("a send that throws counts as ended, and rejects its own save only", async () => {
    const lane = orderedSaves();
    const results: string[] = [];
    void lane
      .send<string>("movie:1", () => {
        throw new Error("boom");
      })
      .catch((err: Error) => results.push(err.message));
    void lane.send("movie:1", async () => "next").then((v) => results.push(v));
    await ticks();
    expect(results).toEqual(["boom", "next"]);
  });

  test("a title's lane is free again once its saves have ended", async () => {
    const h = harness();
    void h.save("movie:1", "first");
    await h.sent[0].answer();
    void h.save("movie:1", "later");
    expect(h.names()).toEqual(["first", "later"]);
  });

  test("flush sends every waiting save now, in the order made, behind a save still on its way", async () => {
    const h = harness();
    void h.save("movie:1", "move");
    void h.save("movie:1", "undo");
    void h.save("movie:1", "move again");
    void h.save("movie:2", "other");
    void h.save("movie:2", "other undo");
    h.lane.flush();
    // Inside the flush call, with no tick: the page may be gone after it.
    expect(h.names()).toEqual(["move", "other", "undo", "move again", "other undo"]);
  });

  test("after a flush, a new save waits for every save on its way for that title", async () => {
    const h = harness();
    void h.save("movie:1", "a");
    void h.save("movie:1", "b");
    h.lane.flush();
    void h.save("movie:1", "c");
    await h.sent[0].answer();
    expect(h.names()).toEqual(["a", "b"]);
    await h.sent[1].answer();
    expect(h.names()).toEqual(["a", "b", "c"]);
  });

  test("flush with nothing waiting does nothing", () => {
    const h = harness();
    void h.save("movie:1", "a");
    h.lane.flush();
    expect(h.names()).toEqual(["a"]);
  });
});

// A save that replaces whatever row is there (a title card's Pass, Skip, Watchlist) and left in a flush, ahead of an
// older save still on its way: the older one may land last, so the newer one is sent once more after it.
describe("orderedSaves: a save sent again after a flush put it ahead of an older one", () => {
  /** As harness(), with saves that may be sent again. Each send of a save is named `name` then `name again`. */
  function repeating() {
    const lane = orderedSaves();
    const sent: { name: string; answer: (value?: string) => Promise<void> }[] = [];
    const results: string[] = [];
    function save(key: string, name: string, repeat: boolean) {
      let sends = 0;
      const send = () =>
        new Promise<string>((resolve) => {
          const mine = sends++ === 0 ? name : `${name} again`;
          sent.push({
            name: mine,
            answer: async (value = mine) => {
              resolve(value);
              await ticks();
            },
          });
        });
      const again = repeat
        ? { landed: (first: string) => !first.startsWith("refused"), answer: (first: string, second: string) => `${first} + ${second}` }
        : undefined;
      return lane.send(key, send, again).then((value) => results.push(value));
    }
    return { lane, save, sent, results, names: () => sent.map((s) => s.name) };
  }

  test("the older save answers last: the newer one is sent again after it, and answers with both", async () => {
    const h = repeating();
    void h.save("movie:1", "watchlist", true);
    void h.save("movie:1", "pass", true);
    h.lane.flush();
    expect(h.names()).toEqual(["watchlist", "pass"]);
    await h.sent[1].answer();
    // Its answer waits: the older save may still land on top of it.
    expect(h.results).toEqual([]);
    await h.sent[0].answer();
    expect(h.names()).toEqual(["watchlist", "pass", "pass again"]);
    expect(h.results).toEqual(["watchlist"]);
    await h.sent[2].answer();
    expect(h.results).toEqual(["watchlist", "pass + pass again"]);
  });

  test("the older save answers first: the newer one is still sent again, since answers do not show which landed last", async () => {
    const h = repeating();
    void h.save("movie:1", "watchlist", true);
    void h.save("movie:1", "pass", true);
    h.lane.flush();
    await h.sent[0].answer();
    expect(h.names()).toEqual(["watchlist", "pass"]);
    await h.sent[1].answer();
    expect(h.names()).toEqual(["watchlist", "pass", "pass again"]);
    await h.sent[2].answer();
    expect(h.results).toEqual(["watchlist", "pass + pass again"]);
  });

  test("with no flush nothing is sent again", async () => {
    const h = repeating();
    void h.save("movie:1", "watchlist", true);
    void h.save("movie:1", "pass", true);
    await h.sent[0].answer();
    await h.sent[1].answer();
    await ticks();
    expect(h.names()).toEqual(["watchlist", "pass"]);
    expect(h.results).toEqual(["watchlist", "pass"]);
  });

  test("a newer save made meanwhile is the last word: the flushed one is not sent again, and the newer one waits its turn", async () => {
    const h = repeating();
    void h.save("movie:1", "watchlist", true);
    void h.save("movie:1", "pass", true);
    h.lane.flush();
    await h.sent[1].answer();
    void h.save("movie:1", "skip", true);
    expect(h.names()).toEqual(["watchlist", "pass"]);
    await h.sent[0].answer();
    expect(h.names()).toEqual(["watchlist", "pass", "skip"]);
    await h.sent[2].answer();
    expect(h.results).toEqual(["watchlist", "pass", "skip"]);
  });

  test("a save made while the flushed one is being sent again waits behind it", async () => {
    const h = repeating();
    void h.save("movie:1", "watchlist", true);
    void h.save("movie:1", "pass", true);
    h.lane.flush();
    await h.sent[1].answer();
    await h.sent[0].answer();
    void h.save("movie:1", "skip", true);
    expect(h.names()).toEqual(["watchlist", "pass", "pass again"]);
    await h.sent[2].answer();
    expect(h.names()).toEqual(["watchlist", "pass", "pass again", "skip"]);
    await h.sent[3].answer();
    expect(h.results).toEqual(["watchlist", "pass + pass again", "skip"]);
  });

  test("a save is sent again once at most", async () => {
    const h = repeating();
    void h.save("movie:1", "watchlist", true);
    void h.save("movie:1", "pass", true);
    h.lane.flush();
    await h.sent[1].answer();
    await h.sent[0].answer();
    h.lane.flush();
    await h.sent[2].answer();
    await ticks();
    expect(h.names()).toEqual(["watchlist", "pass", "pass again"]);
  });

  test("a save the server refused is not sent again, and answers at once", async () => {
    const h = repeating();
    void h.save("movie:1", "watchlist", true);
    void h.save("movie:1", "pass", true);
    h.lane.flush();
    await h.sent[1].answer("refused pass");
    expect(h.results).toEqual(["refused pass"]);
    await h.sent[0].answer();
    expect(h.names()).toEqual(["watchlist", "pass"]);
  });

  test("a save that may not be sent again answers at once and is left alone", async () => {
    const h = repeating();
    void h.save("movie:1", "watchlist", true);
    void h.save("movie:1", "seen", false);
    h.lane.flush();
    await h.sent[1].answer();
    expect(h.results).toEqual(["seen"]);
    await h.sent[0].answer();
    expect(h.names()).toEqual(["watchlist", "seen"]);
  });

  test("of three flushed together, only the newest is sent again, after both older ones", async () => {
    const h = repeating();
    void h.save("movie:1", "watchlist", true);
    void h.save("movie:1", "pass", true);
    void h.save("movie:1", "skip", true);
    h.lane.flush();
    await h.sent[2].answer();
    await h.sent[0].answer();
    expect(h.names()).toEqual(["watchlist", "pass", "skip"]);
    await h.sent[1].answer();
    expect(h.names()).toEqual(["watchlist", "pass", "skip", "skip again"]);
    await h.sent[3].answer();
    expect(h.results).toEqual(["watchlist", "pass", "skip + skip again"]);
  });

  test("a save made after the lane emptied while one waits to be sent again still stops it", async () => {
    const h = repeating();
    void h.save("movie:1", "watchlist", false);
    void h.save("movie:1", "pass", true);
    h.lane.flush();
    await h.sent[1].answer();
    // Every request for the title has ended but the older one. A new save still counts as newer than "pass".
    void h.save("movie:1", "skip", true);
    await h.sent[0].answer();
    expect(h.names()).toEqual(["watchlist", "pass", "skip"]);
  });
});

describe("sendAtOnce (issue 338)", () => {
  test("leaves inside the call that made it, past a save for the title still on its way", () => {
    const h = harness();
    void h.save("movie:1", "sort");
    void h.saveAtOnce("movie:1", "undo");
    // No tick, and the sort has not answered: the Undo is on its way too.
    expect(h.names()).toEqual(["sort", "undo"]);
  });

  test("leaves past a save still waiting, which then waits for it as well", async () => {
    const h = harness();
    void h.save("movie:1", "move");
    void h.save("movie:1", "sort");
    void h.saveAtOnce("movie:1", "undo");
    expect(h.names()).toEqual(["move", "undo"]);
    await h.sent[0].answer();
    // The Undo is still on its way, so the sort waiting behind the move waits for it too.
    expect(h.names()).toEqual(["move", "undo"]);
    await h.sent[1].answer();
    expect(h.names()).toEqual(["move", "undo", "sort"]);
  });

  test("a save made after it waits for it to end", async () => {
    const h = harness();
    void h.save("movie:1", "sort");
    void h.saveAtOnce("movie:1", "undo");
    void h.save("movie:1", "sort again");
    await h.sent[0].answer();
    expect(h.names()).toEqual(["sort", "undo"]);
    await h.sent[1].answer();
    expect(h.names()).toEqual(["sort", "undo", "sort again"]);
    await h.sent[2].answer();
    expect(h.results).toEqual(["ok sort", "ok undo", "ok sort again"]);
  });

  test("another title's saves are not held by it", () => {
    const h = harness();
    void h.saveAtOnce("movie:1", "undo");
    void h.save("movie:2", "sort");
    expect(h.names()).toEqual(["undo", "sort"]);
  });
});
