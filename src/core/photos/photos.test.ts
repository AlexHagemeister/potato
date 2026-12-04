import { describe, expect, test } from "bun:test";
import { BlobUnavailableError, type BlobStore } from "../blob";
import { fail, ok, type Result } from "../result";
import { createPhotos, ORPHAN_AGE_MS, type PhotoStore } from "./photos";
import { PHOTO_UPLOADS_PER_DAY } from "./rule";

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

interface Account {
  username: string | null;
  feature: boolean;
}

/** The photo store in memory, with the same rule for who may see a photo as postgres.ts. */
function memoryStore(accounts: Map<string, Account>) {
  const rows = new Map<string, { photoId: string | null; pathname: string | null; count: number }>();
  const store: PhotoStore = {
    async countUpload(userId, max) {
      if (!accounts.has(userId)) return "unknown_user";
      const row = rows.get(userId) ?? { photoId: null, pathname: null, count: 0 };
      if (row.count >= max) return "too_many";
      rows.set(userId, { ...row, count: row.count + 1 });
      return "counted";
    },
    async dayIsFull(userId, max) {
      return (rows.get(userId)?.count ?? 0) >= max;
    },
    async setPhoto(userId, photo) {
      const row = rows.get(userId);
      if (!row || !accounts.has(userId)) return "unknown_user";
      const replaced = row.pathname;
      rows.set(userId, { ...row, photoId: photo?.id ?? null, pathname: photo?.pathname ?? null });
      return { replaced };
    },
    async visiblePathname(readerId, photoId, released) {
      for (const [owner, row] of rows) {
        if (row.photoId !== photoId) continue;
        if (owner === readerId) return row.pathname;
        const o = accounts.get(owner);
        const r = accounts.get(readerId);
        if (o?.username && r?.username && (released || o.feature)) return row.pathname;
        return null;
      }
      return null;
    },
    async inUse(pathnames) {
      const used = new Set([...rows.values()].map((r) => r.pathname));
      return new Set(pathnames.filter((p) => used.has(p)));
    },
  };
  return { store, rows };
}

function setup() {
  let clock = 1_000_000_000;
  const now = () => clock;
  const accounts = new Map<string, Account>([
    ["alice", { username: "alice", feature: true }],
    ["bob", { username: "bob", feature: true }],
    ["nameless", { username: null, feature: true }],
    ["off", { username: "off", feature: false }],
  ]);
  const blob = memoryBlobs(now);
  const mem = memoryStore(accounts);
  let n = 0;
  let decoded = 0;
  const logged: string[] = [];
  const photos = createPhotos({
    requireFlag: async (userId) => (accounts.get(userId as string)?.feature ? ok(null) : fail({ code: "feature_off" })),
    isReleased: async () => false,
    store: mem.store,
    blobs: blob.store,
    toStoredPhoto: async (bytes): Promise<Result<Uint8Array>> =>
      ++decoded && bytes instanceof Uint8Array && bytes.byteLength > 0 ? ok(new Uint8Array([1, 2, 3])) : fail({ code: "invalid_photo", reason: "empty" }),
    newPhotoId: () => (++n).toString(16).padStart(32, "0"),
    folderOf: (userId) => `f-${userId}`,
    now,
    log: (message) => void logged.push(message),
  });
  return { photos, blob, mem, accounts, logged, decodes: () => decoded, advance: (ms: number) => (clock += ms) };
}

const upload = new Uint8Array([9]);

