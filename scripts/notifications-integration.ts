// Integration checks for notifications against the real tables (issue 369).
//
// Runs only against potato_dev, never production:
//   bun run test:db:notifications
// It reads the URL from .env.development.local alone, refuses any URL whose
// database is not potato_dev, and checks current_database() over the same
// connection before writing anything. It uses throwaway test users and a
// sender in memory, so no push service is called, and deletes the users at
// the end. Everything else goes with them.
//
// Not a *.test.ts file, so CI's `bun test` (which has no database) skips it.

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { eq, inArray, or, sql } from "drizzle-orm";

const REQUIRED_DATABASE = "potato_dev";
const url = parseEnv(readFileSync(".env.development.local", "utf8")).DATABASE_URL;
if (!url) throw new Error(".env.development.local has no DATABASE_URL");
if (decodeURIComponent(new URL(url).pathname.replace(/^\//, "")) !== REQUIRED_DATABASE) {
  console.error(`Refusing to run: .env.development.local does not name "${REQUIRED_DATABASE}".`);
  process.exit(1);
}
process.env.DATABASE_URL = url;

const { getDb } = await import("../src/db/client");
const { friendProfiles, notificationLog, notificationQueue, notificationSettings, pushDevices, titleStatus, usernames, users } = await import("../src/db/schema");
const { createNotifications, MAX_DEVICES, REPEAT_HOURS } = await import("../src/core/notifications/notifications");
const { createTitleNews } = await import("../src/core/notifications/titles");
const { postgresTitleEventStore } = await import("../src/core/notifications/titles-postgres");
const library = await import("../src/core/library");
const { postgresNotificationStore } = await import("../src/core/notifications/postgres");
const { createFriends } = await import("../src/core/friends/friends");
const { postgresFriendStore } = await import("../src/core/friends/postgres");

const db = getDb();
const live = (await db.execute<{ name: string }>(sql`select current_database() as name`)).rows[0]?.name;
if (live !== REQUIRED_DATABASE) {
  console.error(`Refusing to run: connected to "${live}", not "${REQUIRED_DATABASE}".`);
  process.exit(1);
}
console.log(`Connected to ${live}.`);

const runId = randomUUID().slice(0, 8);
const user = (key: string) => ({ id: `${key}-itest-notif-${runId}`, email: `dev-test-nt-${key.toLowerCase()}-${runId}@example.com`, name: `Google ${key}` });
const A = user("a");
const B = user("B");
const C = user("c"); // no username
const ALL = [A, B, C];
const handle = (u: { id: string }) => `n${runId}_${u.id[0].toLowerCase()}`;
const target = (u: { id: string }) => ({ username: handle(u), key: createHash("md5").update(u.id).digest("hex") });

const sent: { endpoint: string; title: string }[] = [];
let gone = false;
const notifications = createNotifications({
  store: postgresNotificationStore,
  sender: {
    async send(to, payload) {
      sent.push({ endpoint: to.endpoint, title: (JSON.parse(payload) as { notification: { title: string } }).notification.title });
      return gone ? "gone" : "sent";
    },
  },
  requireOn: async () => ({ ok: true, value: null }),
  origin: () => "https://potato.example",
});
const friends = createFriends({ store: postgresFriendStore, notify: notifications.notify });

/** The wait is faked: the actor's waiting events are made old instead. */
let duringWait: (() => Promise<unknown>) | null = null;
const age = async (actor: string, minutes: number) => {
  await db.execute(sql`update title_status set updated_at = now() - make_interval(mins => ${minutes}) where user_id = ${actor}`);
  await db.execute(sql`update notification_queue set queued_at = now() - make_interval(mins => ${minutes}) where actor_id = ${actor} and sent_at is null`);
};
const tell = (actor: { id: string }, minutes = 3) =>
  createTitleNews({
    store: postgresTitleEventStore,
    lookup: async (refs) => new Map(refs.map((r) => [`${r.mediaType}:${r.tmdbId}`, `T${r.tmdbId % 1000}`])),
    deliver: notifications.deliver,
    sleep: async () => {
      await duringWait?.();
      await age(actor.id, minutes);
    },
  });
const movie = (n: number) => ({ mediaType: "movie" as const, tmdbId: 1_960_000_000 + n });

const endpoint = (n: number | string) => `https://web.push.apple.com/itest-${runId}-${n}`;
const subscription = (n: number | string, auth = "a") => ({ endpoint: endpoint(n), keys: { p256dh: "B".repeat(87), auth: auth.repeat(22) } });
const devicesOf = async (u: { id: string }) =>
  (await db.select().from(pushDevices).where(eq(pushDevices.userId, u.id)).orderBy(pushDevices.updatedAt)).map((d) => d.endpoint);
const taken = () => sent.splice(0).map((s) => s.title);
const forgetLog = () => db.delete(notificationLog).where(inArray(notificationLog.userId, ALL.map((u) => u.id)));

let checks = 0;
const check = (label: string) => console.log(`  ok ${++checks}: ${label}`);

await db.insert(users).values(ALL);
await db.insert(usernames).values([A, B].map((u) => ({ userId: u.id, username: handle(u) })));
await db.insert(friendProfiles).values({ userId: A.id, displayName: "Ada" });
try {
  assert.deepEqual(await notifications.getNotificationSettings(A.id), { ok: true, value: { enabled: true } });
  assert.deepEqual(await notifications.setNotificationsEnabled(A.id, false), { ok: true, value: { enabled: false } });
  assert.deepEqual(await notifications.getNotificationSettings(A.id), { ok: true, value: { enabled: false } });
  await notifications.setNotificationsEnabled(A.id, true);
  assert.deepEqual(await notifications.getNotificationSettings(A.id), { ok: true, value: { enabled: true } });
  assert.deepEqual(await notifications.getNotificationSettings("nobody"), { ok: false, error: { code: "unknown_user" } });
  assert.deepEqual(await notifications.setNotificationsEnabled("nobody", true), { ok: false, error: { code: "unknown_user" } });
  assert.deepEqual(await notifications.saveDevice("nobody", subscription("x")), { ok: false, error: { code: "unknown_user" } });
  check("on until turned off, back on again, and an unknown user is refused");

  await friends.act(A.id, target(B), "send");
  assert.deepEqual(taken(), []);
  assert.equal((await db.select().from(notificationLog).where(eq(notificationLog.userId, B.id))).length, 0);
  await friends.act(A.id, target(B), "cancel");
  check("someone with no device is told nothing, and it does not count as told");

  await notifications.saveDevice(B.id, subscription("b1"));
  await notifications.saveDevice(B.id, subscription("b2"));
  await friends.act(A.id, target(B), "send");
  assert.deepEqual(sent.map((s) => s.endpoint).sort(), [endpoint("b1"), endpoint("b2")]);
  assert.deepEqual(taken(), ["Ada sent you a friend request", "Ada sent you a friend request"]);
  check("a friend request reaches both devices, under the name the sender picked");

  await friends.act(A.id, target(B), "cancel");
  await friends.act(A.id, target(B), "send");
  assert.deepEqual(taken(), []);
  await db.update(notificationLog).set({ sentAt: new Date(Date.now() - REPEAT_HOURS * 3_600_000 - 60_000) }).where(eq(notificationLog.userId, B.id));
  await friends.act(A.id, target(B), "cancel");
  await friends.act(A.id, target(B), "send");
  assert.equal(taken().length, 2);
  check(`cancelling and asking again rings once in ${REPEAT_HOURS} hours`);

  await notifications.saveDevice(A.id, subscription("a1"));
  await friends.act(B.id, target(A), "accept");
  assert.deepEqual(taken(), ["Google B accepted your friend request"]);
  await friends.act(A.id, target(B), "unfriend");
  assert.deepEqual(taken(), []);
  check("an accept tells the one who asked, under the Google name when none was picked, and an unfriend is silent");

  await forgetLog();
  await friends.act(A.id, target(B), "send");
  taken();
  await forgetLog();
  await friends.act(B.id, target(A), "decline");
  await friends.act(A.id, target(B), "cancel");
  await friends.act(A.id, target(B), "send");
  assert.deepEqual(taken(), []);
  check("a decline, and asking again after it, are silent");
  await friends.act(B.id, target(A), "send");
  assert.deepEqual(taken(), ["Google B accepted your friend request"]);
  await friends.act(A.id, target(B), "unfriend");
  check("asking someone whose request you declined tells them they are friends");

  await forgetLog();
  await notifications.setNotificationsEnabled(B.id, false);
  await friends.act(A.id, target(B), "send");
  assert.deepEqual(taken(), []);
  await friends.act(A.id, target(B), "cancel");
  await notifications.setNotificationsEnabled(B.id, true);
  await friends.act(A.id, target(B), "send");
  assert.equal(taken().length, 2);
  check("with the setting off nothing is sent or counted, and turning it on brings both devices back");

  await forgetLog();
  await Promise.all(Array.from({ length: 5 }, () => notifications.notify({ kind: "friend_request", to: B.id, from: A.id })));
  assert.equal(taken().length, 2);
  await forgetLog();
  await notifications.notify({ kind: "friend_request", to: B.id, from: C.id });
  assert.deepEqual(taken(), []);
  check("five at once send one, and someone with no username is never named");

  await notifications.saveDevice(A.id, subscription("b2"));
  assert.deepEqual(await devicesOf(B), [endpoint("b1")]);
  await notifications.removeDevice(B.id, endpoint("b2"));
  assert.deepEqual((await devicesOf(A)).sort(), [endpoint("a1"), endpoint("b2")]);
  await notifications.removeDevice(A.id, endpoint("b2"));
  assert.deepEqual(await devicesOf(A), [endpoint("a1")]);
  check("a device moves to the account that signs in on it, and only its own account can remove it");

  await postgresNotificationStore.dropDevice({ endpoint: endpoint("b1"), p256dh: "B".repeat(87), auth: "z".repeat(22) });
  assert.equal((await devicesOf(B)).length, 1);
  gone = true;
  await forgetLog();
  await notifications.notify({ kind: "friend_request", to: B.id, from: A.id });
  gone = false;
  taken();
  assert.deepEqual(await devicesOf(B), []);
  check("a device that is gone is deleted, but not one renewed since the send");

  for (let i = 0; i < MAX_DEVICES + 2; i++) await notifications.saveDevice(B.id, subscription(i));
  const kept = await devicesOf(B);
  assert.equal(kept.length, MAX_DEVICES);
  assert.ok(!kept.includes(endpoint(0)) && !kept.includes(endpoint(1)) && kept.includes(endpoint(MAX_DEVICES + 1)));
  await notifications.saveDevice(B.id, subscription(5, "c"));
  assert.equal((await devicesOf(B)).length, MAX_DEVICES);
  check(`an account keeps its newest ${MAX_DEVICES} devices, and saving one again is not a new one`);

  // Titles two people share. B keeps one device, and A and B are friends.
  await db.delete(pushDevices).where(inArray(pushDevices.userId, [A.id, B.id]));
  await notifications.saveDevice(B.id, subscription("t"));
  await friends.act(A.id, target(B), "send");
  await friends.act(B.id, target(A), "accept");
  taken();
  await library.watchlistTitle(B.id, movie(1));
  await library.watchlistTitle(B.id, movie(2));
  await library.markSeen(B.id, movie(3), { rating: 7 });
  await library.passTitle(B.id, movie(4));
  await library.watchlistTitle(A.id, movie(1));
  await tell(A)(A.id, movie(1));
  assert.deepEqual(taken(), ["Ada added T1 to their Watchlist"]);
  await tell(A)(A.id, movie(1));
  assert.deepEqual(taken(), []);
  check("a title on both Watchlists is told once, and never again");

  await library.markSeen(A.id, movie(1), { rating: 8.5 });
  await tell(A)(A.id, movie(1));
  await library.markSeen(A.id, movie(3), { rating: 9 });
  await tell(A)(A.id, movie(3));
  assert.deepEqual(taken(), ["Ada rated T1 8.5/10", "Ada rated T3 9/10"]);
  await library.markSeen(A.id, movie(4), { rating: 9 });
  await library.markSeen(A.id, movie(5), { rating: 9 });
  await library.passTitle(A.id, movie(2));
  for (const n of [4, 5, 2]) await tell(A)(A.id, movie(n));
  assert.deepEqual(taken(), []);
  check("a rating is told when it is on their Watchlist or they rated it, and nothing about a Pass, theirs or the friend's");

  const undoable = await library.watchlistTitle(A.id, movie(2));
  assert.ok(undoable.ok);
  duringWait = () => library.restoreTitleState(A.id, movie(2), undoable.value);
  await tell(A)(A.id, movie(2));
  duringWait = null;
  assert.deepEqual(taken(), []);
  assert.equal((await db.select().from(notificationQueue).where(eq(notificationQueue.tmdbId, movie(2).tmdbId))).length, 0);
  await library.watchlistTitle(A.id, movie(2));
  await tell(A, 1)(A.id, movie(2));
  assert.deepEqual(taken(), []);
  await tell(A, 25 * 60)(A.id, movie(2));
  assert.deepEqual(taken(), []);
  await tell(A)(A.id, movie(2));
  assert.deepEqual(taken(), ["Ada added T2 to their Watchlist"]);
  check("an undone save is dropped and can be told later, one still within the quiet time waits, and one a day old is dropped");

  await db.delete(notificationQueue).where(eq(notificationQueue.actorId, A.id));
  await postgresTitleEventStore.queue(A.id, movie(1));
  await postgresTitleEventStore.queue(A.id, movie(2));
  await postgresTitleEventStore.queue(A.id, movie(3));
  await age(A.id, 3);
  const both = (await Promise.all(Array.from({ length: 4 }, () => postgresTitleEventStore.take(A.id, 120, 24)))).flat();
  assert.equal(both.flatMap((n) => n.events).length, 3);
  assert.equal(both.length, 1);
  assert.deepEqual(both[0].events.map((e) => [e.event, e.tmdbId % 1000, e.rating, e.yours]), [["rated", 1, 8.5, null], ["added", 2, null, null], ["rated", 3, 9, 7]]);
  check("a sitting comes out as one message's worth, once, with four takers at the same moment");

  await db.delete(notificationQueue).where(eq(notificationQueue.actorId, A.id));
  await postgresTitleEventStore.queue(A.id, movie(1));
  await age(A.id, 3);
  await library.passTitle(A.id, movie(6));
  assert.deepEqual(await postgresTitleEventStore.take(A.id, 120, 24), []);
  assert.equal(await postgresTitleEventStore.waiting(A.id), true);
  await tell(A)(A.id, null);
  assert.deepEqual(taken(), ["Ada rated T1 8.5/10"]);
  assert.equal(await postgresTitleEventStore.waiting(A.id), false);
  check("a Pass in the same sitting extends the wait, and then sends what was waiting");

  await db.delete(notificationQueue).where(eq(notificationQueue.actorId, A.id));
  await postgresTitleEventStore.queue(A.id, movie(1));
  await age(A.id, 3);
  await notifications.removeDevice(B.id, endpoint("t"));
  assert.deepEqual(await postgresTitleEventStore.take(A.id, 120, 24), []);
  await notifications.saveDevice(B.id, subscription("t"));
  assert.equal(await postgresTitleEventStore.queue(A.id, movie(1)), 1);
  check("a title is not marked as told to someone with no device left");

  await db.delete(notificationQueue).where(eq(notificationQueue.actorId, A.id));
  await notifications.setNotificationsEnabled(B.id, false);
  assert.equal(await postgresTitleEventStore.queue(A.id, movie(1)), 0);
  await notifications.setNotificationsEnabled(B.id, true);
  assert.equal(await postgresTitleEventStore.queue(A.id, movie(1)), 1);
  await age(A.id, 3);
  await friends.act(A.id, target(B), "unfriend");
  assert.deepEqual(await postgresTitleEventStore.take(A.id, 120, 24), []);
  assert.equal(await postgresTitleEventStore.queue(A.id, movie(1)), 0);
  assert.equal(await postgresTitleEventStore.queue(C.id, movie(1)), 0);
  check("nothing with the setting off, and nothing between people who are not friends, even when it was already waiting");
  await friends.act(A.id, target(B), "send");
  await friends.act(B.id, target(A), "accept");
  await postgresTitleEventStore.queue(A.id, movie(1));
  taken();

  await forgetLog();
  await notifications.notify({ kind: "friend_request", to: B.id, from: A.id });
  await notifications.notify({ kind: "friend_accepted", to: A.id, from: B.id });
  await notifications.setNotificationsEnabled(B.id, true);
  await db.delete(users).where(eq(users.id, B.id));
  assert.equal((await db.select().from(pushDevices).where(eq(pushDevices.userId, B.id))).length, 0);
  assert.equal((await db.select().from(notificationSettings).where(eq(notificationSettings.userId, B.id))).length, 0);
  assert.equal((await db.select().from(notificationLog).where(or(eq(notificationLog.userId, B.id), eq(notificationLog.actorId, B.id)))).length, 0);
  assert.equal((await db.select().from(notificationQueue).where(or(eq(notificationQueue.userId, B.id), eq(notificationQueue.actorId, B.id)))).length, 0);
  assert.equal((await db.select().from(titleStatus).where(eq(titleStatus.userId, B.id))).length, 0);
  check("deleting the account leaves no setting, queue, device, or log row");
} finally {
  await db.delete(users).where(inArray(users.id, ALL.map((u) => u.id)));
  console.log("Cleaned up the test users and their rows.");
}
console.log(`All ${checks} notifications checks passed.`);
