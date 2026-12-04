import { describe, expect, test } from "bun:test";
import { fail, ok } from "../result";
import { createFeedback, INBOX_LIMIT, type FeedbackReport, type FeedbackStore, type NewFeedback } from "./feedback";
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

function memoryStore() {
  const added: NewFeedback[] = [];
  const counts = new Map<string, number>();
  const store: FeedbackStore = {
    async add(report, max) {
      if (report.userId === "ghost") return "unknown_user";
      const n = counts.get(report.userId) ?? 0;
      if (n >= max) return "too_many";
      counts.set(report.userId, n + 1);
      added.push(report);
      return { id: `r${added.length}` };
    },
    async newest(limit) {
      return added
        .slice(-limit)
        .reverse()
        .map(
          (r, i): FeedbackReport => ({
            id: `r${i}`,
            text: r.text,
            screen: r.screen,
            version: r.version,
            source: r.source,
            sentAt: new Date(0).toISOString(),
            sender: { name: r.userId, username: null, email: `${r.userId}@example.com` },
          }),
        );
    },
  };
  return { store, added };
}

function setup() {
  const { store, added } = memoryStore();
  const reads: unknown[] = [];
  const feedback = createFeedback({
    requireInbox: async (userId) => (userId === "reader" ? ok(null) : fail({ code: "feature_off" })),
    store: {
      ...store,
      async newest(limit) {
        reads.push(limit);
        return store.newest(limit);
      },
    },
    version: () => "abc123",
  });
  return { feedback, added, reads };
}

describe("sendFeedback", () => {
  test("stores the trimmed text, the path alone, and the server's version, whatever the caller says", async () => {
    const { feedback, added } = setup();
    const result = await feedback.sendFeedback("u1", { text: "  hi  ", screen: "/search?q=secret" });
    expect(result.ok).toBe(true);
    expect(added).toEqual([{ userId: "u1", text: "hi", screen: "/search", version: "abc123", source: "profile" }]);
  });

  test("keeps where it was written: the prompt when it says so, Profile otherwise", async () => {
    const { feedback, added } = setup();
    await feedback.sendFeedback("u1", { text: "a", source: "prompt" });
    await feedback.sendFeedback("u1", { text: "b", source: "profile" });
    await feedback.sendFeedback("u1", { text: "c", source: "elsewhere" });
    await feedback.sendFeedback("u1", { text: "d", source: 7 });
    await feedback.sendFeedback("u1", { text: "e" });
    expect(added.map((r) => r.source)).toEqual(["prompt", "profile", "profile", "profile", "profile"]);
  });

  test("refuses a bad user or bad text before the store is asked", async () => {
    const { feedback, added } = setup();
    expect(await feedback.sendFeedback("", { text: "x" })).toEqual({ ok: false, error: { code: "invalid_user" } });
    expect(await feedback.sendFeedback("u1", { text: "   " })).toEqual({
      ok: false,
      error: { code: "invalid_feedback", reason: "empty" },
    });
    expect(await feedback.sendFeedback("u1", { text: "a".repeat(MAX_FEEDBACK_LENGTH + 1) })).toEqual({
      ok: false,
      error: { code: "invalid_feedback", reason: "too_long" },
    });
    expect(added).toEqual([]);
  });

  test("holds the daily cap, and names an unknown user", async () => {
    const { feedback } = setup();
    for (let i = 0; i < FEEDBACK_PER_DAY; i++) expect((await feedback.sendFeedback("u1", { text: `n${i}` })).ok).toBe(true);
    expect(await feedback.sendFeedback("u1", { text: "one more" })).toEqual({ ok: false, error: { code: "too_much_feedback" } });
    expect((await feedback.sendFeedback("u2", { text: "mine" })).ok).toBe(true);
    expect(await feedback.sendFeedback("ghost", { text: "boo" })).toEqual({ ok: false, error: { code: "unknown_user" } });
  });
});

describe("listFeedback", () => {
  test("only the inbox flag reads, and everyone else gets feature_off without a read", async () => {
    const { feedback, reads } = setup();
    await feedback.sendFeedback("u1", { text: "first" });
    await feedback.sendFeedback("u1", { text: "second" });
    expect(await feedback.listFeedback("u1")).toEqual({ ok: false, error: { code: "feature_off" } });
    expect(await feedback.listFeedback(null)).toEqual({ ok: false, error: { code: "invalid_user" } });
    expect(reads).toEqual([]);
    const result = await feedback.listFeedback("reader");
    expect(result.ok && result.value.map((r) => r.text)).toEqual(["second", "first"]);
    expect(reads).toEqual([INBOX_LIMIT]);
  });
});
