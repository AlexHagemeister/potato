// The flag store on Postgres: one query per decision, never cached.

import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db/client";
import type { FlagState, FlagStore } from "./flags";
import type { FlagTimes, FlagTimesStore } from "./since";

/** The flag store on the database `db` gives. Tests give their own (src/db/test-database.ts). */
export const createPostgresFlagStore = (db: () => Db): FlagStore => ({
  async read(flag: string, userId: string | null): Promise<FlagState> {
    const granted =
      userId === null
        ? sql`false`
        : sql`exists (select 1 from feature_flag_grants where flag = ${flag} and user_id = ${userId})`;
    const result = await db().execute<{ released: boolean; granted: boolean }>(
      sql`select exists (select 1 from feature_flag_releases where flag = ${flag}) as released, ${granted} as granted`,
    );
    const row = result.rows[0];
    return { released: row?.released === true, granted: row?.granted === true };
  },
});

export const postgresFlagStore = createPostgresFlagStore(getDb);

/** A timestamptz as the driver returned it (a Date, or its text), or null. */
function toDate(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
}

/** The same two tables, read for their times (since.ts): one query per answer, never cached. */
export const createPostgresFlagTimesStore = (db: () => Db): FlagTimesStore => ({
  async readTimes(flag: string, userId: string | null): Promise<FlagTimes> {
    const grantedAt =
      userId === null
        ? sql`null::timestamptz`
        : sql`(select created_at from feature_flag_grants where flag = ${flag} and user_id = ${userId})`;
    const result = await db().execute<{ released_at: unknown; granted_at: unknown }>(
      sql`select (select released_at from feature_flag_releases where flag = ${flag}) as released_at, ${grantedAt} as granted_at`,
    );
    const row = result.rows[0];
    return { releasedAt: toDate(row?.released_at), grantedAt: toDate(row?.granted_at) };
  },
});

export const postgresFlagTimesStore = createPostgresFlagTimesStore(getDb);
