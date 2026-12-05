import { describe, expect, test } from "bun:test";
import { ASK_EVERY_DAYS, askDueByTime, askOnThisStart, createFeedbackAsk, MIN_SORTED_TITLES, type FeedbackAskStore } from "./ask";
import { feedbackAskShows, type FeedbackAskScreen } from "./ask-show";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-12-04T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);

describe("askDueByTime", () => {
  test("never in an account's first week", () => {
    expect(askDueByTime({ createdAt: ago(0), askedAt: null, now: NOW })).toBe(false);
    expect(askDueByTime({ createdAt: ago(7 * DAY - 1), askedAt: null, now: NOW })).toBe(false);
  });

  test("an account a week old or more that was never asked is due", () => {
    expect(askDueByTime({ createdAt: ago(7 * DAY), askedAt: null, now: NOW })).toBe(true);
    expect(askDueByTime({ createdAt: ago(400 * DAY), askedAt: null, now: NOW })).toBe(true);
  });

  test("at most once every ASK_EVERY_DAYS", () => {
    const createdAt = ago(100 * DAY);
    expect(askDueByTime({ createdAt, askedAt: ago(0), now: NOW })).toBe(false);
    expect(askDueByTime({ createdAt, askedAt: ago(ASK_EVERY_DAYS * DAY - 60 * 60 * 1000), now: NOW })).toBe(false);
    expect(askDueByTime({ createdAt, askedAt: ago(ASK_EVERY_DAYS * DAY), now: NOW })).toBe(true);
    expect(askDueByTime({ createdAt, askedAt: ago(30 * DAY), now: NOW })).toBe(true);
  });

  test("an ask recorded in the future (a skewed clock) is not due", () => {
    expect(askDueByTime({ createdAt: ago(100 * DAY), askedAt: new Date(NOW.getTime() + DAY), now: NOW })).toBe(false);
  });
});

describe("askOnThisStart", () => {
  test("never with a What's-new note or a username ask on the same start", () => {
    expect(askOnThisStart(true, { noteShowing: false, usernameAsking: false })).toBe(true);
    expect(askOnThisStart(true, { noteShowing: true, usernameAsking: false })).toBe(false);
    expect(askOnThisStart(true, { noteShowing: false, usernameAsking: true })).toBe(false);
    expect(askOnThisStart(false, { noteShowing: false, usernameAsking: false })).toBe(false);
  });
});

function memoryStore(accounts: Record<string, { createdAt: Date; askedAt: Date | null; sorted: number }>) {
  const counted: string[] = [];
  const store: FeedbackAskStore = {
    async read(userId) {
      const a = accounts[userId];
      return a ? { createdAt: a.createdAt, askedAt: a.askedAt } : null;
    },
    async hasSorted(userId, atLeast) {
      counted.push(userId);
      return (accounts[userId]?.sorted ?? 0) >= atLeast;
    },
    async claimAsk(userId, at, everyDays) {
      const a = accounts[userId];
      if (!a) return "unknown_user";
      if (a.askedAt && at.getTime() - a.askedAt.getTime() < everyDays * DAY) return "too_soon";
      a.askedAt = at;
      return "claimed";
    },
  };
  return { store, counted };
}

