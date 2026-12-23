import { describe, expect, test } from "bun:test";
import { createTitleNews, titlesMessage, worthTelling, type TitleEvent, type TitleNews } from "./titles";

const SAM = { username: "sam", name: "Sam" };
const added = (tmdbId: number): TitleEvent => ({ event: "added", mediaType: "movie", tmdbId, rating: null, yours: null });
const rated = (tmdbId: number, yours: number | null = null): TitleEvent => ({ event: "rated", mediaType: "tv", tmdbId, rating: 8.5, yours });
const NAMES = new Map([["movie:1", "Dune"], ["movie:2", "Heat"], ["movie:3", "Alien"], ["movie:4", "Jaws"], ["tv:1", "Lost"]]);

describe("what is worth telling", () => {
  const row = (status: "watchlist" | "seen" | "passed" | "skipped") => ({ status });
  test("a title that lands on the Watchlist or on Seen", () => {
    expect(worthTelling({ previous: null, current: row("watchlist") })).toBe(true);
    expect(worthTelling({ previous: row("watchlist"), current: row("seen") })).toBe(true);
  });
  test("not a Pass, a Skip, an edit, or a removal", () => {
    expect(worthTelling({ previous: null, current: row("passed") })).toBe(false);
    expect(worthTelling({ previous: null, current: row("skipped") })).toBe(false);
    expect(worthTelling({ previous: row("seen"), current: row("seen") })).toBe(false);
    expect(worthTelling({ previous: row("seen"), current: null })).toBe(false);
  });
});

describe("the words", () => {
  test("one title opens its card", () => {
    expect(titlesMessage(SAM, [added(1)], NAMES)).toEqual({ title: "Sam added Dune to their Watchlist", body: "It's on yours too.", path: "/title/movie/1" });
    expect(titlesMessage(SAM, [rated(1)], NAMES)).toEqual({ title: "Sam rated Lost 8.5/10", body: "It's on your Watchlist.", path: "/title/tv/1" });
    expect(titlesMessage(SAM, [rated(1, 7)], NAMES).body).toBe("You gave it 7/10.");
    expect(titlesMessage(SAM, [added(9)], NAMES).title).toBe("Sam added a title to their Watchlist");
  });
  test("several are one message that opens the friend's lists", () => {
    expect(titlesMessage(SAM, [added(1), added(2)], NAMES)).toEqual({ title: "Sam added 2 titles on your lists", body: "Dune, Heat", path: "/friends/sam" });
    expect(titlesMessage(SAM, [added(1), added(2), added(3), added(4), rated(1)], NAMES)).toEqual({
      title: "Sam added and rated 5 titles on your lists",
      body: "Dune, Heat, Alien, and 2 more",
      path: "/friends/sam",
    });
    expect(titlesMessage(SAM, [rated(8), rated(9)], NAMES)).toEqual({ title: "Sam rated 2 titles on your lists", body: undefined, path: "/friends/sam" });
  });
});

describe("telling friends", () => {
  function setup({ waiting = true, lookupFails = false, news = [] as TitleNews[] } = {}) {
    const steps: string[] = [];
    const tell = createTitleNews({
      store: {
        queue: async () => (steps.push("queue"), 1),
        waiting: async () => waiting,
        take: async () => (steps.push("take"), news),
      },
      lookup: async () => {
        if (lookupFails) throw new Error("down");
        return NAMES;
      },
      deliver: async (to, _devices, message) => {
        if (to === "broken") throw new Error("down");
        steps.push(`${to}: ${message.title}`);
      },
      sleep: async (ms) => void steps.push(`sleep ${ms}`),
    });
    return { steps, tell };
  }
  const to = (id: string): TitleNews => ({ to: id, devices: [], actor: SAM, events: [added(1)] });
  test("does not wait when there is nobody to tell", async () => {
    const { steps, tell } = setup({ waiting: false });
    await tell("a", { mediaType: "movie", tmdbId: 1 });
    expect(steps).toEqual(["queue"]);
  });
  test("a change that is no news still waits and sends what an earlier one left", async () => {
    const { steps, tell } = setup({ news: [to("b")] });
    await tell("a", null);
    expect(steps).toEqual(["sleep 125000", "take", "b: Sam added Dune to their Watchlist"]);
  });
  test("waits, then tells each person, whatever fails on the way", async () => {
    const [error, warn] = [console.error, console.warn];
    console.error = console.warn = () => {};
    try {
      const { steps, tell } = setup({ lookupFails: true, news: [to("broken"), to("b")] });
      await tell("a", { mediaType: "movie", tmdbId: 1 });
      expect(steps).toEqual(["queue", "sleep 125000", "take", "b: Sam added a title to their Watchlist"]);
    } finally {
      [console.error, console.warn] = [error, warn];
    }
  });
});
