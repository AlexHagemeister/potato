import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { createFlags } from "../flags";
import { createFriends, type FriendStore, type PairAction, type PairRow, type Person } from "./friends";
import { RECENT_FRIENDS_MAX } from "./rule";

// A test-only flag stands in for `friends`, granted per test, as the
// feature-flags skill asks: both sides of the flag are tested here.
const FLAG = "test-friends";

/** Person.key for an account id, as postgres.ts makes it. */
const keyFor = (id: string) => createHash("md5").update(id).digest("hex");

interface User {
  id: string;
  googleName: string;
  username?: string;
  displayName?: string | null;
  findable?: boolean;
  photo?: string | null;
}

/**
 * A store in memory, shaped like the tables: one row per ordered pair. It
 * follows postgres.ts's statements, including who counts as having the
 * feature (`granted` here, or released).
 */
function memoryStore(users: User[], granted: Set<string>) {
  const byId = new Map(users.map((u) => [u.id, { displayName: null, findable: true, ...u }]));
  const pairs = new Map<string, { status: PairRow["status"]; requestedBy: string; updatedAt: Date }>();
  let clock = 0;
  const key = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const has = (id: string, released: boolean) => released || granted.has(id);
  const nameOf = (u: User) => u.displayName ?? u.googleName;
  const seen = (me: string, row: { status: PairRow["status"]; requestedBy: string } | undefined) =>
    row ? { status: row.status, requestedByMe: row.requestedBy === me } : null;
  let calls = 0;
  const store: FriendStore = {
    async readSettings(id) {
      calls += 1;
      const u = byId.get(id);
      if (!u) return null;
      return {
        username: u.username ?? null,
        googleName: u.googleName,
        displayName: u.displayName ?? null,
        findableByName: u.findable ?? true,
        photo: u.photo ?? null,
      };
    },
    async writeDisplayName(id, name) {
      calls += 1;
      const u = byId.get(id);
      if (!u) return "unknown_user";
      u.displayName = name;
      return "saved";
    },
    async writeFindable(id, findable) {
      calls += 1;
      const u = byId.get(id);
      if (!u) return "unknown_user";
      u.findable = findable;
      return "saved";
    },
    async search(me, q, limit, released) {
      calls += 1;
      const hits = [...byId.values()].filter((u) => {
        if (u.id === me || !u.username || !has(u.id, released)) return false;
        if (u.username === q.exactUsername) return true;
        if (!u.findable) return false;
        const name = nameOf(u).toLowerCase();
        const words = ` ${name}`;
        const split = ` ${name.replace(/[^\p{L}\p{N}]+/gu, " ")}`;
        return (q.usernameLike && u.username.startsWith(q.text)) || words.includes(` ${q.text}`) || split.includes(` ${q.text}`);
      });
      const rank = (u: User) => [
        u.username === q.exactUsername ? 0 : 1,
        q.usernameLike && u.username!.startsWith(q.text) ? 0 : 1,
        nameOf(u).toLowerCase().startsWith(q.text) ? 0 : 1,
      ];
      hits.sort((a, b) => {
        const [ra, rb] = [rank(a), rank(b)];
        for (let i = 0; i < 3; i++) if (ra[i] !== rb[i]) return ra[i] - rb[i];
        return nameOf(a).toLowerCase().localeCompare(nameOf(b).toLowerCase());
      });
      return hits
        .slice(0, limit)
        .map((u) => ({ username: u.username!, key: keyFor(u.id), name: nameOf(u), photo: u.photo ?? null, row: seen(me, pairs.get(key(me, u.id))) }));
    },
    async list(me, released) {
      calls += 1;
      const rows: PairRow[] = [];
      for (const [k, row] of pairs) {
        const [a, b] = k.split("|");
        if (a !== me && b !== me) continue;
        const other = byId.get(a === me ? b : a)!;
        if (!other.username || !has(other.id, released)) continue;
        rows.push({ username: other.username, key: keyFor(other.id), name: nameOf(other), photo: other.photo ?? null, status: row.status, requestedByMe: row.requestedBy === me, updatedAt: row.updatedAt });
      }
      return rows;
    },
    async findFriend(me, username, released) {
      calls += 1;
      const other = [...byId.values()].find((u) => u.username === username && u.id !== me && has(u.id, released));
      if (!other || pairs.get(key(me, other.id))?.status !== "friends") return null;
      return { id: other.id, username, key: keyFor(other.id), name: nameOf(other), photo: other.photo ?? null };
    },
    async act(me, target, action: PairAction, released) {
      calls += 1;
      const other = [...byId.values()].find(
        (u) => u.username === target.username && keyFor(u.id) === target.key && u.id !== me && has(u.id, released),
      );
      if (!other) return "not_found";
      const k = key(me, other.id);
      const row = pairs.get(k);
      const now = new Date(++clock);
      switch (action) {
        case "send":
          if (!row) pairs.set(k, { status: "pending", requestedBy: me, updatedAt: now });
          else if (row.status === "withdrawn")
            pairs.set(k, { status: row.requestedBy === me ? "declined" : "pending", requestedBy: me, updatedAt: now });
          else if (row.status !== "friends" && row.requestedBy !== me) pairs.set(k, { ...row, status: "friends", updatedAt: now });
          break;
        case "cancel":
          if (row && row.requestedBy === me && row.status === "pending") pairs.delete(k);
          else if (row && row.requestedBy === me && row.status === "declined") pairs.set(k, { ...row, status: "withdrawn", updatedAt: now });
          break;
        case "accept":
          if (row && row.requestedBy === other.id && row.status === "pending") pairs.set(k, { ...row, status: "friends", updatedAt: now });
          break;
        case "decline":
          if (row && row.requestedBy === other.id && row.status === "pending") pairs.set(k, { ...row, status: "declined", updatedAt: now });
          break;
        case "unfriend":
          if (row && row.status === "friends") pairs.delete(k);
          break;
      }
      return { row: seen(me, pairs.get(k)) };
    },
  };
  return { store, pairs, byId, calls: () => calls };
}

