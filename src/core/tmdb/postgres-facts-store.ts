// The TitleFactsStore backed by the title_facts table (issue 284), plus the
// reads and deletes the daily cron's upkeep needs (maintainTitleFacts in src/core/title-facts/index.ts).
// Single statements over the HTTP driver.

import { and, asc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { getDb, type Db } from "@/db/client";
import { MEDIA_TYPES, titleFacts, titleStatus } from "@/db/schema";
import { formatTitleKey } from "../title-id";
import type { TitleId } from "../types";
import type { FactsRow, TitleFactsStore } from "./facts-store";

type Row = typeof titleFacts.$inferSelect;

function toRow(r: Row): FactsRow {
  return {
    facts: {
      mediaType: r.mediaType,
      genres: r.genres,
      directors: r.directors,
      cast: r.castIds,
      writers: r.writers,
      keywords: r.keywords,
      language: r.language,
      countries: r.countries,
      networks: r.networks,
      companies: r.companies,
      collection: r.collectionId,
      imdbId: r.imdbId,
    },
    fetchedAt: r.fetchedAt,
  };
}

/** One IN list per media type, each on the full key (architecture rule 1). */
function matchIds(ids: readonly TitleId[]) {
  const byType = MEDIA_TYPES.flatMap((mediaType) => {
    const tmdbIds = [...new Set(ids.filter((r) => r.mediaType === mediaType).map((r) => r.tmdbId))];
    return tmdbIds.length > 0 ? [and(eq(titleFacts.mediaType, mediaType), inArray(titleFacts.tmdbId, tmdbIds))] : [];
  });
  return byType.length > 0 ? or(...byType) : undefined;
}

export class PostgresTitleFactsStore implements TitleFactsStore {
  /** `db` defaults to the shared lazy client, so constructing the store opens no connection. */
  constructor(private readonly db: () => Db = getDb) {}

  async getMany(ids: readonly TitleId[]): Promise<Map<string, FactsRow>> {
    const out = new Map<string, FactsRow>();
    const where = matchIds(ids);
    if (!where) return out;
    const rows = await this.db().select().from(titleFacts).where(where);
    for (const r of rows) out.set(formatTitleKey(r), toRow(r));
    return out;
  }

  async putMany(rows: readonly { id: TitleId; row: FactsRow }[]): Promise<void> {
    if (rows.length === 0) return;
    // One row per title: a batch naming a title twice would make the upsert touch one row twice, which Postgres refuses.
    const unique = [...new Map(rows.map((r) => [formatTitleKey(r.id), r])).values()];
    const values = unique.map(({ id, row: { facts: f, fetchedAt } }) => ({
      mediaType: id.mediaType,
      tmdbId: id.tmdbId,
      genres: [...f.genres],
      directors: [...f.directors],
      castIds: [...f.cast],
      writers: [...f.writers],
      keywords: [...f.keywords],
      language: f.language,
      countries: [...f.countries],
      networks: [...f.networks],
      companies: [...f.companies],
      collectionId: f.collection,
      imdbId: f.imdbId,
      fetchedAt,
    }));
    await this.db()
      .insert(titleFacts)
      .values(values)
      .onConflictDoUpdate({
        target: [titleFacts.mediaType, titleFacts.tmdbId],
        set: {
          genres: sql`excluded.genres`,
          directors: sql`excluded.directors`,
          castIds: sql`excluded.cast_ids`,
          writers: sql`excluded.writers`,
          keywords: sql`excluded.keywords`,
          language: sql`excluded.language`,
          countries: sql`excluded.countries`,
          networks: sql`excluded.networks`,
          companies: sql`excluded.companies`,
          collectionId: sql`excluded.collection_id`,
          imdbId: sql`excluded.imdb_id`,
          fetchedAt: sql`excluded.fetched_at`,
        },
      });
  }

  /** Deletes every row fetched before `cutoff`, and returns how many went. */
  async deleteFetchedBefore(cutoff: Date): Promise<number> {
    const result = await this.db().delete(titleFacts).where(lt(titleFacts.fetchedAt, cutoff));
    return result.rowCount ?? 0;
  }

  /** Deletes the rows fetched before `cutoff` for titles no user has a row for, and returns how many went. */
  async deleteUnsortedFetchedBefore(cutoff: Date): Promise<number> {
    const result = await this.db().execute(sql`
      delete from title_facts f
      where f.fetched_at < ${cutoff.toISOString()}::timestamptz
        and not exists (select 1 from title_status s where s.media_type = f.media_type and s.tmdb_id = f.tmdb_id)`);
    return result.rowCount ?? 0;
  }

  /** The titles whose rows were fetched before `cutoff`, oldest first, at most `limit`. */
  async fetchedBefore(cutoff: Date, limit: number): Promise<TitleId[]> {
    const rows = await this.db()
      .select({ mediaType: titleFacts.mediaType, tmdbId: titleFacts.tmdbId })
      .from(titleFacts)
      .where(lt(titleFacts.fetchedAt, cutoff))
      .orderBy(asc(titleFacts.fetchedAt))
      .limit(limit);
    return rows;
  }

  /** Titles some user has a row for that have no facts yet, the most recently sorted first, at most `limit`. */
  async sortedWithoutFacts(limit: number): Promise<TitleId[]> {
    const rows = await this.db().execute<{ media_type: string; tmdb_id: number }>(sql`
      select s.media_type, s.tmdb_id
      from ${titleStatus} s
      where not exists (select 1 from title_facts f where f.media_type = s.media_type and f.tmdb_id = s.tmdb_id)
      group by s.media_type, s.tmdb_id
      order by max(s.updated_at) desc, s.media_type, s.tmdb_id
      limit ${limit}`);
    return rows.rows.flatMap((r) =>
      r.media_type === "movie" || r.media_type === "tv" ? [{ mediaType: r.media_type, tmdbId: Number(r.tmdb_id) }] : [],
    );
  }
}
