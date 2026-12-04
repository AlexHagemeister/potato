// The app's profile photos: the rules in photos.ts, behind the `friends`
// flag, on Postgres and Vercel Blob. Start at photos.ts for the rules.
//
// This file reaches the database and the blob store. Client code imports
// rule.ts instead.
//
// sharp (image.ts) is loaded only when an upload is made into a photo, never
// when this file loads. The nightly IMDb job imports the sweep from here, and
// a sharp that fails to load must cost an upload, not the IMDb load.
import { createHash, randomBytes } from "node:crypto";
import { vercelBlobStore } from "../blob";
import { isFlagOn, requireFlag } from "../flags";
import { createPhotos } from "./photos";
import { postgresPhotoStore } from "./postgres";

export { createPhotos, ORPHAN_AGE_MS, PHOTO_PREFIX, type PhotoDeps, type Photos, type PhotoStore } from "./photos";

const photos = createPhotos({
  requireFlag: (userId) => requireFlag(userId, "friends"),
  // A signed-out caller gets a flag only once it is released (core/flags).
  isReleased: () => isFlagOn(null, "friends"),
  store: postgresPhotoStore,
  blobs: vercelBlobStore,
  toStoredPhoto: async (bytes) => (await import("./image")).toStoredPhoto(bytes),
  newPhotoId: () => randomBytes(16).toString("hex"),
  // The same hash as Person.key (friends/postgres.ts keyOf), so the folder never shows the account's id.
  folderOf: (userId) => createHash("md5").update(userId).digest("hex"),
});

/** Makes an upload the user's photo. See Photos.setPhoto. */
export const setPhoto = photos.setPhoto;
/** Removes the user's photo. See Photos.removePhoto. */
export const removePhoto = photos.removePhoto;
/** A photo's bytes, for a reader who may see it. See Photos.readPhoto. */
export const readPhoto = photos.readPhoto;
/** Deletes every blob of an account, for account deletion only. See Photos.deleteAllPhotosOf. */
export const deleteAllPhotosOf = photos.deleteAllPhotosOf;
/** Deletes photo blobs no row names. For the nightly job. See Photos.sweepLeftovers. */
export const sweepLeftoverPhotos = photos.sweepLeftovers;
