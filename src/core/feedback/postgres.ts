// The feedback store on Postgres: the one owner of the feedback and
// feedback_quota tables. Each function is one statement, so each is atomic
// without an interactive transaction (src/db/client.ts).
import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db/client";
import { FOREIGN_KEY_VIOLATION, pgErrorCode } from "../pg-error";
import type { FeedbackReport, FeedbackStore } from "./feedback";
import { feedbackSource } from "./rule";

interface ReportRow {
  id: string;
  text: string;
  screen: string | null;
  version: string | null;
  source: string;
  created_at: Date | string;
  name: string;
  username: string | null;
  email: string | null;
}

/** The feedback store on the database `db` gives. Tests give their own (src/db/test-database.ts). */
export const createPostgresFeedbackStore = (db: () => Db): FeedbackStore => ({
  async add(report, max) {
    // The quota row is raised first, in a CTE, and the report is stored only
    // from the row that raise returns. A day begins at the first report after
    // the last day ended. The update runs only while the day has room (or has
    // ended), so when the day is full it returns nothing and no report is
    // stored. Two sends at once: the second waits for the first's row lock,
    // then sees its count, so the cap holds. Any failure (a check, a user
    // deleted meanwhile) fails the whole statement, the count included.
    try {
      const result = await db().execute(sql`
        with counted as (
          insert into feedback_quota as q (user_id, window_started_at, sent_in_window)
          values (${report.userId}, now(), 1)
          on conflict (user_id) do update set
            window_started_at = case when q.window_started_at <= now() - interval '1 day'
              then now() else q.window_started_at end,
            sent_in_window = case when q.window_started_at <= now() - interval '1 day'
              then 1 else q.sent_in_window + 1 end
          where q.window_started_at <= now() - interval '1 day' or q.sent_in_window < ${max}
          returning q.user_id
        )
        insert into feedback (user_id, text, screen, version, source)
        select user_id, ${report.text}, ${report.screen}, ${report.version}, ${report.source} from counted
        returning id`);
      const row = result.rows[0] as { id: string } | undefined;
      return row ? { id: row.id } : "too_many";
    } catch (error) {
      if (pgErrorCode(error) === FOREIGN_KEY_VIOLATION) return "unknown_user";
      throw error;
    }
  },

  async newest(limit) {
    // The name friends see when the sender set one, else the Google name. The
    // email only when there is no username to tell the sender by.
    const result = await db().execute(sql`
      select f.id, f.text, f.screen, f.version, f.source, f.created_at,
        coalesce(fp.display_name, u.name) as name,
        un.username,
        case when un.username is null then u.email end as email
      from feedback f
      join users u on u.id = f.user_id
      left join friend_profiles fp on fp.user_id = f.user_id
      left join usernames un on un.user_id = f.user_id
      order by f.created_at desc, f.id desc
      limit ${limit}`);
    return (result.rows as unknown as ReportRow[]).map(
      (row): FeedbackReport => ({
        id: row.id,
        text: row.text,
        screen: row.screen,
        version: row.version,
        source: feedbackSource(row.source),
        sentAt: new Date(row.created_at).toISOString(),
        sender: { name: row.name, username: row.username, email: row.email },
      }),
    );
  },
});

export const postgresFeedbackStore = createPostgresFeedbackStore(getDb);
