import { beforeEach, describe, expect, test } from "bun:test";
import type { FriendOnTitle } from "@/core/friends/on-title";
import { AHEAD, FRESH_MS, friendsOn, getVersion, startOver, titlesToAsk, want } from "./friend-ratings";

const AMY: FriendOnTitle = { username: "amy", name: "Amy", photo: null, rating: 9, review: "Loved it." };
const keys = (from: number, count: number) => Array.from({ length: count }, (_, i) => `movie:${from + i}`);

/** A loader that records each request's titles and answers that Amy rated the titles in `rated`. */
function loader(rated: string[] = []) {
  const requests: string[][] = [];
  const load = async (asked: readonly string[]) => {
    requests.push([...asked]);
    return new Map(asked.filter((k) => rated.includes(k)).map((k) => [k, [AMY]] as const));
  };
  return { requests, load };
}

beforeEach(() => startOver());

describe("titlesToAsk", () => {
  test("nothing while the card on screen and the one behind it are settled", () => {
    const settled = new Set(["a", "b"]);
    expect(titlesToAsk("a", ["b", "c", "d"], (k) => settled.has(k))).toEqual([]);
    expect(titlesToAsk("a", [], (k) => settled.has(k))).toEqual([]);
  });

  test("every unsettled title, the card on screen first, each once", () => {
    expect(titlesToAsk("a", ["b", "c", "b"], () => false)).toEqual(["a", "b", "c"]);
    const settled = new Set(["a", "c"]);
    expect(titlesToAsk("a", ["b", "c", "d"], (k) => settled.has(k))).toEqual(["b", "d"]);
  });
});

