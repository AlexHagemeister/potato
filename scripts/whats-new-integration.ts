// Integration checks for What's new against the real tables (issue 231).
//
// Runs only against potato_dev, never production:
//   bun run test:db:whats-new
// It reads the URL from .env.development.local alone, refuses any URL whose
// database is not potato_dev, and checks current_database() over the same
// connection before writing anything. It uses throwaway test users, test-only
// notes handed to core (never the app's real list), and a test-only flag name
// made up for this run, and deletes all of them at the end.
//
// Not a *.test.ts file, so CI's `bun test` (which has no database) skips it.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { eq, inArray, sql } from "drizzle-orm";

const REQUIRED_DATABASE = "potato_dev";
const env = parseEnv(readFileSync(".env.development.local", "utf8"));
const url = env.DATABASE_URL;
if (!url) throw new Error(".env.development.local has no DATABASE_URL");
if (decodeURIComponent(new URL(url).pathname.replace(/^\//, "")) !== REQUIRED_DATABASE) {
  console.error(`Refusing to run: .env.development.local does not name "${REQUIRED_DATABASE}".`);
  process.exit(1);
}
process.env.DATABASE_URL = url;

const { getDb } = await import("../src/db/client");
const { featureFlagGrants, featureFlagReleases, users, whatsNewSeen } = await import("../src/db/schema");
const { createFlags, createFlagSince } = await import("../src/core/flags");
const { postgresFlagStore, postgresFlagTimesStore } = await import("../src/core/flags/postgres");
const admin = await import("../src/core/flags/admin");
const { createWhatsNew } = await import("../src/core/whats-new/whats-new");
const { postgresWhatsNewStore } = await import("../src/core/whats-new/postgres");
const { getUnseenNotes, markNotesSeen } = await import("../src/core/whats-new");

const db = getDb();
const live = (await db.execute<{ name: string }>(sql`select current_database() as name`)).rows[0]?.name;
if (live !== REQUIRED_DATABASE) {
  console.error(`Refusing to run: connected to "${live}", not "${REQUIRED_DATABASE}".`);
  process.exit(1);
}
console.log(`Connected to ${live}.`);

// Every time in this script comes from the database's clock, never this
// machine's: grants and releases are stamped by the database's now(), and
// the checks compare account creation times with them. A local clock that
// runs a few seconds off would otherwise fail check 6.
const dbNow = async () => {
  const value = (await db.execute<{ now: Date | string }>(sql`select now() as now`)).rows[0]?.now;
  if (value === undefined) throw new Error("the database did not answer select now()");
  return new Date(value).getTime();
};

const runId = randomUUID().slice(0, 8);
const DAY = 24 * 60 * 60 * 1000;
const now = await dbNow();
const daysAgo = (n: number) => new Date(now - n * DAY);
const user = (key: string, createdAt: Date) => ({
  id: `itest-news-${key}-${runId}`,
  email: `dev-test-news-${key}-${runId}@example.com`,
  name: `News ${key}`,
  createdAt,
});
// OLD and EARLY existed long before any note. MID was created after the flagged note's date. FRESH is brand new.
const OLD = user("old", daysAgo(60));
const EARLY = user("early", daysAgo(60));
const MID = user("mid", daysAgo(5));
const FRESH = user("fresh", new Date(now));
const GHOST = `itest-news-ghost-${runId}`; // never inserted

// A test-only flag: "in code" for this run only. The app's registry does not name it.
const FLAG = `itest-news-${runId}`;
const NAMES = [FLAG] as const;
const flags = createFlags(NAMES, postgresFlagStore);
const flagOnSince = createFlagSince(NAMES, postgresFlagTimesStore);

// Test-only notes. FLAGGED is dated before MID was created.
const PLAIN = { id: `itest-plain-${runId}`, date: daysAgo(3).toISOString(), text: "A plain test note." };
const BUTTON = {
  id: `itest-button-${runId}`,
  date: daysAgo(2).toISOString(),
  text: "A test note with a button.",
  button: { label: "Open Profile", path: "/profile" },
};
const FLAGGED = { id: `itest-flagged-${runId}`, date: daysAgo(10).toISOString(), text: "A flagged test note.", flag: FLAG };
const whatsNew = createWhatsNew({ notes: [PLAIN, BUTTON, FLAGGED], flagOnSince, store: postgresWhatsNewStore });

const shown = async (userId: string) => {
  const result = await whatsNew.getUnseenNotes(userId);
  assert.ok(result.ok, "expected notes");
  return result.value.map((n) => n.id);
};
const rows = async (userId: string) =>
  (await db.select({ noteId: whatsNewSeen.noteId }).from(whatsNewSeen).where(eq(whatsNewSeen.userId, userId)))
    .map((r) => r.noteId)
    .sort();
const ok = <T>(result: { ok: true; value: T } | { ok: false; reason: string }): T => {
  if (!result.ok) throw new Error(`expected ok, got: ${result.reason}`);
  return result.value;
};

let checks = 0;
const check = (label: string) => console.log(`  ok ${++checks}: ${label}`);

await db.insert(users).values([OLD, EARLY, MID, FRESH]);
try {
  // 1. Several unseen notes come as one list. A new user gets none.
  assert.deepEqual(await shown(OLD.id), [BUTTON.id, PLAIN.id]);
  assert.deepEqual(await shown(MID.id), [BUTTON.id, PLAIN.id]);
  assert.deepEqual(await shown(FRESH.id), []);
  const full = await whatsNew.getUnseenNotes(OLD.id);
  assert.deepEqual(full.ok && full.value[0], { id: BUTTON.id, text: BUTTON.text, button: BUTTON.button });
  check("an existing user gets every unseen note as one list, newest first, and a brand-new user gets none");

  // 2. A close records only what was shown, and the note does not come back.
  assert.deepEqual(await whatsNew.markNotesSeen(OLD.id, [PLAIN.id]), { ok: true, value: [PLAIN.id] });
  assert.deepEqual(await rows(OLD.id), [PLAIN.id]);
  assert.deepEqual(await shown(OLD.id), [BUTTON.id]);
  assert.deepEqual(await shown(MID.id), [BUTTON.id, PLAIN.id]);
  check("closing records only the notes named, for that user only, and they don't come back");

  // 3. Two closes at the same moment (two devices): both succeed, one row per note.
  for (let round = 0; round < 5; round++) {
    await db.delete(whatsNewSeen).where(eq(whatsNewSeen.userId, MID.id));
    const both = await Promise.all([
      whatsNew.markNotesSeen(MID.id, [PLAIN.id, BUTTON.id]),
      whatsNew.markNotesSeen(MID.id, [PLAIN.id, BUTTON.id]),
    ]);
    assert.ok(both.every((r) => r.ok), `round ${round}: both closes succeed`);
    assert.deepEqual(await rows(MID.id), [BUTTON.id, PLAIN.id].sort());
  }
  // The store itself: the same rows again write nothing and fail nothing.
  assert.equal(await postgresWhatsNewStore.markSeen(MID.id, [PLAIN.id, BUTTON.id]), "saved");
  assert.deepEqual(await rows(MID.id), [BUTTON.id, PLAIN.id].sort());
  assert.deepEqual(await whatsNew.markNotesSeen(MID.id, [PLAIN.id, BUTTON.id]), { ok: true, value: [] });
  assert.deepEqual(await shown(MID.id), []);
  check("two simultaneous closes both succeed and leave one row per note (5 rounds); a later close writes nothing");

  // 4. The flagged note: nothing of it with the flag off, and a close of it is ignored.
  assert.equal(await flagOnSince(EARLY.id, FLAG), null);
  assert.deepEqual(await shown(EARLY.id), [BUTTON.id, PLAIN.id]);
  assert.deepEqual(await whatsNew.markNotesSeen(EARLY.id, [FLAGGED.id, "no-such-note"]), { ok: true, value: [] });
  assert.deepEqual(await rows(EARLY.id), []);
  check("with the flag off the flagged note is not shown, and naming it in a close records nothing");

  // 5. Early access: the note shows once, and its time is the grant's.
  ok(await admin.grantFlag(NAMES, FLAG, EARLY.email));
  const grantedAt = await flagOnSince(EARLY.id, FLAG);
  assert.ok(grantedAt instanceof Date && grantedAt.getTime() >= now && grantedAt.getTime() <= (await dbNow()));
  assert.equal(await flags.isOn(EARLY.id, FLAG), true);
  assert.deepEqual(await shown(EARLY.id), [BUTTON.id, PLAIN.id, FLAGGED.id]);
  assert.deepEqual(await shown(OLD.id), [BUTTON.id]);
  assert.deepEqual(await whatsNew.markNotesSeen(EARLY.id, [FLAGGED.id]), { ok: true, value: [FLAGGED.id] });
  assert.deepEqual(await shown(EARLY.id), [BUTTON.id, PLAIN.id]);
  check("a granted account sees the flagged note, the others don't, and closing it keeps it closed");

  // 6. Release: not again for the early account. Everyone who existed before the release sees it once, MID too
  //    (created after the note's date). A user created after the release never does.
  ok(await admin.releaseFlag(NAMES, FLAG));
  const earlySince = await flagOnSince(EARLY.id, FLAG);
  assert.equal(earlySince?.getTime(), grantedAt.getTime());
  assert.deepEqual(await shown(EARLY.id), [BUTTON.id, PLAIN.id]);
  assert.deepEqual(await shown(OLD.id), [BUTTON.id, FLAGGED.id]);
  assert.deepEqual(await shown(MID.id), [FLAGGED.id]);
  assert.deepEqual(await shown(FRESH.id), [FLAGGED.id]);
  const AFTER = user("after", new Date((await dbNow()) + 60 * 1000));
  await db.insert(users).values(AFTER);
  try {
    assert.equal(await flags.isOn(AFTER.id, FLAG), true);
    assert.deepEqual(await shown(AFTER.id), []);
  } finally {
    await db.delete(users).where(eq(users.id, AFTER.id));
  }
  assert.deepEqual(await whatsNew.markNotesSeen(MID.id, [FLAGGED.id]), { ok: true, value: [FLAGGED.id] });
  assert.deepEqual(await shown(MID.id), []);
  check("after release the early account does not see it again, existing accounts see it once, and a later account never does");

  // 7. An id with no user.
  assert.deepEqual(await whatsNew.getUnseenNotes(GHOST), { ok: false, error: { code: "unknown_user" } });
  assert.deepEqual(await whatsNew.markNotesSeen(GHOST, [PLAIN.id]), { ok: false, error: { code: "unknown_user" } });
  assert.equal(await postgresWhatsNewStore.markSeen(GHOST, [PLAIN.id]), "unknown_user");
  assert.deepEqual(await rows(GHOST), []);
  check("an id with no user row is unknown_user, from core and from the store, and writes nothing");

  // 8. The app's own bound functions, with the real (approved) list: they answer, and a made-up id records nothing.
  const real = await getUnseenNotes(FRESH.id);
  assert.ok(real.ok);
  assert.deepEqual(real.value, []);
  assert.deepEqual(await markNotesSeen(FRESH.id, [`itest-none-${runId}`]), { ok: true, value: [] });
  assert.deepEqual(await rows(FRESH.id), []);
  check("the app's own functions answer for a new user with nothing, and record nothing for a made-up id");

  // 9. Deleting an account deletes its rows.
  assert.ok((await rows(OLD.id)).length > 0);
  await db.delete(users).where(eq(users.id, OLD.id));
  assert.deepEqual(await rows(OLD.id), []);
  check("deleting an account deletes its closed-note rows");

  console.log(`All ${checks} What's-new checks passed.`);
} finally {
  await db.delete(users).where(inArray(users.id, [OLD.id, EARLY.id, MID.id, FRESH.id]));
  await db.delete(featureFlagGrants).where(eq(featureFlagGrants.flag, FLAG));
  await db.delete(featureFlagReleases).where(eq(featureFlagReleases.flag, FLAG));
  console.log("Cleaned up the test users, their closed notes, and the test flag's rows.");
}
