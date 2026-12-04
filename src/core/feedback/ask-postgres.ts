// The feedback-ask store on Postgres: the one owner of the feedback_asks table.
// It reads title_status only to count, never to change it.

import { eq, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { feedbackAsks, users } from "@/db/schema";
import { FOREIGN_KEY_VIOLATION, pgErrorCode } from "../pg-error";
import type { FeedbackAskStore } from "./ask";

export const postgresFeedbackAskStore: FeedbackAskStore = {
  async read(userId) {
    // One statement: the account's creation time and when it was last asked.
    const [row] = await getDb()
      .select({ createdAt: users.createdAt, askedAt: feedbackAsks.askedAt })
      .from(users)
      .leftJoin(feedbackAsks, eq(feedbackAsks.userId, users.id))
      .where(eq(users.id, userId))
      .limit(1);
    return row ? { createdAt: row.createdAt, askedAt: row.askedAt } : null;
  },

  async hasSorted(userId, atLeast) {
    // Stops counting at `atLeast` rows, so a long Seen list costs no more than a short one (title_status's primary key
    // starts with user_id).
    const result = await getDb().execute(sql`
      select count(*)::int as n from (
        select 1 from title_status where user_id = ${userId} limit ${atLeast}
      ) as rows`);
    const n = (result.rows[0] as { n: number } | undefined)?.n ?? 0;
    return n >= atLeast;
  },

  async markAsked(userId, at) {
    try {
      // One statement, so two devices recording at the same moment both succeed and the later write stands.
      await getDb()
        .insert(feedbackAsks)
        .values({ userId, askedAt: at })
        .onConflictDoUpdate({ target: feedbackAsks.userId, set: { askedAt: at } });
      return "saved";
    } catch (error) {
      if (pgErrorCode(error) === FOREIGN_KEY_VIOLATION) return "unknown_user";
      throw error;
    }
  },
};