describe("photos", () => {
  test("upload, replace, and remove: the old blob goes each time, and the old id stops being found", async () => {
    const { photos, blob } = setup();
    const first = await photos.setPhoto("alice", upload);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect([...blob.blobs.keys()]).toEqual([`avatars/f-alice/${first.value.photo}.webp`]);

    const second = await photos.setPhoto("alice", upload);
    if (!second.ok) throw new Error("replace failed");
    expect(second.value.photo).not.toBe(first.value.photo);
    expect([...blob.blobs.keys()]).toEqual([`avatars/f-alice/${second.value.photo}.webp`]);
    expect(await photos.readPhoto("bob", first.value.photo)).toEqual({ ok: false, error: { code: "photo_not_found" } });
    expect((await photos.readPhoto("bob", second.value.photo)).ok).toBe(true);

    expect(await photos.removePhoto("alice")).toEqual({ ok: true, value: null });
    expect(blob.blobs.size).toBe(0);
    expect(await photos.readPhoto("alice", second.value.photo)).toEqual({ ok: false, error: { code: "photo_not_found" } });
    // Removing again, or with nothing ever uploaded, is fine.
    expect(await photos.removePhoto("alice")).toEqual({ ok: true, value: null });
    expect(await photos.removePhoto("bob")).toEqual({ ok: true, value: null });
  });

  test("who may see a photo: its owner, and anyone with a username while the owner has the feature", async () => {
    const { photos, accounts } = setup();
    const set = await photos.setPhoto("alice", upload);
    if (!set.ok) throw new Error("upload failed");
    const id = set.value.photo;
    const read = await photos.readPhoto("alice", id);
    expect(read.ok && read.value.contentType).toBe("image/webp");
    expect((await photos.readPhoto("bob", id)).ok).toBe(true);
    // No username yet: they could not find anyone in Friends either.
    expect(await photos.readPhoto("nameless", id)).toEqual({ ok: false, error: { code: "photo_not_found" } });
    // No feature: refused before anything is read.
    expect(await photos.readPhoto("off", id)).toEqual({ ok: false, error: { code: "feature_off" } });
    expect(await photos.readPhoto(null, id)).toEqual({ ok: false, error: { code: "feature_off" } });
    // The owner loses the feature: nobody else can see their photo any more.
    accounts.set("alice", { username: "alice", feature: false });
    expect(await photos.readPhoto("bob", id)).toEqual({ ok: false, error: { code: "photo_not_found" } });
  });

  test("a guessed or malformed id is not found, like one that never existed", async () => {
    const { photos } = setup();
    await photos.setPhoto("alice", upload);
    for (const id of ["0".repeat(32), "../avatars/f-alice/x", "ABCDEF" + "0".repeat(26), 42, null]) {
      expect(await photos.readPhoto("bob", id)).toEqual({ ok: false, error: { code: "photo_not_found" } });
    }
  });

  test("with the flag off nothing is read or written", async () => {
    const { photos, blob, mem } = setup();
    expect(await photos.setPhoto("off", upload)).toEqual({ ok: false, error: { code: "feature_off" } });
    expect(await photos.removePhoto("off")).toEqual({ ok: false, error: { code: "feature_off" } });
    expect(blob.blobs.size).toBe(0);
    expect(mem.rows.size).toBe(0);
  });

  test("a bad upload is refused before it counts or reaches the store", async () => {
    const { photos, blob, mem } = setup();
    expect(await photos.setPhoto("alice", new Uint8Array())).toEqual({ ok: false, error: { code: "invalid_photo", reason: "empty" } });
    expect(blob.blobs.size).toBe(0);
    expect(mem.rows.size).toBe(0);
  });

  test(`at most ${PHOTO_UPLOADS_PER_DAY} uploads a day`, async () => {
    const { photos, blob, decodes } = setup();
    for (let i = 0; i < PHOTO_UPLOADS_PER_DAY; i++) expect((await photos.setPhoto("alice", upload)).ok).toBe(true);
    expect(decodes()).toBe(PHOTO_UPLOADS_PER_DAY);
    expect(await photos.setPhoto("alice", upload)).toEqual({ ok: false, error: { code: "too_many_photos" } });
    expect(blob.blobs.size).toBe(1);
    // A full day is refused before the image is decoded.
    expect(decodes()).toBe(PHOTO_UPLOADS_PER_DAY);
  });

  test("the store down: the upload answers unavailable, and a photo read too", async () => {
    const { photos, blob } = setup();
    const set = await photos.setPhoto("alice", upload);
    if (!set.ok) throw new Error("upload failed");
    blob.state.down = true;
    expect(await photos.setPhoto("alice", upload)).toEqual({ ok: false, error: { code: "photos_unavailable" } });
    expect(await photos.readPhoto("bob", set.value.photo)).toEqual({ ok: false, error: { code: "photos_unavailable" } });
  });

  test("an old blob that won't delete is left for the sweep, and the new photo still stands", async () => {
    const { photos, blob, advance } = setup();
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
    const { photos, blob, mem } = setup();
    await photos.setPhoto("alice", upload);
    // The user's row is gone (cascade) by the time the photo would be saved, after its blob went up.
    mem.store.setPhoto = async () => "unknown_user";
    expect(await photos.setPhoto("bob", upload)).toEqual({ ok: false, error: { code: "unknown_user" } });
    expect([...blob.blobs.keys()].every((p) => p.startsWith("avatars/f-alice/"))).toBe(true);
    // And when the save itself throws, the new blob goes too, and the error reaches the caller.
    mem.store.setPhoto = async () => {
      throw new Error("database down");
    };
    await expect(photos.setPhoto("bob", upload)).rejects.toThrow("database down");
    expect([...blob.blobs.keys()].every((p) => p.startsWith("avatars/f-alice/"))).toBe(true);
  });

  test("deleting an account's photos deletes every blob in its folder, and no one else's", async () => {
    const { photos, blob } = setup();
    await photos.setPhoto("alice", upload);
    await photos.setPhoto("bob", upload);
    blob.blobs.set("avatars/f-alice/leftover.webp", { bytes: upload, uploadedAt: new Date() });
    expect(await photos.deleteAllPhotosOf("alice")).toBe(2);
    expect([...blob.blobs.keys()].every((p) => p.startsWith("avatars/f-bob/"))).toBe(true);
  });
});
