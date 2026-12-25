// The username store on Postgres: the one owner of the usernames table.

import { eq, sql } from "drizzle-orm";
import { getDb, type Db } from "@/db/client";
import { usernames } from "@/db/schema";
import { DEADLOCK_DETECTED, FOREIGN_KEY_VIOLATION, pgErrorCode, UNIQUE_VIOLATION } from "../pg-error";
import type { UsernameStore } from "./usernames";

/** The username store on the database `db` gives. Tests give their own (src/db/test-database.ts). */
export const createPostgresUsernameStore = (db: () => Db): UsernameStore => ({
  async read(userId) {
    const [row] = await db()
      .select({ username: usernames.username })
      .from(usernames)
      .where(eq(usernames.userId, userId))
      .limit(1);
    return row?.username ?? null;
  },

  async claim(userId, username) {
    try {
      // One statement. The conflict target is the user's own row, so a change
      // updates it in place and the old name is free the moment this commits.
      // A name another user holds hits the unique index instead, in the insert
      // or in the update, and nothing is written.
      await db()
        .insert(usernames)
        .values({ userId, username })
        .onConflictDoUpdate({
          target: usernames.userId,
          set: { username, updatedAt: sql`now()` },
          // The same name again writes nothing.
          setWhere: sql`${usernames.username} <> excluded.username`,
        });
      return "claimed";
    } catch (error) {
      const code = pgErrorCode(error);
      if (code === UNIQUE_VIOLATION) return "taken";
      // Two users each claiming the name the other holds, at the same moment,
      // wait on each other. Postgres ends one of the two statements, and the
      // name it wanted was held when it asked: taken. The ended statement
      // wrote nothing, so the other then finds its name still held too.
      if (code === DEADLOCK_DETECTED) return "taken";
      if (code === FOREIGN_KEY_VIOLATION) return "unknown_user";
      throw error;
    }
  },

  async claimFirst(userId, username) {
    try {
      // One statement. The conflict target is the user's own row: a user who
      // has one keeps it and nothing is written. A name another user holds
      // hits the unique index on the name instead, and nothing is written.
      const written = await db()
        .insert(usernames)
        .values({ userId, username })
        .onConflictDoNothing({ target: usernames.userId })
        .returning({ userId: usernames.userId });
      return written.length > 0 ? "claimed" : "has_one";
    } catch (error) {
      const code = pgErrorCode(error);
      if (code === UNIQUE_VIOLATION || code === DEADLOCK_DETECTED) return "taken";
      if (code === FOREIGN_KEY_VIOLATION) return "unknown_user";
      throw error;
    }
  },
});

export const postgresUsernameStore = createPostgresUsernameStore(getDb);