/** Blake's profile photo id (core/photos). Everyone else has none. */
const B_PHOTO = "0b".repeat(16);

const USERS: User[] = [
  { id: "a", googleName: "Alex Hagemeister", username: "alex" },
  { id: "b", googleName: "Blake Moss", username: "potato_lord", photo: B_PHOTO },
  { id: "c", googleName: "Casey Alexander", username: "casey" },
  { id: "d", googleName: "Dana Private", username: "dana_x", findable: false },
  { id: "e", googleName: "Eve No Username" },
  { id: "f", googleName: "Frank Noflag", username: "frank" },
];

/** The target an action sends for the person who holds `username` in USERS. */
function to(username: string) {
  const u = USERS.find((x) => x.username === username);
  if (!u) throw new Error(`no test user ${username}`);
  return { username, key: keyFor(u.id) };
}

function setup(opts: { granted?: string[]; released?: boolean } = {}) {
  const granted = new Set(opts.granted ?? ["a", "b", "c", "d", "e"]);
  const db = memoryStore(USERS.map((u) => ({ ...u })), granted);
  let released = opts.released ?? false;
  const flags = createFlags([FLAG] as const, {
    read: async (flag, userId) => ({ released, granted: flag === FLAG && userId !== null && granted.has(userId) }),
  });
  const friends = createFriends({
    requireFlag: (userId) => flags.require(userId, FLAG),
    isReleased: () => flags.isOn(null, FLAG),
    store: db.store,
  });
  return { ...db, granted, friends, release: () => (released = true) };
}

const names = (r: { ok: boolean; value?: unknown }) => (r.ok ? (r.value as { username: string }[]).map((p) => p.username) : r);

