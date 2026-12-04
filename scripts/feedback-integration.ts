// Integration checks for feedback against the real tables (issue 255).
//
// Runs only against potato_dev, never production:
//   bun run test:db:feedback
// It reads the URL from .env.development.local alone, refuses any URL whose
// database is not potato_dev, and checks current_database() over the same
// connection before writing anything. It uses throwaway test users and a
// test-only flag name made up for this run (never `feedback-inbox`), and
// deletes all of them at the end.
//
// Account deletion goes through deleteAccount, which lists the user's photo
// blobs first, so it reads the dev blob store's token from the same file, as
// the walk kit does.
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
process.env.BLOB_READ_WRITE_TOKEN = env.BLOB_READ_WRITE_TOKEN ?? "";

const { getDb } = await import("../src/db/client");
const { feedback, feedbackQuota, featureFlagGrants, usernames, users } = await import("../src/db/schema");
const { createFlags } = await import("../src/core/flags");
const { postgresFlagStore } = await import("../src/core/flags/postgres");
const admin = await import("../src/core/flags/admin");
const { createFeedback } = await import("../src/core/feedback/feedback");
const { postgresFeedbackStore } = await import("../src/core/feedback/postgres");
const { FEEDBACK_PER_DAY, MAX_FEEDBACK_LENGTH } = await import("../src/core/feedback/rule");
const { deleteAccount } = await import("../src/core/account/delete");

const db = getDb();
const live = (await db.execute<{ name: string }>(sql`select current_database() as name`)).rows[0]?.name;
if (live !== REQUIRED_DATABASE) {
  console.error(`Refusing to run: connected to "${live}", not "${REQUIRED_DATABASE}".`);
  process.exit(1);
}
console.log(`Connected to ${live}.`);

const runId = randomUUID().slice(0, 8);
const user = (key: string) => ({
  id: `itest-fb-${key}-${runId}`,
  email: `dev-test-fb-${key}-${runId}@example.com`,
  // The run id in the name too: check 7 picks this run's reports by name, and potato_dev is shared.
  name: `Feedback ${key} ${runId}`,
});
const SENDER = user("sender");
const BURST = user("burst");
const READER = user("reader");
const GONE = user("gone");
const GHOST = `itest-fb-ghost-${runId}`; // never inserted
const ALL = [SENDER, BURST, READER, GONE];

// A test-only flag: "in code" for this run only. The app's registry does not name it.
const FLAG = `itest-fb-${runId}`;
const NAMES = [FLAG] as const;
const flags = createFlags(NAMES, postgresFlagStore);
const core = createFeedback({
  requireInbox: (userId) => flags.require(userId, FLAG),
  store: postgresFeedbackStore,
  version: () => "itest-version",
});

const rowsOf = async (userId: string) =>
  db.select().from(feedback).where(eq(feedback.userId, userId)).orderBy(feedback.createdAt);
const quotaOf = async (userId: string) =>
  (await db.select().from(feedbackQuota).where(eq(feedbackQuota.userId, userId)))[0]?.sentInWindow ?? 0;

let checks = 0;
const check = (label: string) => console.log(`  ok ${++checks}: ${label}`);

