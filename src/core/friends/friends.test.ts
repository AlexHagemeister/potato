import { beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { friendProfiles, friendships, profilePhotos, titleStatus, usernames, users } from "@/db/schema";
import { emptyDatabase } from "@/db/test-database";
import type { NotificationEvent } from "../notifications/rule";
import { createFriends, friendEvent, type FriendStore, type PairRow, type Person } from "./friends";
import { createFriendsOnTitles } from "./on-title";
import { createPostgresFriendRatingStore, createPostgresFriendStore } from "./postgres";
import { RECENT_FRIENDS_MAX } from "./rule";

// The rules run on the real store (postgres.ts) and a real Postgres in this process (src/db/test-database.ts), since
// many of them live in its SQL. Two people acting at the same moment is checked by scripts/friends-integration.ts.

/** Person.key for an account id, as postgres.ts makes it. */
const keyFor = (id: string) => createHash("md5").update(id).digest("hex");

interface User {
  id: string;
  googleName: string;
  username?: string;
  findable?: boolean;
  photo?: string;
}

beforeAll(emptyDatabase, 60_000);

/** An empty database with these accounts in it. */
async function databaseWith(people: User[]): Promise<Db> {
  const db = await emptyDatabase();
  await db.insert(users).values(people.map((u) => ({ id: u.id, name: u.googleName, email: `${u.id}@example.com` })));
  await db.insert(usernames).values(people.flatMap((u) => (u.username ? [{ userId: u.id, username: u.username }] : [])));
  for (const u of people) {
    if (u.findable === false) await db.insert(friendProfiles).values({ userId: u.id, findableByName: false });
    if (u.photo) await db.insert(profilePhotos).values({ userId: u.id, photoId: u.photo, pathname: `photos/${u.photo}` });
  }
  return db;
}

/** The status of every row in friendships. */
const statuses = async (db: Db) => (await db.select({ status: friendships.status }).from(friendships)).map((r) => r.status);

/** Moves every friendships row a minute into the past, so what comes next is newer. Two actions here can share a millisecond. */
const minutePasses = (db: Db) => db.update(friendships).set({ updatedAt: sql`${friendships.updatedAt} - interval '1 minute'` });

/** A store that must not be reached. */
const noStore = new Proxy({} as FriendStore, {
  get(_target, name) {
    throw new Error(`the store was asked: ${String(name)}`);
  },
});

/** Blake's profile photo id (core/photos). Everyone else has none. */
const B_PHOTO = "0b".repeat(16);

const USERS: User[] = [
  { id: "a", googleName: "Alex Hagemeister", username: "alex" },
  { id: "b", googleName: "Blake Moss", username: "potato_lord", photo: B_PHOTO },
  { id: "c", googleName: "Casey Alexander", username: "casey" },
  { id: "d", googleName: "Dana Private", username: "dana_x", findable: false },
  { id: "e", googleName: "Eve No Username" },
];

/** The target an action sends for the person who holds `username` in USERS. */
function to(username: string) {
  const u = USERS.find((x) => x.username === username);
  if (!u) throw new Error(`no test user ${username}`);
  return { username, key: keyFor(u.id) };
}

async function setup() {
  const db = await databaseWith(USERS);
  const told: NotificationEvent[] = [];
  const friends = createFriends({
    store: createPostgresFriendStore(() => db),
    notify: async (event) => {
      told.push(event);
    },
  });
  return { db, friends, told };
}

const names = (r: { ok: boolean; value?: unknown }) => (r.ok ? (r.value as { username: string }[]).map((p) => p.username) : r);

describe("search", () => {
  test("matches the start of any word of a name, or the start of a username, in any case", async () => {
    const { friends } = await setup();
    expect(names(await friends.searchPeople("a", "bla"))).toEqual(["potato_lord"]);
    expect(names(await friends.searchPeople("a", "MOSS"))).toEqual(["potato_lord"]);
    expect(names(await friends.searchPeople("a", "pot"))).toEqual(["potato_lord"]);
    expect(names(await friends.searchPeople("a", "@potato"))).toEqual(["potato_lord"]);
    // "oss" is inside a word, not at its start.
    expect(names(await friends.searchPeople("a", "oss"))).toEqual([]);
  });
  test("a word can start after a hyphen or other mark, not only a space", async () => {
    const { friends } = await setup();
    await friends.setDisplayName("b", "Blake Moss-Potts (Bee)");
    expect(names(await friends.searchPeople("a", "potts"))).toEqual(["potato_lord"]);
    expect(names(await friends.searchPeople("a", "bee"))).toEqual(["potato_lord"]);
    expect(names(await friends.searchPeople("a", "otts"))).toEqual([]);
  });
  test("never finds yourself, or someone without a username", async () => {
    const { friends } = await setup();
    expect(names(await friends.searchPeople("c", "alex"))).toEqual(["alex"]);
    expect(names(await friends.searchPeople("a", "alex"))).toEqual(["casey"]);
    expect(names(await friends.searchPeople("a", "eve"))).toEqual([]);
  });
  test("with find-by-name off, only the whole username finds them", async () => {
    const { friends } = await setup();
    expect(names(await friends.searchPeople("a", "dana"))).toEqual([]);
    expect(names(await friends.searchPeople("a", "dana_"))).toEqual([]);
    expect(names(await friends.searchPeople("a", "dana_x"))).toEqual(["dana_x"]);
    expect(names(await friends.searchPeople("a", "@Dana_X"))).toEqual(["dana_x"]);
  });
  test("an exact username comes first, then username starts, then name starts", async () => {
    const { friends } = await setup();
    // "alex" is a's username and the start of Casey Alexander's last name.
    expect(names(await friends.searchPeople("b", "alex"))).toEqual(["alex", "casey"]);
    // By name alone these three would come the other way round.
    await friends.setDisplayName("c", "Pot Roast");
    await friends.setDisplayName("d", "Abe Potts");
    await friends.setFindableByName("d", true);
    expect(names(await friends.searchPeople("a", "pot"))).toEqual(["potato_lord", "casey", "dana_x"]);
  });
  test("% and _ in a query match only themselves", async () => {
    const { friends } = await setup();
    expect(names(await friends.searchPeople("a", "c_sey"))).toEqual([]);
    expect(names(await friends.searchPeople("a", "bla%"))).toEqual([]);
  });
  test("the store returns no more people than asked for", async () => {
    const { db } = await setup();
    // Asked directly: core cuts the answer to SEARCH_MAX_RESULTS again.
    const found = await createPostgresFriendStore(() => db).search("b", { text: "alex", exactUsername: "alex", usernameLike: true }, 1);
    expect(found.map((p) => p.username)).toEqual(["alex"]);
  });
  test("shows each person's relation to you", async () => {
    const { friends } = await setup();
    await friends.act("a", to("potato_lord"), "send");
    const r = await friends.searchPeople("a", "blake");
    expect(r).toEqual({ ok: true, value: [{ ...to("potato_lord"), name: "Blake Moss", photo: B_PHOTO, relation: "requested" }] });
    const back = await friends.searchPeople("b", "alex");
    expect(back.ok && back.value[0]).toEqual({ ...to("alex"), name: "Alex Hagemeister", photo: null, relation: "incoming" });
  });
  test("needs a username of your own, and a valid query", async () => {
    const { friends } = await setup();
    expect(await friends.searchPeople("e", "alex")).toEqual({ ok: false, error: { code: "username_required" } });
    // Refused before the store is asked.
    const unread = createFriends({ store: noStore, notify: async () => {} });
    expect((await unread.searchPeople("a", "x")).ok).toBe(false);
  });
});

describe("requests", () => {
  test("send, then accept: both are friends and see each other", async () => {
    const { friends } = await setup();
    expect(await friends.act("a", to("potato_lord"), "send")).toEqual({ ok: true, value: "requested" });
    const b = await friends.getFriends("b");
    expect(b.ok && b.value.incoming.map((p) => p.username)).toEqual(["alex"]);
    expect(await friends.act("b", to("alex"), "accept")).toEqual({ ok: true, value: "friends" });
    const a = await friends.getFriends("a");
    const b2 = await friends.getFriends("b");
    expect(a.ok && a.value.friends.map((p) => p.username)).toEqual(["potato_lord"]);
    expect(b2.ok && b2.value.friends.map((p) => p.username)).toEqual(["alex"]);
    expect(a.ok && [a.value.incoming, a.value.outgoing]).toEqual([[], []]);
  });
  test("decline is silent: the sender still sees requested, the decliner sees nothing", async () => {
    const { friends } = await setup();
    await friends.act("a", to("potato_lord"), "send");
    expect(await friends.act("b", to("alex"), "decline")).toEqual({ ok: true, value: "none" });
    const a = await friends.getFriends("a");
    const b = await friends.getFriends("b");
    expect(a.ok && a.value.outgoing.map((p) => [p.username, p.relation])).toEqual([["potato_lord", "requested"]]);
    expect(b.ok && [b.value.incoming, b.value.outgoing, b.value.friends]).toEqual([[], [], []]);
    // Sending again changes nothing for the sender.
    expect(await friends.act("a", to("potato_lord"), "send")).toEqual({ ok: true, value: "requested" });
    const b2 = await friends.getFriends("b");
    expect(b2.ok && b2.value.incoming).toEqual([]);
  });
  test("sending to someone whose request you declined makes you friends", async () => {
    const { friends } = await setup();
    await friends.act("a", to("potato_lord"), "send");
    await friends.act("b", to("alex"), "decline");
    expect(await friends.act("b", to("alex"), "send")).toEqual({ ok: true, value: "friends" });
  });
  test("two people who send each other a request become friends", async () => {
    const { friends } = await setup();
    await friends.act("a", to("potato_lord"), "send");
    expect(await friends.act("b", to("alex"), "send")).toEqual({ ok: true, value: "friends" });
  });
  test("cancel removes the request for both, and either can ask again", async () => {
    const { friends, db } = await setup();
    await friends.act("a", to("potato_lord"), "send");
    expect(await friends.act("a", to("potato_lord"), "cancel")).toEqual({ ok: true, value: "none" });
    expect(await statuses(db)).toEqual([]);
    expect(await friends.act("b", to("alex"), "send")).toEqual({ ok: true, value: "requested" });
  });
  test("a decline sticks: cancelling it and asking again never reaches them", async () => {
    const { friends, db } = await setup();
    await friends.act("a", to("potato_lord"), "send");
    await friends.act("b", to("alex"), "decline");
    expect(await friends.act("a", to("potato_lord"), "cancel")).toEqual({ ok: true, value: "none" });
    // Withdrawn: nobody sees anything.
    expect(await statuses(db)).toEqual(["withdrawn"]);
    // Nor can either read the other's lists.
    expect((await friends.findFriend("a", "potato_lord")).ok).toBe(false);
    expect((await friends.findFriend("b", "alex")).ok).toBe(false);
    const a = await friends.getFriends("a");
    expect(a.ok && [a.value.incoming, a.value.outgoing, a.value.friends]).toEqual([[], [], []]);
    const b = await friends.getFriends("b");
    expect(b.ok && [b.value.incoming, b.value.outgoing, b.value.friends]).toEqual([[], [], []]);
    // Asking again: the sender sees requested, the decliner still sees nothing.
    expect(await friends.act("a", to("potato_lord"), "send")).toEqual({ ok: true, value: "requested" });
    const b2 = await friends.getFriends("b");
    expect(b2.ok && b2.value.incoming).toEqual([]);
    expect(await statuses(db)).toEqual(["declined"]);
  });
  test("after a withdrawn decline, the one who declined can still ask, and that is a new request", async () => {
    const { friends } = await setup();
    await friends.act("a", to("potato_lord"), "send");
    await friends.act("b", to("alex"), "decline");
    await friends.act("a", to("potato_lord"), "cancel");
    expect(await friends.act("b", to("alex"), "send")).toEqual({ ok: true, value: "requested" });
    const a = await friends.getFriends("a");
    expect(a.ok && a.value.incoming.map((p) => p.username)).toEqual(["potato_lord"]);
    expect(await friends.act("a", to("potato_lord"), "accept")).toEqual({ ok: true, value: "friends" });
  });
  test("a withdrawn row answers no other action", async () => {
    const { friends } = await setup();
    await friends.act("a", to("potato_lord"), "send");
    await friends.act("b", to("alex"), "decline");
    await friends.act("a", to("potato_lord"), "cancel");
    for (const action of ["cancel", "accept", "decline", "unfriend"] as const) {
      expect(await friends.act("a", to("potato_lord"), action)).toEqual({ ok: true, value: "none" });
      expect(await friends.act("b", to("alex"), action)).toEqual({ ok: true, value: "none" });
    }
  });
  test("unfriend is for both, leaves nothing, and either can ask again", async () => {
    const { friends, db } = await setup();
    await friends.act("a", to("potato_lord"), "send");
    await friends.act("b", to("alex"), "accept");
    expect(await friends.act("b", to("alex"), "unfriend")).toEqual({ ok: true, value: "none" });
    expect(await statuses(db)).toEqual([]);
    const a = await friends.getFriends("a");
    expect(a.ok && a.value.friends).toEqual([]);
    expect(await friends.act("a", to("potato_lord"), "send")).toEqual({ ok: true, value: "requested" });
  });
  test("an action that no longer applies changes nothing and says where things stand", async () => {
    const { friends } = await setup();
    // Accepting a request that was cancelled.
    await friends.act("a", to("potato_lord"), "send");
    await friends.act("a", to("potato_lord"), "cancel");
    expect(await friends.act("b", to("alex"), "accept")).toEqual({ ok: true, value: "none" });
    // You can't accept or decline your own request, or cancel theirs.
    await friends.act("a", to("potato_lord"), "send");
    expect(await friends.act("a", to("potato_lord"), "accept")).toEqual({ ok: true, value: "requested" });
    expect(await friends.act("b", to("alex"), "cancel")).toEqual({ ok: true, value: "incoming" });
    // Unfriending someone who isn't a friend.
    expect(await friends.act("b", to("alex"), "unfriend")).toEqual({ ok: true, value: "incoming" });
    // Sending to a friend keeps you friends.
    await friends.act("b", to("alex"), "accept");
    expect(await friends.act("a", to("potato_lord"), "send")).toEqual({ ok: true, value: "friends" });
  });
  test("a request is answered only by the one who got it, and only while it waits", async () => {
    const { friends, db } = await setup();
    await friends.act("a", to("potato_lord"), "send");
    await friends.act("a", to("potato_lord"), "decline");
    expect(await statuses(db)).toEqual(["pending"]);
    await friends.act("b", to("alex"), "decline");
    // Once declined, the one who declined can neither accept it nor take it back.
    for (const action of ["accept", "cancel"] as const) {
      await friends.act("b", to("alex"), action);
      expect(await statuses(db)).toEqual(["declined"]);
    }
  });
  test("declining a friend changes nothing", async () => {
    const { friends, db } = await setup();
    await friends.act("a", to("potato_lord"), "send");
    await friends.act("b", to("alex"), "accept");
    await friends.act("b", to("alex"), "decline");
    expect(await statuses(db)).toEqual(["friends"]);
  });
  test("nobody, yourself, or a malformed target is person_not_found", async () => {
    const { friends } = await setup();
    const key = to("potato_lord").key;
    const targets: unknown[] = [
      { username: "nobody", key },
      to("alex"),
      { username: "", key },
      { username: "POTATO_LORD", key },
      { username: "a".repeat(41), key },
      { username: "potato_lord", key: key.toUpperCase() },
      { username: "potato_lord", key: key.slice(1) },
      { username: "potato_lord" },
      "potato_lord",
      5,
      null,
    ];
    for (const target of targets) {
      expect(await friends.act("a", target, "send")).toEqual({ ok: false, error: { code: "person_not_found" } });
    }
  });
  test("a username that now belongs to someone else is not acted on from a stale screen", async () => {
    const { friends, db } = await setup();
    const stale = to("potato_lord");
    // Blake renames, and Casey takes the old username.
    await db.update(usernames).set({ username: "blake_new" }).where(eq(usernames.userId, "b"));
    await db.update(usernames).set({ username: "potato_lord" }).where(eq(usernames.userId, "c"));
    for (const action of ["send", "cancel", "accept", "decline", "unfriend"] as const) {
      expect(await friends.act("a", stale, action)).toEqual({ ok: false, error: { code: "person_not_found" } });
    }
    expect(await statuses(db)).toEqual([]);
    // The fresh target for Casey works.
    expect(await friends.act("a", { username: "potato_lord", key: to("casey").key }, "send")).toEqual({ ok: true, value: "requested" });
  });
  test("an unknown action is refused, not thrown", async () => {
    const { friends, db } = await setup();
    for (const action of ["befriend", "", null, 3]) {
      expect(await friends.act("a", to("potato_lord"), action)).toEqual({ ok: false, error: { code: "invalid_friend_action" } });
    }
    expect(await statuses(db)).toEqual([]);
  });
  test("sending needs a username of your own; answering does not reach that check", async () => {
    const { friends } = await setup();
    expect(await friends.act("e", to("alex"), "send")).toEqual({ ok: false, error: { code: "username_required" } });
  });
  test("lists: incoming and outgoing newest first, friends by name", async () => {
    const { friends, db } = await setup();
    await friends.act("b", to("alex"), "send");
    await minutePasses(db);
    await friends.act("c", to("alex"), "send");
    await friends.act("a", to("dana_x"), "send");
    const a = await friends.getFriends("a");
    expect(a.ok && a.value.incoming.map((p) => p.username)).toEqual(["casey", "potato_lord"]);
    expect(a.ok && a.value.outgoing.map((p) => p.username)).toEqual(["dana_x"]);
    await friends.act("a", to("casey"), "accept");
    await friends.act("a", to("potato_lord"), "accept");
    const a2 = await friends.getFriends("a");
    expect(a2.ok && a2.value.friends.map((p) => p.name)).toEqual(["Blake Moss", "Casey Alexander"]);
  });
});

describe("waiting requests: the dot on the Friends tab", () => {
  test("counts only requests sent to you, the same people the screen lists as incoming", async () => {
    const { friends } = await setup();
    expect(await friends.countWaitingRequests("a")).toEqual({ ok: true, value: 0 });
    await friends.act("b", to("alex"), "send");
    await friends.act("c", to("alex"), "send");
    // Your own request out is not waiting for you.
    await friends.act("a", to("dana_x"), "send");
    expect(await friends.countWaitingRequests("a")).toEqual({ ok: true, value: 2 });
    const overview = await friends.getFriends("a");
    expect(overview.ok && overview.value.incoming.length).toBe(2);
    // The sender sees nothing waiting.
    expect(await friends.countWaitingRequests("b")).toEqual({ ok: true, value: 0 });
  });

  test("accepting, declining, or the sender cancelling takes a request off the count", async () => {
    const { friends } = await setup();
    await friends.act("b", to("alex"), "send");
    await friends.act("c", to("alex"), "send");
    await friends.act("d", to("alex"), "send");
    expect(await friends.countWaitingRequests("a")).toEqual({ ok: true, value: 3 });
    await friends.act("a", to("potato_lord"), "accept");
    await friends.act("a", to("casey"), "decline");
    await friends.act("d", to("alex"), "cancel");
    expect(await friends.countWaitingRequests("a")).toEqual({ ok: true, value: 0 });
  });

});

describe("what the other person is told (issue 369)", () => {
  test("a request tells them once, and sending it again does not", async () => {
    const { friends, told } = await setup();
    await friends.act("a", to("potato_lord"), "send");
    await friends.act("a", to("potato_lord"), "send");
    expect(told).toEqual([{ kind: "friend_request", to: "b", from: "a" }]);
  });
  test("an accept tells the one who asked, and accepting again does not", async () => {
    const { friends, told } = await setup();
    await friends.act("a", to("potato_lord"), "send");
    await friends.act("b", to("alex"), "accept");
    await friends.act("b", to("alex"), "accept");
    expect(told.slice(1)).toEqual([{ kind: "friend_accepted", to: "a", from: "b" }]);
  });
  test("a send that meets their request, declined or not, is an accept", async () => {
    for (const first of [null, "decline"] as const) {
      const { friends, told } = await setup();
      await friends.act("a", to("potato_lord"), "send");
      if (first) await friends.act("b", to("alex"), first);
      await friends.act("b", to("alex"), "send");
      expect(told.slice(1)).toEqual([{ kind: "friend_accepted", to: "a", from: "b" }]);
    }
  });
  test("a decline, a cancel, and an unfriend are silent", async () => {
    const { friends, told } = await setup();
    await friends.act("a", to("potato_lord"), "send");
    await friends.act("b", to("alex"), "decline");
    await friends.act("a", to("potato_lord"), "cancel");
    await friends.act("c", to("alex"), "send");
    await friends.act("a", to("casey"), "accept");
    told.length = 0;
    await friends.act("a", to("casey"), "unfriend");
    expect(told).toEqual([]);
  });
  test("asking again after a decline tells nobody, taken back or not", async () => {
    const { friends, told } = await setup();
    await friends.act("a", to("potato_lord"), "send");
    await friends.act("b", to("alex"), "decline");
    told.length = 0;
    await friends.act("a", to("potato_lord"), "send");
    await friends.act("a", to("potato_lord"), "cancel");
    await friends.act("a", to("potato_lord"), "send");
    expect(told).toEqual([]);
  });
  test("two actions at once, where the row before is a stale snapshot", () => {
    const mine = (status: PairRow["status"]) => ({ status, requestedByMe: true });
    const theirs = (status: PairRow["status"]) => ({ status, requestedByMe: false });
    // My repeated send overlaps their accept: they are not told I accepted anything.
    for (const before of [null, mine("pending")]) expect(friendEvent("a", { before, row: mine("friends"), otherId: "b" })).toBeNull();
    // My send overlaps their cancel: it is a new request.
    expect(friendEvent("a", { before: theirs("pending"), row: mine("pending"), otherId: "b" })).toEqual({ kind: "friend_request", to: "b", from: "a" });
    // Our requests cross: the second one in is the accept.
    expect(friendEvent("a", { before: null, row: theirs("friends"), otherId: "b" })).toEqual({ kind: "friend_accepted", to: "b", from: "a" });
  });
  test("a refused action tells nobody, and the caller can put the telling off", async () => {
    const { friends, told } = await setup();
    await friends.act("e", to("alex"), "send");
    await friends.act("a", { ...to("casey"), key: "0".repeat(32) }, "send");
    expect(told).toEqual([]);
    let later: (() => Promise<void>) | null = null;
    await friends.act("a", to("casey"), "send", { defer: (work) => void (later = work) });
    expect(told).toEqual([]);
    await later!();
    expect(told).toHaveLength(1);
  });
});

describe("the strip of newest friends (issue 227)", () => {
  /** You ("me") and `n` others, named so that by name they sort the other way from how they were added. */
  async function crowd(n: number) {
    const others: User[] = Array.from({ length: n }, (_, i) => ({ id: `p${i}`, googleName: `Pal ${String.fromCharCode(122 - i)}`, username: `pal_${i}` }));
    const people: User[] = [{ id: "me", googleName: "Me Myself", username: "me_myself" }, ...others];
    const db = await databaseWith(people);
    const friends = createFriends({ store: createPostgresFriendStore(() => db), notify: async () => {} });
    /** Makes "me" and the i-th other friends, in the order called. */
    async function befriend(i: number) {
      await minutePasses(db);
      const other = others[i];
      await friends.act(other.id, { username: "me_myself", key: keyFor("me") }, "send");
      await friends.act("me", { username: other.username!, key: keyFor(other.id) }, "accept");
    }
    return { friends, befriend, db };
  }
  const recentOf = async (friends: Awaited<ReturnType<typeof crowd>>["friends"]) => {
    const r = await friends.getFriends("me");
    if (!r.ok) throw new Error(r.error.code);
    return r.value;
  };

  test("five friends: all of them, newest friendship first, while All stays by name", async () => {
    const { friends, befriend } = await crowd(5);
    for (const i of [0, 1, 2, 3, 4]) await befriend(i);
    const o = await recentOf(friends);
    expect(o.recent.map((p) => p.username)).toEqual(["pal_4", "pal_3", "pal_2", "pal_1", "pal_0"]);
    expect(o.friends.map((p) => p.name)).toEqual(["Pal v", "Pal w", "Pal x", "Pal y", "Pal z"]);
  });
  test("more than five: the five newest, and the strip is the same people as in All", async () => {
    const { friends, befriend } = await crowd(8);
    for (const i of [3, 0, 7, 5, 1, 6, 2, 4]) await befriend(i);
    const o = await recentOf(friends);
    expect(RECENT_FRIENDS_MAX).toBe(5);
    expect(o.recent.map((p) => p.username)).toEqual(["pal_4", "pal_2", "pal_6", "pal_1", "pal_5"]);
    expect(o.friends).toHaveLength(8);
    for (const p of o.recent) expect(o.friends).toContainEqual(p);
  });
  test.each(["accept", "send"] as const)("a friendship is as new as the %s that made it, not the request", async (answer) => {
    const { friends, db } = await crowd(2);
    const me = { username: "me_myself", key: keyFor("me") };
    for (const id of ["p0", "p1"]) {
      await friends.act(id, me, "send");
      await minutePasses(db);
    }
    // Answered in the other order.
    for (const i of [1, 0]) {
      await friends.act("me", { username: `pal_${i}`, key: keyFor(`p${i}`) }, answer);
      await minutePasses(db);
    }
    expect((await recentOf(friends)).recent.map((p) => p.username)).toEqual(["pal_0", "pal_1"]);
  });
  test("friendships made in the same moment go by name, the same on every read", async () => {
    const { friends, befriend, db } = await crowd(3);
    for (const i of [0, 1, 2]) await befriend(i);
    await db.update(friendships).set({ updatedAt: new Date(1_000_000) });
    expect((await recentOf(friends)).recent.map((p) => p.name)).toEqual(["Pal x", "Pal y", "Pal z"]);
  });
  test("a pending request or a declined one is not a friend, and an unfriend leaves the strip", async () => {
    const { friends, befriend } = await crowd(3);
    await befriend(0);
    await befriend(1);
    await friends.act("p2", { username: "me_myself", key: keyFor("me") }, "send");
    expect((await recentOf(friends)).recent.map((p) => p.username)).toEqual(["pal_1", "pal_0"]);
    await friends.act("me", { username: "pal_1", key: keyFor("p1") }, "unfriend");
    expect((await recentOf(friends)).recent.map((p) => p.username)).toEqual(["pal_0"]);
  });
});

describe("your name and findability", () => {
  test("the display name starts as the Google name, can change, and can go back", async () => {
    const { friends } = await setup();
    expect(await friends.getFriendSettings("a")).toEqual({
      ok: true,
      value: { username: "alex", displayName: "Alex Hagemeister", googleName: "Alex Hagemeister", customName: false, findableByName: true, photo: null },
    });
    const changed = await friends.setDisplayName("a", "  Al  H ");
    expect(changed.ok && [changed.value.displayName, changed.value.customName]).toEqual(["Al H", true]);
    // Others find the new name, not the old one.
    expect(names(await friends.searchPeople("b", "al h"))).toEqual(["alex"]);
    expect(names(await friends.searchPeople("b", "hagem"))).toEqual([]);
    const back = await friends.setDisplayName("a", null);
    expect(back.ok && [back.value.displayName, back.value.customName]).toEqual(["Alex Hagemeister", false]);
  });
  test("a bad name is refused with its reason and nothing is saved", async () => {
    const { friends } = await setup();
    expect(await friends.setDisplayName("a", "  ")).toEqual({ ok: false, error: { code: "invalid_display_name", reason: "empty" } });
    expect(await friends.setDisplayName("a", 5)).toEqual({ ok: false, error: { code: "invalid_display_name", reason: "not_text" } });
    const after = await friends.getFriendSettings("a");
    expect(after.ok && after.value.customName).toBe(false);
  });
  test("turning find-by-name off hides you from name search and keeps exact username", async () => {
    const { friends } = await setup();
    expect((await friends.setFindableByName("b", false)).ok).toBe(true);
    expect(names(await friends.searchPeople("a", "blake"))).toEqual([]);
    expect(names(await friends.searchPeople("a", "potato_lord"))).toEqual(["potato_lord"]);
    expect(await friends.setFindableByName("b", "no")).toEqual({ ok: false, error: { code: "invalid_findable" } });
  });
  test("an id with no user is unknown_user", async () => {
    const { friends } = await setup();
    expect(await friends.getFriendSettings("ghost")).toEqual({ ok: false, error: { code: "unknown_user" } });
    expect(await friends.setDisplayName("ghost", "Ghost")).toEqual({ ok: false, error: { code: "unknown_user" } });
  });
});

describe("findFriend", () => {
  const NOBODY = { ok: false, error: { code: "person_not_found" } } as const;
  test("knows a person only while the two are friends, and says so the same way for everyone else", async () => {
    const { friends } = await setup();
    expect(await friends.findFriend("a", "potato_lord")).toEqual(NOBODY);
    await friends.act("a", to("potato_lord"), "send");
    // A request that is not accepted: not for the sender, not for the one who got it.
    expect(await friends.findFriend("a", "potato_lord")).toEqual(NOBODY);
    expect(await friends.findFriend("b", "alex")).toEqual(NOBODY);
    await friends.act("b", to("alex"), "accept");
    expect(await friends.findFriend("a", "potato_lord")).toEqual({
      ok: true,
      value: { id: "b", person: { username: "potato_lord", key: keyFor("b"), name: "Blake Moss", photo: B_PHOTO, relation: "friends" } },
    });
    const back = await friends.findFriend("b", "alex");
    expect(back.ok && back.value.id).toBe("a");
    // A third person is nobody's friend here.
    expect(await friends.findFriend("c", "alex")).toEqual(NOBODY);
    await friends.act("b", to("alex"), "unfriend");
    expect(await friends.findFriend("a", "potato_lord")).toEqual(NOBODY);
    expect(await friends.findFriend("b", "alex")).toEqual(NOBODY);
  });
  test("a declined request, yourself, an unknown name, and input that is no username are all nobody", async () => {
    const { friends } = await setup();
    await friends.act("a", to("casey"), "send");
    await friends.act("c", to("alex"), "decline");
    expect(await friends.findFriend("a", "casey")).toEqual(NOBODY);
    expect(await friends.findFriend("c", "alex")).toEqual(NOBODY);
    for (const name of ["alex", "nobody", "Potato_Lord", "", "a b", "%", null, 7, { username: "casey" }]) {
      expect(await friends.findFriend("a", name)).toEqual(NOBODY);
    }
  });
});

describe("findByLink (a shared link, issue 226)", () => {
  const NOBODY = { ok: false, error: { code: "person_not_found" } } as const;
  /** What an exact-username search shows for this username, or null. */
  async function searchFor(friends: Awaited<ReturnType<typeof setup>>["friends"], me: string, username: string) {
    const r = await friends.searchPeople(me, username);
    return r.ok ? (r.value.find((p) => p.username === username) ?? null) : r;
  }

  test("finds a stranger with exactly the fields an exact-username search shows", async () => {
    const { friends } = await setup();
    const linked = await friends.findByLink("a", "potato_lord");
    expect(linked).toEqual({ ok: true, value: { kind: "person", person: { ...to("potato_lord"), name: "Blake Moss", photo: B_PHOTO, relation: "none" } } });
    expect(linked.ok && linked.value.kind === "person" && linked.value.person).toEqual((await searchFor(friends, "a", "potato_lord")) as Person);
  });
  test("finds someone with find-by-name off, as their exact username does", async () => {
    const { friends } = await setup();
    expect(await friends.findByLink("a", "dana_x")).toEqual({
      ok: true,
      value: { kind: "person", person: { ...to("dana_x"), name: "Dana Private", photo: null, relation: "none" } },
    });
  });
  test("carries each relation: requested, incoming, friends, and a declined request reads the same as for search", async () => {
    const { friends } = await setup();
    await friends.act("a", to("potato_lord"), "send");
    const rel = async (me: string, u: string) => {
      const r = await friends.findByLink(me, u);
      return r.ok && r.value.kind === "person" ? r.value.person.relation : r;
    };
    expect(await rel("a", "potato_lord")).toBe("requested");
    expect(await rel("b", "alex")).toBe("incoming");
    await friends.act("b", to("alex"), "decline");
    // Declining is silent: the sender still sees requested, the decliner sees nothing.
    expect(await rel("a", "potato_lord")).toBe("requested");
    expect(await rel("b", "alex")).toBe("none");
    await friends.act("b", to("alex"), "send");
    expect(await rel("a", "potato_lord")).toBe("friends");
    expect(await rel("b", "alex")).toBe("friends");
  });
  test("your own username is yourself, with your own name and nothing else", async () => {
    const { friends } = await setup();
    await friends.setDisplayName("a", "Al");
    expect(await friends.findByLink("a", "alex")).toEqual({ ok: true, value: { kind: "self", username: "alex", name: "Al", photo: null } });
  });
  test("nobody, no username, a name that only starts the same, and non-usernames are all the same nobody", async () => {
    const { friends } = await setup();
    for (const u of ["nobody_here", "potato", "casey_", "Potato_Lord", "@casey", "a b", "", 42, null, undefined, "x".repeat(41)]) {
      expect(await friends.findByLink("a", u)).toEqual(NOBODY);
    }
  });
  test("you need a username of your own, as for a search", async () => {
    const { friends } = await setup();
    expect(await friends.findByLink("e", "alex")).toEqual({ ok: false, error: { code: "username_required" } });
  });
});

describe("a friend's review on a title (issue 229)", () => {
  test("a private review's text is never returned, a friends one is, and the rating shows either way", async () => {
    const { db, friends } = await setup();
    await friends.act("a", to("potato_lord"), "send");
    await friends.act("b", to("alex"), "accept");
    const seen = { userId: "b", mediaType: "movie", status: "seen", rating: 9 } as const;
    await db.insert(titleStatus).values([
      { ...seen, tmdbId: 603, review: "Just for me.", reviewVisibility: "private" },
      { ...seen, tmdbId: 604, review: "For friends.", reviewVisibility: "friends" },
    ]);
    const { getFriendsOnTitles } = createFriendsOnTitles({ store: createPostgresFriendRatingStore(() => db) });
    const got = await getFriendsOnTitles("a", [603, 604].map((tmdbId) => ({ mediaType: "movie", tmdbId })));
    expect(got.ok && got.value.map((t) => [t.tmdbId, ...t.friends.map((f) => [f.username, f.rating, f.review])])).toEqual([
      [603, ["potato_lord", 9, null]],
      [604, ["potato_lord", 9, "For friends."]],
    ]);
  });
});

describe("callers", () => {
  test("a signed-out or malformed caller is refused before the store is read", async () => {
    const friends = createFriends({ store: noStore, notify: async () => {} });
    for (const caller of [null, undefined, "", 42]) {
      expect(await friends.getFriends(caller)).toMatchObject({ ok: false, error: { code: "invalid_user" } });
      expect(await friends.searchPeople(caller, "alex")).toMatchObject({ ok: false, error: { code: "invalid_user" } });
      expect(await friends.act(caller, to("potato_lord"), "send")).toMatchObject({ ok: false, error: { code: "invalid_user" } });
    }
  });
});
