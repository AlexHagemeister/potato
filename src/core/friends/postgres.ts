// The Friends store on Postgres: the one owner of the friend_profiles and
// friendships tables. Each function is one statement, so each action is
// atomic without an interactive transaction (src/db/client.ts).
//
// A pair's row is keyed in byte order (collate "C"), the same order the
// friendships_order_check constraint holds, so both people's statements land
// on the same row whoever acts first.
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/db/client";
import { FOREIGN_KEY_VIOLATION, pgErrorCode } from "../pg-error";
import type { FriendStore, PairAction, PairRow } from "./friends";
import type { FriendRatingRow, FriendRatingStore } from "./on-title";
import type { SharedTitleRow, WatchTogetherStore } from "./together";
import { escapeLike } from "./rule";

const FLAG = "friends";

/** True when the user with id `userIdColumn` has the Friends feature: released, or granted to them. */
export function hasFeature(userIdColumn: SQL, released: boolean): SQL {
  return sql`(${released} or exists (
    select 1 from feature_flag_grants g where g.flag = ${FLAG} and g.user_id = ${userIdColumn}))`;
}

/** The pair's key columns, matched against the user and another user's id. */
function pairIs(me: string, other: SQL, alias: SQL = sql`f`): SQL {
  return sql`${alias}.user_low = least(${me} collate "C", ${other} collate "C")
    and ${alias}.user_high = greatest(${me} collate "C", ${other} collate "C")`;
}

/** The display name: the one picked, else the Google name. */
const NAME = sql`coalesce(p.display_name, u.name)`;

/** The profile photo's id (core/photos, issue 223), from profile_photos joined as ph. Null: none. */
const PHOTO = sql`ph.photo_id`;

/**
 * Person.key for the account in `userIdColumn`: a hash of its id, so the
 * client can name the account an action is for without learning its id.
 */
function keyOf(userIdColumn: SQL): SQL {
  return sql`md5(${userIdColumn})`;
}

/**
 * The user's friends right now, one row each (id, username, key, name): the
 * one statement of who may read something of whose. An account is in it only
 * while its friendships row with the user is `friends` and it has the feature
 * and a username. Every read on a friend's behalf selects from this
 * (findFriend, ratingsOnTitles, sharedWatchlistQuery), so they can't come to differ. The user's own
 * feature is checked before any of them runs (the flag gate in friends.ts and
 * on-title.ts, and together.ts). The friendships_order_check constraint keeps a row's two
 * accounts different, so the user is never their own friend.
 */
function friendsOf(userId: string, released: boolean): SQL {
  return sql`
    select un.user_id as id, un.username, ${keyOf(sql`un.user_id`)} as key, ${NAME} as name, ${PHOTO} as photo
    from friendships f
    join usernames un on un.user_id = case when f.user_low = ${userId} then f.user_high else f.user_low end
    join users u on u.id = un.user_id
    left join friend_profiles p on p.user_id = un.user_id
    left join profile_photos ph on ph.user_id = un.user_id
    where (f.user_low = ${userId} or f.user_high = ${userId})
      and f.status = 'friends'
      and un.user_id <> ${userId}
      and ${hasFeature(sql`un.user_id`, released)}`;
}

interface RawRow {
  status: PairRow["status"];
  requested_by: string;
}

function seenBy(me: string, raw: RawRow | null): { status: PairRow["status"]; requestedByMe: boolean } | null {
  return raw === null ? null : { status: raw.status, requestedByMe: raw.requested_by === me };
}

async function guardUser(write: () => Promise<unknown>): Promise<"saved" | "unknown_user"> {
  try {
    await write();
    return "saved";
  } catch (error) {
    if (pgErrorCode(error) === FOREIGN_KEY_VIOLATION) return "unknown_user";
    throw error;
  }
}

/**
 * The write each action makes on the pair's row, as the CTEs that make it,
 * ending in `up`: the row after the write (a row of nulls for a delete, none
 * when nothing changed). `t` is the other person.
 */
