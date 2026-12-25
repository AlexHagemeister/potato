// The username-ask store on Postgres: the one owner of the username_asks table.

import { eq } from "drizzle-orm";
import { getDb, type Db } from "@/db/client";
import { usernameAsks, usernames, users } from "@/db/schema";
import { FOREIGN_KEY_VIOLATION, pgErrorCode } from "../pg-error";
import type { UsernameAskStore } from "./ask";

/** The username-ask store on the database `db` gives. Tests give their own (src/db/test-database.ts). */
export const createPostgresUsernameAskStore = (db: () => Db): UsernameAskStore => ({
  async read(userId) {
    // One statement: the account's creation time, whether it has a username, and when it was last asked.
    const [row] = await db()
      .select({ createdAt: users.createdAt, username: usernames.username, askedAt: usernameAsks.askedAt })
      .from(users)
      .leftJoin(usernames, eq(usernames.userId, users.id))
      .leftJoin(usernameAsks, eq(usernameAsks.userId, users.id))
      .where(eq(users.id, userId))
      .limit(1);
    if (!row) return null;
    return { createdAt: row.createdAt, hasUsername: row.username !== null, askedAt: row.askedAt };
  },

  async markAsked(userId, at) {
    try {
      // One statement, so two devices recording at the same moment both succeed and the later write stands.
      await db()
        .insert(usernameAsks)
        .values({ userId, askedAt: at })
        .onConflictDoUpdate({ target: usernameAsks.userId, set: { askedAt: at } });
      return "saved";
    } catch (error) {
      if (pgErrorCode(error) === FOREIGN_KEY_VIOLATION) return "unknown_user";
      throw error;
    }
  },
});

export const postgresUsernameAskStore = createPostgresUsernameAskStore(getDb);
