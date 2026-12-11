// Maps title_status rows into TitleRecord. Two sources: Drizzle selects
// (camelCase, Date objects) and the raw write statements, which return rows
// through row_to_json (snake_case, ISO date strings, numeric as a JSON number).

import type { titleStatus } from "@/db/schema";
import type { TitleRecord } from "./types";

type DrizzleRow = typeof titleStatus.$inferSelect;

export function recordFromDrizzle(row: DrizzleRow): TitleRecord {
  return {
    mediaType: row.mediaType,
    tmdbId: row.tmdbId,
    status: row.status,
    rating: row.rating === null ? null : Number(row.rating),
    review: row.review,
    reviewVisibility: row.reviewVisibility,
    skipUntil: row.skipUntil,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The neon driver parses json columns, but accept text too in case a driver change stops that. */
function jsonObject(json: unknown): Record<string, unknown> {
  return (typeof json === "string" ? JSON.parse(json) : json) as Record<string, unknown>;
}

/**
 * A title_status row's write mark (issue 337), as row_to_json renders the row: the write id that left it, and the row
 * from before that write (null when the write created the row). Null when the row has no write id.
 */
export function writeMarkFromJson(json: unknown): { writeId: string; previous: TitleRecord | null } | null {
  if (json === null || json === undefined) return null;
  const r = jsonObject(json);
  if (typeof r.write_id !== "string") return null;
  return { writeId: r.write_id, previous: recordFromJson(r.write_previous) };
}

/**
 * A title_status row as row_to_json renders it, or a write_previous object (the same keys). Null when the
 * statement found no row.
 */
export function recordFromJson(json: unknown): TitleRecord | null {
  if (json === null || json === undefined) return null;
  const r = jsonObject(json);
  // Every date column is timestamptz, which row_to_json writes with an explicit offset ("+00:00"), so new Date
  // reads the one moment it names. This is not checked here: the statement has already committed, and refusing
  // its row would report a write that landed as a failure. The database suite checks the form instead (issue 27).
  const date = (v: unknown) => new Date(v as string);
  return {
    mediaType: r.media_type as TitleRecord["mediaType"],
    tmdbId: Number(r.tmdb_id),
    status: r.status as TitleRecord["status"],
    rating: r.rating === null ? null : Number(r.rating),
    review: (r.review as string | null) ?? null,
    reviewVisibility: r.review_visibility as TitleRecord["reviewVisibility"],
    skipUntil: r.skip_until === null ? null : date(r.skip_until),
    createdAt: date(r.created_at),
    updatedAt: date(r.updated_at),
  };
}
