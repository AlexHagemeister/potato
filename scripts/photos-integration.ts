// Integration checks for profile photos against the real tables (issue 223).
//
// Runs only against potato_dev, never production:
//   bun run test:db:photos
// It reads the URL from .env.development.local alone, refuses any URL whose
// database is not potato_dev, and checks current_database() over the same
// connection before writing anything. It uses throwaway test users, grants
// them the real `friends` flag, and deletes the users at the end. Their
// grants, usernames, photo rows, and friendships go with them.
//
// The database half is real: the photo store, the Friends store, the flag
// check, and sharp. The blob store is one in memory, so a run spends none of
// the Hobby plan's blob operations. The walk checks the real store.
//
// Not a *.test.ts file, so CI's `bun test` (which has no database) skips it.

import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { inArray, sql } from "drizzle-orm";
import sharp from "sharp";
import type { BlobStore } from "../src/core/blob";

const REQUIRED_DATABASE = "potato_dev";
const env = parseEnv(readFileSync(".env.development.local", "utf8"));
const url = env.DATABASE_URL;
if (!url) throw new Error(".env.development.local has no DATABASE_URL");
if (decodeURIComponent(new URL(url).pathname.replace(/^\//, "")) !== REQUIRED_DATABASE) {
  console.error(`Refusing to run: .env.development.local does not name "${REQUIRED_DATABASE}".`);
  process.exit(1);
}
process.env.DATABASE_URL = url;
// No blob token: the app's real blob store must not be reached from here.
delete process.env.BLOB_READ_WRITE_TOKEN;

const { getDb } = await import("../src/db/client");
const { titleStatus, users, usernames } = await import("../src/db/schema");
const { FEATURE_FLAGS, isFlagOn, requireFlag } = await import("../src/core/flags");
const admin = await import("../src/core/flags/admin");
const friends = await import("../src/core/friends");
const { createPhotos, ORPHAN_AGE_MS } = await import("../src/core/photos");
const { postgresPhotoStore } = await import("../src/core/photos/postgres");
const { toStoredPhoto } = await import("../src/core/photos/image");
const { PHOTO_UPLOADS_PER_DAY } = await import("../src/core/photos/rule");
const { pgErrorCode } = await import("../src/core/pg-error");

const db = getDb();
const live = (await db.execute<{ name: string }>(sql`select current_database() as name`)).rows[0]?.name;
if (live !== REQUIRED_DATABASE) {
  console.error(`Refusing to run: connected to "${live}", not "${REQUIRED_DATABASE}".`);
  process.exit(1);
}
console.log(`Connected to ${live}.`);

if ((await admin.readEarlyAccess(FEATURE_FLAGS)).some((r) => r.flag === "friends" && r.releasedAt)) {
  console.error("Refusing to run: friends is released on potato_dev, so no account has it off.");
  process.exit(1);
}

// A blob store in memory, with a clock the sweep check can move.
let clock = Date.now();
const blobs = new Map<string, { bytes: Uint8Array; uploadedAt: Date }>();
const memoryBlobs: BlobStore = {
  async put(pathname, bytes) {
    if (blobs.has(pathname)) throw new Error("pathname taken");
    blobs.set(pathname, { bytes, uploadedAt: new Date(clock) });
  },
  async read(pathname) {
    const blob = blobs.get(pathname);
    return blob ? { stream: new Blob([blob.bytes as BlobPart]).stream(), size: blob.bytes.byteLength } : null;
  },
  async delete(pathnames) {
    for (const p of pathnames) blobs.delete(p);
  },
  async list(prefix) {
    return [...blobs].filter(([p]) => p.startsWith(prefix)).map(([pathname, b]) => ({ pathname, uploadedAt: b.uploadedAt }));
  },
};
const keyOf = (id: string) => createHash("md5").update(id).digest("hex");
const photos = createPhotos({
  requireFlag: (userId) => requireFlag(userId, "friends"),
  isReleased: () => isFlagOn(null, "friends"),
  store: postgresPhotoStore,
  blobs: memoryBlobs,
  toStoredPhoto,
  newPhotoId: () => randomBytes(16).toString("hex"),
  folderOf: keyOf,
  now: () => clock,
  log: () => {},
});

const runId = randomUUID().slice(0, 8);
const user = (key: string, name: string) => ({ id: `${key}-itest-photos-${runId}`, email: `dev-test-ph-${key}-${runId}@example.com`, name });
const A = user("a", `zp${runId} Alpha`);
const B = user("b", `zp${runId} Bravo`);
const D = user("d", `zp${runId} Delta`); // the feature, no username
const E = user("e", `zp${runId} Echo`); // a username, no feature
const ALL = [A, B, D, E];
const handle = (key: string) => `p${runId}_${key}`;

let checks = 0;
const check = (label: string) => console.log(`  ok ${++checks}: ${label}`);
const OFF = { ok: false, error: { code: "feature_off" } };
const NOT_FOUND = { ok: false, error: { code: "photo_not_found" } };
const row = async (id: string) =>
  (
    await db.execute<{ photo_id: string | null; pathname: string | null; uploads_in_window: number }>(
      sql`select photo_id, pathname, uploads_in_window from profile_photos where user_id = ${id}`,
    )
  ).rows[0];
async function sqlState(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (error) {
    return pgErrorCode(error) ?? "unknown";
  }
}
async function upload(who: string): Promise<string> {
  const jpeg = await sharp({ create: { width: 900, height: 600, channels: 3, background: "#c86428" } })
    .jpeg()
    .withExif({ IFD0: { Make: "Potato Phone" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "37/1 46/1 30/1" } })
    .toBuffer();
  const set = await photos.setPhoto(who, new Uint8Array(jpeg));
  if (!set.ok) throw new Error(`upload refused: ${JSON.stringify(set.error)}`);
  return set.value.photo;
}
const blobsOf = (id: string) => [...blobs.keys()].filter((p) => p.startsWith(`avatars/${keyOf(id)}/`));

await db.insert(users).values(ALL);
try {
  // 1. Flag off: refused, nothing written.
  assert.deepEqual(await photos.setPhoto(A.id, new Uint8Array([0xff, 0xd8, 0xff])), OFF);
  assert.deepEqual(await photos.removePhoto(A.id), OFF);
  assert.deepEqual(await photos.readPhoto(A.id, "0".repeat(32)), OFF);
  assert.equal(await row(A.id), undefined);
  assert.equal(blobs.size, 0);
  check("with the friends flag off, upload, remove, and read are refused and nothing is written");

  for (const u of [A, B, D]) {
    const g = await admin.grantFlag(FEATURE_FLAGS, "friends", u.email);
    if (!g.ok) throw new Error(`grant failed: ${g.reason}`);
  }
  await db.insert(usernames).values([
    { userId: A.id, username: handle("a") },
    { userId: B.id, username: handle("b") },
    { userId: E.id, username: handle("e") },
  ]);

  // 2. An upload: a row, a blob in the owner's folder, stored small and clean.
  const first = await upload(A.id);
  const r1 = await row(A.id);
  assert.equal(r1?.photo_id, first);
  assert.equal(r1?.pathname, `avatars/${keyOf(A.id)}/${first}.webp`);
  assert.equal(r1?.uploads_in_window, 1);
  assert.deepEqual(blobsOf(A.id), [r1?.pathname]);
  const storedBytes = blobs.get(r1!.pathname!)!.bytes;
  const stored = await sharp(storedBytes).metadata();
  assert.equal(stored.format, "webp");
  assert.equal(stored.exif, undefined);
  check("an upload writes the row and one blob in the owner's folder, a small WebP with no EXIF or location");

  // 3. Who may see it.
  assert.equal((await photos.readPhoto(A.id, first)).ok, true);
  assert.equal((await photos.readPhoto(B.id, first)).ok, true);
  assert.deepEqual(await photos.readPhoto(D.id, first), NOT_FOUND, "no username: could find nobody, sees nobody's photo");
  assert.deepEqual(await photos.readPhoto(E.id, first), OFF);
  assert.deepEqual(await photos.readPhoto(B.id, "f".repeat(32)), NOT_FOUND);
  assert.deepEqual(await photos.readPhoto(B.id, first.toUpperCase()), NOT_FOUND);
  await admin.revokeFlag(FEATURE_FLAGS, "friends", A.email);
  assert.deepEqual(await photos.readPhoto(B.id, first), NOT_FOUND, "the owner's grant revoked: their photo is gone with them");
  await admin.grantFlag(FEATURE_FLAGS, "friends", A.email);
  assert.equal((await photos.readPhoto(B.id, first)).ok, true);
  await db.execute(sql`delete from usernames where user_id = ${A.id}`);
  assert.deepEqual(await photos.readPhoto(B.id, first), NOT_FOUND, "an owner with no username can't be found, so neither can their photo");
  assert.equal((await photos.readPhoto(A.id, first)).ok, true, "but they see their own");
  await db.insert(usernames).values({ userId: A.id, username: handle("a") });
  check("its owner and anyone with a username see it; no username, no feature, a revoked owner, and a guessed id do not");

  // 4. Friends shows it wherever the person appears.
  const settings = await friends.getFriendSettings(A.id);
  assert.equal(settings.ok && settings.value.photo, first);
  const searched = await friends.searchPeople(B.id, handle("a"));
  assert.equal(searched.ok && searched.value[0]?.photo, first);
  const linked = await friends.findByLink(B.id, handle("a"));
  assert.equal(linked.ok && linked.value.kind === "person" && linked.value.person.photo, first);
  const self = await friends.findByLink(A.id, handle("a"));
  assert.equal(self.ok && self.value.kind === "self" && self.value.photo, first);
  await friends.actOnFriend(B.id, { username: handle("a"), key: keyOf(A.id) }, "send");
  const incoming = await friends.getFriends(A.id);
  assert.equal(incoming.ok && incoming.value.incoming[0]?.photo, null, "B has no photo");
  const outgoing = await friends.getFriends(B.id);
  assert.equal(outgoing.ok && outgoing.value.outgoing[0]?.photo, first);
  await friends.actOnFriend(A.id, { username: handle("b"), key: keyOf(B.id) }, "accept");
  const lists = await friends.getFriendLists(B.id, handle("a"));
  assert.equal(lists.ok && lists.value.friend.photo, first);
  await db.insert(titleStatus).values({ userId: A.id, mediaType: "movie", tmdbId: 603, status: "seen", rating: 8, review: null, reviewVisibility: "friends" });
  const onCard = await friends.getFriendsOnTitles(B.id, [{ mediaType: "movie", tmdbId: 603 }]);
  assert.equal(onCard.ok && onCard.value[0]?.friends[0]?.photo, first);
  check("the photo id comes with the person in settings, search, a link, requests, a friend's lists, and ratings on a card");

  // 5. Replace: a new id and blob; the old id is gone and its blob deleted.
  const second = await upload(A.id);
  assert.notEqual(second, first);
  assert.equal((await row(A.id))?.photo_id, second);
  assert.deepEqual(blobsOf(A.id), [`avatars/${keyOf(A.id)}/${second}.webp`]);
  assert.deepEqual(await photos.readPhoto(B.id, first), NOT_FOUND);
  assert.equal((await photos.readPhoto(B.id, second)).ok, true);
  check("replacing a photo gives it a new id, deletes the old blob, and the old id is no longer found");

  // 6. Two uploads at once: one wins, the other's blob is not left behind.
  const [x, y] = await Promise.all([upload(A.id), upload(A.id)]);
  const now = (await row(A.id))?.photo_id;
  assert.ok(now === x || now === y);
  assert.deepEqual(blobsOf(A.id), [`avatars/${keyOf(A.id)}/${now}.webp`]);
  check("two uploads at once leave one photo and one blob");

  // 7. Remove: the row keeps its upload count, the blob goes, and the person shows the default.
  assert.deepEqual(await photos.removePhoto(A.id), { ok: true, value: null });
  const removed = await row(A.id);
  assert.equal(removed?.photo_id, null);
  assert.equal(removed?.pathname, null);
  assert.equal(removed?.uploads_in_window, 4);
  assert.deepEqual(blobsOf(A.id), []);
  assert.deepEqual(await photos.readPhoto(A.id, now), NOT_FOUND);
  const after = await friends.getFriends(B.id);
  assert.equal(after.ok && after.value.friends[0]?.photo, null);
  assert.deepEqual(await photos.removePhoto(D.id), { ok: true, value: null }, "removing when there was never a photo is fine");
  check("removing a photo clears the row, deletes the blob, and friends see the default again");

  // 8. The day's cap, and a new day.
  await db.execute(sql`update profile_photos set uploads_in_window = ${PHOTO_UPLOADS_PER_DAY} where user_id = ${A.id}`);
  const capped = await photos.setPhoto(A.id, new Uint8Array(await sharp({ create: { width: 10, height: 10, channels: 3, background: "#000" } }).png().toBuffer()));
  assert.deepEqual(capped, { ok: false, error: { code: "too_many_photos" } });
  assert.deepEqual(blobsOf(A.id), []);
  await db.execute(sql`update profile_photos set uploads_window_started_at = now() - interval '25 hours' where user_id = ${A.id}`);
  await upload(A.id);
  assert.equal((await row(A.id))?.uploads_in_window, 1);
  check(`at most ${PHOTO_UPLOADS_PER_DAY} uploads in a day, and a new day starts the count again`);

  // 9. A bad upload changes nothing.
  const before = await row(A.id);
  for (const bad of [new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"), new Uint8Array()]) {
    assert.equal((await photos.setPhoto(A.id, bad)).ok, false);
  }
  assert.deepEqual(await row(A.id), before);
  check("an SVG or an empty file is refused, and the row and count stay as they were");

  // 10. The database's own refusals.
  assert.equal(await sqlState(() => db.execute(sql`update profile_photos set photo_id = 'NOT-HEX' where user_id = ${A.id}`)), "23514");
  assert.equal(await sqlState(() => db.execute(sql`update profile_photos set pathname = null where user_id = ${A.id}`)), "23514");
  assert.equal(await sqlState(() => db.execute(sql`update profile_photos set uploads_in_window = -1 where user_id = ${A.id}`)), "23514");
  const aPhoto = (await row(A.id))?.photo_id;
  await upload(B.id);
  assert.equal(await sqlState(() => db.execute(sql`update profile_photos set photo_id = ${aPhoto} where user_id = ${B.id}`)), "23505");
  assert.equal(await sqlState(() => db.execute(sql`insert into profile_photos (user_id) values ('no-such-user')`)), "23503");
  check("the table refuses a malformed id, an id without a pathname, a negative count, a shared id, and an unknown user");

  // 11. Deleting an account: its row goes with it; the sweep deletes what the delete left in the store.
  const left = blobsOf(B.id);
  assert.equal(left.length, 1);
  await db.delete(users).where(inArray(users.id, [B.id]));
  assert.equal(await row(B.id), undefined);
  assert.equal(await photos.sweepLeftovers(), 0, "too new to sweep: it could be an upload on its way");
  clock += ORPHAN_AGE_MS + 1000;
  assert.ok((await photos.sweepLeftovers()) >= 1);
  assert.deepEqual(blobsOf(B.id), []);
  assert.equal(blobsOf(A.id).length, 1, "a photo still in use stays");
  // deleteAllPhotosOf (what core/account/delete.ts runs first) empties the folder.
  assert.equal(await photos.deleteAllPhotosOf(A.id), 1);
  assert.deepEqual(blobsOf(A.id), []);
  check("a deleted account's row cascades, the sweep deletes its left-over blob and keeps photos in use, and deleteAllPhotosOf empties a folder");
} finally {
  await db.delete(users).where(inArray(users.id, ALL.map((u) => u.id)));
}
console.log(`All ${checks} checks passed. Test users deleted.`);
