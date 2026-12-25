import { beforeAll, describe, expect, test } from "bun:test";
import { eq, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { feedback as feedbackTable, feedbackQuota, friendProfiles, usernames, users } from "@/db/schema";
import { emptyDatabase } from "@/db/test-database";
import { fail, ok } from "../result";
import { createFeedback, INBOX_LIMIT, type FeedbackStore } from "./feedback";
import { createPostgresFeedbackStore } from "./postgres";
import { checkFeedbackText, FEEDBACK_PER_DAY, feedbackLength, MAX_FEEDBACK_LENGTH, screenPath } from "./rule";

describe("checkFeedbackText", () => {
  test("trims, and refuses what isn't text, is empty, or is too long", () => {
    expect(checkFeedbackText("  the deck froze \n")).toEqual({ ok: true, text: "the deck froze" });
    expect(checkFeedbackText(42)).toEqual({ ok: false, reason: "not_text" });
    expect(checkFeedbackText(null)).toEqual({ ok: false, reason: "not_text" });
    expect(checkFeedbackText(" \n\t ")).toEqual({ ok: false, reason: "empty" });
    expect(checkFeedbackText("")).toEqual({ ok: false, reason: "empty" });
    expect(checkFeedbackText("a\u0000b")).toEqual({ ok: false, reason: "bad_character" });
  });

  // Built from code units, so no invisible or broken character sits in this file.
  const ch = (...codes: number[]) => String.fromCharCode(...codes);

  test("text of only invisible characters is empty", () => {
    expect(checkFeedbackText(ch(0x200b))).toEqual({ ok: false, reason: "empty" });
    expect(checkFeedbackText(` ${ch(0x200b, 0x200c, 0x200d, 0x2060, 0xfeff, 0x200e, 0x200f, 0x061c, 0x202e, 0x3164)} `)).toEqual({
      ok: false,
      reason: "empty",
    });
    expect(checkFeedbackText(`${ch(0x200b)}hi${ch(0x200b)}`).ok).toBe(true);
    expect(checkFeedbackText(ch(0xd83e, 0xdd54)).ok).toBe(true);
  });

  test("a lone surrogate is replaced, so the text can be stored", () => {
    expect(checkFeedbackText(`a${ch(0xd83e)}b`)).toEqual({ ok: true, text: `a${ch(0xfffd)}b` });
    expect(checkFeedbackText(`a${ch(0xdd54)}`)).toEqual({ ok: true, text: `a${ch(0xfffd)}` });
    expect(checkFeedbackText(`${ch(0xd83e, 0xdd54)}${ch(0xd83e)}`)).toEqual({ ok: true, text: `${ch(0xd83e, 0xdd54)}${ch(0xfffd)}` });
    expect(checkFeedbackText(ch(0xd83e))).toEqual({ ok: true, text: ch(0xfffd) });
  });

  test("counts code points, as Postgres char_length does, so an emoji is one", () => {
    expect(feedbackLength("🥔")).toBe(1);
    expect("🥔".length).toBe(2);
    expect(checkFeedbackText("🥔".repeat(MAX_FEEDBACK_LENGTH)).ok).toBe(true);
    expect(checkFeedbackText("🥔".repeat(MAX_FEEDBACK_LENGTH + 1))).toEqual({ ok: false, reason: "too_long" });
    expect(checkFeedbackText("a".repeat(MAX_FEEDBACK_LENGTH)).ok).toBe(true);
    expect(checkFeedbackText(` ${"a".repeat(MAX_FEEDBACK_LENGTH)} `).ok).toBe(true);
  });
});

describe("screenPath", () => {
  test("keeps the path and drops a query string or fragment", () => {
    expect(screenPath("/lists")).toBe("/lists");
    expect(screenPath("/search?q=my+private+search")).toBe("/search");
    expect(screenPath("/friends/sam#top")).toBe("/friends/sam");
  });

  test("anything that is not an in-app path is null", () => {
    expect(screenPath(undefined)).toBeNull();
    expect(screenPath(7)).toBeNull();
    expect(screenPath("https://example.com/x")).toBeNull();
    expect(screenPath("//example.com/x")).toBeNull();
    expect(screenPath("lists")).toBeNull();
    expect(screenPath(`/${"a".repeat(300)}`)).toBeNull();
    expect(screenPath("/a\nb")).toBeNull();
  });
});

// Sending and reading run on the real store (postgres.ts) and a real Postgres in this process (src/db/test-database.ts),
// since the daily cap and what the inbox shows live in its SQL. Sends at the same moment are checked by
// scripts/feedback-integration.ts. The inbox flag is a stand-in here: core/flags owns it.

beforeAll(emptyDatabase, 60_000);

/** A store that must not be reached. */
const noStore = new Proxy({} as FeedbackStore, {
  get(_target, name) {
    throw new Error(`the store was asked: ${String(name)}`);
  },
});

const deps = {
  requireInbox: async (userId: unknown) => (userId === "reader" ? ok(null) : fail<null>({ code: "feature_off" })),
  version: () => "abc123",
};

/** Accounts u1, u2, and reader, who alone has the inbox flag. */
async function setup() {
  const db = await emptyDatabase();
  await db.insert(users).values(["u1", "u2", "reader"].map((id) => ({ id, name: `Name ${id}`, email: `${id}@example.com` })));
  const store = createPostgresFeedbackStore(() => db);
  return { db, store, feedback: createFeedback({ ...deps, store }) };
}

/** Moves every report a minute into the past, so the next one is newer. Two sends here can share a millisecond. */
const minutePasses = (db: Db) => db.update(feedbackTable).set({ createdAt: sql`${feedbackTable.createdAt} - interval '1 minute'` });

/** Moves the start of every account's day this many hours into the past. */
const hoursPass = (db: Db, hours: number) =>
  db.update(feedbackQuota).set({ windowStartedAt: sql`${feedbackQuota.windowStartedAt} - make_interval(hours => ${hours})` });

/** How many reports are stored, and each account's count for its day. */
async function stored(db: Db) {
  const quota = await db.select().from(feedbackQuota);
  return { reports: await db.$count(feedbackTable), counts: Object.fromEntries(quota.map((q) => [q.userId, q.sentInWindow])) };
}

describe("sendFeedback", () => {
  test("stores the trimmed text, the path alone, and the server's version, whatever the caller says", async () => {
    const { db, feedback } = await setup();
    const result = await feedback.sendFeedback("u1", { text: "  hi  ", screen: "/search?q=secret" });
    const rows = await db.select().from(feedbackTable);
    expect(rows).toEqual([
      { id: expect.any(String), userId: "u1", text: "hi", screen: "/search", version: "abc123", source: "profile", createdAt: expect.any(Date) },
    ]);
    expect(result).toEqual({ ok: true, value: { id: rows[0].id } });
  });

  test("keeps where it was written: the prompt when it says so, Profile otherwise", async () => {
    const { db, feedback } = await setup();
    await feedback.sendFeedback("u1", { text: "a", source: "prompt" });
    await feedback.sendFeedback("u1", { text: "b", source: "profile" });
    await feedback.sendFeedback("u1", { text: "c", source: "elsewhere" });
    await feedback.sendFeedback("u1", { text: "d", source: 7 });
    await feedback.sendFeedback("u1", { text: "e" });
    const rows = await db.select().from(feedbackTable).orderBy(feedbackTable.text);
    expect(rows.map((r) => r.source)).toEqual(["prompt", "profile", "profile", "profile", "profile"]);
  });

  test("refuses a bad user or bad text before the store is asked", async () => {
    const feedback = createFeedback({ ...deps, store: noStore });
    expect(await feedback.sendFeedback("", { text: "x" })).toEqual({ ok: false, error: { code: "invalid_user" } });
    expect(await feedback.sendFeedback("u1", { text: "   " })).toEqual({
      ok: false,
      error: { code: "invalid_feedback", reason: "empty" },
    });
    expect(await feedback.sendFeedback("u1", { text: "a".repeat(MAX_FEEDBACK_LENGTH + 1) })).toEqual({
      ok: false,
      error: { code: "invalid_feedback", reason: "too_long" },
    });
  });

  test("the database takes the longest text the rule does, and a mended lone surrogate", async () => {
    const { db, feedback } = await setup();
    expect((await feedback.sendFeedback("u1", { text: "🥔".repeat(MAX_FEEDBACK_LENGTH) })).ok).toBe(true);
    expect((await feedback.sendFeedback("u1", { text: `half ${String.fromCharCode(0xd83e)}` })).ok).toBe(true);
    expect((await stored(db)).reports).toBe(2);
  });

  test("holds the daily cap, and names an unknown user", async () => {
    const { db, feedback } = await setup();
    for (let i = 0; i < FEEDBACK_PER_DAY; i++) expect((await feedback.sendFeedback("u1", { text: `n${i}` })).ok).toBe(true);
    expect(await feedback.sendFeedback("u1", { text: "one more" })).toEqual({ ok: false, error: { code: "too_much_feedback" } });
    expect((await feedback.sendFeedback("u2", { text: "mine" })).ok).toBe(true);
    expect(await feedback.sendFeedback("ghost", { text: "boo" })).toEqual({ ok: false, error: { code: "unknown_user" } });
    // A refused send stores no report and counts nothing.
    expect(await stored(db)).toEqual({ reports: FEEDBACK_PER_DAY + 1, counts: { u1: FEEDBACK_PER_DAY, u2: 1 } });
  });

  test("a day runs from its first report, and the next one starts the count again", async () => {
    const { db, feedback } = await setup();
    const send = async (n: number) => {
      for (let i = 0; i < n; i++) expect((await feedback.sendFeedback("u1", { text: `n${i}` })).ok).toBe(true);
    };
    await send(1);
    await hoursPass(db, 23);
    // Still the same day, and these don't move its start.
    await send(FEEDBACK_PER_DAY - 1);
    expect(await feedback.sendFeedback("u1", { text: "one more" })).toEqual({ ok: false, error: { code: "too_much_feedback" } });
    await hoursPass(db, 2);
    await send(1);
    expect((await stored(db)).counts).toEqual({ u1: 1 });
    // The new day started with that report, so it holds the next ones too.
    await send(1);
    expect((await stored(db)).counts).toEqual({ u1: 2 });
  });

  test("a report the database refuses is not counted", async () => {
    const { db, store, feedback } = await setup();
    await feedback.sendFeedback("u1", { text: "hi" });
    // Asked directly: core never sends a screen that is no path.
    await expect(store.add({ userId: "u1", text: "x", screen: "no-slash", version: null, source: "profile" }, 99)).rejects.toThrow();
    expect(await stored(db)).toEqual({ reports: 1, counts: { u1: 1 } });
  });

  test("deleting the account takes its reports and its count, and no one else's", async () => {
    const { db, feedback } = await setup();
    await feedback.sendFeedback("u1", { text: "bye" });
    await feedback.sendFeedback("u2", { text: "still here" });
    await db.delete(users).where(eq(users.id, "u1"));
    expect(await stored(db)).toEqual({ reports: 1, counts: { u2: 1 } });
    const inbox = await feedback.listFeedback("reader");
    expect(inbox.ok && inbox.value.map((r) => r.text)).toEqual(["still here"]);
  });
});

describe("listFeedback", () => {
  test("only the inbox flag reads, and everyone else gets feature_off without a read", async () => {
    const feedback = createFeedback({ ...deps, store: noStore });
    expect(await feedback.listFeedback("u1")).toEqual({ ok: false, error: { code: "feature_off" } });
    expect(await feedback.listFeedback(null)).toEqual({ ok: false, error: { code: "invalid_user" } });
    // The flag alone is what lets a read through.
    await expect(feedback.listFeedback("reader")).rejects.toThrow("the store was asked: newest");
  });

  test("the newest reports come first, at most INBOX_LIMIT of them", async () => {
    const { db, feedback, store } = await setup();
    for (const text of ["first", "second", "third"]) {
      await minutePasses(db);
      await feedback.sendFeedback("u1", { text });
    }
    const result = await feedback.listFeedback("reader");
    expect(result.ok && result.value.map((r) => r.text)).toEqual(["third", "second", "first"]);
    expect((await store.newest(2)).map((r) => r.text)).toEqual(["third", "second"]);
    const limits: number[] = [];
    const counting = createFeedback({ ...deps, store: { ...store, newest: async (limit) => (limits.push(limit), []) } });
    await counting.listFeedback("reader");
    expect(limits).toEqual([INBOX_LIMIT]);
  });

  test("a report carries what was stored and who sent it, with the email only when there is no username", async () => {
    const { db, feedback } = await setup();
    await feedback.sendFeedback("u1", { text: "from u1", screen: "/lists", source: "prompt" });
    const [row] = await db.select().from(feedbackTable);
    const inbox = async () => {
      const result = await feedback.listFeedback("reader");
      if (!result.ok) throw new Error("refused");
      return result.value;
    };
    expect(await inbox()).toEqual([
      {
        id: row.id,
        text: "from u1",
        screen: "/lists",
        version: "abc123",
        source: "prompt",
        sentAt: row.createdAt.toISOString(),
        sender: { name: "Name u1", username: null, email: "u1@example.com" },
      },
    ]);
    // With a username the email stays out, and the name is the one friends see.
    await db.insert(usernames).values({ userId: "u1", username: "spud" });
    await db.insert(friendProfiles).values({ userId: "u1", displayName: "Spud" });
    expect((await inbox())[0].sender).toEqual({ name: "Spud", username: "spud", email: null });
  });
});
