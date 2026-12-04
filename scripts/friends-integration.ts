// Integration checks for Friends against the real tables (issues 224, 225, 229, and 285).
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
import { createHash, randomUUID } from "node:crypto";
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
const { titleStatus, userSettings, users, usernames } = await import("../src/db/schema");
const { getListRows } = await import("../src/core/lists/lists");
const { FEATURE_FLAGS } = await import("../src/core/flags");
const admin = await import("../src/core/flags/admin");
const friends = await import("../src/core/friends");
const { pgErrorCode } = await import("../src/core/pg-error");
const { isFlagOn, requireFlag } = await import("../src/core/flags");
const { postgresWatchTogetherStore, sharedWatchlistQuery } = await import("../src/core/friends/postgres");
const { createWatchTogether, MAX_SHARED_TITLES } = await import("../src/core/friends/together");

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
/** Person.key for an account, as the store makes it: md5 of its id. */
const keyOf = (id: string) => createHash("md5").update(id).digest("hex");
/** What the screen sends to act on a test user: their username and key. */
const target = (key: string) => {
  const u = ALL.find((x) => x.id.toLowerCase().startsWith(`${key.toLowerCase()}-`));
  if (!u) throw new Error(`no test user ${key}`);
  return { username: handle(key), key: keyOf(u.id) };
};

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
    photo: null,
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

  // 3b. A word can start after a hyphen or a bracket.
  await friends.setDisplayName(C.id, `${tag}-Charlie (Chazz)`);
  assert.deepEqual(await found(A.id, "CHARLIE"), [handle("c")]);
  assert.deepEqual(await found(A.id, "chazz"), [handle("c")]);
  assert.deepEqual(await found(A.id, "harlie"), []);
  await friends.setDisplayName(C.id, null);
  check("a name word can start after a hyphen or bracket, and only at a word start");

  // 4. LIKE wildcards are literal.
  assert.deepEqual(await found(A.id, `f${runId}%`), []);
  assert.deepEqual(await found(A.id, `f${runId.slice(0, 2)}_${runId.slice(3)}`), []);
  check("% and _ in a query match only themselves");

  // 5. Findable off: only the exact username.
  await friends.setFindableByName(C.id, false);
  assert.deepEqual(await found(A.id, tag), [handle("b")]);
  assert.deepEqual(await found(A.id, `f${runId}_`), [handle("b")]);
  assert.deepEqual(await found(A.id, handle("c")), [handle("c")]);

  // 5b. A shared link (issue 226) finds what that exact username's search finds, find-by-name off included.
  const searched = await friends.searchPeople(A.id, handle("c"));
  const linked = await friends.findByLink(A.id, handle("c"));
  assert.deepEqual(linked, { ok: true, value: { kind: "person", person: searched.ok && searched.value[0] } });
  assert.deepEqual(linked.ok && linked.value.kind === "person" && Object.keys(linked.value.person).sort(), ["key", "name", "photo", "relation", "username"]);
  assert.deepEqual(await friends.findByLink(A.id, handle("a")), { ok: true, value: { kind: "self", username: handle("a"), name: `${tag} Ace`, photo: null } });
  const NO_LINK = { ok: false, error: { code: "person_not_found" } };
  for (const u of [handle("e"), `f${runId}_`, `f${runId}_zz`, handle("d")]) assert.deepEqual(await friends.findByLink(A.id, u), NO_LINK);
  assert.deepEqual(await friends.findByLink(D.id, handle("a")), { ok: false, error: { code: "username_required" } });
  assert.deepEqual(await friends.findByLink(E.id, handle("a")), OFF);
  await friends.setFindableByName(C.id, true);
  check("with find-by-name off, only the whole username finds them, and a shared link finds the same fields; nobody, no flag, and a prefix find no one");

  // 6. Requests across a mixed-case pair, decline silent, then mutual.
  assert.deepEqual(await friends.actOnFriend(A.id, target("b"), "send"), { ok: true, value: "requested" });
  const [row] = await pairRows();
  assert.deepEqual([row.user_low, row.user_high], [B.id, A.id], "byte order: 'B' sorts before 'a'");
  assert.deepEqual(await friends.actOnFriend(B.id, target("a"), "decline"), { ok: true, value: "none" });
  const a1 = await friends.getFriends(A.id);
  const b1 = await friends.getFriends(B.id);
  assert.deepEqual(a1.ok && a1.value.outgoing.map((p) => p.relation), ["requested"]);
  assert.deepEqual(b1.ok && [b1.value.incoming.length, b1.value.outgoing.length], [0, 0]);
  assert.deepEqual(await friends.actOnFriend(B.id, target("a"), "send"), { ok: true, value: "friends" });
  const a2 = await friends.getFriends(A.id);
  assert.deepEqual(a2.ok && a2.value.friends.map((p) => [p.username, p.name]), [[handle("b"), B.name]]);
  assert.equal((await pairRows()).length, 1);
  check("a request reaches the other person, decline is silent, and sending back after a decline makes friends");

  // 7. Both send at the same moment: one row, friends.
  await Promise.all([friends.actOnFriend(A.id, target("c"), "send"), friends.actOnFriend(C.id, target("a"), "send")]);
  const ac = (await pairRows()).filter((r) => [r.user_low, r.user_high].includes(C.id));
  assert.equal(ac.length, 1);
  assert.equal(ac[0].status, "friends");
  check("two requests sent at the same moment meet on one row and make friends");

  // 7b. The strip (issue 227): the newest friendship first, while the friends list stays by name.
  const aRecent = await friends.getFriends(A.id);
  assert.deepEqual(aRecent.ok && aRecent.value.recent.map((p) => p.username), [handle("c"), handle("b")]);
  assert.deepEqual(aRecent.ok && aRecent.value.friends.map((p) => p.username).sort(), [handle("b"), handle("c")].sort());
  check("the strip shows the newest friendship first");

  // 8. Unfriend from one side removes it for both.
  assert.deepEqual(await friends.actOnFriend(C.id, target("a"), "unfriend"), { ok: true, value: "none" });
  const a3 = await friends.getFriends(A.id);
  const c3 = await friends.getFriends(C.id);
  assert.deepEqual(a3.ok && a3.value.friends.map((p) => p.username), [handle("b")]);
  assert.deepEqual(c3.ok && c3.value.friends, []);
  check("unfriending takes effect for both people");

  // 9. Cancel, and stale answers change nothing.
  await friends.actOnFriend(A.id, target("c"), "send");
  await friends.actOnFriend(A.id, target("c"), "cancel");
  assert.deepEqual(await friends.actOnFriend(C.id, target("a"), "accept"), { ok: true, value: "none" });
  assert.equal((await pairRows()).filter((r) => [r.user_low, r.user_high].includes(C.id)).length, 0);
  check("a cancelled request can't be accepted, and leaves no row");

  // 9b. A decline sticks: cancelling it leaves a withdrawn row, and asking again lands declined.
  await friends.actOnFriend(A.id, target("c"), "send");
  await friends.actOnFriend(C.id, target("a"), "decline");
  assert.deepEqual(await friends.actOnFriend(A.id, target("c"), "cancel"), { ok: true, value: "none" });
  const acRow = async () => (await pairRows()).filter((r) => [r.user_low, r.user_high].includes(C.id));
  assert.deepEqual((await acRow()).map((r) => r.status), ["withdrawn"]);
  const c4 = await friends.getFriends(C.id);
  const a5 = await friends.getFriends(A.id);
  assert.deepEqual(c4.ok && [c4.value.incoming.length, c4.value.outgoing.length], [0, 0]);
  assert.deepEqual(a5.ok && a5.value.outgoing, []);
  assert.deepEqual(await friends.actOnFriend(A.id, target("c"), "send"), { ok: true, value: "requested" });
  assert.deepEqual((await acRow()).map((r) => [r.status, r.requested_by]), [["declined", A.id]]);
  const c5 = await friends.getFriends(C.id);
  assert.deepEqual(c5.ok && c5.value.incoming, []);
  // Withdrawn again, then the one who declined asks: a new request for the other.
  await friends.actOnFriend(A.id, target("c"), "cancel");
  assert.deepEqual(await friends.actOnFriend(C.id, target("a"), "send"), { ok: true, value: "requested" });
  assert.deepEqual((await acRow()).map((r) => [r.status, r.requested_by]), [["pending", C.id]]);
  const a6 = await friends.getFriends(A.id);
  assert.deepEqual(a6.ok && a6.value.incoming.map((p) => p.username), [handle("c")]);
  // The dot on the Friends tab counts the same requests: one waiting for A, none for C, who sent it.
  assert.deepEqual(await friends.countWaitingRequests(A.id), { ok: true, value: 1 });
  assert.deepEqual(await friends.countWaitingRequests(C.id), { ok: true, value: 0 });
  await friends.actOnFriend(A.id, target("c"), "decline");
  assert.deepEqual(await friends.countWaitingRequests(A.id), { ok: true, value: 0 });
  assert.deepEqual(await friends.countWaitingRequests(E.id), OFF);
  check("a cancelled decline stays declined for a new request from the same sender, and the decliner can still ask; the waiting count follows");

  // 9c. A username freed by a rename and claimed by someone else is not acted on from a stale screen.
  const stale = target("b");
  await db.execute(sql`update usernames set username = ${handle("b") + "x"} where user_id = ${B.id}`);
  await db.insert(usernames).values({ userId: D.id, username: handle("b") });
  for (const action of ["send", "cancel", "accept", "decline", "unfriend"] as const) {
    assert.deepEqual(await friends.actOnFriend(A.id, stale, action), { ok: false, error: { code: "person_not_found" } });
  }
  assert.equal((await pairRows()).filter((r) => [r.user_low, r.user_high].includes(D.id)).length, 0, "no row with the new holder");
  const ab = (await pairRows()).filter((r) => [r.user_low, r.user_high].includes(B.id));
  assert.deepEqual(ab.map((r) => r.status), ["friends"], "the old holder's friendship is untouched");
  assert.deepEqual(await friends.actOnFriend(A.id, { username: handle("b"), key: keyOf(D.id) }, "send"), {
    ok: true,
    value: "requested",
  });
  await friends.actOnFriend(A.id, { username: handle("b"), key: keyOf(D.id) }, "cancel");
  await db.execute(sql`delete from usernames where user_id = ${D.id}`);
  await db.execute(sql`update usernames set username = ${handle("b")} where user_id = ${B.id}`);
  check("a stale username and key that no longer match are refused, and nothing is written");

  // 10. Not found, and the database refuses bad rows on its own.
  for (const t of [target("a"), target("e"), { username: "nobody_here_" + runId.slice(0, 4), key: keyOf(B.id) }]) {
    assert.deepEqual(await friends.actOnFriend(A.id, t, "send"), { ok: false, error: { code: "person_not_found" } });
  }
  assert.deepEqual(await friends.actOnFriend(D.id, target("a"), "send"), { ok: false, error: { code: "username_required" } });
  assert.equal(
    await sqlState(() => db.execute(sql`insert into friendships (user_low, user_high, requested_by, status) values (${A.id}, ${B.id}, ${A.id}, 'pending')`)),
    "23514",
  );
  assert.equal(
    await sqlState(() => db.execute(sql`insert into friendships (user_low, user_high, requested_by, status) values (${D.id}, ${C.id}, ${E.id}, 'pending')`)),
    "23514",
  );
  assert.equal(await sqlState(() => db.execute(sql`insert into friend_profiles (user_id, display_name) values (${D.id}, ' x')`)), "23514");
  check("self, no feature, and nobody are not found; the database refuses unordered pairs, strangers, and untrimmed names");

  // 10b. A friend's lists (issue 225). A and B are friends. A and C are not (a declined request). The reads are
  // the app's own, with the TMDB lookup swapped for one that knows no title, so no network is needed.
  const lookups: (string | undefined)[] = [];
  const friendLists = friends.createFriendLists({
    findFriend: friends.findFriend,
    getListRows: (id, status, options) =>
      getListRows(id, status, {
        ...options,
        lookup: async (_refs, context) => {
          lookups.push(context?.country);
          return new Map();
        },
      }),
  });
  const NOBODY = { ok: false, error: { code: "person_not_found" } };
  await db.insert(titleStatus).values([
    { userId: B.id, mediaType: "movie", tmdbId: 603, status: "watchlist" },
    { userId: B.id, mediaType: "movie", tmdbId: 604, status: "seen", rating: 9, review: `${tag} private words`, reviewVisibility: "private" },
    { userId: B.id, mediaType: "tv", tmdbId: 1396, status: "seen", rating: 6.5 },
    { userId: B.id, mediaType: "movie", tmdbId: 605, status: "passed" },
    { userId: B.id, mediaType: "movie", tmdbId: 606, status: "skipped", skipUntil: new Date(Date.now() + 86_400_000) },
    // C's rows, which nobody here may read.
    { userId: C.id, mediaType: "movie", tmdbId: 700, status: "seen", rating: 2, review: `${tag} C's words` },
  ]);
  const seen = await friendLists.getFriendLists(A.id, handle("b"), { sorts: { seen: "rating_asc" } });
  assert.ok(seen.ok, "a friend reads the lists");
  assert.deepEqual(seen.value.friend, { username: handle("b"), key: keyOf(B.id), name: B.name, photo: null, relation: "friends" });
  const ids = (status: "watchlist" | "seen" | "passed") => seen.value.lists[status].rows.map((r) => r.tmdbId);
  assert.deepEqual([ids("watchlist"), ids("seen"), ids("passed")], [[603], [1396, 604], [605]]);
  assert.deepEqual(seen.value.lists.seen.rows.map((r) => r.rating), [6.5, 9], "their ratings, in their rating's order");
  const sent = JSON.stringify(seen.value);
  assert.ok(!sent.includes("private words"), "no review leaves core");
  assert.ok(!sent.includes(B.id), "no account id leaves core");
  // By the rows themselves, not a search of the text: the digits 606 can turn up in a key or a time.
  const everyRow = Object.values(seen.value.lists).flatMap((list) => list.rows);
  assert.deepEqual(everyRow.map((r) => r.tmdbId).sort((a, b) => a - b), [603, 604, 605, 1396], "no skipped title leaves core");
  assert.ok(everyRow.every((r) => r.status !== ("skipped" as string)));
  check("a friend reads the Watchlist, Seen with ratings, and Passed: no reviews, no Skipped titles, no account id");

  // Everyone who is not a friend right now gets the same answer, on a first page and on a later one.
  const refused: [string, string][] = [
    [A.id, handle("c")], // a declined request
    [C.id, handle("a")],
    [C.id, handle("b")], // strangers
    [E.id, handle("b")], // E has no flag: feature_off, checked below
    [A.id, handle("a")], // yourself
    [A.id, handle("e")], // no feature
    [A.id, "nobody_here_" + runId.slice(0, 4)],
  ];
  for (const [who, name] of refused) {
    const want = who === E.id ? OFF : NOBODY;
    assert.deepEqual(await friendLists.getFriendLists(who, name), want, `${who} reading ${name}`);
    assert.deepEqual(await friendLists.getFriendListRows(who, name, "seen", {}), want, `${who} paging ${name}`);
  }
  // A request sent but not accepted shows nothing to either side.
  await db.insert(usernames).values({ userId: D.id, username: handle("d") });
  assert.deepEqual(await friends.actOnFriend(D.id, target("a"), "send"), { ok: true, value: "requested" });
  assert.deepEqual(await friendLists.getFriendLists(D.id, handle("a")), NOBODY);
  assert.deepEqual(await friendLists.getFriendLists(A.id, handle("d")), NOBODY);
  check("a declined request, a pending one, a stranger, yourself, no feature, and nobody read nothing");

  // 10c. Friends' ratings and reviews on a card (issue 229). A and B are friends. B's rows above were written
  // around core, and the reviewed one names 'private', the one value that keeps a review's text from friends.
  const MATRIX = { mediaType: "movie", tmdbId: 604 } as const;
  const ASKED = [
    { mediaType: "movie", tmdbId: 603 }, // B: Watchlist
    MATRIX, // B: Seen, 9, a private review
    { mediaType: "tv", tmdbId: 1396 }, // B: Seen, 6.5, no review
    { mediaType: "movie", tmdbId: 1396 }, // nobody: the same TMDB ID as a series is another title
    { mediaType: "movie", tmdbId: 605 }, // B: Passed
    { mediaType: "movie", tmdbId: 606 }, // B: Skipped
    { mediaType: "movie", tmdbId: 700 }, // C: Seen. C is not A's friend.
  ];
  const onTitles = async (who: string, refs: unknown = ASKED) => friends.getFriendsOnTitles(who, refs);
  const bRated = (review: string | null) => ({ username: handle("b"), name: B.name, photo: null, rating: 9, review });
  assert.deepEqual(await onTitles(A.id), {
    ok: true,
    value: [
      { ...MATRIX, friends: [bRated(null)] },
      { mediaType: "tv", tmdbId: 1396, friends: [{ username: handle("b"), name: B.name, photo: null, rating: 6.5, review: null }] },
    ],
  });
  check("a friend's Seen titles come back with their rating; a 'private' review's text does not; Watchlist, Passed, Skipped, and a non-friend's rows say nothing");

  // A review friends may read: the one core writes for a row that becomes Seen.
  await db.execute(sql`update title_status set review_visibility = 'friends' where user_id = ${B.id} and tmdb_id = 604`);
  const read = await onTitles(A.id);
  assert.deepEqual(read.ok && read.value[0], { ...MATRIX, friends: [bRated(`${tag} private words`)] });
  const answer = JSON.stringify(read);
  assert.ok(!answer.includes(B.id) && !answer.includes(B.email) && !answer.includes(`${tag} C's words`), "no account id, no email, no stranger's review");
  // Friendship is mutual: B reads A's rating the same way, and A's own row is never in A's own answer.
  await db.insert(titleStatus).values({ userId: A.id, mediaType: "movie", tmdbId: 604, status: "seen", rating: 3.5, review: `${tag} A's words`, reviewVisibility: "friends" });
  const mutual = await onTitles(B.id, [MATRIX]);
  assert.deepEqual(mutual.ok && mutual.value, [{ ...MATRIX, friends: [{ username: handle("a"), name: `${tag} Ace`, photo: null, rating: 3.5, review: `${tag} A's words` }] }]);
  const own = await onTitles(A.id, [MATRIX]);
  assert.deepEqual(own.ok && own.value, [{ ...MATRIX, friends: [bRated(`${tag} private words`)] }], "your own row is not among your friends'");
  check("a 'friends' review comes back with its text, both ways, with no account id or email in the answer");

  // Everyone who is not a friend right now reads nothing of anyone's, though the titles are rated.
  assert.deepEqual(await onTitles(C.id), { ok: true, value: [] }); // declined by A, a stranger to B
  assert.deepEqual(await onTitles(D.id), { ok: true, value: [] }); // a request to A that A has not answered
  assert.deepEqual(await onTitles(E.id), OFF); // no feature
  assert.deepEqual(await onTitles(E.id, "not a list"), OFF);
  assert.deepEqual(await onTitles(A.id, [{ mediaType: "movie", tmdbId: 700 }]), { ok: true, value: [] });
  assert.equal((await onTitles(A.id, "not a list")).ok, false);
  check("a declined request, a pending one, and a stranger read nothing; with the flag off the read is refused before its input is looked at");

  // "On my services" is the reader's: A has none, so nothing matches and nothing is looked up, whatever B has.
  await db.insert(userSettings).values({ userId: B.id, country: "DE", providerIds: [8] });
  lookups.length = 0;
  const mine = await friendLists.getFriendLists(A.id, handle("b"), { filters: { onMyServices: true } });
  assert.deepEqual(mine.ok && Object.values(mine.value.lists).map((l) => l.rows.length), [0, 0, 0]);
  assert.deepEqual(lookups, [], "the friend's services and country are never used");
  // The read above made A's settings row, with the defaults.
  await db.execute(sql`update user_settings set country = 'FR', provider_ids = '{337}' where user_id = ${A.id}`);
  await friendLists.getFriendLists(A.id, handle("b"), { filters: { onMyServices: true } });
  assert.deepEqual([...new Set(lookups)], ["FR"], "the lookup is asked about the reader's country");
  check("'on my services' on a friend's list uses the reader's services and country, never the friend's");

  // Unfriending, by either one, and losing the feature, end it at once.
  await friends.actOnFriend(B.id, target("a"), "unfriend");
  assert.deepEqual(await friendLists.getFriendLists(A.id, handle("b")), NOBODY);
  assert.deepEqual(await friendLists.getFriendListRows(A.id, handle("b"), "seen", {}), NOBODY);
  assert.deepEqual(await onTitles(A.id), { ok: true, value: [] }, "an unfriended person's ratings are gone from the next read");
  assert.deepEqual(await onTitles(B.id, [MATRIX]), { ok: true, value: [] }, "for both");
  await friends.actOnFriend(A.id, target("b"), "send");
  assert.deepEqual(await onTitles(B.id, [MATRIX]), { ok: true, value: [] }, "a request not yet accepted reads nothing");
  await friends.actOnFriend(B.id, target("a"), "accept");
  assert.ok((await friendLists.getFriendLists(A.id, handle("b"))).ok, "friends again read again");
  assert.equal(((await onTitles(A.id)) as { value: unknown[] }).value.length, 2, "friends again read ratings again");
  await admin.revokeFlag(FEATURE_FLAGS, "friends", B.email);
  assert.deepEqual(await friendLists.getFriendLists(A.id, handle("b")), NOBODY);
  assert.deepEqual(await onTitles(A.id), { ok: true, value: [] }, "a friend who lost the feature is not read");
  assert.deepEqual(await onTitles(B.id, [MATRIX]), OFF);
  const regrant = await admin.grantFlag(FEATURE_FLAGS, "friends", B.email);
  if (!regrant.ok) throw new Error(`grant failed: ${regrant.reason}`);
  // A friend who gave up their username is still a friend by the row, but nothing names them: not read.
  await db.execute(sql`delete from usernames where user_id = ${B.id}`);
  assert.deepEqual(await onTitles(A.id), { ok: true, value: [] });
  await db.insert(usernames).values({ userId: B.id, username: handle("b") });
  check("unfriending and a revoked grant stop the reads at once: lists, Show more, and ratings on a card alike");

  // 10d. Watch together (issue 285): titles on your Watchlist and a friend's. The app's own store and flag check, with
  // a TMDB lookup that knows no title, so no network is needed. A and B are friends again. A and C are not (A declined
  // A), and D's request to A is pending. B already has 603 on their Watchlist.
  const together = createWatchTogether({
    requireFlag: (u) => requireFlag(u, "friends"),
    isReleased: () => isFlagOn(null, "friends"),
    store: postgresWatchTogetherStore,
    lookup: async () => new Map(),
  });
  const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000);
  await db.insert(titleStatus).values([
    { userId: A.id, mediaType: "movie", tmdbId: 603, status: "watchlist", updatedAt: at(30) },
    { userId: A.id, mediaType: "movie", tmdbId: 801, status: "watchlist", updatedAt: at(10) },
    { userId: A.id, mediaType: "movie", tmdbId: 803, status: "watchlist", updatedAt: at(5) },
    { userId: A.id, mediaType: "movie", tmdbId: 804, status: "watchlist", updatedAt: at(4) },
    { userId: A.id, mediaType: "movie", tmdbId: 805, status: "watchlist", updatedAt: at(3) },
    { userId: A.id, mediaType: "tv", tmdbId: 802, status: "watchlist", updatedAt: at(2) },
    { userId: A.id, mediaType: "movie", tmdbId: 806, status: "skipped", skipUntil: new Date(Date.now() + 86_400_000) },
    { userId: B.id, mediaType: "movie", tmdbId: 801, status: "watchlist" },
    { userId: B.id, mediaType: "movie", tmdbId: 802, status: "watchlist" }, // a movie: not A's series 802
    { userId: B.id, mediaType: "movie", tmdbId: 803, status: "seen", rating: 5 },
    { userId: B.id, mediaType: "movie", tmdbId: 804, status: "skipped", skipUntil: new Date(Date.now() + 86_400_000) },
    { userId: B.id, mediaType: "movie", tmdbId: 806, status: "skipped", skipUntil: new Date(Date.now() + 86_400_000) },
    { userId: C.id, mediaType: "movie", tmdbId: 801, status: "watchlist" },
    { userId: D.id, mediaType: "movie", tmdbId: 805, status: "watchlist" },
    { userId: E.id, mediaType: "movie", tmdbId: 801, status: "watchlist" },
  ]);
  const shared = async (who: string) => {
    const r = await together.getWatchTogether(who);
    if (!r.ok) return r;
    return { ok: true, value: r.value.map((t) => [`${t.mediaType}:${t.tmdbId}`, t.friends.map((f) => f.username)]) };
  };
  const bOnly = [handle("b")];
  assert.deepEqual(await shared(A.id), { ok: true, value: [["movie:801", bOnly], ["movie:603", bOnly]] });
  check("watch together: only a friend's Watchlist counts; their Seen and Skipped, a declined or pending person's Watchlist, and the other media type don't");
  const fromB = await shared(B.id);
  assert.deepEqual(fromB.ok && fromB.value.map(([key, who]) => [key, who]).sort(), [["movie:603", [handle("a")]], ["movie:801", [handle("a")]]]);
  assert.deepEqual(await shared(D.id), { ok: true, value: [] }, "a pending requester reads nothing of A's");
  assert.deepEqual(await shared(C.id), { ok: true, value: [] }, "nor does a declined one");
  assert.deepEqual(await shared(E.id), OFF);
  const shape = await together.getWatchTogether(A.id);
  const text = JSON.stringify(shape);
  assert.ok(!text.includes(B.id) && !text.includes(B.email), "no account id or email in the answer");
  assert.deepEqual(shape.ok && Object.keys(shape.value[0].friends[0]).sort(), ["name", "photo", "username"]);
  check("watch together is mutual, a pending or declined person reads nothing, no flag is refused, and no id or email leaves core");

  // A new friend who shares a title moves it up: most friends first, each row's friends by name.
  assert.deepEqual(await friends.actOnFriend(A.id, target("c"), "send"), { ok: true, value: "friends" });
  // By name: "Bravo …" before "zq… Charlie".
  assert.deepEqual(await shared(A.id), { ok: true, value: [["movie:801", [handle("b"), handle("c")]], ["movie:603", bOnly]] });
  // Most friends beats most recent: 603 (older) gains C and passes 801 (one friend once B leaves 801).
  await db.insert(titleStatus).values({ userId: C.id, mediaType: "movie", tmdbId: 603, status: "watchlist" });
  await db.execute(sql`delete from title_status where user_id = ${B.id} and tmdb_id = 801`);
  const ranked = await shared(A.id);
  assert.deepEqual(ranked.ok && ranked.value.map(([key, who]) => [key, (who as string[]).length]), [["movie:603", 2], ["movie:801", 1]]);
  await friends.actOnFriend(A.id, target("c"), "unfriend");
  assert.deepEqual(await shared(A.id), { ok: true, value: [["movie:603", bOnly]] }, "an unfriend leaves at once");
  check("watch together orders by most friends, then your newest; a row's friends go by name; an unfriend leaves at once");

  // The plan on a big Watchlist: A gets 2,000 more Watchlist rows, B shares 500 of them.
  const many = Array.from({ length: 2000 }, (_, i) => 900_000 + i);
  await db.insert(titleStatus).values(many.map((tmdbId) => ({ userId: A.id, mediaType: "movie" as const, tmdbId, status: "watchlist" as const })));
  await db.insert(titleStatus).values(many.slice(0, 500).map((tmdbId) => ({ userId: B.id, mediaType: "movie" as const, tmdbId, status: "watchlist" as const })));
  await db.execute(sql`analyze title_status`);
  const big = await together.getWatchTogether(A.id);
  assert.equal(big.ok && big.value.length, MAX_SHARED_TITLES, "capped by title");
  const started = performance.now();
  await together.getWatchTogether(A.id);
  const ms = Math.round(performance.now() - started);
  if (process.env.SHOW_PLAN) {
    // The statement the store runs, under EXPLAIN ANALYZE (for the PR, not a check).
    const plan = await db.execute<{ "QUERY PLAN": string }>(
      sql`explain analyze ${sharedWatchlistQuery(A.id, await isFlagOn(null, "friends"), MAX_SHARED_TITLES)}`,
    );
    console.log(plan.rows.map((r) => r["QUERY PLAN"]).join("\n"));
  }
  await db.execute(sql`delete from title_status where user_id in (${A.id}, ${B.id}) and tmdb_id >= 900000`);
  check(`watch together on a 2,000-title Watchlist with 500 shared: capped at ${MAX_SHARED_TITLES} titles, ${ms} ms`);

  // 11. A deleted account takes its rows with it.
  await db.delete(users).where(inArray(users.id, [B.id]));
  const a4 = await friends.getFriends(A.id);
  assert.deepEqual(a4.ok && a4.value.friends, []);
  assert.equal((await pairRows()).filter((r) => [r.user_low, r.user_high].includes(B.id)).length, 0);
  check("deleting an account deletes its friendships");
} finally {
  await db.delete(users).where(inArray(users.id, ALL.map((u) => u.id)));
}
console.log(`All ${checks} checks passed. Test users deleted.`);
