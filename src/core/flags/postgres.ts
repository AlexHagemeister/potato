// The flag store on Postgres: one query per decision, never cached.

import { sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import type { FlagState, FlagStore } from "./flags";

export const postgresFlagStore: FlagStore = {
  async read(flag: string, userId: string | null): Promise<FlagState> {
    const granted =
      userId === null
        ? sql`false`
        : sql`exists (select 1 from feature_flag_grants where flag = ${flag} and user_id = ${userId})`;
    const result = await getDb().execute<{ released: boolean; granted: boolean }>(
      sql`select exists (select 1 from feature_flag_releases where flag = ${flag}) as released, ${granted} as granted`,
    );
    const row = result.rows[0];
    return { released: row?.released === true, granted: row?.granted === true };
  },
};
