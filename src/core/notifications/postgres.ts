// The notifications store on Postgres: the one owner of the
// notification_settings, push_devices, and notification_log tables (issue
// 369). Each function is one statement, so each is atomic without an
// interactive transaction (src/db/client.ts).
import { sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { FOREIGN_KEY_VIOLATION, pgErrorCode } from "../pg-error";
import type { PushSubscriptionKeys } from "../push";
import type { NotificationStore } from "./notifications";

async function guardUser(write: () => Promise<unknown>): Promise<"saved" | "unknown_user"> {
  try {
    await write();
    return "saved";
  } catch (error) {
    if (pgErrorCode(error) === FOREIGN_KEY_VIOLATION) return "unknown_user";
    throw error;
  }
}

export const postgresNotificationStore: NotificationStore = {
  async readEnabled(userId) {
    const result = await getDb().execute(sql`
      select coalesce(s.enabled, true) as enabled
      from users u left join notification_settings s on s.user_id = u.id
      where u.id = ${userId}`);
    const row = result.rows[0] as { enabled: boolean } | undefined;
    return row ? row.enabled : null;
  },

  async writeEnabled(userId, enabled) {
    return guardUser(() =>
      getDb().execute(sql`
        insert into notification_settings (user_id, enabled) values (${userId}, ${enabled})
        on conflict (user_id) do update set enabled = excluded.enabled, updated_at = now()`),
    );
  },

  async saveDevice(userId, device, max) {
    // The delete reads the rows from before the insert, so it keeps the newest max - 1 others beside this one.
    return guardUser(() =>
      getDb().execute(sql`
        with saved as (
          insert into push_devices (endpoint, user_id, p256dh, auth)
          values (${device.endpoint}, ${userId}, ${device.p256dh}, ${device.auth})
          on conflict (endpoint) do update set
            user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, updated_at = now()
        )
        delete from push_devices where endpoint in (
          select endpoint from push_devices
          where user_id = ${userId} and endpoint <> ${device.endpoint}
          order by updated_at desc, endpoint
          offset ${max - 1})`),
    );
  },

  async removeDevice(userId, endpoint) {
    await getDb().execute(sql`delete from push_devices where endpoint = ${endpoint} and user_id = ${userId}`);
  },

  async dropDevice(device) {
    await getDb().execute(sql`
      delete from push_devices where endpoint = ${device.endpoint} and p256dh = ${device.p256dh} and auth = ${device.auth}`);
  },

  async claim({ kind, to, from }, repeatHours) {
    // The name is the one Friends shows (friends/postgres.ts, NAME).
    const result = await getDb().execute(sql`
      with devices as (
        select d.endpoint, d.p256dh, d.auth from push_devices d
        where d.user_id = ${to}
          and not exists (select 1 from notification_settings s where s.user_id = ${to} and not s.enabled)
      ), actor as (
        select un.username, coalesce(p.display_name, u.name) as name
        from usernames un
        join users u on u.id = un.user_id
        left join friend_profiles p on p.user_id = un.user_id
        where un.user_id = ${from}
      ), claimed as (
        insert into notification_log as l (user_id, actor_id, kind)
        select ${to}, ${from}, ${kind} from actor where exists (select 1 from devices)
        on conflict (user_id, actor_id, kind) do update set sent_at = now()
          where l.sent_at <= now() - make_interval(hours => ${repeatHours})
        returning 1
      )
      select a.username, a.name, (select json_agg(devices) from devices) as devices
      from actor a where exists (select 1 from claimed)`);
    const row = result.rows[0] as { username: string; name: string; devices: PushSubscriptionKeys[] } | undefined;
    return row ? { actor: { username: row.username, name: row.name }, devices: row.devices } : null;
  },
};
