import { describe, expect, test } from "bun:test";
import { askDue, askOnThisStart, createUsernameAsk, REMINDER_DAYS, type AskAccount, type AskFacts, type UsernameAskStore } from "./ask";

const DAY = 24 * 60 * 60 * 1000;
const at = (iso: string) => new Date(iso);

// The flag reached the account on 1 December. "Now" is set per test.
const FLAG_SINCE = at("2026-12-01T12:00:00Z");

function facts(over: Partial<AskFacts>): AskFacts {
  return {
    hasUsername: false,
    createdAt: at("2026-11-01T00:00:00Z"),
    flagSince: FLAG_SINCE,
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

describe("askDue: a new account (created once the flag had reached everyone)", () => {
  const createdAt = at("2026-12-05T00:00:00Z");

  test("is asked at once, as a setup step", () => {
    expect(askDue(facts({ createdAt, now: at("2026-12-05T00:00:05Z") }))).toBe("setup");
  });

  test("an account created at the very moment the flag reached it is new", () => {
    expect(askDue(facts({ createdAt: FLAG_SINCE, now: FLAG_SINCE }))).toBe("setup");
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
  test("is not asked in the week after the flag reached it: the What's-new note is its first ask", () => {
    expect(askDue(facts({ now: FLAG_SINCE }))).toBeNull();
    expect(askDue(facts({ now: new Date(FLAG_SINCE.getTime() + REMINDER_DAYS * DAY - 1) }))).toBeNull();
  });

  test("gets a reminder, never the setup step, once a week has passed", () => {
    expect(askDue(facts({ now: new Date(FLAG_SINCE.getTime() + REMINDER_DAYS * DAY) }))).toBe("reminder");
    expect(askDue(facts({ now: at("2027-03-01T00:00:00Z") }))).toBe("reminder");
  });

  test("a reminder shown starts a new week", () => {
    const askedAt = at("2026-12-10T08:00:00Z");
    expect(askDue(facts({ askedAt, now: at("2026-12-10T08:00:01Z") }))).toBeNull();
    expect(askDue(facts({ askedAt, now: at("2026-12-17T07:59:59Z") }))).toBeNull();
    expect(askDue(facts({ askedAt, now: at("2026-12-17T08:00:00Z") }))).toBe("reminder");
  });

  test("closing What's new starts a new week too, so a reminder never follows the note closely", () => {
    // Opened the app for the first time ten days after the flag reached it, and closed the note then.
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

/** A store in memory that counts its calls, with the other reads the rule takes. */
function setup(options: { flagSince?: Date | null; account?: Partial<AskAccount> | null; noteClosedAt?: Date | null; name?: string | null | Error; now?: Date }) {
  const accounts = new Map<string, AskAccount>();
  if (options.account !== null) {
    accounts.set("user-a", { createdAt: at("2026-11-01T00:00:00Z"), hasUsername: false, askedAt: null, ...options.account });
  }
  const calls = { read: 0, markAsked: 0, noteClosedAt: 0, displayName: 0 };
  let now = options.now ?? at("2026-12-20T00:00:00Z");
  const store: UsernameAskStore = {
    async read(userId) {
      calls.read += 1;
      return accounts.get(userId) ?? null;
    },
    async markAsked(userId, time) {
      calls.markAsked += 1;
      const account = accounts.get(userId);
      if (!account) return "unknown_user";
      accounts.set(userId, { ...account, askedAt: time });
      return "saved";
    },
  };
  const asks = createUsernameAsk({
    flagOnSince: async (userId) => (userId === "user-a" || userId === "ghost" ? (options.flagSince === undefined ? FLAG_SINCE : options.flagSince) : null),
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
  return { asks, accounts, calls, setNow: (next: Date) => void (now = next) };
}

const FEATURE_OFF = { ok: false, error: { code: "feature_off" } } as const;

describe("the ask with the flag off", () => {
  test("both functions answer feature_off and touch nothing", async () => {
    const { asks, calls } = setup({ flagSince: null });
    expect(await asks.getUsernameAsk("user-a")).toEqual(FEATURE_OFF);
    expect(await asks.markUsernameAsked("user-a")).toEqual(FEATURE_OFF);
    expect(calls).toEqual({ read: 0, markAsked: 0, noteClosedAt: 0, displayName: 0 });
  });

  test("a caller that is no user gets the same answer", async () => {
    const { asks, calls } = setup({});
    for (const bad of [null, undefined, "", 7, {}]) {
      expect(await asks.getUsernameAsk(bad)).toEqual(FEATURE_OFF);
      expect(await asks.markUsernameAsked(bad)).toEqual(FEATURE_OFF);
    }
    expect(await asks.getUsernameAsk("user-b")).toEqual(FEATURE_OFF);
    expect(calls.read + calls.markAsked).toBe(0);
  });
});

describe("the ask with the flag on", () => {
  test("an account with a username gets none, after one read and nothing more", async () => {
    const { asks, calls } = setup({ account: { hasUsername: true } });
    expect(await asks.getUsernameAsk("user-a")).toEqual({ ok: true, value: { hasUsername: true, ask: null } });
    expect(calls).toEqual({ read: 1, markAsked: 0, noteClosedAt: 0, displayName: 0 });
  });

  test("an account that had the app before gets a reminder, with a username made from its name", async () => {
    const { asks } = setup({});
    expect(await asks.getUsernameAsk("user-a")).toEqual({ ok: true, value: { hasUsername: false, ask: { kind: "reminder", suggestion: "bramble_potts" } } });
  });

  test("a new account gets the setup step", async () => {
    const { asks } = setup({ account: { createdAt: at("2026-12-19T23:59:00Z") } });
    expect(await asks.getUsernameAsk("user-a")).toEqual({ ok: true, value: { hasUsername: false, ask: { kind: "setup", suggestion: "bramble_potts" } } });
  });

  test("a name that gives no username gives no suggestion, and the ask still stands", async () => {
    for (const name of ["李", null]) {
      const { asks } = setup({ name });
      expect(await asks.getUsernameAsk("user-a")).toEqual({ ok: true, value: { hasUsername: false, ask: { kind: "reminder", suggestion: null } } });
    }
  });

  test("with nothing due, nothing is asked", async () => {
    const { asks } = setup({ now: at("2026-12-03T00:00:00Z") });
    expect(await asks.getUsernameAsk("user-a")).toEqual({ ok: true, value: { hasUsername: false, ask: null } });
  });

  test("a name that can't be read gives an empty field, never a lost ask", async () => {
    const { asks } = setup({ name: new Error("the database is down") });
    const quiet = console.error;
    console.error = () => {};
    try {
      expect(await asks.getUsernameAsk("user-a")).toEqual({ ok: true, value: { hasUsername: false, ask: { kind: "reminder", suggestion: null } } });
    } finally {
      console.error = quiet;
    }
  });

  test("a note closed within the week holds the reminder back", async () => {
    const { asks } = setup({ noteClosedAt: at("2026-12-19T00:00:00Z") });
    expect(await asks.getUsernameAsk("user-a")).toEqual({ ok: true, value: { hasUsername: false, ask: null } });
  });

  test("recording an ask stops the next one for a week, on any device", async () => {
    const { asks, accounts, setNow } = setup({});
    expect(await asks.getUsernameAsk("user-a")).toMatchObject({ ok: true, value: { ask: { kind: "reminder" } } });
    expect(await asks.markUsernameAsked("user-a")).toEqual({ ok: true, value: null });
    expect(accounts.get("user-a")?.askedAt).toEqual(at("2026-12-20T00:00:00Z"));
    expect(await asks.getUsernameAsk("user-a")).toEqual({ ok: true, value: { hasUsername: false, ask: null } });
    setNow(at("2026-12-26T23:59:59Z"));
    expect(await asks.getUsernameAsk("user-a")).toEqual({ ok: true, value: { hasUsername: false, ask: null } });
    setNow(at("2026-12-27T00:00:00Z"));
    expect(await asks.getUsernameAsk("user-a")).toMatchObject({ ok: true, value: { ask: { kind: "reminder" } } });
  });

  test("a skipped setup step is followed by a reminder a week later, never by the setup step again", async () => {
    const { asks, setNow } = setup({ account: { createdAt: at("2026-12-19T23:59:00Z") } });
    expect(await asks.getUsernameAsk("user-a")).toMatchObject({ ok: true, value: { ask: { kind: "setup" } } });
    await asks.markUsernameAsked("user-a");
    expect(await asks.getUsernameAsk("user-a")).toEqual({ ok: true, value: { hasUsername: false, ask: null } });
    setNow(at("2026-12-27T00:00:00Z"));
    expect(await asks.getUsernameAsk("user-a")).toMatchObject({ ok: true, value: { ask: { kind: "reminder" } } });
  });

  test("once a username is set, nothing is due however old the last ask", async () => {
    const { asks, accounts, setNow } = setup({});
    await asks.markUsernameAsked("user-a");
    accounts.set("user-a", { ...accounts.get("user-a")!, hasUsername: true });
    setNow(at("2027-06-01T00:00:00Z"));
    expect(await asks.getUsernameAsk("user-a")).toEqual({ ok: true, value: { hasUsername: true, ask: null } });
  });

  test("a user id with no account is unknown_user, and nothing is recorded", async () => {
    const { asks, accounts } = setup({ account: null });
    expect(await asks.getUsernameAsk("ghost")).toEqual({ ok: false, error: { code: "unknown_user" } });
    expect(await asks.markUsernameAsked("ghost")).toEqual({ ok: false, error: { code: "unknown_user" } });
    expect(accounts.size).toBe(0);
  });
});