function writeFor(me: string, action: PairAction): SQL {
  const one = (statement: SQL) => sql`up as (${statement})`;
  switch (action) {
    case "send":
      // A withdrawn row is a decline the sender took back (see cancel). The
      // same sender asking again lands declined, so the person who declined
      // never sees it. The other person asking is a new request.
      return one(sql`insert into friendships as f (user_low, user_high, requested_by, status)
        select least(${me} collate "C", t.id collate "C"), greatest(${me} collate "C", t.id collate "C"), ${me}, 'pending' from t
        on conflict (user_low, user_high) do update set
          status = case
            when f.status = 'friends' then 'friends'
            when f.status = 'withdrawn' and f.requested_by = excluded.requested_by then 'declined'
            when f.status = 'withdrawn' then 'pending'
            when f.requested_by = excluded.requested_by then f.status
            else 'friends' end,
          requested_by = case when f.status = 'withdrawn' then excluded.requested_by else f.requested_by end,
          updated_at = case
            when f.status = 'withdrawn' then now()
            when f.status <> 'friends' and f.requested_by <> excluded.requested_by then now()
            else f.updated_at end
        returning f.status, f.requested_by`);
    case "cancel":
      // An unanswered request goes. A declined one is kept as withdrawn, so
      // the decline still holds if the sender asks again.
      return sql`d as (
          delete from friendships f using t
          where ${pairIs(me, sql`t.id`)} and f.requested_by = ${me} and f.status = 'pending'
          returning null::text as status, null::text as requested_by
        ), w as (
          update friendships f set status = 'withdrawn', updated_at = now() from t
          where ${pairIs(me, sql`t.id`)} and f.requested_by = ${me} and f.status = 'declined'
          returning f.status, f.requested_by
        ), up as (select * from d union all select * from w)`;
    case "accept":
      return one(sql`update friendships f set status = 'friends', updated_at = now() from t
        where ${pairIs(me, sql`t.id`)} and f.requested_by = t.id and f.status = 'pending'
        returning f.status, f.requested_by`);
    case "decline":
      return one(sql`update friendships f set status = 'declined', updated_at = now() from t
        where ${pairIs(me, sql`t.id`)} and f.requested_by = t.id and f.status = 'pending'
        returning f.status, f.requested_by`);
    case "unfriend":
      return one(sql`delete from friendships f using t
        where ${pairIs(me, sql`t.id`)} and f.status = 'friends'
        returning null::text as status, null::text as requested_by`);
  }
}

