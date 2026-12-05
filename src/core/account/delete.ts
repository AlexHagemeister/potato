// Deleting an account. The app has no screen for it yet: today the walk kit
// (scripts/dev-user.ts) and the database checks delete users, and anything
// that deletes one later must come through here.
//
// The user row's foreign keys cascade to everything in Postgres (sessions,
// title rows, settings, the username, Friends rows, flag grants, photo rows,
// the feedback the account sent with its daily count: issue 255, when the
// app last asked it for feedback: issue 317, and its Discover sort log:
// issue 284).
// A profile photo's bytes are in Vercel Blob (issue 223), which no cascade
// reaches, so they go first: if the store can't be reached this throws and
// the account stays, whole, to try again. The nightly sweep
// (sweepLeftoverPhotos) deletes any photo blob a user row deleted some other
// way left behind.
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { users } from "@/db/schema";
import { deleteAllPhotosOf } from "../photos";

/** Deletes the account and everything it owns, its photos included. Returns false when no user has this id. */
export async function deleteAccount(userId: string): Promise<boolean> {
  await deleteAllPhotosOf(userId);
  const deleted = await getDb().delete(users).where(eq(users.id, userId)).returning({ id: users.id });
  return deleted.length > 0;
}