describe("search", () => {
  test("matches the start of any word of a name, or the start of a username, in any case", async () => {
    const { friends } = setup();
    expect(names(await friends.searchPeople("a", "bla"))).toEqual(["potato_lord"]);
    expect(names(await friends.searchPeople("a", "MOSS"))).toEqual(["potato_lord"]);
    expect(names(await friends.searchPeople("a", "pot"))).toEqual(["potato_lord"]);
    expect(names(await friends.searchPeople("a", "@potato"))).toEqual(["potato_lord"]);
    // "oss" is inside a word, not at its start.
    expect(names(await friends.searchPeople("a", "oss"))).toEqual([]);
  });
  test("a word can start after a hyphen or other mark, not only a space", async () => {
    const { friends } = setup();
    await friends.setDisplayName("b", "Blake Moss-Potts (Bee)");
    expect(names(await friends.searchPeople("a", "potts"))).toEqual(["potato_lord"]);
    expect(names(await friends.searchPeople("a", "bee"))).toEqual(["potato_lord"]);
    expect(names(await friends.searchPeople("a", "otts"))).toEqual([]);
  });
  test("each person carries a key: the same for the same account, different for each", async () => {
    const { friends } = setup();
    const found = await friends.searchPeople("a", "potato");
    expect(found.ok && found.value.map((p) => p.key)).toEqual([to("potato_lord").key]);
    expect(to("potato_lord").key).not.toBe(to("casey").key);
    expect(to("potato_lord").key).toMatch(/^[0-9a-f]{32}$/);
  });
  test("never finds yourself, someone without a username, or someone without the feature", async () => {
    const { friends } = setup();
    expect(names(await friends.searchPeople("c", "alex"))).toEqual(["alex"]);
    expect(names(await friends.searchPeople("a", "alex"))).toEqual(["casey"]);
    expect(names(await friends.searchPeople("a", "eve"))).toEqual([]);
    expect(names(await friends.searchPeople("a", "frank"))).toEqual([]);
  });
  test("once released, everyone with a username can be found", async () => {
    const { friends, release } = setup();
    release();
    expect(names(await friends.searchPeople("a", "frank"))).toEqual(["frank"]);
  });
  test("with find-by-name off, only the whole username finds them", async () => {
    const { friends } = setup();
    expect(names(await friends.searchPeople("a", "dana"))).toEqual([]);
    expect(names(await friends.searchPeople("a", "dana_"))).toEqual([]);
    expect(names(await friends.searchPeople("a", "dana_x"))).toEqual(["dana_x"]);
    expect(names(await friends.searchPeople("a", "@Dana_X"))).toEqual(["dana_x"]);
  });
  test("an exact username comes first, then username starts, then name starts", async () => {
    const { friends } = setup();
    // "alex" is a's username and the start of Casey Alexander's last name.
    expect(names(await friends.searchPeople("b", "alex"))).toEqual(["alex", "casey"]);
  });
  test("shows each person's relation to you", async () => {
    const { friends } = setup();
    await friends.act("a", to("potato_lord"), "send");
    const r = await friends.searchPeople("a", "blake");
    expect(r).toEqual({ ok: true, value: [{ ...to("potato_lord"), name: "Blake Moss", photo: B_PHOTO, relation: "requested" }] });
    const back = await friends.searchPeople("b", "alex");
    expect(back.ok && back.value[0]).toEqual({ ...to("alex"), name: "Alex Hagemeister", photo: null, relation: "incoming" });
  });
  test("needs a username of your own, and a valid query", async () => {
    const { friends, calls } = setup();
    expect(await friends.searchPeople("e", "alex")).toEqual({ ok: false, error: { code: "username_required" } });
    const before = calls();
    expect((await friends.searchPeople("a", "x")).ok).toBe(false);
    expect(calls()).toBe(before);
  });
});