describe("createFeedbackAsk", () => {
  const old = ago(30 * DAY);

  test("due only once the account has sorted MIN_SORTED_TITLES titles", async () => {
    const { store } = memoryStore({
      few: { createdAt: old, askedAt: null, sorted: MIN_SORTED_TITLES - 1 },
      enough: { createdAt: old, askedAt: null, sorted: MIN_SORTED_TITLES },
    });
    const asks = createFeedbackAsk({ store, now: () => NOW });
    expect(await asks.getFeedbackAsk("few")).toEqual({ ok: true, value: { due: false } });
    expect(await asks.getFeedbackAsk("enough")).toEqual({ ok: true, value: { due: true } });
  });

  test("does not count titles when the time rule already says no", async () => {
    const { store, counted } = memoryStore({
      fresh: { createdAt: ago(DAY), askedAt: null, sorted: 50 },
      recent: { createdAt: old, askedAt: ago(DAY), sorted: 50 },
    });
    const asks = createFeedbackAsk({ store, now: () => NOW });
    expect(await asks.getFeedbackAsk("fresh")).toEqual({ ok: true, value: { due: false } });
    expect(await asks.getFeedbackAsk("recent")).toEqual({ ok: true, value: { due: false } });
    expect(counted).toEqual([]);
  });

  test("being asked starts the week: not due again until it has passed", async () => {
    let now = NOW;
    const { store } = memoryStore({ u: { createdAt: old, askedAt: null, sorted: 20 } });
    const asks = createFeedbackAsk({ store, now: () => now });
    expect(await asks.getFeedbackAsk("u")).toEqual({ ok: true, value: { due: true } });
    expect(await asks.claimFeedbackAsk("u")).toEqual({ ok: true, value: { counts: true } });
    expect(await asks.getFeedbackAsk("u")).toEqual({ ok: true, value: { due: false } });
    now = new Date(NOW.getTime() + 6 * DAY);
    expect(await asks.getFeedbackAsk("u")).toEqual({ ok: true, value: { due: false } });
    now = new Date(NOW.getTime() + 7 * DAY);
    expect(await asks.getFeedbackAsk("u")).toEqual({ ok: true, value: { due: true } });
  });

  test("a claim within the week of the last does not count, and does not move it", async () => {
    let now = NOW;
    const accounts = { u: { createdAt: old, askedAt: null as Date | null, sorted: 20 } };
    const { store } = memoryStore(accounts);
    const asks = createFeedbackAsk({ store, now: () => now });
    expect(await asks.claimFeedbackAsk("u")).toEqual({ ok: true, value: { counts: true } });
    now = new Date(NOW.getTime() + 3 * DAY);
    expect(await asks.claimFeedbackAsk("u")).toEqual({ ok: true, value: { counts: false } });
    expect(accounts.u.askedAt).toEqual(NOW);
    now = new Date(NOW.getTime() + 7 * DAY);
    expect(await asks.claimFeedbackAsk("u")).toEqual({ ok: true, value: { counts: true } });
  });

  test("refuses a bad or unknown user", async () => {
    const { store } = memoryStore({});
    const asks = createFeedbackAsk({ store, now: () => NOW });
    expect(await asks.getFeedbackAsk("")).toEqual({ ok: false, error: { code: "invalid_user" } });
    expect(await asks.getFeedbackAsk(42)).toEqual({ ok: false, error: { code: "invalid_user" } });
    expect(await asks.getFeedbackAsk("ghost")).toEqual({ ok: false, error: { code: "unknown_user" } });
    expect(await asks.claimFeedbackAsk(null)).toEqual({ ok: false, error: { code: "invalid_user" } });
    expect(await asks.claimFeedbackAsk("ghost")).toEqual({ ok: false, error: { code: "unknown_user" } });
  });
});

describe("feedbackAskShows", () => {
  const ready: FeedbackAskScreen = { clear: true, onDiscover: true, cardOnScreen: true, sorting: false };

  test("shows on Discover with a card, nothing else up, no sort under way", () => {
    expect(feedbackAskShows(ready)).toBe(true);
  });

  test("waits for every other layer", () => {
    expect(feedbackAskShows({ ...ready, clear: false })).toBe(false);
  });

  test("only on Discover, only with a card on screen", () => {
    expect(feedbackAskShows({ ...ready, onDiscover: false })).toBe(false);
    expect(feedbackAskShows({ ...ready, cardOnScreen: false })).toBe(false);
  });

  test("never mid-sort", () => {
    expect(feedbackAskShows({ ...ready, sorting: true })).toBe(false);
  });
});
