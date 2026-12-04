// Profile photos (issue 223, part of Friends, issue 221): upload, replace,
// remove, and who may see one. Every function a user reaches is behind the
// `friends` flag.
//
// The rules, here in core so the app and the future AI connection get the
// same answers (CLAUDE.md architecture rule 3, VISION invariant 7):
//
//   - A photo is only ever one the user uploaded. Nothing takes the Google
//     account's picture.
//   - An upload is checked by its bytes and stored re-made (image.ts): a
//     small square WebP with no EXIF or location left in it.
//   - Each upload gets a new random photo id and a new blob. Replacing a
//     photo points the user's row at the new one and then deletes the old
//     blob, and removing it clears the row and then deletes the blob. A
//     reader asks for a photo by id, so an old id simply stops being found:
//     no screen can show a photo after its owner replaced or removed it.
//   - Who may see a photo: its owner, and anyone who could see its owner in
//     Friends. That is a search for the exact username, which finds anyone
//     with the feature and a username (findByLink is the same search), so:
//     the owner has the feature and a username, and so does the reader. A
//     reader without the feature, without a username yet, or signed out, and
//     anyone asking for a photo id that is not the owner's current one, gets
//     `photo_not_found`, the same answer as for an id that never existed.
//   - At most PHOTO_UPLOADS_PER_DAY uploads a day per account (rule.ts).
//
// With the flag off for an account, every function a user reaches answers
// `feature_off` before it checks the input or touches a table or the store.
//
// createPhotos binds the rules to a flag check, a store, and a blob store.
// The app binds the real ones in index.ts. Tests bind them in memory.
import { BlobUnavailableError, type BlobRead, type BlobStore } from "../blob";
import { fail, ok, validateUserId, type Result } from "../result";
import { PHOTO_CONTENT_TYPE, PHOTO_ID, PHOTO_UPLOADS_PER_DAY } from "./rule";

/** Where every photo blob lives: one folder per account, so the account's blobs can be listed and deleted together. */
export const PHOTO_PREFIX = "avatars/";

/** A blob for a photo older than this that no row names is left over, and the sweep deletes it. */
export const ORPHAN_AGE_MS = 60 * 60 * 1000;

export interface PhotoStore {
  /**
   * Counts one upload against the account's day, and answers `too_many` when
   * it has made `max` already since its day began (the day begins at its
   * first upload after the last day ended). `unknown_user` when no user has
   * this id.
   */
  countUpload(userId: string, max: number): Promise<"counted" | "too_many" | "unknown_user">;
  /**
   * Whether the account has made `max` uploads in its current day already, by
   * the same rule as countUpload, without counting anything. A cheap read
   * before the image is decoded; countUpload still decides.
   */
  dayIsFull(userId: string, max: number): Promise<boolean>;
  /**
   * Makes `photo` the user's photo, or clears it (null), in one statement,
   * and returns the pathname of the photo it replaced (null: none), or
   * `unknown_user` when the user has no row (countUpload makes it; a user
   * deleted meanwhile has none).
   */
  setPhoto(userId: string, photo: { id: string; pathname: string } | null): Promise<{ replaced: string | null } | "unknown_user">;
  /**
   * The pathname of the photo with this id, when it is someone's photo now
   * and the reader may see it (the rule at the top): the reader is its
   * owner, or the owner and the reader both have a username and the owner
   * has the feature (everyone when `released`, else those with a grant).
   * The reader's own feature is checked before this runs. Null otherwise.
   */
  visiblePathname(readerId: string, photoId: string, released: boolean): Promise<string | null>;
  /** Of these pathnames, the ones some row names as a photo now. */
  inUse(pathnames: readonly string[]): Promise<Set<string>>;
}

/** The deps that make the parts that differ in tests: the id, the pathname's folder, the image work, the clock. */
export interface PhotoDeps {
  /** Ok when the Friends flag is on for this account, otherwise `feature_off`. */
  requireFlag: (userId: unknown) => Promise<Result<null>>;
  /** Whether the Friends flag is released to every account. */
  isReleased: () => Promise<boolean>;
  store: PhotoStore;
  blobs: BlobStore;
  /** The upload made into the stored photo (image.ts toStoredPhoto). */
  toStoredPhoto: (bytes: unknown) => Promise<Result<Uint8Array>>;
  /** A new photo id: 32 random lowercase hex digits. */
  newPhotoId: () => string;
  /** The account's folder name inside PHOTO_PREFIX. Not its id: a hash of it, as Person.key is. */
  folderOf: (userId: string) => string;
  now?: () => number;
  /** Where failures that do no harm to the caller (an old blob that would not delete) are told. */
  log?: (message: string, error: unknown) => void;
}

