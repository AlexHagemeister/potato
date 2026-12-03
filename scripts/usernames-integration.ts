// Integration checks for usernames against the real tables (issue 222), and
// for asking for one (issue 236).
//
// Runs only against potato_dev, never production:
//   bun run test:db:usernames
// It reads the URL from .env.development.local alone, refuses any URL whose
// database is not potato_dev, and checks current_database() over the same
// connection before writing anything. It uses four throwaway test users,
// grants them the real `friends` flag (so the app's own bound functions are
// what runs), and deletes the users at the end. Their grants, usernames, and
// username asks (issue 236) go with them.
//
// Not a *.test.ts file, so CI's `bun test` (which has no database) skips it.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { inArray, sql } from "drizzle-orm";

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
const { users } = await import("../src/db/schema");
const { FEATURE_FLAGS } = await import("../src/core/flags");
const admin = await import("../src/core/flags/admin");
const { getUsername, getUsernameAsk, markUsernameAsked, pickFirstUsername, setUsername } = await import("../src/core/usernames");
const { postgresUsernameAskStore } = await import("../src/core/usernames/ask-postgres");
const { postgresUsernameStore } = await import("../src/core/usernames/postgres");
const { pgErrorCode } = await import("../src/core/pg-error");

const db = getDb();
const live = (await db.execute<{ name: string }>(sql`select current_database() as name`)).rows[0]?.name;
if (live !== REQUIRED_DATABASE) {
  console.error(`Refusing to run: connected to "${live}", not "${REQUIRED_DATABASE}".`);
  process.exit(1);
}
console.log(`Connected to ${live}.`);

// The checks need `friends` off for an account with no grant. Once released, it is on for everyone.
if ((await admin.readEarlyAccess(FEATURE_FLAGS)).some((r) => r.flag === "friends" && r.releasedAt)) {
  console.error(
    "Refusing to run: friends is released on potato_dev, so no account has it off. Run `bun run flags unrelease friends`, run this again, then `bun run flags release friends`.",
  );
  process.exit(1);
}

const runId = randomUUID().slice(0, 8);
const user = (key: string) => ({ id: `itest-names-${key}-${runId}`, email: `dev-test-names-${key}-${runId}@example.com`, name: `Names ${key}` });
const A = user("a");
const B = user("b");
const C = user("c");
// The asks' user. Its name gives the suggestion "names_d".
const D = user("d");
// The first-username saves' users (the asks' forms).
const E = user("e");
const F = user("f");
const GHOST = `itest-names-ghost-${runId}`; // never inserted
/** A valid username no other run uses: 13 to 16 characters. */
const name = (key: string) => `it_${runId}_${key}`;

const FEATURE_OFF = { ok: false, error: { code: "feature_off" } };
const TAKEN = { ok: false, error: { code: "username_taken" } };
const saved = (username: string | null) => ({ ok: true, value: username });

async function row(userId: string): Promise<{ username: string; updated: string } | undefined> {
  const result = await db.execute<{ username: string; updated: string }>(
    sql`select username, updated_at::text as updated from usernames where user_id = ${userId}`,
  );
  return result.rows[0];
}
const holders = async (username: string) =>
  (await db.execute<{ user_id: string }>(sql`select user_id from usernames where lower(username) = lower(${username})`)).rows.map((r) => r.user_id);
/** The SQLSTATE a statement fails with, or null when it succeeds. */
async function sqlState(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (error) {
    return pgErrorCode(error) ?? "unknown";
  }
}
const grant = async (email: string) => {
  const result = await admin.grantFlag(FEATURE_FLAGS, "friends", email);
  if (!result.ok) throw new Error(`grant failed: ${result.reason}`);
};

let checks = 0;
const check = (label: string) => console.log(`  ok ${++checks}: ${label}`);

