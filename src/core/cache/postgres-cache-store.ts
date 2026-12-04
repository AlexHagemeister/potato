// The CacheStore backed by the tmdb_cache table. This is the cache store the
// app uses. Reads and writes are single statements over the HTTP driver.

import { eq, inArray, sql } from "drizzle-orm";
import { getDb, type Db } from "@/db/client";
import { tmdbCache } from "@/db/schema";
import type { CacheEntry, CachePick, CacheStore } from "./cache-store";

export class PostgresCacheStore implements CacheStore {
  /** `db` defaults to the shared lazy client, so constructing the store opens no connection. */
  constructor(private readonly db: () => Db = getDb) {}

  async get(key: string): Promise<CacheEntry | null> {
    const rows = await this.db()
      .select({ data: tmdbCache.data, expiresAt: tmdbCache.expiresAt })
      .from(tmdbCache)
      .where(eq(tmdbCache.key, key))
      .limit(1);
    return rows[0] ?? null;
  }

  /**
   * One statement for the whole batch, so a list of titles costs one round trip, not one per title. Picked keys
   * (CachePick) send only their one field over the wire, or `{}` when the field is missing or null. The field's value
   * comes back as stored, nested nulls included.
   */
  async getMany(keys: readonly string[], pick?: CachePick): Promise<Map<string, CacheEntry>> {
    const out = new Map<string, CacheEntry>();
    if (keys.length === 0) return out;
    const picked = pick ? [...new Set(pick.keys)] : [];
    const data =
      pick && picked.length > 0
        ? sql<unknown>`case when ${inArray(tmdbCache.key, picked)} then case when jsonb_typeof(${tmdbCache.data} -> ${pick.field}::text) is null or jsonb_typeof(${tmdbCache.data} -> ${pick.field}::text) = 'null' then '{}'::jsonb else jsonb_build_object(${pick.field}::text, ${tmdbCache.data} -> ${pick.field}::text) end else ${tmdbCache.data} end`
        : sql<unknown>`${tmdbCache.data}`;
    const rows = await this.db()
      .select({ key: tmdbCache.key, data, expiresAt: tmdbCache.expiresAt })
      .from(tmdbCache)
      .where(inArray(tmdbCache.key, [...new Set(keys)]));
    for (const { key, data, expiresAt } of rows) out.set(key, { data, expiresAt });
    return out;
  }

  async set(key: string, data: unknown, expiresAt: Date): Promise<void> {
    const fetchedAt = new Date();
    await this.db()
      .insert(tmdbCache)
      .values({ key, data, fetchedAt, expiresAt })
      .onConflictDoUpdate({ target: tmdbCache.key, set: { data, fetchedAt, expiresAt } });
  }

  /**
   * Deletes up to `limit` rows whose expires_at is strictly before `cutoff`,
   * and returns how many went. The nightly purge (purge.ts) is the only
   * caller. Every row in tmdb_cache is a copy of a TMDB response, so a
   * deleted row is refetched the next time it is needed. One statement, using
   * tmdb_cache_expires_at_idx. The outer statement repeats the cutoff test, so
   * a row rewritten with a fresh expiry while the statement runs is skipped
   * on the recheck instead of deleted.
   */
  async deleteExpiredBefore(cutoff: Date, limit: number): Promise<number> {
    const before = cutoff.toISOString();
    const result = await this.db().execute(sql`
      delete from tmdb_cache
      where key in (
        select key from tmdb_cache
        where expires_at < ${before}::timestamptz
        order by expires_at
        limit ${limit}
      )
      and expires_at < ${before}::timestamptz`);
    return result.rowCount ?? 0;
  }
}