describe("the reads a screen holds (issue 229)", () => {
  test("one request reads the card on screen and the cards queued behind it", async () => {
    const { requests, load } = loader(["movie:1", "movie:3"]);
    await want("movie:1", keys(2, 20), load, () => 0);
    expect(requests).toEqual([keys(1, AHEAD + 1)]);
    expect(friendsOn("movie:1", () => 0)).toEqual([AMY]);
    expect(friendsOn("movie:2", () => 0)).toEqual([]);
    expect(friendsOn("movie:3", () => 0)).toEqual([AMY]);
  });

  test("sorting through the deck sends a request about once every AHEAD cards, not once a card", async () => {
    const { requests, load } = loader();
    const deck = keys(1, 40);
    for (let top = 0; top < 22; top++) await want(deck[top], deck.slice(top + 1), load, () => top * 1000);
    expect(requests.length).toBe(4);
    // Each card had its read before it came on screen: after the first, no request names the card then on screen.
    expect(requests.map((r) => r[0])).toEqual(["movie:1", "movie:9", "movie:16", "movie:23"]);
  });

  test("a title being asked for is not asked for again", async () => {
    const requests: string[][] = [];
    let answer: (found: Map<string, readonly FriendOnTitle[]>) => void = () => {};
    const load = (asked: readonly string[]) => {
      requests.push([...asked]);
      return new Promise<Map<string, readonly FriendOnTitle[]>>((resolve) => (answer = resolve));
    };
    const first = want("movie:1", ["movie:2"], load, () => 0);
    await want("movie:1", ["movie:2"], load, () => 0);
    expect(requests).toEqual([["movie:1", "movie:2"]]);
    answer(new Map([["movie:1", [AMY]]]));
    await first;
    expect(friendsOn("movie:1", () => 0)).toEqual([AMY]);
  });

  test("a read older than FRESH_MS is not shown when its card comes on screen: it is dropped and read again", async () => {
    const first = loader(["movie:5"]);
    await want("movie:1", keys(2, 6), first.load, () => 0);
    expect(friendsOn("movie:5", () => 0)).toEqual([AMY]);
    // The friendship ended meanwhile. The card comes on screen after the read got old.
    let shownWhileReading: readonly FriendOnTitle[] = [AMY];
    const requests: string[][] = [];
    const second = async (asked: readonly string[]) => {
      requests.push([...asked]);
      shownWhileReading = friendsOn("movie:5", () => 0);
      return new Map<string, readonly FriendOnTitle[]>();
    };
    await want("movie:5", ["movie:6"], second, () => FRESH_MS);
    expect(shownWhileReading).toEqual([]);
    expect(requests).toEqual([["movie:5", "movie:6"]]);
    expect(friendsOn("movie:5", () => 0)).toEqual([]);
  });

  test("a read still fresh is used as it is", async () => {
    const { requests, load } = loader(["movie:2"]);
    await want("movie:1", keys(2, 3), load, () => 0);
    await want("movie:2", keys(3, 2), load, () => FRESH_MS - 1);
    expect(requests.length).toBe(1);
    expect(friendsOn("movie:2", () => 0)).toEqual([AMY]);
  });

  test("a failed read shows nothing, changes nothing, and the next call asks again", async () => {
    const failed = async () => null;
    const before = getVersion();
    await want("movie:1", ["movie:2"], failed, () => 0);
    expect(friendsOn("movie:1", () => 0)).toEqual([]);
    expect(getVersion()).toBe(before);
    const { requests, load } = loader(["movie:1"]);
    await want("movie:1", ["movie:2"], load, () => 1);
    expect(requests).toEqual([["movie:1", "movie:2"]]);
    expect(friendsOn("movie:1", () => 0)).toEqual([AMY]);
  });

  test("starting over forgets every read, and an answer to a request sent before it is dropped", async () => {
    const { load } = loader(["movie:1"]);
    await want("movie:1", [], load, () => 0);
    expect(friendsOn("movie:1", () => 0)).toEqual([AMY]);
    startOver();
    expect(friendsOn("movie:1", () => 0)).toEqual([]);

    let answer: (found: Map<string, readonly FriendOnTitle[]>) => void = () => {};
    const slow = () => new Promise<Map<string, readonly FriendOnTitle[]>>((resolve) => (answer = resolve));
    const sent = want("movie:1", [], slow, () => 0);
    startOver();
    answer(new Map([["movie:1", [AMY]]]));
    await sent;
    expect(friendsOn("movie:1", () => 0)).toEqual([]);
    // The screen that opened asks for itself.
    await want("movie:1", [], load, () => 0);
    expect(friendsOn("movie:1", () => 0)).toEqual([AMY]);
  });

  test("a queued card whose read got old shows nothing from its first render, before anything reads it again", async () => {
    const { load } = loader(["movie:1", "movie:2"]);
    await want("movie:1", ["movie:2"], load, () => 0);
    // Ten minutes on card 1. Card 2 renders before any effect has run.
    const later = () => 10 * FRESH_MS;
    expect(friendsOn("movie:2", later)).toEqual([]);
    expect(friendsOn("movie:2", () => FRESH_MS - 1)).toEqual([AMY]);
  });

  test("the card already on screen keeps what it showed, and is read again when the app comes back", async () => {
    const { load } = loader(["movie:1"]);
    await want("movie:1", [], load, () => 0);
    const later = () => 10 * FRESH_MS;
    expect(friendsOn("movie:1", later)).toEqual([AMY]);
    // Back in the foreground: the same card asks again, shows the old read meanwhile, then the new one.
    let shownWhileReading: readonly FriendOnTitle[] = [];
    const requests: string[][] = [];
    await want(
      "movie:1",
      [],
      async (asked) => {
        requests.push([...asked]);
        shownWhileReading = friendsOn("movie:1", later);
        return new Map<string, readonly FriendOnTitle[]>();
      },
      later,
    );
    expect(requests).toEqual([["movie:1"]]);
    expect(shownWhileReading).toEqual([AMY]);
    expect(friendsOn("movie:1", later)).toEqual([]);
  });

  test("a read is dated from when its request was sent, not from when the answer came", async () => {
    let clock = 0;
    const slow = async (asked: readonly string[]) => {
      clock = 14_000;
      return new Map(asked.map((k) => [k, [AMY]] as const));
    };
    await want("movie:1", ["movie:2"], slow, () => clock);
    expect(friendsOn("movie:2", () => FRESH_MS - 1)).toEqual([AMY]);
    expect(friendsOn("movie:2", () => FRESH_MS)).toEqual([]);
  });
});
