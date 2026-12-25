// The photo store on Postgres: the one owner of the profile_photos table.
// Each function is one statement, so each is atomic without an interactive
// transaction (src/db/client.ts).
import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db/client";
import { FOREIGN_KEY_VIOLATION, pgErrorCode } from "../pg-error";
import type { PhotoStore } from "./photos";

/** The photo store on the database `db` gives. Tests give their own (src/db/test-database.ts). */
export const createPostgresPhotoStore = (db: () => Db): PhotoStore => ({
  async countUpload(userId, max) {
    // A day begins at the first upload after the last day ended. The update
    // runs only while the day has room (or has ended), so the count can't
    // pass `max` even when two uploads land at once: the second waits for the
    // first's row lock and then sees its count.
    try {
      const result = await db().execute(sql`
        insert into profile_photos as ph (user_id, uploads_window_started_at, uploads_in_window)
        values (${userId}, now(), 1)
        on conflict (user_id) do update set
          uploads_window_started_at = case when ph.uploads_window_started_at <= now() - interval '1 day'
            then now() else ph.uploads_window_started_at end,
          uploads_in_window = case when ph.uploads_window_started_at <= now() - interval '1 day'
            then 1 else ph.uploads_in_window + 1 end,
          updated_at = now()
        where ph.uploads_window_started_at <= now() - interval '1 day' or ph.uploads_in_window < ${max}
        returning ph.user_id`);
      return result.rows.length > 0 ? "counted" : "too_many";
    } catch (error) {
      if (pgErrorCode(error) === FOREIGN_KEY_VIOLATION) return "unknown_user";
      throw error;
    }
  },

  async dayIsFull(userId, max) {
    // The same day rule as countUpload, read only.
    const result = await db().execute(sql`
      select 1 from profile_photos
      where user_id = ${userId}
        and uploads_window_started_at > now() - interval '1 day'
        and uploads_in_window >= ${max}`);
    return result.rows.length > 0;
  },

  async setPhoto(userId, photo) {
    // RETURNING old.* (Postgres 18) is the row as this update found it. When
    // two changes land at once, the second waits for the first's row lock and
    // then updates the row the first left, so each gets back the photo it
    // replaced, and no blob is left that no row names. (A CTE that selects the
    // row first does not do this: its snapshot can predate the first change.)
    const result = await db().execute(sql`
      update profile_photos set photo_id = ${photo?.id ?? null}, pathname = ${photo?.pathname ?? null}, updated_at = now()
      where user_id = ${userId}
      returning old.pathname as replaced`);
    const row = result.rows[0] as { replaced: string | null } | undefined;
    if (!row) return "unknown_user";
    return { replaced: row.replaced };
  },

  async visiblePathname(readerId, photoId) {
    const result = await db().execute(sql`
      select ph.pathname from profile_photos ph
      where ph.photo_id = ${photoId}
        and (
          ph.user_id = ${readerId}
          or (
            exists (select 1 from usernames own where own.user_id = ph.user_id)
            and exists (select 1 from usernames me where me.user_id = ${readerId})
          )
        )`);
    const row = result.rows[0] as { pathname: string } | undefined;
    return row?.pathname ?? null;
  },

  async inUse(pathnames) {
    if (pathnames.length === 0) return new Set();
    const list = sql.join(
      pathnames.map((p) => sql`${p}`),
      sql`, `,
    );
    const result = await db().execute(sql`select pathname from profile_photos where pathname in (${list})`);
    return new Set((result.rows as { pathname: string }[]).map((r) => r.pathname));
  },
});

export const postgresPhotoStore = createPostgresPhotoStore(getDb);
