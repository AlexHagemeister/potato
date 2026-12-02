// Integration checks for Friends against the real tables (issue 224).
//
// Runs only against potato_dev, never production:
//   bun run test:db:friends
// It reads the URL from .env.development.local alone, refuses any URL whose
// database is not potato_dev, and checks current_database() over the same
// connection before writing anything. It uses throwaway test users, grants
// them the real `friends` flag (so the app's own bound functions are what
// runs), and deletes the users at the end. Their grants, usernames, profiles,
// and friendships go with them.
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
const { users, usernames } = await import("../src/db/schema");
const { FEATURE_FLAGS } = await import("../src/core/flags");
const admin = await import("../src/core/flags/admin");
const friends = await import("../src/core/friends");
const { pgErrorCode } = await import("../src/core/pg-error");

const db = getDb();
const live = (await db.execute<{ name: string }>(sql`select current_database() as name`)).rows[0]?.name;
if (live !== REQUIRED_DATABASE) {
  console.error(`Refusing to run: connected to "${live}", not "${REQUIRED_DATABASE}".`);
  process.exit(1);
}
console.log(`Connected to ${live}.`);

if ((await admin.readEarlyAccess(FEATURE_FLAGS)).some((r) => r.flag === "friends" && r.releasedAt)) {
  console.error(
    "Refusing to run: friends is released on potato_dev, so no account has it off. Run `bun run flags unrelease friends`, run this again, then `bun run flags release friends`.",
  );
  process.exit(1);
}

const runId = randomUUID().slice(0, 8);
// Ids in mixed case on purpose: "a…" sorts before "B…" in a language
// collation and after it in byte order, so a pair keyed in the wrong order
// would fail the friendships_order_check or land on two rows.
const user = (key: string, name: string) => ({
  id: `${key}-itest-friends-${runId}`,
  email: `dev-test-fr-${key.toLowerCase()}-${runId}@example.com`,
  name,
});
// Names carry the run id, so other users on potato_dev never match the searches.
const tag = `zq${runId}`;
const A = user("a", `${tag} Alpha Person`);
const B = user("B", `Bravo ${tag}`);
const C = user("c", `${tag} Charlie`);
const D = user("D", `${tag} Delta`); // has the flag, no username
const E = user("e", `${tag} Echo`); // username, no flag
const ALL = [A, B, C, D, E];
const handle = (key: string) => `f${runId}_${key.toLowerCase()}`;

const OFF = { ok: false, error: { code: "feature_off" } };
let checks = 0;
const check = (label: string) => console.log(`  ok ${++checks}: ${label}`);
const found = async (who: string, q: string) => {
  const r = await friends.searchPeople(who, q);
  if (!r.ok) throw new Error(`search refused: ${JSON.stringify(r.error)}`);
  return r.value.map((p) => p.username);
};
const pairRows = async () =>
  (
    await db.execute<{ user_low: string; user_high: string; status: string; requested_by: string }>(
      sql`select user_low, user_high, status, requested_by from friendships where user_low in ${ALL.map((u) => u.id)} or user_high in ${ALL.map((u) => u.id)}`,
    )
  ).rows;
async function sqlState(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (error) {
    return pgErrorCode(error) ?? "unknown";
  }
}

