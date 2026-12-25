import { beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { featureFlagGrants, featureFlagReleases, users, whatsNewSeen } from "@/db/schema";
import { emptyDatabase } from "@/db/test-database";
import { createFlagSince } from "../flags";
import { createPostgresFlagTimesStore } from "../flags/postgres";
import type { ReleaseNote } from "./notes";
import { createPostgresWhatsNewStore } from "./postgres";
import { createWhatsNew, MAX_NOTE_IDS, type WhatsNewStore } from "./whats-new";

// Test-only notes and a test-only flag. The app's real list (notes.ts) is
// never used here: these are handed to core, as the app hands it the real one.
const FLAG = "test-feature";
type TestNote = ReleaseNote<typeof FLAG>;

const at = (iso: string) => new Date(iso);

const PLAIN: TestNote = { id: "plain-one", date: "2026-12-05T12:00:00Z", text: "Lists can be sorted." };
const WITH_BUTTON: TestNote = {
  id: "with-button",
  date: "2026-12-08T12:00:00Z",
  text: "Pick a username.",
  button: { label: "Set your username", path: "/profile" },
};
const FLAGGED: TestNote = { id: "flagged", date: "2026-12-01T12:00:00Z", text: "SECRET early feature text.", flag: FLAG };

// The rules run on the real stores (postgres.ts here and in core/flags) and a real Postgres in this process
// (src/db/test-database.ts). Two closes at the same moment are checked by scripts/whats-new-integration.ts.

beforeAll(emptyDatabase, 60_000);

/** An empty database with these accounts (id to creation time), and the calls to the stores counted. */
async function setup(notes: readonly TestNote[], accounts: Record<string, string> = { old: "2026-11-01T00:00:00Z" }) {
  const db = await emptyDatabase();
  await db.insert(users).values(Object.entries(accounts).map(([id, iso]) => ({ id, name: id, email: `${id}@example.com`, createdAt: at(iso) })));
  let reads = 0;
  let writes = 0;
  let flagReads = 0;
  let failSave = false;

  const real = createPostgresWhatsNewStore(() => db);
  const store: WhatsNewStore = {
    read(userId) {
      reads += 1;
      return real.read(userId);
    },
    async markSeen(userId, noteIds) {
      if (failSave) throw new Error("database is down");
      writes += 1;
      return real.markSeen(userId, noteIds);
    },
  };
  const times = createPostgresFlagTimesStore(() => db);
  const flagOnSince = createFlagSince([FLAG] as const, {
    readTimes(flag, userId) {
      flagReads += 1;
      return times.readTimes(flag, userId);
    },
  });
  const whatsNew = createWhatsNew({ notes, flagOnSince, store });
  const ids = async (userId: string) => {
    const result = await whatsNew.getUnseenNotes(userId);
    if (!result.ok) throw new Error(`expected notes, got ${result.error.code}`);
    return result.value.map((n) => n.id);
  };
  return {
    whatsNew,
    db,
    ids,
    /** Every closed note on record, as "user|note". */
    seen: async () => (await db.select().from(whatsNewSeen)).map((row) => `${row.userId}|${row.noteId}`).sort(),
    grant: (userId: string, iso: string) => db.insert(featureFlagGrants).values({ flag: FLAG, userId, createdAt: at(iso) }),
    revoke: (userId: string) => db.delete(featureFlagGrants).where(eq(featureFlagGrants.userId, userId)),
    release: (iso: string) => db.insert(featureFlagReleases).values({ flag: FLAG, releasedAt: at(iso) }),
    breakSaves: () => (failSave = true),
    reads: () => reads,
    writes: () => writes,
    flagReads: () => flagReads,
  };
}

describe("which notes an account is shown", () => {
  test("with no notes there is nothing to show, and the database is never read", async () => {
    const w = await setup([]);
    expect(await w.whatsNew.getUnseenNotes("old")).toEqual({ ok: true, value: [] });
    expect(await w.whatsNew.markNotesSeen("old", ["anything"])).toEqual({ ok: true, value: [] });
    expect(w.reads()).toBe(0);
    expect(w.writes()).toBe(0);
  });

  test("an existing account gets a note as the screen needs it: id, text, and button, with no date and no flag name", async () => {
    const w = await setup([PLAIN, WITH_BUTTON, FLAGGED]);
    await w.release("2026-12-02T00:00:00Z");
    const result = await w.whatsNew.getUnseenNotes("old");
    expect(result).toEqual({
      ok: true,
      value: [
        { id: "with-button", text: "Pick a username.", button: { label: "Set your username", path: "/profile" } },
        { id: "plain-one", text: "Lists can be sorted.", button: null },
        { id: "flagged", text: "SECRET early feature text.", button: null },
      ],
    });
    expect(JSON.stringify(result)).not.toContain(FLAG);
  });

  test("several unseen notes come as one list, newest first, and closing them all leaves none", async () => {
    const w = await setup([PLAIN, WITH_BUTTON]);
    expect(await w.ids("old")).toEqual(["with-button", "plain-one"]);
    expect(await w.whatsNew.markNotesSeen("old", ["with-button", "plain-one"])).toEqual({
      ok: true,
      value: ["with-button", "plain-one"],
    });
    expect(await w.ids("old")).toEqual([]);
  });

  test("a closed note does not come back, and a note added later shows by itself", async () => {
    const first = await setup([PLAIN]);
    await first.whatsNew.markNotesSeen("old", ["plain-one"]);
    expect(await first.ids("old")).toEqual([]);
    // The next release adds a note: same seen rows, longer list.
    const later = await setup([PLAIN, WITH_BUTTON]);
    await later.db.insert(whatsNewSeen).values({ userId: "old", noteId: "plain-one" });
    expect(await later.ids("old")).toEqual(["with-button"]);
  });

  test("a new user sees no older notes, and one created at the very moment a note went out does not either", async () => {
    const w = await setup([PLAIN, WITH_BUTTON], {
      old: "2026-11-01T00:00:00Z",
      between: "2026-12-06T00:00:00Z",
      same: "2026-12-08T12:00:00Z",
      fresh: "2026-12-20T00:00:00Z",
    });
    expect(await w.ids("old")).toEqual(["with-button", "plain-one"]);
    // Created after the first note went out and before the second: the second only.
    expect(await w.ids("between")).toEqual(["with-button"]);
    expect(await w.ids("same")).toEqual([]);
    expect(await w.ids("fresh")).toEqual([]);
  });

  test("an id with no user is unknown_user, and a missing id is invalid_user", async () => {
    const w = await setup([PLAIN]);
    expect(await w.whatsNew.getUnseenNotes("ghost")).toEqual({ ok: false, error: { code: "unknown_user" } });
    expect(await w.whatsNew.markNotesSeen("ghost", ["plain-one"])).toEqual({ ok: false, error: { code: "unknown_user" } });
    for (const id of [null, undefined, "", 7]) {
      expect(await w.whatsNew.getUnseenNotes(id)).toEqual({ ok: false, error: { code: "invalid_user" } });
      expect(await w.whatsNew.markNotesSeen(id, ["plain-one"])).toEqual({ ok: false, error: { code: "invalid_user" } });
    }
  });
});

describe("a note tied to a flag", () => {
  test("with the flag off, the account gets nothing of it: not the note, and not its text", async () => {
    const w = await setup([FLAGGED, PLAIN]);
    const result = await w.whatsNew.getUnseenNotes("old");
    expect(result.ok && result.value.map((n) => n.id)).toEqual(["plain-one"]);
    expect(JSON.stringify(result)).not.toContain("SECRET");
  });

  test("an early-access account sees the note once, and not again when the flag is released", async () => {
    const w = await setup([FLAGGED], { early: "2026-11-01T00:00:00Z", other: "2026-11-01T00:00:00Z" });
    await w.grant("early", "2026-12-01T12:00:00Z");
    expect(await w.ids("early")).toEqual(["flagged"]);
    expect(await w.ids("other")).toEqual([]);
    expect(await w.whatsNew.markNotesSeen("early", ["flagged"])).toEqual({ ok: true, value: ["flagged"] });
    expect(await w.ids("early")).toEqual([]);

    await w.release("2026-12-10T00:00:00Z");
    // Released: the early account has closed it already. Everyone else sees it now, once.
    expect(await w.ids("early")).toEqual([]);
    expect(await w.ids("other")).toEqual(["flagged"]);
    await w.whatsNew.markNotesSeen("other", ["flagged"]);
    expect(await w.ids("other")).toEqual([]);
  });

  test("it reaches an account that closed a newer note first: seen is per note, not a high-water mark", async () => {
    const w = await setup([FLAGGED, WITH_BUTTON]);
    expect(await w.ids("old")).toEqual(["with-button"]);
    await w.whatsNew.markNotesSeen("old", ["with-button"]);
    expect(await w.ids("old")).toEqual([]);
    // The flag reaches the account after it closed the newer note.
    await w.release("2026-12-15T00:00:00Z");
    expect(await w.ids("old")).toEqual(["flagged"]);
  });

  test("the flag reaching an account later than the note's date: accounts that existed before it reached them see it, later ones never do", async () => {
    // The note is dated 12-01. The flag is released on 12-10.
    const w = await setup([FLAGGED], {
      before_note: "2026-11-01T00:00:00Z",
      before_release: "2026-12-05T00:00:00Z",
      after_release: "2026-12-12T00:00:00Z",
    });
    await w.release("2026-12-10T00:00:00Z");
    expect(await w.ids("before_note")).toEqual(["flagged"]);
    // Created after the note's date, but the feature arrived for them on 12-10: news to them.
    expect(await w.ids("before_release")).toEqual(["flagged"]);
    // Created with the feature already out: not news.
    expect(await w.ids("after_release")).toEqual([]);
  });

  test("a flag that reached the account before the note's date: the note's date is the cutoff", async () => {
    // Granted on 11-20, note dated 12-01.
    const w = await setup([FLAGGED], { early: "2026-11-01T00:00:00Z", newer: "2026-11-25T00:00:00Z", newest: "2026-12-02T00:00:00Z" });
    await w.release("2026-11-20T00:00:00Z");
    expect(await w.ids("early")).toEqual(["flagged"]);
    expect(await w.ids("newer")).toEqual(["flagged"]);
    expect(await w.ids("newest")).toEqual([]);
  });

  test("a revoke hides the note again, and it shows once the flag is back", async () => {
    const w = await setup([FLAGGED]);
    await w.grant("old", "2026-12-01T12:00:00Z");
    expect(await w.ids("old")).toEqual(["flagged"]);
    await w.revoke("old");
    expect(await w.ids("old")).toEqual([]);
    await w.grant("old", "2026-12-03T00:00:00Z");
    expect(await w.ids("old")).toEqual(["flagged"]);
  });

  test("the flag is read once per load, and not at all once its notes are closed", async () => {
    const second: TestNote = { id: "flagged-two", date: "2026-12-02T12:00:00Z", text: "More.", flag: FLAG };
    const w = await setup([FLAGGED, second, PLAIN]);
    await w.release("2026-12-03T00:00:00Z");
    expect(await w.ids("old")).toEqual(["plain-one", "flagged-two", "flagged"]);
    expect(w.flagReads()).toBe(1);
    await w.whatsNew.markNotesSeen("old", ["flagged", "flagged-two"]);
    const before = w.flagReads();
    expect(await w.ids("old")).toEqual(["plain-one"]);
    expect(w.flagReads()).toBe(before);
  });
});

describe("closing", () => {
  test("only the notes that were shown are recorded: the rest stay unseen", async () => {
    const w = await setup([PLAIN, WITH_BUTTON]);
    // The screen showed one note. Another went out before the close reached the server.
    expect(await w.whatsNew.markNotesSeen("old", ["plain-one"])).toEqual({ ok: true, value: ["plain-one"] });
    expect(await w.ids("old")).toEqual(["with-button"]);
  });

  test("closing twice, as two devices would, is harmless: the second records nothing and both succeed", async () => {
    const w = await setup([PLAIN, WITH_BUTTON]);
    const both = await Promise.all([
      w.whatsNew.markNotesSeen("old", ["plain-one", "with-button"]),
      w.whatsNew.markNotesSeen("old", ["plain-one", "with-button"]),
    ]);
    expect(both.every((r) => r.ok)).toBe(true);
    expect(await w.seen()).toEqual(["old|plain-one", "old|with-button"]);
    // And once more, later: nothing is shown any more, so nothing is written.
    const writes = w.writes();
    expect(await w.whatsNew.markNotesSeen("old", ["plain-one", "with-button"])).toEqual({ ok: true, value: [] });
    expect(w.writes()).toBe(writes);
    expect(await w.ids("old")).toEqual([]);
  });

  test("an id the account is not shown is ignored without a word: unknown, behind a flag that is off, or too new an account", async () => {
    const w = await setup([PLAIN, FLAGGED], { old: "2026-11-01T00:00:00Z", fresh: "2026-12-20T00:00:00Z" });
    expect(await w.whatsNew.markNotesSeen("old", ["no-such-note", "flagged"])).toEqual({ ok: true, value: [] });
    expect(await w.whatsNew.markNotesSeen("fresh", ["plain-one"])).toEqual({ ok: true, value: [] });
    expect(await w.seen()).toEqual([]);
    // So the flagged note still shows when the flag arrives.
    await w.release("2026-12-10T00:00:00Z");
    expect(await w.ids("old")).toEqual(["plain-one", "flagged"]);
  });

  test("one account's close never closes another's", async () => {
    const w = await setup([PLAIN], { old: "2026-11-01T00:00:00Z", other: "2026-11-02T00:00:00Z" });
    await w.whatsNew.markNotesSeen("old", ["plain-one"]);
    expect(await w.ids("other")).toEqual(["plain-one"]);
  });

  test("closing a note again leaves its first closing time, and a new one beside it is still recorded", async () => {
    // Asked directly: core never sends a note that is already closed.
    const { db } = await setup([]);
    const first = at("2026-12-06T00:00:00Z");
    await db.insert(whatsNewSeen).values({ userId: "old", noteId: "plain-one", seenAt: first });
    expect(await createPostgresWhatsNewStore(() => db).markSeen("old", ["plain-one", "with-button"])).toBe("saved");
    const rows = await db.select().from(whatsNewSeen).orderBy(whatsNewSeen.noteId);
    expect(rows.map((row) => row.noteId)).toEqual(["plain-one", "with-button"]);
    expect(rows[0].seenAt).toEqual(first);
  });

  test("deleting the account takes its record of closed notes, and no one else's", async () => {
    const w = await setup([PLAIN], { old: "2026-11-01T00:00:00Z", other: "2026-11-02T00:00:00Z" });
    await w.whatsNew.markNotesSeen("old", ["plain-one"]);
    await w.whatsNew.markNotesSeen("other", ["plain-one"]);
    await w.db.delete(users).where(eq(users.id, "old"));
    expect(await w.seen()).toEqual(["other|plain-one"]);
  });

  test("anything but a list of at most MAX_NOTE_IDS strings is refused, and nothing is written", async () => {
    const w = await setup([PLAIN]);
    const tooMany = Array.from({ length: MAX_NOTE_IDS + 1 }, (_, i) => `n-${i}`);
    for (const bad of [undefined, null, "plain-one", { 0: "plain-one" }, [7], ["plain-one", null], tooMany]) {
      expect(await w.whatsNew.markNotesSeen("old", bad)).toEqual({ ok: false, error: { code: "invalid_note_ids" } });
    }
    expect(await w.seen()).toEqual([]);
    expect(await w.whatsNew.markNotesSeen("old", [])).toEqual({ ok: true, value: [] });
  });

  test("a failed save throws, and the notes are still unseen for the next load", async () => {
    const w = await setup([PLAIN]);
    w.breakSaves();
    await expect(w.whatsNew.markNotesSeen("old", ["plain-one"])).rejects.toThrow("database is down");
    expect(await w.ids("old")).toEqual(["plain-one"]);
  });
});

describe("a list that breaks the rules", () => {
  test("a malformed note is left out, and of two notes with one id only the first counts", async () => {
    const w = await setup([
      PLAIN,
      { id: "bad-date", date: "December", text: "Never shown." },
      { id: "bad-path", date: "2026-12-06T00:00:00Z", text: "Never shown.", button: { label: "Go", path: "https://example.com" } },
      { id: "plain-one", date: "2026-12-07T00:00:00Z", text: "A second note with a used id." },
    ]);
    const result = await w.whatsNew.getUnseenNotes("old");
    expect(result).toEqual({ ok: true, value: [{ id: "plain-one", text: "Lists can be sorted.", button: null }] });
  });
});