await db.insert(users).values([A, B, C, D, E, F]);
try {
  // 1. Flag off: refused, and nothing is written.
  assert.deepEqual(await getUsername(A.id), FEATURE_OFF);
  assert.deepEqual(await setUsername(A.id, name("a")), FEATURE_OFF);
  assert.deepEqual(await setUsername(A.id, "NOT valid!"), FEATURE_OFF);
  assert.equal(await row(A.id), undefined);
  check("with the friends flag off, reading and setting are refused and no row is written");

  await grant(A.email);
  await grant(B.email);

  // 2. Flag on: none until set, then saved.
  assert.deepEqual(await getUsername(A.id), saved(null));
  assert.deepEqual(await setUsername(A.id, name("a")), saved(name("a")));
  assert.deepEqual(await getUsername(A.id), saved(name("a")));
  assert.equal((await row(A.id))?.username, name("a"));
  // C has no grant: still refused, whatever A did.
  assert.deepEqual(await setUsername(C.id, name("c")), FEATURE_OFF);
  check("with the flag on, a user has no username until they set one, and the grant is per account");

  // 3. Invalid names are refused and nothing changes.
  for (const bad of ["ab", "a".repeat(21), name("A").toUpperCase(), "po tato", "potato!", ""]) {
    const result = await setUsername(B.id, bad);
    assert.equal(result.ok, false);
    assert.equal(!result.ok && result.error.code, "invalid_username");
  }
  assert.equal(await row(B.id), undefined);
  check("too short, too long, capitals, spaces, and symbols are refused and nothing is saved");

  // 4. Taken, in any letter case.
  assert.deepEqual(await setUsername(B.id, name("a")), TAKEN);
  const shouted = await setUsername(B.id, name("a").toUpperCase());
  assert.equal(!shouted.ok && shouted.error.code, "invalid_username");
  assert.equal(await row(B.id), undefined);
  assert.deepEqual(await holders(name("a")), [A.id]);
  check("a taken username is refused, typed as saved or in capitals, and the holder keeps it");

  // 5. The database refuses on its own, with core bypassed.
  assert.equal(await sqlState(() => db.execute(sql`insert into usernames (user_id, username) values (${B.id}, ${name("a")})`)), "23505");
  assert.equal(
    await sqlState(() => db.execute(sql`insert into usernames (user_id, username) values (${B.id}, ${name("a").toUpperCase()})`)),
    "23514",
  );
  for (const bad of ["ab", "a".repeat(21), "Potato", "po tato", "potato!", "potato\n"]) {
    assert.equal(await sqlState(() => db.execute(sql`insert into usernames (user_id, username) values (${B.id}, ${bad})`)), "23514");
  }
  assert.deepEqual(await setUsername(B.id, name("b")), saved(name("b")));
  assert.equal(await sqlState(() => db.execute(sql`update usernames set username = ${name("a")} where user_id = ${B.id}`)), "23505");
  assert.equal(await sqlState(() => db.execute(sql`update usernames set username = ${name("a").toUpperCase()} where user_id = ${B.id}`)), "23514");
  assert.equal(await sqlState(() => db.execute(sql`insert into usernames (user_id, username) values (${B.id}, ${name("x")})`)), "23505");
  assert.equal((await row(B.id))?.username, name("b"));
  check("raw SQL can't store a duplicate, a capitalized, or a malformed username, or a second row for one user");

  // 6. Two claims at the same moment: exactly one wins, every round.
  for (let round = 0; round < 8; round++) {
    const wanted = name(`r${round}`);
    const before = { a: (await row(A.id))?.username, b: (await row(B.id))?.username };
    const [a, b] = await Promise.all([setUsername(A.id, wanted), setUsername(B.id, wanted)]);
    assert.equal([a, b].filter((r) => r.ok).length, 1, `round ${round}: exactly one claim wins`);
    const loser = a.ok ? b : a;
    assert.deepEqual(loser, TAKEN);
    const owners = await holders(wanted);
    assert.equal(owners.length, 1);
    assert.equal(owners[0], a.ok ? A.id : B.id);
    // The loser keeps the username it had.
    assert.equal((await row(a.ok ? B.id : A.id))?.username, a.ok ? before.b : before.a);
  }
  check("two simultaneous claims of one username never both win (8 rounds), and the loser keeps its own");

  // 7. A change frees the old name.
  assert.deepEqual(await setUsername(A.id, name("old")), saved(name("old")));
  assert.deepEqual(await setUsername(B.id, name("old")), TAKEN);
  assert.deepEqual(await setUsername(A.id, name("new")), saved(name("new")));
  assert.deepEqual(await getUsername(A.id), saved(name("new")));
  assert.deepEqual(await setUsername(B.id, name("old")), saved(name("old")));
  assert.deepEqual(await setUsername(A.id, name("old")), TAKEN);
  assert.deepEqual(await getUsername(A.id), saved(name("new")));
  check("after a change the old username can be claimed by someone else, and each user has one row");

  // 8. The same name again writes nothing.
  const first = await row(A.id);
  assert.deepEqual(await setUsername(A.id, name("new")), saved(name("new")));
  assert.deepEqual(await row(A.id), first);
  check("setting the username you already have succeeds and leaves the row as it was");

  // 9. An id with no user.
  assert.equal(await postgresUsernameStore.claim(GHOST, name("ghost")), "unknown_user");
  assert.deepEqual(await holders(name("ghost")), []);
  check("a claim for an id with no user row is unknown_user and writes nothing");

  // 9b. A first username (the asks' forms) never replaces one, even when two saves race.
  assert.deepEqual(await pickFirstUsername(E.id, name("e")), FEATURE_OFF);
  assert.equal(await row(E.id), undefined);
  await grant(E.email);
  await grant(F.email);
  assert.deepEqual(await pickFirstUsername(E.id, name("old")), TAKEN);
  assert.equal(await row(E.id), undefined);
  assert.deepEqual(await pickFirstUsername(E.id, name("e")), saved(name("e")));
  const firstE = await row(E.id);
  // Set meanwhile (another device), then the ask's form saves its suggestion: the name stays, and the answer is null.
  assert.deepEqual(await pickFirstUsername(E.id, name("e2")), saved(null));
  assert.deepEqual(await pickFirstUsername(E.id, name("e")), saved(null));
  assert.deepEqual(await row(E.id), firstE);
  assert.deepEqual(await holders(name("e2")), []);
  // Two first saves at once for one account, with different names: one is saved, the other changes nothing.
  for (let round = 0; round < 4; round++) {
    await db.execute(sql`delete from usernames where user_id = ${F.id}`);
    const [x, y] = await Promise.all([pickFirstUsername(F.id, name(`f${round}x`)), pickFirstUsername(F.id, name(`f${round}y`))]);
    const won = [x, y].filter((r) => r.ok && r.value !== null);
    assert.equal(won.length, 1, `round ${round}: exactly one first save stands`);
    assert.deepEqual([x, y].filter((r) => r.ok && r.value === null).length, 1);
    assert.equal((await row(F.id))?.username, won[0]?.ok ? won[0].value : undefined);
  }
  assert.equal(await postgresUsernameStore.claimFirst(GHOST, name("ghost")), "unknown_user");
  check("a first username is saved once and never replaces one, even when two saves race (4 rounds); a taken one is refused");

  // The asks (issue 236), on D, who has no username.
  const askRow = async () =>
    (await db.execute<{ asked: string }>(sql`select asked_at::text as asked from username_asks where user_id = ${D.id}`)).rows;
  const ask = (kind: "setup" | "reminder" | null) => ({
    ok: true,
    value: { hasUsername: false, ask: kind === null ? null : { kind, suggestion: "names_d" } },
  });

  // 10. Flag off: refused, and nothing is written.
  assert.deepEqual(await getUsernameAsk(D.id), FEATURE_OFF);
  assert.deepEqual(await markUsernameAsked(D.id), FEATURE_OFF);
  assert.deepEqual(await askRow(), []);
  check("with the friends flag off, the ask is refused and recording one writes nothing");

  // 11. An account that had the app before the flag reached it: nothing for a week, then a reminder.
  await grant(D.email);
  assert.deepEqual(await getUsernameAsk(D.id), ask(null));
  // Eight days on: the account and its grant both moved back, the account first.
  await db.execute(sql`update users set created_at = now() - interval '9 days' where id = ${D.id}`);
  await db.execute(sql`update feature_flag_grants set created_at = now() - interval '8 days' where flag = 'friends' and user_id = ${D.id}`);
  assert.deepEqual(await getUsernameAsk(D.id), ask("reminder"));
  check("an account granted the flag is not asked for a week (the note is its first ask), and then gets a reminder");

  // 12. Recording an ask starts a new week. Two devices at once both succeed and leave one row.
  assert.deepEqual(await markUsernameAsked(D.id), { ok: true, value: null });
  assert.deepEqual(await Promise.all([markUsernameAsked(D.id), markUsernameAsked(D.id)]), [
    { ok: true, value: null },
    { ok: true, value: null },
  ]);
  assert.equal((await askRow()).length, 1);
  assert.deepEqual(await getUsernameAsk(D.id), ask(null));
  await db.execute(sql`update username_asks set asked_at = now() - interval '6 days 23 hours' where user_id = ${D.id}`);
  assert.deepEqual(await getUsernameAsk(D.id), ask(null));
  await db.execute(sql`update username_asks set asked_at = now() - interval '7 days 1 minute' where user_id = ${D.id}`);
  assert.deepEqual(await getUsernameAsk(D.id), ask("reminder"));
  check("a recorded ask holds the next one back for a week, and two records at once leave one row");

  // 13. Closing What's new holds the reminder back for a week too.
  await db.execute(sql`insert into whats_new_seen (user_id, note_id) values (${D.id}, ${`itest-${runId}`})`);
  assert.deepEqual(await getUsernameAsk(D.id), ask(null));
  await db.execute(sql`update whats_new_seen set seen_at = now() - interval '8 days' where user_id = ${D.id}`);
  assert.deepEqual(await getUsernameAsk(D.id), ask("reminder"));
  check("a What's-new note closed within the week holds the reminder back");

  // 14. A new account (created once the flag had reached it) gets the setup step, once.
  await db.execute(sql`delete from username_asks where user_id = ${D.id}`);
  await db.execute(sql`update users set created_at = now() - interval '1 minute' where id = ${D.id}`);
  assert.deepEqual(await getUsernameAsk(D.id), ask("setup"));
  assert.deepEqual(await markUsernameAsked(D.id), { ok: true, value: null });
  assert.deepEqual(await getUsernameAsk(D.id), ask(null));
  await db.execute(sql`update username_asks set asked_at = now() - interval '8 days' where user_id = ${D.id}`);
  assert.deepEqual(await getUsernameAsk(D.id), ask("reminder"));
  check("a new account gets the setup step once, and a reminder a week after skipping it");

  // 15. With a username, nothing is asked again, however old the last ask.
  assert.deepEqual(await setUsername(D.id, name("d")), saved(name("d")));
  assert.deepEqual(await getUsernameAsk(D.id), { ok: true, value: { hasUsername: true, ask: null } });
  check("once a username is set, no ask is due");

  // 16. The database's own refusals, and an id with no user.
  assert.equal(await sqlState(() => db.execute(sql`insert into username_asks (user_id, asked_at) values (${GHOST}, now())`)), "23503");
  assert.equal(await sqlState(() => db.execute(sql`insert into username_asks (user_id, asked_at) values (${D.id}, now())`)), "23505");
  assert.equal(await sqlState(() => db.execute(sql`insert into username_asks (user_id) values (${C.id})`)), "23502");
  assert.equal(await postgresUsernameAskStore.markAsked(GHOST, new Date()), "unknown_user");
  assert.equal(await postgresUsernameAskStore.read(GHOST), null);
  check("raw SQL can't store an ask for no user, a second row for one user, or a row with no time");

  // 17. Deleting an account deletes its ask.
  await db.delete(users).where(inArray(users.id, [D.id]));
  assert.deepEqual(await askRow(), []);
  check("deleting an account deletes its ask row");

  // 18. A revoke hides the username and refuses changes. The row stays, so the name stays held.
  const revoked = await admin.revokeFlag(FEATURE_FLAGS, "friends", A.email);
  assert.equal(revoked.ok && revoked.value, "revoked");
  assert.deepEqual(await getUsername(A.id), FEATURE_OFF);
  assert.deepEqual(await setUsername(A.id, name("after")), FEATURE_OFF);
  assert.equal((await row(A.id))?.username, name("new"));
  assert.deepEqual(await setUsername(B.id, name("new")), TAKEN);
  check("after a revoke the server refuses on the next call, and the saved username stays held");

  // 19. Deleting an account frees its username.
  await db.delete(users).where(inArray(users.id, [A.id]));
  assert.equal(await row(A.id), undefined);
  assert.deepEqual(await setUsername(B.id, name("new")), saved(name("new")));
  check("deleting an account deletes its username, which can then be claimed");

  console.log(`All ${checks} username checks passed.`);
} finally {
  await db.delete(users).where(inArray(users.id, [A.id, B.id, C.id, D.id, E.id, F.id]));
  console.log("Cleaned up the test users, their grants, their usernames, and their asks.");
}
