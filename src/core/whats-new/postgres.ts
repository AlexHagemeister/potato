// The What's-new store on Postgres: the one owner of the whats_new_seen table.

import { eq, max } from "drizzle-orm";
import { getDb, type Db } from "@/db/client";
import { users, whatsNewSeen } from "@/db/schema";
import { FOREIGN_KEY_VIOLATION, pgErrorCode } from "../pg-error";
import type { WhatsNewStore } from "./whats-new";

/** The What's-new store on the database `db` gives. Tests give their own (src/db/test-database.ts). */
export const createPostgresWhatsNewStore = (db: () => Db): WhatsNewStore => ({
  async read(userId) {
    // One statement: the account's creation time, with a row per closed note.
    const rows = await db()
      .select({ createdAt: users.createdAt, noteId: whatsNewSeen.noteId })
      .from(users)
      .leftJoin(whatsNewSeen, eq(whatsNewSeen.userId, users.id))
      .where(eq(users.id, userId));
    const first = rows[0];
    if (!first) return null;
    return { createdAt: first.createdAt, seen: rows.flatMap((row) => (row.noteId === null ? [] : [row.noteId])) };
  },

  async markSeen(userId, noteIds) {
    if (noteIds.length === 0) return "saved";
    try {
      // A note already on record hits the primary key and is left as it was,
      // so two closes at the same moment (two devices) both succeed.
      await db()
        .insert(whatsNewSeen)
        .values(noteIds.map((noteId) => ({ userId, noteId })))
        .onConflictDoNothing();
      return "saved";
    } catch (error) {
      if (pgErrorCode(error) === FOREIGN_KEY_VIOLATION) return "unknown_user";
      throw error;
    }
  },
});

export const postgresWhatsNewStore = createPostgresWhatsNewStore(getDb);

/**
 * When this user last closed What's new, or null when they never have. For
 * core/usernames (ask.ts), which leaves a week after the notes before it
 * reminds anyone of a username.
 */
export async function lastNoteClosedAt(userId: string): Promise<Date | null> {
  const [row] = await getDb()
    .select({ at: max(whatsNewSeen.seenAt) })
    .from(whatsNewSeen)
    .where(eq(whatsNewSeen.userId, userId));
  return row?.at ?? null;
}
