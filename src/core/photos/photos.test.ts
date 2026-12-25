import { beforeAll, describe, expect, test } from "bun:test";
import { eq, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { profilePhotos, usernames, users } from "@/db/schema";
import { emptyDatabase } from "@/db/test-database";
import { BlobUnavailableError, type BlobStore } from "../blob";
import { fail, ok, type Result } from "../result";
import { createPhotos, ORPHAN_AGE_MS, type PhotoStore } from "./photos";
import { createPostgresPhotoStore } from "./postgres";
import { PHOTO_UPLOADS_PER_DAY } from "./rule";

// The rules run on the real store (postgres.ts) and a real Postgres in this process (src/db/test-database.ts), since
// who may see a photo and the daily cap live in its SQL. The blob store is one in memory. Two uploads at the same
// moment are checked by scripts/photos-integration.ts.

beforeAll(emptyDatabase, 60_000);

/** A blob store in memory. `down` makes every call fail as the real one does when it can't be reached. */
function memoryBlobs(now: () => number) {
  const blobs = new Map<string, { bytes: Uint8Array; uploadedAt: Date }>();
  const state = { down: false, failDeletes: false };
  const check = () => {
    if (state.down) throw new BlobUnavailableError("down");
  };
  const store: BlobStore = {
    async put(pathname, bytes) {
      check();
      if (blobs.has(pathname)) throw new BlobUnavailableError("taken");
      blobs.set(pathname, { bytes, uploadedAt: new Date(now()) });
    },
    async read(pathname) {
      check();
      const blob = blobs.get(pathname);
      if (!blob) return null;
      return { stream: new Blob([blob.bytes as BlobPart]).stream() };
    },
    async delete(pathnames) {
      check();
      if (state.failDeletes) throw new BlobUnavailableError("delete failed");
      for (const p of pathnames) blobs.delete(p);
    },
    async list(prefix) {
      check();
      return [...blobs].filter(([p]) => p.startsWith(prefix)).map(([pathname, b]) => ({ pathname, uploadedAt: b.uploadedAt }));
    },
  };
  return { store, blobs, state };
}

/** Every profile_photos row, by account. */
async function rowsOf(db: Db) {
  const rows = await db
    .select({ userId: profilePhotos.userId, photoId: profilePhotos.photoId, pathname: profilePhotos.pathname, count: profilePhotos.uploadsInWindow })
    .from(profilePhotos);
  return new Map(rows.map(({ userId, ...row }) => [userId, row]));
}

/** Moves the start of every account's upload day this many hours into the past. */
const hoursPass = (db: Db, hours: number) =>
  db.update(profilePhotos).set({ uploadsWindowStartedAt: sql`${profilePhotos.uploadsWindowStartedAt} - make_interval(hours => ${hours})` });

/** A store that must not be reached. */
const noStore = new Proxy({} as PhotoStore, {
  get(_target, name) {
    throw new Error(`the store was asked: ${String(name)}`);
  },
});

/** Accounts alice and bob, who have usernames, and nameless, who has none. `store` replaces calls of the real one. */
async function setup(store: Partial<PhotoStore> = {}) {
  const db = await emptyDatabase();
  await db.insert(users).values(["alice", "bob", "nameless"].map((id) => ({ id, name: id, email: `${id}@example.com` })));
  await db.insert(usernames).values(["alice", "bob"].map((id) => ({ userId: id, username: id })));
  let clock = 1_000_000_000;
  const now = () => clock;
  const blob = memoryBlobs(now);
  const real = createPostgresPhotoStore(() => db);
  let n = 0;
  let decoded = 0;
  const deps = {
    blobs: blob.store,
    toStoredPhoto: async (bytes: unknown): Promise<Result<Uint8Array>> =>
      ++decoded && bytes instanceof Uint8Array && bytes.byteLength > 0 ? ok(new Uint8Array([1, 2, 3])) : fail({ code: "invalid_photo", reason: "empty" }),
    newPhotoId: () => (++n).toString(16).padStart(32, "0"),
    folderOf: (userId: string) => `f-${userId}`,
    now,
    log: () => {},
  };
  const photos = createPhotos({ ...deps, store: { ...real, ...store } });
  return { db, photos, deps, blob, store: real, decodes: () => decoded, advance: (ms: number) => (clock += ms) };
}

const NOT_FOUND = { ok: false, error: { code: "photo_not_found" } } as const;

const upload = new Uint8Array([9]);

describe("photos", () => {
  test("upload, replace, and remove: the old blob goes each time, and the old id stops being found", async () => {
    const { photos, blob } = await setup();
    const first = await photos.setPhoto("alice", upload);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect([...blob.blobs.keys()]).toEqual([`avatars/f-alice/${first.value.photo}.webp`]);

    const second = await photos.setPhoto("alice", upload);
    if (!second.ok) throw new Error("replace failed");
    expect(second.value.photo).not.toBe(first.value.photo);
    expect([...blob.blobs.keys()]).toEqual([`avatars/f-alice/${second.value.photo}.webp`]);
    expect(await photos.readPhoto("bob", first.value.photo)).toEqual(NOT_FOUND);
    expect((await photos.readPhoto("bob", second.value.photo)).ok).toBe(true);
    const bobs = await photos.setPhoto("bob", upload);
    if (!bobs.ok) throw new Error("upload failed");

    expect(await photos.removePhoto("alice")).toEqual({ ok: true, value: null });
    expect(await photos.readPhoto("alice", second.value.photo)).toEqual(NOT_FOUND);
    // Only alice's went.
    expect([...blob.blobs.keys()]).toEqual([`avatars/f-bob/${bobs.value.photo}.webp`]);
    expect((await photos.readPhoto("bob", bobs.value.photo)).ok).toBe(true);
    // Removing again, or with nothing ever uploaded, is fine.
    expect(await photos.removePhoto("alice")).toEqual({ ok: true, value: null });
    expect(await photos.removePhoto("nameless")).toEqual({ ok: true, value: null });
  });

  test("who may see a photo: its owner, and anyone with a username", async () => {
    const { photos } = await setup();
    const set = await photos.setPhoto("alice", upload);
    if (!set.ok) throw new Error("upload failed");
    const id = set.value.photo;
    const read = await photos.readPhoto("alice", id);
    expect(read.ok && read.value.contentType).toBe("image/webp");
    expect((await photos.readPhoto("bob", id)).ok).toBe(true);
    // No username yet: they could not find anyone in Friends either.
    expect(await photos.readPhoto("nameless", id)).toEqual(NOT_FOUND);
    // Signed out: refused before anything is read.
    expect(await photos.readPhoto(null, id)).toEqual({ ok: false, error: { code: "invalid_user" } });
  });

  test("the photo of someone with no username is seen by its owner alone", async () => {
    const { photos } = await setup();
    const set = await photos.setPhoto("nameless", upload);
    if (!set.ok) throw new Error("upload failed");
    // Nobody can find them in Friends, so nobody else sees their photo.
    expect(await photos.readPhoto("alice", set.value.photo)).toEqual(NOT_FOUND);
    expect((await photos.readPhoto("nameless", set.value.photo)).ok).toBe(true);
  });

  test("a guessed or malformed id is not found, like one that never existed", async () => {
    const { photos } = await setup();
    await photos.setPhoto("alice", upload);
    for (const id of ["0".repeat(32), "../avatars/f-alice/x", "ABCDEF" + "0".repeat(26), 42, null]) {
      expect(await photos.readPhoto("bob", id)).toEqual(NOT_FOUND);
    }
  });

  test("a signed-out caller can neither upload nor remove, and nothing is read or written", async () => {
    const { deps, blob } = await setup();
    const photos = createPhotos({ ...deps, store: noStore });
    expect(await photos.setPhoto(null, upload)).toEqual({ ok: false, error: { code: "invalid_user" } });
    expect(await photos.removePhoto(null)).toEqual({ ok: false, error: { code: "invalid_user" } });
    expect(blob.blobs.size).toBe(0);
  });

  test("a bad upload is refused before it counts or reaches the store", async () => {
    const { db, photos, blob } = await setup();
    expect(await photos.setPhoto("alice", new Uint8Array())).toEqual({ ok: false, error: { code: "invalid_photo", reason: "empty" } });
    expect(blob.blobs.size).toBe(0);
    expect((await rowsOf(db)).size).toBe(0);
  });

  test(`at most ${PHOTO_UPLOADS_PER_DAY} uploads a day`, async () => {
    const { photos, blob, decodes } = await setup();
    for (let i = 0; i < PHOTO_UPLOADS_PER_DAY; i++) expect((await photos.setPhoto("alice", upload)).ok).toBe(true);
    expect(decodes()).toBe(PHOTO_UPLOADS_PER_DAY);
    expect(await photos.setPhoto("alice", upload)).toEqual({ ok: false, error: { code: "too_many_photos" } });
    expect(blob.blobs.size).toBe(1);
    // A full day is refused before the image is decoded.
    expect(decodes()).toBe(PHOTO_UPLOADS_PER_DAY);
  });

  test("the count itself refuses an upload past the cap, whatever the check before it said", async () => {
    // Asked directly: core asks dayIsFull first, so only uploads landing at once get this far.
    const { db, store } = await setup();
    expect(await store.countUpload("alice", 2)).toBe("counted");
    expect(await store.dayIsFull("alice", 2)).toBe(false);
    expect(await store.countUpload("alice", 2)).toBe("counted");
    expect(await store.dayIsFull("alice", 2)).toBe(true);
    // Late in the same day it still refuses.
    await hoursPass(db, 23);
    expect(await store.countUpload("alice", 2)).toBe("too_many");
    expect((await rowsOf(db)).get("alice")?.count).toBe(2);
    // One account's day is its own.
    expect(await store.dayIsFull("bob", 2)).toBe(false);
    expect(await store.countUpload("bob", 2)).toBe("counted");
  });

  test("a day runs from its first upload, and the next one starts the count again", async () => {
    const { db, photos } = await setup();
    const uploads = async (n: number) => {
      for (let i = 0; i < n; i++) expect((await photos.setPhoto("alice", upload)).ok).toBe(true);
    };
    const count = async () => (await rowsOf(db)).get("alice")?.count;
    await uploads(1);
    await hoursPass(db, 23);
    // Still the same day, and these don't move its start.
    await uploads(PHOTO_UPLOADS_PER_DAY - 1);
    expect(await photos.setPhoto("alice", upload)).toEqual({ ok: false, error: { code: "too_many_photos" } });
    await hoursPass(db, 2);
    await uploads(1);
    expect(await count()).toBe(1);
    // The new day started with that upload, so it holds the next ones too.
    await uploads(1);
    expect(await count()).toBe(2);
  });

  test("removing a photo gives no uploads back", async () => {
    const { db, photos } = await setup();
    await photos.setPhoto("alice", upload);
    await photos.removePhoto("alice");
    expect((await rowsOf(db)).get("alice")).toEqual({ photoId: null, pathname: null, count: 1 });
  });

  test("an account that does not exist can't upload, and nothing is stored", async () => {
    const { db, photos, blob } = await setup();
    expect(await photos.setPhoto("ghost", upload)).toEqual({ ok: false, error: { code: "unknown_user" } });
    expect(blob.blobs.size).toBe(0);
    expect((await rowsOf(db)).size).toBe(0);
  });

  test("the store down: the upload answers unavailable, and a photo read too", async () => {
    const { photos, blob } = await setup();
    const set = await photos.setPhoto("alice", upload);
    if (!set.ok) throw new Error("upload failed");
    blob.state.down = true;
    expect(await photos.setPhoto("alice", upload)).toEqual({ ok: false, error: { code: "photos_unavailable" } });
    expect(await photos.readPhoto("bob", set.value.photo)).toEqual({ ok: false, error: { code: "photos_unavailable" } });
  });

  test("an old blob that won't delete is left for the sweep, and the new photo still stands", async () => {
    const { photos, blob, advance } = await setup();
    const first = await photos.setPhoto("alice", upload);
    blob.state.failDeletes = true;
    const second = await photos.setPhoto("alice", upload);
    expect(second.ok).toBe(true);
    expect(blob.blobs.size).toBe(2);
    blob.state.failDeletes = false;
    // Too new for the sweep yet: it could be an upload still on its way.
    expect(await photos.sweepLeftovers()).toBe(0);
    advance(ORPHAN_AGE_MS + 1);
    expect(await photos.sweepLeftovers()).toBe(1);
    if (!first.ok || !second.ok) return;
    expect([...blob.blobs.keys()]).toEqual([`avatars/f-alice/${second.value.photo}.webp`]);
  });

  test("a user deleted while their upload was on its way leaves no blob behind", async () => {
    const { db, photos, blob } = await setup();
    await photos.setPhoto("alice", upload);
    // The user goes, and their row with them (cascade), after the blob went up and before the photo is saved.
    const put = blob.store.put;
    blob.store.put = async (...args) => {
      await put(...args);
      await db.delete(users).where(eq(users.id, "bob"));
    };
    expect(await photos.setPhoto("bob", upload)).toEqual({ ok: false, error: { code: "unknown_user" } });
    expect([...blob.blobs.keys()].every((p) => p.startsWith("avatars/f-alice/"))).toBe(true);
  });

  test("a save that throws takes the new blob with it, and the error reaches the caller", async () => {
    const { photos, blob } = await setup({
      setPhoto: async () => {
        throw new Error("database down");
      },
    });
    await expect(photos.setPhoto("bob", upload)).rejects.toThrow("database down");
    expect(blob.blobs.size).toBe(0);
  });

  test("deleting an account's photos deletes every blob in its folder, and no one else's", async () => {
    const { photos, blob } = await setup();
    await photos.setPhoto("alice", upload);
    await photos.setPhoto("bob", upload);
    blob.blobs.set("avatars/f-alice/leftover.webp", { bytes: upload, uploadedAt: new Date() });
    expect(await photos.deleteAllPhotosOf("alice")).toBe(2);
    expect([...blob.blobs.keys()].every((p) => p.startsWith("avatars/f-bob/"))).toBe(true);
  });

  test("deleting the account takes its photo row, and the photo stops being found", async () => {
    const { db, photos } = await setup();
    const gone = await photos.setPhoto("alice", upload);
    const kept = await photos.setPhoto("bob", upload);
    if (!gone.ok || !kept.ok) throw new Error("upload failed");
    await db.delete(users).where(eq(users.id, "alice"));
    expect([...(await rowsOf(db)).keys()]).toEqual(["bob"]);
    expect(await photos.readPhoto("bob", gone.value.photo)).toEqual(NOT_FOUND);
    expect((await photos.readPhoto("bob", kept.value.photo)).ok).toBe(true);
  });
});
