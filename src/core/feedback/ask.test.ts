import { beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { feedbackAsks, titleStatus, users } from "@/db/schema";
import { emptyDatabase } from "@/db/test-database";
import { ASK_EVERY_DAYS, askDueByTime, askOnThisStart, createFeedbackAsk, MIN_SORTED_TITLES, type FeedbackAskStore } from "./ask";
import { createPostgresFeedbackAskStore } from "./ask-postgres";
import { feedbackAskShows, type FeedbackAskScreen } from "./ask-show";

// The ask runs on the real store (ask-postgres.ts) and a real Postgres in this process (src/db/test-database.ts), since
// the once-a-week claim lives in its SQL. Two claims at the same moment are checked by
// scripts/feedback-ask-integration.ts.

beforeAll(emptyDatabase, 60_000);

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

interface Account {
  createdAt: Date;
  askedAt: Date | null;
  sorted: number;
}

const SORTS = [{ status: "watchlist" }, { status: "passed" }, { status: "seen", rating: 8 }, { status: "skipped", skipUntil: NOW }] as const;

/** The store on an empty database with these accounts in it, each with this many title rows. `counted`: whose rows were counted. */
async function storeWith(accounts: Record<string, Account>) {
  const db = await emptyDatabase();
  for (const [id, a] of Object.entries(accounts)) {
    await db.insert(users).values({ id, name: id, email: `${id}@example.com`, createdAt: a.createdAt });
    if (a.askedAt) await db.insert(feedbackAsks).values({ userId: id, askedAt: a.askedAt });
    // Every status in turn: a title counts whichever list it is on, Skipped too.
    const titles = Array.from({ length: a.sorted }, (_, i) => ({ userId: id, mediaType: "movie", tmdbId: i + 1, ...SORTS[i % SORTS.length] }) as const);
    if (titles.length > 0) await db.insert(titleStatus).values(titles);
  }
  const counted: string[] = [];
  const real = createPostgresFeedbackAskStore(() => db);
  const store: FeedbackAskStore = {
    ...real,
    async hasSorted(userId, atLeast) {
      counted.push(userId);
      return real.hasSorted(userId, atLeast);
    },
  };
  return { db, store, counted };
}

const askedAt = async (db: Db, id: string) => (await db.select().from(feedbackAsks).where(eq(feedbackAsks.userId, id)))[0]?.askedAt;

describe("createFeedbackAsk", () => {
  const old = ago(30 * DAY);

  test("due only once the account has sorted MIN_SORTED_TITLES titles", async () => {
    const { store } = await storeWith({
      few: { createdAt: old, askedAt: null, sorted: MIN_SORTED_TITLES - 1 },
      enough: { createdAt: old, askedAt: null, sorted: MIN_SORTED_TITLES },
    });
    const asks = createFeedbackAsk({ store, now: () => NOW });
    expect(await asks.getFeedbackAsk("few")).toEqual({ ok: true, value: { due: false } });
    expect(await asks.getFeedbackAsk("enough")).toEqual({ ok: true, value: { due: true } });
  });

  test("does not count titles when the time rule already says no", async () => {
    const { store, counted } = await storeWith({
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
    const { store } = await storeWith({ u: { createdAt: old, askedAt: null, sorted: 20 } });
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
    const { db, store } = await storeWith({ u: { createdAt: old, askedAt: null, sorted: 20 } });
    const asks = createFeedbackAsk({ store, now: () => now });
    expect(await asks.claimFeedbackAsk("u")).toEqual({ ok: true, value: { counts: true } });
    // To the millisecond before the week is up.
    for (const later of [3 * DAY, 7 * DAY - 1]) {
      now = new Date(NOW.getTime() + later);
      expect(await asks.claimFeedbackAsk("u")).toEqual({ ok: true, value: { counts: false } });
      expect(await askedAt(db, "u")).toEqual(NOW);
    }
    now = new Date(NOW.getTime() + 7 * DAY);
    expect(await asks.claimFeedbackAsk("u")).toEqual({ ok: true, value: { counts: true } });
    expect(await askedAt(db, "u")).toEqual(now);
  });

  test("one account's ask and titles say nothing about another's", async () => {
    const { store } = await storeWith({
      a: { createdAt: old, askedAt: null, sorted: MIN_SORTED_TITLES },
      b: { createdAt: old, askedAt: null, sorted: MIN_SORTED_TITLES },
      c: { createdAt: old, askedAt: null, sorted: 0 },
    });
    const asks = createFeedbackAsk({ store, now: () => NOW });
    await asks.claimFeedbackAsk("a");
    expect(await asks.getFeedbackAsk("a")).toEqual({ ok: true, value: { due: false } });
    expect(await asks.getFeedbackAsk("b")).toEqual({ ok: true, value: { due: true } });
    expect(await asks.claimFeedbackAsk("b")).toEqual({ ok: true, value: { counts: true } });
    expect(await asks.getFeedbackAsk("c")).toEqual({ ok: true, value: { due: false } });
  });

  test("deleting the account takes the record of its ask", async () => {
    const { db } = await storeWith({ u: { createdAt: old, askedAt: NOW, sorted: 1 }, other: { createdAt: old, askedAt: NOW, sorted: 0 } });
    await db.delete(users).where(eq(users.id, "u"));
    expect((await db.select().from(feedbackAsks)).map((r) => r.userId)).toEqual(["other"]);
  });

  test("refuses a bad or unknown user", async () => {
    const { store } = await storeWith({});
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