export const postgresFriendStore: FriendStore = {
  async readSettings(userId) {
    const result = await getDb().execute(sql`
      select u.name as google_name, un.username, p.display_name, coalesce(p.findable_by_name, true) as findable, ${PHOTO} as photo
      from users u
      left join usernames un on un.user_id = u.id
      left join friend_profiles p on p.user_id = u.id
      left join profile_photos ph on ph.user_id = u.id
      where u.id = ${userId}`);
    const row = result.rows[0] as
      | { google_name: string; username: string | null; display_name: string | null; findable: boolean; photo: string | null }
      | undefined;
    if (!row) return null;
    return {
      username: row.username,
      googleName: row.google_name,
      displayName: row.display_name,
      findableByName: row.findable,
      photo: row.photo,
    };
  },

  async writeDisplayName(userId, name) {
    return guardUser(() =>
      getDb().execute(sql`
        insert into friend_profiles (user_id, display_name) values (${userId}, ${name})
        on conflict (user_id) do update set display_name = excluded.display_name, updated_at = now()`),
    );
  },

  async writeFindable(userId, findable) {
    return guardUser(() =>
      getDb().execute(sql`
        insert into friend_profiles (user_id, findable_by_name) values (${userId}, ${findable})
        on conflict (user_id) do update set findable_by_name = excluded.findable_by_name, updated_at = now()`),
    );
  },

  async search(userId, query, limit, released) {
    const text = escapeLike(query.text);
    const namePrefix = sql`lower(${`${text}%`})`;
    // A word starts after a space, or after any other mark that isn't a
    // letter or digit: "pot" finds "Bramble Potts", "Bramble-Potts", and "(Potts)".
    const nameWord = sql`lower(${`% ${text}%`})`;
    const usernamePrefix = query.usernameLike ? `${text}%` : null;
    const exact = query.exactUsername;
    const lowerName = sql`lower(${NAME})`;
    const words = sql`(' ' || ${lowerName})`;
    const wordsSplit = sql`(' ' || regexp_replace(${lowerName}, '[^[:alnum:]]+', ' ', 'g'))`;
    const result = await getDb().execute(sql`
      select un.username, ${keyOf(sql`un.user_id`)} as key, ${NAME} as name, ${PHOTO} as photo, f.status, f.requested_by
      from usernames un
      join users u on u.id = un.user_id
      left join friend_profiles p on p.user_id = un.user_id
    left join profile_photos ph on ph.user_id = un.user_id
      left join friendships f on ${pairIs(userId, sql`un.user_id`)}
      where un.user_id <> ${userId}
        and ${hasFeature(sql`un.user_id`, released)}
        and (
          un.username = ${exact}
          or (coalesce(p.findable_by_name, true) and (
            (${usernamePrefix}::text is not null and un.username like ${usernamePrefix} escape '\\')
            or ${words} like ${nameWord} escape '\\'
            or ${wordsSplit} like ${nameWord} escape '\\'
          ))
        )
      order by
        (un.username = ${exact}) is true desc,
        (${usernamePrefix}::text is not null and un.username like ${usernamePrefix} escape '\\') desc,
        (${lowerName} like ${namePrefix} escape '\\') desc,
        ${lowerName},
        un.username
      limit ${limit}`);
    return (
      result.rows as unknown as ({ username: string; key: string; name: string; photo: string | null } & ({ status: null; requested_by: null } | RawRow))[]
    ).map((r) => ({
      username: r.username,
      key: r.key,
      name: r.name,
      photo: r.photo,
      row: r.status === null ? null : seenBy(userId, r as RawRow),
    }));
  },

  async list(userId, released) {
    const result = await getDb().execute(sql`
      select un.username, ${keyOf(sql`un.user_id`)} as key, ${NAME} as name, ${PHOTO} as photo, f.status, f.requested_by, f.updated_at
      from friendships f
      join usernames un on un.user_id = case when f.user_low = ${userId} then f.user_high else f.user_low end
      join users u on u.id = un.user_id
      left join friend_profiles p on p.user_id = un.user_id
    left join profile_photos ph on ph.user_id = un.user_id
      where (f.user_low = ${userId} or f.user_high = ${userId})
        and ${hasFeature(sql`un.user_id`, released)}`);
    return (
      result.rows as unknown as ({ username: string; key: string; name: string; photo: string | null; updated_at: string | Date } & RawRow)[]
    ).map((r) => ({
      username: r.username,
      key: r.key,
      name: r.name,
      photo: r.photo,
      status: r.status,
      requestedByMe: r.requested_by === userId,
      updatedAt: new Date(r.updated_at),
    }));
  },

  async findFriend(userId, username, released) {
    const result = await getDb().execute(sql`
      select fr.id, fr.username, fr.key, fr.name, fr.photo
      from (${friendsOf(userId, released)}) fr
      where fr.username = ${username}`);
    const row = result.rows[0] as unknown as { id: string; username: string; key: string; name: string; photo: string | null } | undefined;
    return row ?? null;
  },

  async act(userId, target, action, released) {
    // The username and the key must name the same account, so a username
    // freed by a rename and claimed by someone else is never acted on.
    const result = await getDb().execute(sql`
      with t as (
        select un.user_id as id from usernames un
        where un.username = ${target.username} and ${keyOf(sql`un.user_id`)} = ${target.key}
          and un.user_id <> ${userId} and ${hasFeature(sql`un.user_id`, released)}
      ), pre as (
        select f.status, f.requested_by from friendships f, t where ${pairIs(userId, sql`t.id`)}
      ), ${writeFor(userId, action)}
      select (select count(*) from t)::int as found,
             (select count(*) from up)::int as changed,
             (select row_to_json(up) from up) as after,
             (select row_to_json(pre) from pre) as before`);
    const row = result.rows[0] as unknown as { found: number; changed: number; after: RawRow | null; before: RawRow | null };
    if (row.found === 0) return "not_found";
    // A delete returns a row of nulls: no row after it.
    const after = row.changed > 0 ? (row.after?.status ? row.after : null) : row.before;
    return { row: seenBy(userId, after) };
  },
};