await db.insert(users).values(ALL);
try {
  // 1. A send stores the trimmed text, the path alone, and the server's version.
  const sent = await core.sendFeedback(SENDER.id, { text: "  the <b>deck</b> froze  ", screen: "/search?q=private" });
  assert.ok(sent.ok);
  const [row] = await rowsOf(SENDER.id);
  assert.equal(row.text, "the <b>deck</b> froze");
  assert.equal(row.screen, "/search");
  assert.equal(row.version, "itest-version");
  assert.equal(row.source, "profile");
  assert.equal(await quotaOf(SENDER.id), 1);
  check("a send stores the trimmed text, the path without its query, and the version, and counts one");

  // 2. Refused text stores nothing and counts nothing. So does an unknown user.
  assert.deepEqual(await core.sendFeedback(SENDER.id, { text: "  " }), {
    ok: false,
    error: { code: "invalid_feedback", reason: "empty" },
  });
  assert.deepEqual(await core.sendFeedback(SENDER.id, { text: "x".repeat(MAX_FEEDBACK_LENGTH + 1) }), {
    ok: false,
    error: { code: "invalid_feedback", reason: "too_long" },
  });
  assert.deepEqual(await core.sendFeedback(GHOST, { text: "boo" }), { ok: false, error: { code: "unknown_user" } });
  assert.equal((await rowsOf(SENDER.id)).length, 1);
  assert.equal(await quotaOf(SENDER.id), 1);
  check("empty, oversized, and unknown-user sends store nothing and count nothing");

  // 3. The longest text is taken, emoji counted as Postgres counts them.
  assert.ok((await core.sendFeedback(SENDER.id, { text: "🥔".repeat(MAX_FEEDBACK_LENGTH) })).ok);
  check("a report of exactly the limit in emoji is stored (the core and the database count alike)");

  // 3b. A lone surrogate, which Postgres can't store, is replaced, so the send succeeds rather than failing on every retry.
  const lone = `half ${String.fromCharCode(0xd83e)} an emoji`;
  assert.ok((await core.sendFeedback(SENDER.id, { text: lone })).ok);
  assert.equal((await rowsOf(SENDER.id)).at(-1)?.text, `half ${String.fromCharCode(0xfffd)} an emoji`);
  check("a lone surrogate is stored as the replacement character");

  // 4. The database refuses what core would, and a failed insert leaves the count as it was.
  const before = await quotaOf(SENDER.id);
  await assert.rejects(
    postgresFeedbackStore.add(
      { userId: SENDER.id, text: "x".repeat(MAX_FEEDBACK_LENGTH + 1), screen: null, version: null, source: "profile" },
      99,
    ),
  );
  await assert.rejects(
    postgresFeedbackStore.add({ userId: SENDER.id, text: "ok", screen: "no-slash", version: null, source: "profile" }, 99),
  );
  assert.equal(await quotaOf(SENDER.id), before);
  check("the table's checks refuse a long text and a screen that isn't a path, and the count does not move");

  // 5. A burst at once: exactly the cap is stored, the rest refused.
  const burst = await Promise.all(
    Array.from({ length: FEEDBACK_PER_DAY + 5 }, (_, i) => core.sendFeedback(BURST.id, { text: `burst ${i}` })),
  );
  assert.equal(burst.filter((r) => r.ok).length, FEEDBACK_PER_DAY);
  assert.ok(burst.filter((r) => !r.ok).every((r) => !r.ok && r.error.code === "too_much_feedback"));
  assert.equal((await rowsOf(BURST.id)).length, FEEDBACK_PER_DAY);
  assert.equal(await quotaOf(BURST.id), FEEDBACK_PER_DAY);
  check(`${FEEDBACK_PER_DAY + 5} sends at once store exactly ${FEEDBACK_PER_DAY}, and the rest are too_much_feedback`);

  // 6. Once the day has passed, the account can send again, and its new day starts at one.
  await db
    .update(feedbackQuota)
    .set({ windowStartedAt: sql`now() - interval '25 hours'` })
    .where(eq(feedbackQuota.userId, BURST.id));
  assert.ok((await core.sendFeedback(BURST.id, { text: "next day" })).ok);
  assert.equal(await quotaOf(BURST.id), 1);
  check("after a day the cap starts again from one");

  // 7. Reading: refused without the flag, before and after others send. With it, newest first, with who sent it.
  assert.deepEqual(await core.listFeedback(READER.id), { ok: false, error: { code: "feature_off" } });
  assert.deepEqual(await core.listFeedback(SENDER.id), { ok: false, error: { code: "feature_off" } });
  const granted = await admin.grantFlag(NAMES, FLAG, READER.email);
  assert.ok(granted.ok);
  await db.insert(usernames).values({ userId: SENDER.id, username: `fb${runId}` });
  assert.ok((await core.sendFeedback(SENDER.id, { text: "newest" })).ok);
  const read = await core.listFeedback(READER.id);
  assert.ok(read.ok);
  // potato_dev is shared, so other reports may be in the list: look at this run's alone.
  const mine = read.value.filter((r) => r.sender.name === SENDER.name || r.sender.name === BURST.name);
  assert.equal(mine[0].text, "newest");
  assert.deepEqual(mine[0].sender, { name: SENDER.name, username: `fb${runId}`, email: null });
  const fromBurst = read.value.find((r) => r.text === "next day");
  assert.deepEqual(fromBurst?.sender, { name: BURST.name, username: null, email: BURST.email });
  const times = read.value.map((r) => r.sentAt);
  assert.deepEqual([...times].sort().reverse(), times);
  assert.deepEqual(await core.listFeedback(SENDER.id), { ok: false, error: { code: "feature_off" } });
  check("only the flagged reader reads, newest first, with the username, or the email when there is none");

  // 8. Deleting an account deletes its reports and its count.
  assert.ok((await core.sendFeedback(GONE.id, { text: "bye" })).ok);
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    assert.equal(await deleteAccount(GONE.id), true);
  } else {
    console.log("  (no dev blob token: deleting the user row directly, so the cascade is checked but not deleteAccount)");
    await db.delete(users).where(eq(users.id, GONE.id));
  }
  assert.equal((await rowsOf(GONE.id)).length, 0);
  assert.equal(await quotaOf(GONE.id), 0);
  check("deleting the account leaves none of its reports and no count");
} finally {
  const ids = ALL.map((u) => u.id);
  await db.delete(featureFlagGrants).where(eq(featureFlagGrants.flag, FLAG));
  await db.delete(users).where(inArray(users.id, ids));
  const left = await db.select({ id: feedback.id }).from(feedback).where(inArray(feedback.userId, ids));
  assert.equal(left.length, 0, "test reports left behind");
  console.log("Cleaned up the test users, their reports, and the test flag's grants.");
}
console.log(`All ${checks} feedback checks passed.`);