export interface Photos {
  /**
   * Makes the upload the user's photo, replacing any photo they had, and
   * returns its id. Errors: `invalid_photo` (with why), `too_many_photos`,
   * `photos_unavailable`, `unknown_user`.
   */
  setPhoto(userId: unknown, bytes: unknown): Promise<Result<{ photo: string }>>;
  /** Removes the user's photo, so they show their default picture. Removing none is fine. Errors: `photos_unavailable`, `unknown_user`. */
  removePhoto(userId: unknown): Promise<Result<null>>;
  /**
   * The bytes of the photo with this id, when the reader may see it (the
   * rule at the top). Errors: `photo_not_found` for every other case alike,
   * `photos_unavailable`.
   */
  readPhoto(readerId: unknown, photoId: unknown): Promise<Result<BlobRead & { contentType: string }>>;
  /**
   * Deletes every blob in the account's folder. Not behind the flag, and not
   * for a screen: for the code that deletes an account (core/account), which
   * calls it before the user row goes. Throws when the store can't be reached.
   */
  deleteAllPhotosOf(userId: string): Promise<number>;
  /**
   * Deletes every photo blob no row names, uploaded more than ORPHAN_AGE_MS
   * ago (so an upload in progress is left alone): what a failed delete or a
   * user row deleted another way left behind. For the nightly job. Returns
   * how many it deleted. Throws when the store can't be reached.
   */
  sweepLeftovers(): Promise<number>;
}

export function createPhotos(deps: PhotoDeps): Photos {
  const { requireFlag, isReleased, store, blobs, newPhotoId, folderOf } = deps;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((message, error) => console.error(message, error));

  async function gate(userId: unknown): Promise<Result<string>> {
    const allowed = await requireFlag(userId);
    if (!allowed.ok) return allowed;
    return validateUserId(userId);
  }

  /** Runs the store call, and answers `photos_unavailable` when the blob store is not there. */
  async function withBlobs<T>(run: () => Promise<Result<T>>): Promise<Result<T>> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof BlobUnavailableError) {
        log("photos: the blob store failed:", error);
        return fail({ code: "photos_unavailable" });
      }
      throw error;
    }
  }

  /** Deletes a blob nobody points at any more. A failure leaves it for the sweep and is not the caller's. */
  async function deleteQuietly(pathname: string): Promise<void> {
    try {
      await blobs.delete([pathname]);
    } catch (error) {
      log("photos: an old photo could not be deleted, the nightly sweep will:", error);
    }
  }

  async function setPhoto(userId: unknown, bytes: unknown): Promise<Result<{ photo: string }>> {
    const u = await gate(userId);
    if (!u.ok) return u;
    // A full day is refused before the image is decoded, so an account past the cap can't make the server decode
    // anything. The count after the decode is the one that decides, atomically, when uploads land at once.
    if (await store.dayIsFull(u.value, PHOTO_UPLOADS_PER_DAY)) return fail({ code: "too_many_photos" });
    const made = await deps.toStoredPhoto(bytes);
    if (!made.ok) return made;
    // Counted before the upload, so a failed one still counts: the store's operations are what the cap protects.
    const counted = await store.countUpload(u.value, PHOTO_UPLOADS_PER_DAY);
    if (counted === "unknown_user") return fail({ code: "unknown_user" });
    if (counted === "too_many") return fail({ code: "too_many_photos" });
    const id = newPhotoId();
    const pathname = `${PHOTO_PREFIX}${folderOf(u.value)}/${id}.webp`;
    return withBlobs(async () => {
      await blobs.put(pathname, made.value, PHOTO_CONTENT_TYPE);
      const saved = await store.setPhoto(u.value, { id, pathname }).catch(async (error: unknown) => {
        await deleteQuietly(pathname);
        throw error;
      });
      if (saved === "unknown_user") {
        await deleteQuietly(pathname);
        return fail({ code: "unknown_user" });
      }
      if (saved.replaced !== null) await deleteQuietly(saved.replaced);
      return ok({ photo: id });
    });
  }

  async function removePhoto(userId: unknown): Promise<Result<null>> {
    const u = await gate(userId);
    if (!u.ok) return u;
    const saved = await store.setPhoto(u.value, null);
    // No row: the user never uploaded one. Nothing to remove.
    if (saved !== "unknown_user" && saved.replaced !== null) await deleteQuietly(saved.replaced);
    return ok(null);
  }

  async function readPhoto(readerId: unknown, photoId: unknown): Promise<Result<BlobRead & { contentType: string }>> {
    const u = await gate(readerId);
    if (!u.ok) return u;
    if (typeof photoId !== "string" || !PHOTO_ID.test(photoId)) return fail({ code: "photo_not_found" });
    const pathname = await store.visiblePathname(u.value, photoId, await isReleased());
    if (pathname === null) return fail({ code: "photo_not_found" });
    return withBlobs(async () => {
      const read = await blobs.read(pathname);
      if (read === null) return fail({ code: "photo_not_found" });
      return ok({ ...read, contentType: PHOTO_CONTENT_TYPE });
    });
  }

  async function deleteAllPhotosOf(userId: string): Promise<number> {
    const found = await blobs.list(`${PHOTO_PREFIX}${folderOf(userId)}/`);
    await blobs.delete(found.map((b) => b.pathname));
    return found.length;
  }

  async function sweepLeftovers(): Promise<number> {
    const cutoff = now() - ORPHAN_AGE_MS;
    const old = (await blobs.list(PHOTO_PREFIX)).filter((b) => b.uploadedAt.getTime() < cutoff).map((b) => b.pathname);
    if (old.length === 0) return 0;
    const used = await store.inUse(old);
    const leftover = old.filter((p) => !used.has(p));
    await blobs.delete(leftover);
    return leftover.length;
  }

  return { setPhoto, removePhoto, readPhoto, deleteAllPhotosOf, sweepLeftovers };
}