/**
 * The store behind friends' ratings on a title (on-title.ts). One statement:
 * the user's friends (friendsOf), joined to their Seen rows for the titles
 * asked. A review comes back only where its visibility is 'friends', so a
 * private one's text never leaves the database. The friend's id is used for
 * the join and not selected.
 */
export const postgresFriendRatingStore: FriendRatingStore = {
  async ratingsOnTitles(userId, refs, released) {
    if (refs.length === 0) return [];
    const titles = sql.join(
      refs.map((r) => sql`(${r.mediaType}, ${r.tmdbId}::int)`),
      sql`, `,
    );
    const result = await getDb().execute(sql`
      select ts.media_type, ts.tmdb_id, fr.username, fr.name, fr.photo, ts.rating,
             case when ts.review_visibility = 'friends' then ts.review end as review
      from (${friendsOf(userId, released)}) fr
      join title_status ts on ts.user_id = fr.id
      where ts.status = 'seen'
        and (ts.media_type, ts.tmdb_id) in (${titles})`);
    return (
      result.rows as unknown as {
        media_type: FriendRatingRow["mediaType"];
        tmdb_id: number;
        username: string;
        name: string;
        photo: string | null;
        rating: string | number;
        review: string | null;
      }[]
    ).map((r) => ({
      mediaType: r.media_type,
      tmdbId: Number(r.tmdb_id),
      username: r.username,
      name: r.name,
      photo: r.photo,
      rating: Number(r.rating),
      review: r.review,
    }));
  },
};

/**
 * The store behind Watch together (together.ts, issue 285). One statement: the user's friends (friendsOf), joined to
 * their Watchlist rows on the titles of the user's own Watchlist, grouped by title, ordered, and capped by title, so
 * the limit never cuts a friend off a row. The user's rows come by the (user_id, status) index and each friend's by
 * the primary key (user_id, media_type, tmdb_id). The friend's id is used for the join and not selected.
 */
/** The statement postgresWatchTogetherStore runs. Exported for the database checks, which EXPLAIN it. */
export function sharedWatchlistQuery(userId: string, released: boolean, limit: number): SQL {
  return sql`
    select mine.media_type, mine.tmdb_id,
           json_agg(json_build_object('username', fr.username, 'name', fr.name, 'photo', fr.photo)
                    order by lower(fr.name), fr.username) as friends
    from title_status mine
    join title_status theirs
      on theirs.media_type = mine.media_type and theirs.tmdb_id = mine.tmdb_id and theirs.status = 'watchlist'
    join (${friendsOf(userId, released)}) fr on fr.id = theirs.user_id
    where mine.user_id = ${userId} and mine.status = 'watchlist'
    group by mine.media_type, mine.tmdb_id, mine.updated_at
    order by count(*) desc, mine.updated_at desc, mine.media_type, mine.tmdb_id
    limit ${limit}`;
}

export const postgresWatchTogetherStore: WatchTogetherStore = {
  async sharedWatchlist(userId, released, limit) {
    const result = await getDb().execute(sharedWatchlistQuery(userId, released, limit));
    return (
      result.rows as unknown as { media_type: SharedTitleRow["mediaType"]; tmdb_id: number; friends: SharedTitleRow["friends"] }[]
    ).map((r) => ({
      mediaType: r.media_type,
      tmdbId: Number(r.tmdb_id),
      friends: r.friends.map((f) => ({ username: f.username, name: f.name, photo: f.photo ?? null })),
    }));
  },
};
