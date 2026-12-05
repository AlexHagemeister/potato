// Integration checks for the weekly ask for feedback against the real tables (issue 317).
//
// Runs only against potato_dev, never production:
//   bun run test:db:feedback-ask
// It reads the URL from .env.development.local alone, refuses any URL whose
// database is not potato_dev, and checks current_database() over the same
// connection before writing anything. It uses throwaway test users, made to
// look old by their created_at, and deletes all of them at the end.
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
const { feedback, feedbackAsks, feedbackQuota, titleStatus, users } = await import("../src/db/schema");
const { createFeedbackAsk, MIN_SORTED_TITLES } = await import("../src/core/feedback/ask");
const { postgresFeedbackAskStore } = await import("../src/core/feedback/ask-postgres");
const { createFeedback } = await import("../src/core/feedback/feedback");
const { postgresFeedbackStore } = await import("../src/core/feedback/postgres");
const { FEEDBACK_PER_DAY } = await import("../src/core/feedback/rule");
const { deleteAccount } = await import("../src/core/account/delete");

const db = getDb();
const live = (await db.execute<{ name: string }>(sql`select current_database() as name`)).rows[0]?.name;
if (live !== REQUIRED_DATABASE) {
  console.error(`Refusing to run: connected to "${live}", not "${REQUIRED_DATABASE}".`);
  process.exit(1);
}
console.log(`Connected to ${live}.`);

const DAY = 24 * 60 * 60 * 1000;
const runId = randomUUID().slice(0, 8);
const user = (key: string, ageDays: number) => ({
  id: `itest-fa-${key}-${runId}`,
  email: `dev-test-fa-${key}-${runId}@example.com`,
  name: `Feedback ask ${key} ${runId}`,
  createdAt: new Date(Date.now() - ageDays * DAY),
});
const NEW = user("new", 2);
const OLD = user("old", 30);
const GONE = user("gone", 30);
const GHOST = `itest-fa-ghost-${runId}`; // never inserted
const ALL = [NEW, OLD, GONE];

const asks = createFeedbackAsk({ store: postgresFeedbackAskStore });
const core = createFeedback({
  requireInbox: async () => ({ ok: false, error: { code: "feature_off" } }),
  store: postgresFeedbackStore,
  version: () => "itest-version",
});

/** Gives the user `n` title rows, on Passed, under TMDB ids no real title uses. */
async function sort(userId: string, n: number) {
  await db
    .insert(titleStatus)
    .values(Array.from({ length: n }, (_, i) => ({ userId, mediaType: "movie" as const, tmdbId: 1_950_000_000 + i, status: "passed" as const })))
    .onConflictDoNothing();
}
const askedAtOf = async (userId: string) =>
  (await db.select().from(feedbackAsks).where(eq(feedbackAsks.userId, userId)))[0]?.askedAt ?? null;
const setAskedAgo = (userId: string, ms: number) =>
  db.update(feedbackAsks).set({ askedAt: new Date(Date.now() - ms) }).where(eq(feedbackAsks.userId, userId));
const due = async (userId: string) => {
  const result = await asks.getFeedbackAsk(userId);
  assert.ok(result.ok, `getFeedbackAsk failed for ${userId}`);
  return result.value.due;
};

let checks = 0;
const check = (label: string) => console.log(`  ok ${++checks}: ${label}`);