await db.insert(users).values(ALL);
try {
  // 1. Flag off: refused, nothing written.
  assert.deepEqual(await friends.getFriends(A.id), OFF);
  assert.deepEqual(await friends.setDisplayName(A.id, "x"), OFF);
  assert.deepEqual(await friends.actOnFriend(A.id, "anyone", "send"), OFF);
  assert.equal((await db.execute(sql`select 1 from friend_profiles where user_id = ${A.id}`)).rows.length, 0);
  check("with the friends flag off, every function is refused and nothing is written");

  for (const u of [A, B, C, D]) {
    const g = await admin.grantFlag(FEATURE_FLAGS, "friends", u.email);
    if (!g.ok) throw new Error(`grant failed: ${g.reason}`);
  }
  await db.insert(usernames).values([
    { userId: A.id, username: handle("a") },
    { userId: B.id, username: handle("b") },
    { userId: C.id, username: handle("c") },
    { userId: E.id, username: handle("e") },
  ]);

  // 2. Settings: Google name by default, change, reset, findable.
  const s = await friends.getFriendSettings(A.id);
  assert.deepEqual(s.ok && s.value, {
    username: handle("a"),
    displayName: A.name,
    googleName: A.name,
    customName: false,
    findableByName: true,
  });
  const renamed = await friends.setDisplayName(A.id, `  ${tag}   Ace  `);
  assert.equal(renamed.ok && renamed.value.displayName, `${tag} Ace`);
  assert.equal((await db.execute<{ n: string }>(sql`select name as n from users where id = ${A.id}`)).rows[0]?.n, A.name);
  check("the display name starts as the Google name and changes without touching users.name");

  // 3. Search by name word starts, username starts, any case; not yourself, not without username or flag.
  assert.deepEqual(await found(B.id, `${tag} ace`), [handle("a")]);
  assert.deepEqual(await found(B.id, `${tag.toUpperCase()} ACE`), [handle("a")]);
  assert.deepEqual((await found(B.id, tag)).sort(), [handle("a"), handle("c")].sort());
  assert.deepEqual(await found(A.id, "bravo " + tag), [handle("b")]);
  assert.deepEqual(await found(A.id, `@F${runId}_B`), [handle("b")]);
  assert.deepEqual(await found(A.id, `f${runId}_`), [handle("b"), handle("c")]);
  assert.ok(!(await found(A.id, `${tag} delta`)).length, "no username: never found");
  assert.ok(!(await found(A.id, `${tag} echo`)).length, "no flag: never found");
  assert.ok(!(await found(A.id, handle("e"))).length, "no flag: not even by exact username");
  assert.ok(!(await found(A.id, `${tag} alpha`)).length, "the old Google name no longer matches");
  check("search matches name word starts and username starts in any case, and skips self, no username, and no flag");

  // 4. LIKE wildcards are literal.
  assert.deepEqual(await found(A.id, `f${runId}%`), []);
  assert.deepEqual(await found(A.id, `f${runId.slice(0, 2)}_${runId.slice(3)}`), []);
  check("% and _ in a query match only themselves");

  // 5. Findable off: only the exact username.
  await friends.setFindableByName(C.id, false);
  assert.deepEqual(await found(A.id, tag), [handle("b")]);
  assert.deepEqual(await found(A.id, `f${runId}_`), [handle("b")]);
  assert.deepEqual(await found(A.id, handle("c")), [handle("c")]);
  await friends.setFindableByName(C.id, true);
  check("with find-by-name off, only the whole username finds them");

  // 6. Requests across a mixed-case pair, decline silent, then mutual.
  assert.deepEqual(await friends.actOnFriend(A.id, handle("b"), "send"), { ok: true, value: "requested" });
  const [row] = await pairRows();
  assert.deepEqual([row.user_low, row.user_high], [B.id, A.id], "byte order: 'B' sorts before 'a'");
  assert.deepEqual(await friends.actOnFriend(B.id, handle("a"), "decline"), { ok: true, value: "none" });
  const a1 = await friends.getFriends(A.id);
  const b1 = await friends.getFriends(B.id);
  assert.deepEqual(a1.ok && a1.value.outgoing.map((p) => p.relation), ["requested"]);
  assert.deepEqual(b1.ok && [b1.value.incoming.length, b1.value.outgoing.length], [0, 0]);
  assert.deepEqual(await friends.actOnFriend(B.id, handle("a"), "send"), { ok: true, value: "friends" });
  const a2 = await friends.getFriends(A.id);
  assert.deepEqual(a2.ok && a2.value.friends.map((p) => [p.username, p.name]), [[handle("b"), B.name]]);
  assert.equal((await pairRows()).length, 1);
  check("a request reaches the other person, decline is silent, and sending back after a decline makes friends");

  // 7. Both send at the same moment: one row, friends.
  await Promise.all([friends.actOnFriend(A.id, handle("c"), "send"), friends.actOnFriend(C.id, handle("a"), "send")]);
  const ac = (await pairRows()).filter((r) => [r.user_low, r.user_high].includes(C.id));
  assert.equal(ac.length, 1);
  assert.equal(ac[0].status, "friends");
  check("two requests sent at the same moment meet on one row and make friends");

  // 8. Unfriend from one side removes it for both.
  assert.deepEqual(await friends.actOnFriend(C.id, handle("a"), "unfriend"), { ok: true, value: "none" });
  const a3 = await friends.getFriends(A.id);
  const c3 = await friends.getFriends(C.id);
  assert.deepEqual(a3.ok && a3.value.friends.map((p) => p.username), [handle("b")]);
  assert.deepEqual(c3.ok && c3.value.friends, []);
  check("unfriending takes effect for both people");

  // 9. Cancel, and stale answers change nothing.
  await friends.actOnFriend(A.id, handle("c"), "send");
  await friends.actOnFriend(A.id, handle("c"), "cancel");
  assert.deepEqual(await friends.actOnFriend(C.id, handle("a"), "accept"), { ok: true, value: "none" });
  assert.equal((await pairRows()).filter((r) => [r.user_low, r.user_high].includes(C.id)).length, 0);
  check("a cancelled request can't be accepted, and leaves no row");

  // 10. Not found, and the database refuses bad rows on its own.
  for (const target of [handle("a"), handle("e"), "nobody_here_" + runId.slice(0, 4)]) {
    assert.deepEqual(await friends.actOnFriend(A.id, target, "send"), { ok: false, error: { code: "person_not_found" } });
  }
  assert.deepEqual(await friends.actOnFriend(D.id, handle("a"), "send"), { ok: false, error: { code: "username_required" } });
  assert.equal(
    await sqlState(() => db.execute(sql`insert into friendships (user_low, user_high, requested_by, status) values (${A.id}, ${B.id}, ${A.id}, 'pending')`)),
    "23514",
  );
  assert.equal(
    await sqlState(() => db.execute(sql`insert into friendships (user_low, user_high, requested_by, status) values (${C.id}, ${D.id}, ${E.id}, 'pending')`)),
    "23514",
  );
  assert.equal(await sqlState(() => db.execute(sql`insert into friend_profiles (user_id, display_name) values (${D.id}, ' x')`)), "23514");
  check("self, no feature, and nobody are not found; the database refuses unordered pairs, strangers, and untrimmed names");

  // 11. A deleted account takes its rows with it.
  await db.delete(users).where(inArray(users.id, [B.id]));
  const a4 = await friends.getFriends(A.id);
  assert.deepEqual(a4.ok && a4.value.friends, []);
  assert.equal((await pairRows()).length, 0);
  check("deleting an account deletes its friendships");
} finally {
  await db.delete(users).where(inArray(users.id, ALL.map((u) => u.id)));
}
console.log(`All ${checks} checks passed. Test users deleted.`);
