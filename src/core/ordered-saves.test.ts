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
  return { lane, save, sent, results, names: () => sent.map((s) => s.name) };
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
