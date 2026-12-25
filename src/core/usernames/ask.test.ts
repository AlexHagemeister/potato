import { beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { usernameAsks, usernames, users } from "@/db/schema";
import { emptyDatabase } from "@/db/test-database";
import { RELEASE_NOTES } from "../whats-new/notes";
import { askDue, askOnThisStart, createUsernameAsk, FRIENDS_RELEASED_AT, REMINDER_DAYS, type AskAccount, type AskFacts, type UsernameAskStore } from "./ask";
import { createPostgresUsernameAskStore } from "./ask-postgres";

// The ask runs on the real store (ask-postgres.ts) and a real Postgres in this process (src/db/test-database.ts). The
// two reads from other parts of core are fakes. Two devices recording at the same moment are checked by
// scripts/usernames-integration.ts.

beforeAll(emptyDatabase, 60_000);

const DAY = 24 * 60 * 60 * 1000;
const at = (iso: string) => new Date(iso);

// Friends reached every account on 1 December. "Now" is set per test.
const FRIENDS_SINCE = at("2026-12-01T12:00:00Z");

function facts(over: Partial<AskFacts>): AskFacts {
  return {
    hasUsername: false,
    createdAt: at("2026-11-01T00:00:00Z"),
    friendsSince: FRIENDS_SINCE,
    askedAt: null,
    noteClosedAt: null,
    now: at("2026-12-02T12:00:00Z"),
    ...over,
  };
}

describe("askDue: an account with a username", () => {
  test("is never asked, however long it has been", () => {
    expect(askDue(facts({ hasUsername: true, now: at("2027-06-01T00:00:00Z") }))).toBeNull();
    expect(askDue(facts({ hasUsername: true, createdAt: at("2026-12-05T00:00:00Z"), now: at("2026-12-05T00:01:00Z") }))).toBeNull();
  });
});

describe("askDue: a new account (created once Friends had reached everyone)", () => {
  const createdAt = at("2026-12-05T00:00:00Z");

  test("is asked at once, as a setup step", () => {
    expect(askDue(facts({ createdAt, now: at("2026-12-05T00:00:05Z") }))).toBe("setup");
  });

  test("an account created at the very moment Friends reached everyone is new", () => {
    expect(askDue(facts({ createdAt: FRIENDS_SINCE, now: FRIENDS_SINCE }))).toBe("setup");
  });

  test("still gets the setup step when it first shows up long after it was created", () => {
    expect(askDue(facts({ createdAt, now: at("2027-01-20T00:00:00Z") }))).toBe("setup");
  });

  test("gets the setup step once: after it, nothing for a week, then a reminder", () => {
    const askedAt = at("2026-12-05T00:00:10Z");
    expect(askDue(facts({ createdAt, askedAt, now: at("2026-12-05T00:01:00Z") }))).toBeNull();
    expect(askDue(facts({ createdAt, askedAt, now: new Date(askedAt.getTime() + REMINDER_DAYS * DAY - 1) }))).toBeNull();
    expect(askDue(facts({ createdAt, askedAt, now: new Date(askedAt.getTime() + REMINDER_DAYS * DAY) }))).toBe("reminder");
  });
});

describe("askDue: an account that had the app before", () => {
  test("is not asked in the week after Friends reached it: the What's-new note is its first ask", () => {
    expect(askDue(facts({ now: FRIENDS_SINCE }))).toBeNull();
    expect(askDue(facts({ now: new Date(FRIENDS_SINCE.getTime() + REMINDER_DAYS * DAY - 1) }))).toBeNull();
  });

  test("gets a reminder, never the setup step, once a week has passed", () => {
    expect(askDue(facts({ now: new Date(FRIENDS_SINCE.getTime() + REMINDER_DAYS * DAY) }))).toBe("reminder");
    expect(askDue(facts({ now: at("2027-03-01T00:00:00Z") }))).toBe("reminder");
  });

  test("a reminder shown starts a new week", () => {
    const askedAt = at("2026-12-10T08:00:00Z");
    expect(askDue(facts({ askedAt, now: at("2026-12-10T08:00:01Z") }))).toBeNull();
    expect(askDue(facts({ askedAt, now: at("2026-12-17T07:59:59Z") }))).toBeNull();
    expect(askDue(facts({ askedAt, now: at("2026-12-17T08:00:00Z") }))).toBe("reminder");
  });

  test("closing What's new starts a new week too, so a reminder never follows the note closely", () => {
    // Opened the app for the first time ten days after Friends reached it, and closed the note then.
    const noteClosedAt = at("2026-12-11T09:00:00Z");
    expect(askDue(facts({ noteClosedAt, now: at("2026-12-11T09:05:00Z") }))).toBeNull();
    expect(askDue(facts({ noteClosedAt, now: at("2026-12-18T08:59:59Z") }))).toBeNull();
    expect(askDue(facts({ noteClosedAt, now: at("2026-12-18T09:00:00Z") }))).toBe("reminder");
  });

  test("the week runs from the latest of the three times", () => {
    const askedAt = at("2026-12-10T00:00:00Z");
    const noteClosedAt = at("2026-12-14T00:00:00Z");
    expect(askDue(facts({ askedAt, noteClosedAt, now: at("2026-12-18T00:00:00Z") }))).toBeNull();
    expect(askDue(facts({ askedAt, noteClosedAt, now: at("2026-12-21T00:00:00Z") }))).toBe("reminder");
    // And the other way round.
    expect(askDue(facts({ askedAt: noteClosedAt, noteClosedAt: askedAt, now: at("2026-12-18T00:00:00Z") }))).toBeNull();
  });
});

describe("askOnThisStart", () => {
  const ask = { kind: "reminder", suggestion: "spud" } as const;

  test("nothing is asked on a start where a What's-new note is showing", () => {
    expect(askOnThisStart(ask, { noteShowing: true })).toBeNull();
    expect(askOnThisStart({ kind: "setup", suggestion: null }, { noteShowing: true })).toBeNull();
  });

  test("with no note showing the ask stands, and no ask stays none", () => {
    expect(askOnThisStart(ask, { noteShowing: false })).toEqual(ask);
    expect(askOnThisStart(null, { noteShowing: false })).toBeNull();
  });
});

/** The real store, with its calls counted, on a database that holds user-a (unless `account` is null) and user-b, and the other reads the rule takes. */
async function setup(options: { account?: Partial<AskAccount> | null; noteClosedAt?: Date | null; name?: string | null | Error; now?: Date }) {
  const db = await emptyDatabase();
  const add = async (id: string, account: AskAccount) => {
    await db.insert(users).values({ id, name: id, email: `${id}@example.com`, createdAt: account.createdAt });
    if (account.hasUsername) await db.insert(usernames).values({ userId: id, username: id.replace("-", "_") });
    if (account.askedAt) await db.insert(usernameAsks).values({ userId: id, askedAt: account.askedAt });
  };
  const before: AskAccount = { createdAt: at("2026-11-01T00:00:00Z"), hasUsername: false, askedAt: null };
  if (options.account !== null) await add("user-a", { ...before, ...options.account });
  // Someone else, with a username and an ask of their own, which must never count for user-a.
  await add("user-b", { ...before, hasUsername: true, askedAt: at("2026-12-19T12:00:00Z") });
  const calls = { read: 0, markAsked: 0, noteClosedAt: 0, displayName: 0 };
  let now = options.now ?? at("2026-12-20T00:00:00Z");
  const real = createPostgresUsernameAskStore(() => db);
  const store: UsernameAskStore = {
    read(userId) {
      calls.read += 1;
      return real.read(userId);
    },
    markAsked(userId, time) {
      calls.markAsked += 1;
      return real.markAsked(userId, time);
    },
  };
  const asks = createUsernameAsk({
    friendsSince: FRIENDS_SINCE,
    store,
    noteClosedAt: async () => {
      calls.noteClosedAt += 1;
      return options.noteClosedAt ?? null;
    },
    displayName: async () => {
      calls.displayName += 1;
      if (options.name instanceof Error) throw options.name;
      return options.name === undefined ? "Bramble Potts" : options.name;
    },
    now: () => now,
  });
  /** When the database says each account was last asked. */
  const asked = async () => Object.fromEntries((await db.select().from(usernameAsks)).map((row) => [row.userId, row.askedAt]));
  return { db, asks, asked, calls, setNow: (next: Date) => void (now = next) };
}

describe("the ask", () => {
  test("a caller that is no user is refused, and nothing is read or written", async () => {
    const { asks, calls } = await setup({});
    for (const bad of [null, undefined, "", 7, {}]) {
      expect(await asks.getUsernameAsk(bad)).toMatchObject({ ok: false, error: { code: "invalid_user" } });
      expect(await asks.markUsernameAsked(bad)).toMatchObject({ ok: false, error: { code: "invalid_user" } });
    }
    expect(calls).toEqual({ read: 0, markAsked: 0, noteClosedAt: 0, displayName: 0 });
  });

  test("an account with a username gets none, after one read and nothing more", async () => {
    const { asks, calls } = await setup({ account: { hasUsername: true } });
    expect(await asks.getUsernameAsk("user-a")).toEqual({ ok: true, value: { hasUsername: true, ask: null } });
    expect(calls).toEqual({ read: 1, markAsked: 0, noteClosedAt: 0, displayName: 0 });
  });

  test("an account that had the app before gets a reminder, with a username made from its name", async () => {
    const { asks } = await setup({});
    expect(await asks.getUsernameAsk("user-a")).toEqual({ ok: true, value: { hasUsername: false, ask: { kind: "reminder", suggestion: "bramble_potts" } } });
  });

  test("a new account gets the setup step", async () => {
    const { asks } = await setup({ account: { createdAt: at("2026-12-19T23:59:00Z") } });
    expect(await asks.getUsernameAsk("user-a")).toEqual({ ok: true, value: { hasUsername: false, ask: { kind: "setup", suggestion: "bramble_potts" } } });
  });

  test("a name that gives no username gives no suggestion, and the ask still stands", async () => {
    for (const name of ["李", null]) {
      const { asks } = await setup({ name });
      expect(await asks.getUsernameAsk("user-a")).toEqual({ ok: true, value: { hasUsername: false, ask: { kind: "reminder", suggestion: null } } });
    }
  });

  test("with nothing due, nothing is asked", async () => {
    const { asks } = await setup({ now: at("2026-12-03T00:00:00Z") });
    expect(await asks.getUsernameAsk("user-a")).toEqual({ ok: true, value: { hasUsername: false, ask: null } });
  });

  test("a name that can't be read gives an empty field, never a lost ask", async () => {
    const { asks } = await setup({ name: new Error("the database is down") });
    const quiet = console.error;
    console.error = () => {};
    try {
      expect(await asks.getUsernameAsk("user-a")).toEqual({ ok: true, value: { hasUsername: false, ask: { kind: "reminder", suggestion: null } } });
    } finally {
      console.error = quiet;
    }
  });

  test("a note closed within the week holds the reminder back", async () => {
    const { asks } = await setup({ noteClosedAt: at("2026-12-19T00:00:00Z") });
    expect(await asks.getUsernameAsk("user-a")).toEqual({ ok: true, value: { hasUsername: false, ask: null } });
  });

  test("recording an ask stops the next one for a week, on any device", async () => {
    const { asks, asked, setNow } = await setup({});
    expect(await asks.getUsernameAsk("user-a")).toMatchObject({ ok: true, value: { ask: { kind: "reminder" } } });
    expect(await asks.markUsernameAsked("user-a")).toEqual({ ok: true, value: null });
    expect(await asked()).toEqual({ "user-a": at("2026-12-20T00:00:00Z"), "user-b": at("2026-12-19T12:00:00Z") });
    expect(await asks.getUsernameAsk("user-a")).toEqual({ ok: true, value: { hasUsername: false, ask: null } });
    setNow(at("2026-12-26T23:59:59Z"));
    expect(await asks.getUsernameAsk("user-a")).toEqual({ ok: true, value: { hasUsername: false, ask: null } });
    setNow(at("2026-12-27T00:00:00Z"));
    expect(await asks.getUsernameAsk("user-a")).toMatchObject({ ok: true, value: { ask: { kind: "reminder" } } });
    // The reminder is recorded in its turn, over the earlier time.
    await asks.markUsernameAsked("user-a");
    expect((await asked())["user-a"]).toEqual(at("2026-12-27T00:00:00Z"));
    expect(await asks.getUsernameAsk("user-a")).toEqual({ ok: true, value: { hasUsername: false, ask: null } });
  });

  test("a skipped setup step is followed by a reminder a week later, never by the setup step again", async () => {
    const { asks, setNow } = await setup({ account: { createdAt: at("2026-12-19T23:59:00Z") } });
    expect(await asks.getUsernameAsk("user-a")).toMatchObject({ ok: true, value: { ask: { kind: "setup" } } });
    await asks.markUsernameAsked("user-a");
    expect(await asks.getUsernameAsk("user-a")).toEqual({ ok: true, value: { hasUsername: false, ask: null } });
    setNow(at("2026-12-27T00:00:00Z"));
    expect(await asks.getUsernameAsk("user-a")).toMatchObject({ ok: true, value: { ask: { kind: "reminder" } } });
  });

  test("once a username is set, nothing is due however old the last ask", async () => {
    const { db, asks, setNow } = await setup({});
    await asks.markUsernameAsked("user-a");
    await db.insert(usernames).values({ userId: "user-a", username: "spud" });
    setNow(at("2027-06-01T00:00:00Z"));
    expect(await asks.getUsernameAsk("user-a")).toEqual({ ok: true, value: { hasUsername: true, ask: null } });
  });

  test("a user id with no account is unknown_user, and nothing is recorded", async () => {
    const { asks, asked } = await setup({ account: null });
    expect(await asks.getUsernameAsk("ghost")).toEqual({ ok: false, error: { code: "unknown_user" } });
    expect(await asks.markUsernameAsked("ghost")).toEqual({ ok: false, error: { code: "unknown_user" } });
    expect(Object.keys(await asked())).toEqual(["user-b"]);
  });

  test("deleting the account takes the record of its ask", async () => {
    const { db, asks, asked } = await setup({});
    await asks.markUsernameAsked("user-a");
    await db.delete(users).where(eq(users.id, "user-a"));
    expect(Object.keys(await asked())).toEqual(["user-b"]);
  });
});

describe("FRIENDS_RELEASED_AT", () => {
  test("is the Friends note's date: the ask and What's new count from the same moment", () => {
    const note = RELEASE_NOTES.find((n) => n.id === "friends");
    expect(note).toBeDefined();
    expect(new Date(note!.date).getTime()).toBe(FRIENDS_RELEASED_AT.getTime());
  });
});