await db.insert(users).values(ALL);
try {
  // 1. A new account is never asked, however much it has sorted.
  await sort(NEW.id, MIN_SORTED_TITLES + 5);
  assert.equal(await due(NEW.id), false);
  check("an account two days old with plenty sorted is not asked");

  // 2. An old account is asked only once it has sorted enough.
  await sort(OLD.id, MIN_SORTED_TITLES - 1);
  assert.equal(await due(OLD.id), false);
  await sort(OLD.id, MIN_SORTED_TITLES);
  assert.equal(await due(OLD.id), true);
  check(`an account a month old is asked only once it has ${MIN_SORTED_TITLES} title rows`);

  // 3. Being asked starts the week: not due at 6 days 23 hours, due at 7 days.
  assert.deepEqual(await asks.claimFeedbackAsk(OLD.id), { ok: true, value: { counts: true } });
  assert.ok(await askedAtOf(OLD.id));
  assert.equal(await due(OLD.id), false);
  await setAskedAgo(OLD.id, 7 * DAY - 60 * 60 * 1000);
  assert.equal(await due(OLD.id), false);
  await setAskedAgo(OLD.id, 7 * DAY);
  assert.equal(await due(OLD.id), true);
  check("after an ask the account is not due at 6 days 23 hours, and due again at 7 days");

  // 4. A page whose answer is stale (opened before another page asked) claims within the week: it does not count, and
  //    the week still runs from the first ask. Six days and 23 hours on, still no; at seven days, yes.
  assert.deepEqual(await asks.claimFeedbackAsk(OLD.id), { ok: true, value: { counts: true } });
  const first = await askedAtOf(OLD.id);
  assert.deepEqual(await asks.claimFeedbackAsk(OLD.id), { ok: true, value: { counts: false } });
  assert.deepEqual(await askedAtOf(OLD.id), first);
  await setAskedAgo(OLD.id, 7 * DAY - 60 * 60 * 1000);
  const before = await askedAtOf(OLD.id);
  assert.deepEqual(await asks.claimFeedbackAsk(OLD.id), { ok: true, value: { counts: false } });
  assert.deepEqual(await askedAtOf(OLD.id), before);
  await setAskedAgo(OLD.id, 7 * DAY);
  assert.deepEqual(await asks.claimFeedbackAsk(OLD.id), { ok: true, value: { counts: true } });
  check("a claim within the week does not count and leaves asked_at alone; one at seven days counts");

  // 5. Two pages claiming at once: exactly one counts, and one row stands. First with no row yet, then over an old one.
  await db.delete(feedbackAsks).where(eq(feedbackAsks.userId, OLD.id));
  for (const round of ["no row yet", "a row a week old"]) {
    const claims = await Promise.all(Array.from({ length: 5 }, () => asks.claimFeedbackAsk(OLD.id)));
    const counted = claims.filter((r) => r.ok && r.value.counts).length;
    assert.ok(claims.every((r) => r.ok));
    assert.equal(counted, 1, `${round}: ${counted} claims counted`);
    assert.equal((await db.select().from(feedbackAsks).where(eq(feedbackAsks.userId, OLD.id))).length, 1);
    assert.equal(await due(OLD.id), false);
    await setAskedAgo(OLD.id, 8 * DAY);
  }
  await setAskedAgo(OLD.id, DAY);
  check("five claims at once, with no row and over a week-old row: exactly one counts each time, one row stands");

  // 6. An unknown user: refused, and nothing written.
  assert.deepEqual(await asks.getFeedbackAsk(GHOST), { ok: false, error: { code: "unknown_user" } });
  assert.deepEqual(await asks.claimFeedbackAsk(GHOST), { ok: false, error: { code: "unknown_user" } });
  assert.equal(await askedAtOf(GHOST), null);
  check("an unknown user is refused, and no ask is stored for it");

  // 7. Where a report came from: the prompt's is marked, Profile's and an older app's are 'profile', and the table
  //    refuses anything else.
  assert.ok((await core.sendFeedback(OLD.id, { text: "from the prompt", source: "prompt" })).ok);
  assert.ok((await core.sendFeedback(OLD.id, { text: "from profile", source: "profile" })).ok);
  assert.ok((await core.sendFeedback(OLD.id, { text: "from an older app" })).ok);
  const sources = (await db.select().from(feedback).where(eq(feedback.userId, OLD.id)).orderBy(feedback.createdAt)).map(
    (r) => [r.text, r.source],
  );
  assert.deepEqual(sources, [
    ["from the prompt", "prompt"],
    ["from profile", "profile"],
    ["from an older app", "profile"],
  ]);
  await db.execute(sql`insert into feedback (user_id, text) values (${OLD.id}, 'no source given')`);
  const [defaulted] = await db.select().from(feedback).where(eq(feedback.text, "no source given"));
  assert.equal(defaulted.source, "profile");
  await assert.rejects(db.execute(sql`insert into feedback (user_id, text, source) values (${OLD.id}, 'x', 'email')`));
  check("a send from the prompt is stored as such, the default is profile, and the table refuses any other source");

  // 8. The prompt's sends count against the same daily cap as Profile's.
  await db
    .update(feedbackQuota)
    .set({ sentInWindow: FEEDBACK_PER_DAY })
    .where(eq(feedbackQuota.userId, OLD.id));
  assert.deepEqual(await core.sendFeedback(OLD.id, { text: "one too many", source: "prompt" }), {
    ok: false,
    error: { code: "too_much_feedback" },
  });
  check("with the day's cap reached, a send from the prompt is refused as too_much_feedback");

  // 9. Deleting an account deletes its ask.
  await sort(GONE.id, MIN_SORTED_TITLES);
  assert.ok((await asks.claimFeedbackAsk(GONE.id)).ok);
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    assert.equal(await deleteAccount(GONE.id), true);
  } else {
    console.log("  (no dev blob token: deleting the user row directly, so the cascade is checked but not deleteAccount)");
    await db.delete(users).where(eq(users.id, GONE.id));
  }
  assert.equal(await askedAtOf(GONE.id), null);
  check("deleting the account leaves no ask behind");
} finally {
  const ids = ALL.map((u) => u.id);
  await db.delete(users).where(inArray(users.id, ids));
  const left = await db.select().from(feedbackAsks).where(inArray(feedbackAsks.userId, ids));
  assert.equal(left.length, 0, "test asks left behind");
  console.log("Cleaned up the test users, their rows, their reports, and their asks.");
}
console.log(`All ${checks} feedback-ask checks passed.`);
