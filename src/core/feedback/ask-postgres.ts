// The feedback-ask store on Postgres: the one owner of the feedback_asks table.
// It reads title_status only to count, never to change it.

import { eq, sql } from "drizzle-orm";
import { getDb, type Db } from "@/db/client";
import { feedbackAsks, users } from "@/db/schema";
import { FOREIGN_KEY_VIOLATION, pgErrorCode } from "../pg-error";
import type { FeedbackAskStore } from "./ask";

/** The feedback-ask store on the database `db` gives. Tests give their own (src/db/test-database.ts). */
export const createPostgresFeedbackAskStore = (db: () => Db): FeedbackAskStore => ({
  async read(userId) {
    // One statement: the account's creation time and when it was last asked.
    const [row] = await db()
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
    const result = await db().execute(sql`
      select count(*)::int as n from (
        select 1 from title_status where user_id = ${userId} limit ${atLeast}
      ) as rows`);
    const n = (result.rows[0] as { n: number } | undefined)?.n ?? 0;
    return n >= atLeast;
  },

  async claimAsk(userId, at, everyDays) {
    try {
      // One statement. An existing row is moved only when its ask is a week or more older than this one. Two claims
      // at once: the second waits for the first's row lock (or its new row's), then sees its time, and returns nothing.
      const rows = await db()
        .insert(feedbackAsks)
        .values({ userId, askedAt: at })
        .onConflictDoUpdate({
          target: feedbackAsks.userId,
          set: { askedAt: at },
          setWhere: sql`${feedbackAsks.askedAt} <= ${at.toISOString()}::timestamptz - make_interval(days => ${everyDays})`,
        })
        .returning({ userId: feedbackAsks.userId });
      return rows.length > 0 ? "claimed" : "too_soon";
    } catch (error) {
      if (pgErrorCode(error) === FOREIGN_KEY_VIOLATION) return "unknown_user";
      throw error;
    }
  },
});

export const postgresFeedbackAskStore = createPostgresFeedbackAskStore(getDb);
