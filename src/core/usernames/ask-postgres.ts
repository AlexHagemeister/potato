// The username-ask store on Postgres: the one owner of the username_asks table.

import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { usernameAsks, usernames, users } from "@/db/schema";
import { FOREIGN_KEY_VIOLATION, pgErrorCode } from "../pg-error";
import type { UsernameAskStore } from "./ask";

export const postgresUsernameAskStore: UsernameAskStore = {
  async read(userId) {
    // One statement: the account's creation time, whether it has a username, and when it was last asked.
    const [row] = await getDb()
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
      await getDb()
        .insert(usernameAsks)
        .values({ userId, askedAt: at })
        .onConflictDoUpdate({ target: usernameAsks.userId, set: { askedAt: at } });
      return "saved";
    } catch (error) {
      if (pgErrorCode(error) === FOREIGN_KEY_VIOLATION) return "unknown_user";
      throw error;
    }
  },
};