describe("requests", () => {
  test("send, then accept: both are friends and see each other", async () => {
    const { friends } = setup();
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
    const { friends } = setup();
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
    const { friends } = setup();
    await friends.act("a", to("potato_lord"), "send");
    await friends.act("b", to("alex"), "decline");
    expect(await friends.act("b", to("alex"), "send")).toEqual({ ok: true, value: "friends" });
  });
  test("two people who send each other a request become friends", async () => {
    const { friends } = setup();
    await friends.act("a", to("potato_lord"), "send");
    expect(await friends.act("b", to("alex"), "send")).toEqual({ ok: true, value: "friends" });
  });
  test("cancel removes the request for both, and either can ask again", async () => {
    const { friends, pairs } = setup();
    await friends.act("a", to("potato_lord"), "send");
    expect(await friends.act("a", to("potato_lord"), "cancel")).toEqual({ ok: true, value: "none" });
    expect(pairs.size).toBe(0);
    expect(await friends.act("b", to("alex"), "send")).toEqual({ ok: true, value: "requested" });
  });
  test("a decline sticks: cancelling it and asking again never reaches them", async () => {
    const { friends, pairs } = setup();
    await friends.act("a", to("potato_lord"), "send");
    await friends.act("b", to("alex"), "decline");
    expect(await friends.act("a", to("potato_lord"), "cancel")).toEqual({ ok: true, value: "none" });
    // Withdrawn: nobody sees anything.
    expect([...pairs.values()].map((r) => r.status)).toEqual(["withdrawn"]);
    const a = await friends.getFriends("a");
    expect(a.ok && [a.value.incoming, a.value.outgoing, a.value.friends]).toEqual([[], [], []]);
    const b = await friends.getFriends("b");
    expect(b.ok && [b.value.incoming, b.value.outgoing, b.value.friends]).toEqual([[], [], []]);
    // Asking again: the sender sees requested, the decliner still sees nothing.
    expect(await friends.act("a", to("potato_lord"), "send")).toEqual({ ok: true, value: "requested" });
    const b2 = await friends.getFriends("b");
    expect(b2.ok && b2.value.incoming).toEqual([]);
    expect([...pairs.values()].map((r) => r.status)).toEqual(["declined"]);
  });
  test("after a withdrawn decline, the one who declined can still ask, and that is a new request", async () => {
    const { friends } = setup();
    await friends.act("a", to("potato_lord"), "send");
    await friends.act("b", to("alex"), "decline");
    await friends.act("a", to("potato_lord"), "cancel");
    expect(await friends.act("b", to("alex"), "send")).toEqual({ ok: true, value: "requested" });
    const a = await friends.getFriends("a");
    expect(a.ok && a.value.incoming.map((p) => p.username)).toEqual(["potato_lord"]);
    expect(await friends.act("a", to("potato_lord"), "accept")).toEqual({ ok: true, value: "friends" });
  });
  test("a withdrawn row answers no other action", async () => {
    const { friends } = setup();
    await friends.act("a", to("potato_lord"), "send");
    await friends.act("b", to("alex"), "decline");
    await friends.act("a", to("potato_lord"), "cancel");
    for (const action of ["cancel", "accept", "decline", "unfriend"] as const) {
      expect(await friends.act("a", to("potato_lord"), action)).toEqual({ ok: true, value: "none" });
      expect(await friends.act("b", to("alex"), action)).toEqual({ ok: true, value: "none" });
    }
  });
  test("unfriend is for both, leaves nothing, and either can ask again", async () => {
    const { friends, pairs } = setup();
    await friends.act("a", to("potato_lord"), "send");
    await friends.act("b", to("alex"), "accept");
    expect(await friends.act("b", to("alex"), "unfriend")).toEqual({ ok: true, value: "none" });
    expect(pairs.size).toBe(0);
    const a = await friends.getFriends("a");
    expect(a.ok && a.value.friends).toEqual([]);
    expect(await friends.act("a", to("potato_lord"), "send")).toEqual({ ok: true, value: "requested" });
  });
  test("an action that no longer applies changes nothing and says where things stand", async () => {
    const { friends } = setup();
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
  test("nobody, yourself, no feature, or a malformed target is person_not_found", async () => {
    const { friends } = setup();
    const key = to("potato_lord").key;
    const targets: unknown[] = [
      { username: "nobody", key },
      to("alex"),
      to("frank"),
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
    const { friends, byId, pairs } = setup();
    const stale = to("potato_lord");
    // Blake renames, and Casey takes the old username.
    byId.get("b")!.username = "blake_new";
    byId.get("c")!.username = "potato_lord";
    for (const action of ["send", "cancel", "accept", "decline", "unfriend"] as const) {
      expect(await friends.act("a", stale, action)).toEqual({ ok: false, error: { code: "person_not_found" } });
    }
    expect(pairs.size).toBe(0);
    // The fresh target for Casey works.
    expect(await friends.act("a", { username: "potato_lord", key: to("casey").key }, "send")).toEqual({ ok: true, value: "requested" });
  });
  test("an unknown action is refused, not thrown", async () => {
    const { friends, pairs } = setup();
    for (const action of ["befriend", "", null, 3]) {
      expect(await friends.act("a", to("potato_lord"), action)).toEqual({ ok: false, error: { code: "invalid_friend_action" } });
    }
    expect(pairs.size).toBe(0);
  });
  test("sending needs a username of your own; answering does not reach that check", async () => {
    const { friends } = setup();
    expect(await friends.act("e", to("alex"), "send")).toEqual({ ok: false, error: { code: "username_required" } });
  });
  test("someone who loses the feature drops out of your lists, and their rows stay", async () => {
    const { friends, granted, pairs } = setup();
    await friends.act("a", to("potato_lord"), "send");
    await friends.act("b", to("alex"), "accept");
    granted.delete("b");
    const a = await friends.getFriends("a");
    expect(a.ok && a.value.friends).toEqual([]);
    expect(pairs.size).toBe(1);
    granted.add("b");
    const a2 = await friends.getFriends("a");
    expect(a2.ok && a2.value.friends.map((p) => p.username)).toEqual(["potato_lord"]);
  });
  test("lists: incoming and outgoing newest first, friends by name", async () => {
    const { friends } = setup();
    await friends.act("b", to("alex"), "send");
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
    const { friends } = setup();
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
    const { friends } = setup();
    await friends.act("b", to("alex"), "send");
    await friends.act("c", to("alex"), "send");
    await friends.act("d", to("alex"), "send");
    expect(await friends.countWaitingRequests("a")).toEqual({ ok: true, value: 3 });
    await friends.act("a", to("potato_lord"), "accept");
    await friends.act("a", to("casey"), "decline");
    await friends.act("d", to("alex"), "cancel");
    expect(await friends.countWaitingRequests("a")).toEqual({ ok: true, value: 0 });
  });

  test("a sender who loses the feature stops counting, and the flag off for you is feature_off", async () => {
    const { friends, granted } = setup();
    await friends.act("b", to("alex"), "send");
    granted.delete("b");
    expect(await friends.countWaitingRequests("a")).toEqual({ ok: true, value: 0 });
    granted.add("b");
    granted.delete("a");
    const off = await friends.countWaitingRequests("a");
    expect(!off.ok && off.error.code).toBe("feature_off");
  });
});

describe("the strip of newest friends (issue 227)", () => {
  /** You ("me") and `n` others, each granted the flag, named so that by name they sort the other way from how they were added. */
  function crowd(n: number) {
    const others: User[] = Array.from({ length: n }, (_, i) => ({ id: `p${i}`, googleName: `Pal ${String.fromCharCode(122 - i)}`, username: `pal_${i}` }));
    const users: User[] = [{ id: "me", googleName: "Me Myself", username: "me_myself" }, ...others];
    const db = memoryStore(users, new Set(users.map((u) => u.id)));
    const flags = createFlags([FLAG] as const, { read: async () => ({ released: true, granted: true }) });
    const friends = createFriends({ requireFlag: (u) => flags.require(u, FLAG), isReleased: () => flags.isOn(null, FLAG), store: db.store });
    /** Makes "me" and the i-th other friends, in the order called. */
    async function befriend(i: number) {
      const other = others[i];
      await friends.act(other.id, { username: "me_myself", key: keyFor("me") }, "send");
      await friends.act("me", { username: other.username!, key: keyFor(other.id) }, "accept");
    }
    return { friends, befriend, pairs: db.pairs };
  }
  const recentOf = async (friends: ReturnType<typeof crowd>["friends"]) => {
    const r = await friends.getFriends("me");
    if (!r.ok) throw new Error(r.error.code);
    return r.value;
  };

  test("no friends: an empty strip", async () => {
    const { friends } = crowd(2);
    expect((await recentOf(friends)).recent).toEqual([]);
  });
  test("one friend: the strip holds them", async () => {
    const { friends, befriend } = crowd(2);
    await befriend(1);
    expect((await recentOf(friends)).recent.map((p) => p.username)).toEqual(["pal_1"]);
  });
  test("five friends: all of them, newest friendship first, while All stays by name", async () => {
    const { friends, befriend } = crowd(5);
    for (const i of [0, 1, 2, 3, 4]) await befriend(i);
    const o = await recentOf(friends);
    expect(o.recent.map((p) => p.username)).toEqual(["pal_4", "pal_3", "pal_2", "pal_1", "pal_0"]);
    expect(o.friends.map((p) => p.name)).toEqual(["Pal v", "Pal w", "Pal x", "Pal y", "Pal z"]);
  });
  test("more than five: the five newest, and the strip is the same people as in All", async () => {
    const { friends, befriend } = crowd(8);
    for (const i of [3, 0, 7, 5, 1, 6, 2, 4]) await befriend(i);
    const o = await recentOf(friends);
    expect(RECENT_FRIENDS_MAX).toBe(5);
    expect(o.recent.map((p) => p.username)).toEqual(["pal_4", "pal_2", "pal_6", "pal_1", "pal_5"]);
    expect(o.friends).toHaveLength(8);
    for (const p of o.recent) expect(o.friends).toContainEqual(p);
  });
  test("friendships made in the same moment go by name, the same on every read", async () => {
    const { friends, befriend, pairs } = crowd(3);
    for (const i of [0, 1, 2]) await befriend(i);
    const same = new Date(1_000_000);
    for (const [k, row] of pairs) pairs.set(k, { ...row, updatedAt: same });
    expect((await recentOf(friends)).recent.map((p) => p.name)).toEqual(["Pal x", "Pal y", "Pal z"]);
  });
  test("a pending request or a declined one is not a friend, and an unfriend leaves the strip", async () => {
    const { friends, befriend } = crowd(3);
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
    const { friends } = setup();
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
    const { friends, byId } = setup();
    expect(await friends.setDisplayName("a", "  ")).toEqual({ ok: false, error: { code: "invalid_display_name", reason: "empty" } });
    expect(await friends.setDisplayName("a", 5)).toEqual({ ok: false, error: { code: "invalid_display_name", reason: "not_text" } });
    expect(byId.get("a")?.displayName).toBeNull();
  });
  test("turning find-by-name off hides you from name search and keeps exact username", async () => {
    const { friends } = setup();
    expect((await friends.setFindableByName("b", false)).ok).toBe(true);
    expect(names(await friends.searchPeople("a", "blake"))).toEqual([]);
    expect(names(await friends.searchPeople("a", "potato_lord"))).toEqual(["potato_lord"]);
    expect(await friends.setFindableByName("b", "no")).toEqual({ ok: false, error: { code: "invalid_findable" } });
  });
  test("an id with no user is unknown_user", async () => {
    const { friends, granted } = setup();
    granted.add("ghost");
    expect(await friends.getFriendSettings("ghost")).toEqual({ ok: false, error: { code: "unknown_user" } });
    expect(await friends.setDisplayName("ghost", "Ghost")).toEqual({ ok: false, error: { code: "unknown_user" } });
  });
});

describe("findFriend", () => {
  const NOBODY = { ok: false, error: { code: "person_not_found" } } as const;
  test("knows a person only while the two are friends, and says so the same way for everyone else", async () => {
    const { friends } = setup();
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
    const { friends } = setup();
    await friends.act("a", to("casey"), "send");
    await friends.act("c", to("alex"), "decline");
    expect(await friends.findFriend("a", "casey")).toEqual(NOBODY);
    expect(await friends.findFriend("c", "alex")).toEqual(NOBODY);
    for (const name of ["alex", "nobody", "Potato_Lord", "", "a b", "%", null, 7, { username: "casey" }]) {
      expect(await friends.findFriend("a", name)).toEqual(NOBODY);
    }
  });
  test("a friend who loses the feature can't be found", async () => {
    const { friends, granted } = setup();
    await friends.act("a", to("potato_lord"), "send");
    await friends.act("b", to("alex"), "accept");
    granted.delete("b");
    expect(await friends.findFriend("a", "potato_lord")).toEqual(NOBODY);
  });
});

describe("findByLink (a shared link, issue 226)", () => {
  const NOBODY = { ok: false, error: { code: "person_not_found" } } as const;
  /** What an exact-username search shows for this username, or null. */
  async function searchFor(friends: ReturnType<typeof setup>["friends"], me: string, username: string) {
    const r = await friends.searchPeople(me, username);
    return r.ok ? (r.value.find((p) => p.username === username) ?? null) : r;
  }

  test("finds a stranger with exactly the fields an exact-username search shows", async () => {
    const { friends } = setup();
    const linked = await friends.findByLink("a", "potato_lord");
    expect(linked).toEqual({ ok: true, value: { kind: "person", person: { ...to("potato_lord"), name: "Blake Moss", photo: B_PHOTO, relation: "none" } } });
    expect(linked.ok && linked.value.kind === "person" && linked.value.person).toEqual((await searchFor(friends, "a", "potato_lord")) as Person);
  });
  test("finds someone with find-by-name off, as their exact username does", async () => {
    const { friends } = setup();
    expect(await friends.findByLink("a", "dana_x")).toEqual({
      ok: true,
      value: { kind: "person", person: { ...to("dana_x"), name: "Dana Private", photo: null, relation: "none" } },
    });
  });
  test("carries each relation: requested, incoming, friends, and a declined request reads the same as for search", async () => {
    const { friends } = setup();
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
    const { friends } = setup();
    await friends.setDisplayName("a", "Al");
    expect(await friends.findByLink("a", "alex")).toEqual({ ok: true, value: { kind: "self", username: "alex", name: "Al", photo: null } });
  });
  test("nobody, no username, no feature, a name that only starts the same, and non-usernames are all the same nobody", async () => {
    const { friends } = setup();
    for (const u of ["nobody_here", "frank", "potato", "casey_", "Potato_Lord", "@casey", "a b", "", 42, null, undefined, "x".repeat(41)]) {
      expect(await friends.findByLink("a", u)).toEqual(NOBODY);
    }
  });
  test("someone who loses the feature can't be found by their link", async () => {
    const { friends, granted } = setup();
    expect((await friends.findByLink("a", "potato_lord")).ok).toBe(true);
    granted.delete("b");
    expect(await friends.findByLink("a", "potato_lord")).toEqual(NOBODY);
  });
  test("once released, anyone with a username is found", async () => {
    const { friends, release } = setup();
    expect(await friends.findByLink("a", "frank")).toEqual(NOBODY);
    release();
    expect((await friends.findByLink("a", "frank")).ok).toBe(true);
  });
  test("you need a username of your own, as for a search", async () => {
    const { friends } = setup();
    expect(await friends.findByLink("e", "alex")).toEqual({ ok: false, error: { code: "username_required" } });
  });
});

describe("with the flag off", () => {
  const OFF = { ok: false, error: { code: "feature_off" } } as const;
  test("every function answers feature_off before reading input or the store", async () => {
    const { friends, calls } = setup({ granted: [] });
    expect(await friends.getFriendSettings("a")).toEqual(OFF);
    expect(await friends.setDisplayName("a", "NOT valid \u0000")).toEqual(OFF);
    expect(await friends.setFindableByName("a", "nope")).toEqual(OFF);
    expect(await friends.getFriends("a")).toEqual(OFF);
    expect(await friends.searchPeople("a", "")).toEqual(OFF);
    expect(await friends.findFriend("a", "potato_lord")).toEqual(OFF);
    expect(await friends.findByLink("a", "potato_lord")).toEqual(OFF);
    expect(await friends.findByLink("a", "NOT A NAME")).toEqual(OFF);
    for (const action of ["send", "cancel", "accept", "decline", "unfriend"] as const) {
      expect(await friends.act("a", to("potato_lord"), action)).toEqual(OFF);
    }
    for (const caller of [null, undefined, "", 42]) expect(await friends.getFriends(caller)).toEqual(OFF);
    expect(calls()).toBe(0);
  });
});
