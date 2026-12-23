// The queue behind notifications about shared titles (titles.ts), on Postgres:
// the one owner of the notification_queue table (issue 369). Who counts as a
// friend is the one statement every friend read uses (friends/postgres.ts,
// friendsOf), checked when an event is queued and again when it is sent.
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/db/client";
import { friendsOf } from "../friends/postgres";
import type { MediaType } from "../types";
import type { PushSubscriptionKeys } from "../push";
import type { TitleEventStore, TitleNews } from "./titles";

/** What the actor's row (`mine`) says happened. */
const EVENT = sql`case mine.status when 'watchlist' then 'added' else 'rated' end`;
/** The two rows (`mine` the actor's, `theirs` the friend's) are worth telling the friend about. */
const SHARED = sql`(mine.status = 'watchlist' and theirs.status = 'watchlist')
  or (mine.status = 'seen' and theirs.status in ('watchlist', 'seen'))`;
/** The person in `userId` has the setting on. No row means on. */
const settingOn = (userId: SQL) => sql`not exists (select 1 from notification_settings s where s.user_id = ${userId} and not s.enabled)`;

export const postgresTitleEventStore: TitleEventStore = {
  async queue(actorId, ref) {
    const result = await getDb().execute(sql`
      insert into notification_queue as q (user_id, actor_id, event, media_type, tmdb_id)
      select fr.id, ${actorId}, ${EVENT}, mine.media_type, mine.tmdb_id
      from title_status mine
      join title_status theirs on theirs.media_type = mine.media_type and theirs.tmdb_id = mine.tmdb_id
      join (${friendsOf(actorId)}) fr on fr.id = theirs.user_id
      where mine.user_id = ${actorId} and mine.media_type = ${ref.mediaType} and mine.tmdb_id = ${ref.tmdbId}
        and (${SHARED})
        and exists (select 1 from push_devices d where d.user_id = fr.id)
        and ${settingOn(sql`fr.id`)}
      on conflict (user_id, actor_id, event, media_type, tmdb_id) do update set queued_at = now()
        where q.sent_at is null
      returning 1`);
    return result.rows.length;
  },

  async waiting(actorId) {
    const result = await getDb().execute(sql`
      select 1 from notification_queue where actor_id = ${actorId} and sent_at is null limit 1`);
    return result.rows.length > 0;
  },

  async take(actorId, quietSeconds, maxAgeHours) {
    const quietSince = sql`now() - make_interval(secs => ${quietSeconds})`;
    // The delete and the update touch different rows: what holds, and what does not. A second call at the same moment
    // waits for the first one's rows and then finds them sent.
    const result = await getDb().execute(sql`
      with ready as (
        select distinct user_id from notification_queue
        where actor_id = ${actorId} and sent_at is null
          and not exists (select 1 from title_status s where s.user_id = ${actorId} and s.updated_at > ${quietSince})
          and not exists (
            select 1 from notification_queue n where n.actor_id = ${actorId} and n.sent_at is null and n.queued_at > ${quietSince})
      ), holds as (
        select q.user_id, q.event, q.media_type, q.tmdb_id, mine.rating, theirs.rating as yours
        from notification_queue q
        join ready using (user_id)
        join title_status mine on mine.user_id = q.actor_id and mine.media_type = q.media_type and mine.tmdb_id = q.tmdb_id
        join title_status theirs on theirs.user_id = q.user_id and theirs.media_type = q.media_type and theirs.tmdb_id = q.tmdb_id
        join (${friendsOf(actorId)}) fr on fr.id = q.user_id
        where q.actor_id = ${actorId} and q.sent_at is null
          and q.queued_at > now() - make_interval(hours => ${maxAgeHours})
          and q.event = ${EVENT} and (${SHARED})
          and exists (select 1 from push_devices d where d.user_id = q.user_id)
          and ${settingOn(sql`q.user_id`)}
      ), dropped as (
        delete from notification_queue q using ready
        where q.user_id = ready.user_id and q.actor_id = ${actorId} and q.sent_at is null
          -- Read from the locked row: one queued again since this statement began stays.
          and q.queued_at <= ${quietSince}
          and not exists (
            select 1 from holds h
            where h.user_id = q.user_id and h.event = q.event and h.media_type = q.media_type and h.tmdb_id = q.tmdb_id)
      ), sent as (
        update notification_queue q set sent_at = now() from holds h
        where q.user_id = h.user_id and q.actor_id = ${actorId} and q.event = h.event
          and q.media_type = h.media_type and q.tmdb_id = h.tmdb_id and q.sent_at is null
        returning q.user_id, q.event, q.media_type, q.tmdb_id, q.queued_at, h.rating, h.yours
      )
      select sent.user_id as "to",
             json_agg(json_build_object('event', event, 'mediaType', media_type, 'tmdbId', tmdb_id, 'rating', rating, 'yours', yours)
                      order by queued_at, media_type, tmdb_id) as events,
             (select json_agg(json_build_object('endpoint', d.endpoint, 'p256dh', d.p256dh, 'auth', d.auth))
              from push_devices d where d.user_id = sent.user_id) as devices,
             (select json_build_object('username', un.username, 'name', coalesce(p.display_name, u.name))
              from usernames un join users u on u.id = un.user_id left join friend_profiles p on p.user_id = un.user_id
              where un.user_id = ${actorId}) as actor
      from sent group by sent.user_id`);
    return (result.rows as unknown as (Omit<TitleNews, "devices"> & { devices: PushSubscriptionKeys[] | null; actor: TitleNews["actor"] | null })[])
      .flatMap(({ to, events, devices, actor }) =>
        devices === null || actor === null
          ? []
          : [{ to, devices, actor, events: events.map((e) => ({ ...e, mediaType: e.mediaType as MediaType, tmdbId: Number(e.tmdbId) })) }],
      );
  },
};
