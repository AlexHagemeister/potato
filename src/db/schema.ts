// The v1 database schema. drizzle-kit generates the SQL migrations in drizzle/
// from this file (bun run db:generate). Never edit an applied migration: change
// this file and generate a new one.
//
// Timestamps are timestamptz everywhere, so values mean the same instant
// whatever the server's time zone.

import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

// The value lists live in constants.ts (see there for why). Re-exported here for server code.
import { FEEDBACK_SOURCES, FRIENDSHIP_STATUSES, MEDIA_TYPES, REVIEW_VISIBILITIES, TITLE_STATUSES } from "./constants";
export { FEEDBACK_SOURCES, FRIENDSHIP_STATUSES, MEDIA_TYPES, REVIEW_VISIBILITIES, TITLE_STATUSES };

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

// ---------------------------------------------------------------------------
// Auth tables (Better Auth). Field names (the object keys) are Better Auth's
// own and must not change. Column and table names are ours. The user ID is
// text because Better Auth generates string IDs.
// ---------------------------------------------------------------------------

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (t) => [index("sessions_user_id_idx").on(t.userId)],
);

export const accounts = pgTable(
  "accounts",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("accounts_user_id_idx").on(t.userId)],
);

export const verifications = pgTable(
  "verifications",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("verifications_identifier_idx").on(t.identifier)],
);

// ---------------------------------------------------------------------------
// App tables
// ---------------------------------------------------------------------------


/**
 * One row per user per title (CLAUDE.md architecture rule 2). The primary key
 * is the identity (user, media type, TMDB ID), so a title can never sit on two
 * lists at once (VISION invariant 3).
 */
export const titleStatus = pgTable(
  "title_status",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    mediaType: text("media_type", { enum: MEDIA_TYPES }).notNull(),
    tmdbId: integer("tmdb_id").notNull(),
    status: text("status", { enum: TITLE_STATUSES }).notNull(),
    rating: numeric("rating", { precision: 3, scale: 1, mode: "number" }),
    review: text("review"),
    reviewVisibility: text("review_visibility", { enum: REVIEW_VISIBILITIES })
      .notNull()
      .default("friends"),
    skipUntil: timestamp("skip_until", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /**
     * The client's id for the write that left this row, when that write named one: a card write sent with a write
     * id (issue 337). Any write that names none sets it back to null. An Undo by write id (library/actions.ts,
     * undoWrite) changes the row only while this is still its id, so a later write always wins.
     */
    writeId: text("write_id"),
    /**
     * Set only alongside write_id: the row as it was before that write, read from the row the write itself locked,
     * or null when the write created the row. It is what an Undo by write id puts back. It never holds a rating or
     * review, because a card write never replaces a Seen row (library/transitions.ts, REPLACEABLE).
     */
    writePrevious: jsonb("write_previous"),
  },
  (t) => [
    primaryKey({ name: "title_status_pkey", columns: [t.userId, t.mediaType, t.tmdbId] }),
    index("title_status_user_id_status_idx").on(t.userId, t.status),
    check("title_status_media_type_check", sql`${t.mediaType} in ('movie', 'tv')`),
    check("title_status_tmdb_id_check", sql`${t.tmdbId} > 0`),
    check(
      "title_status_status_check",
      sql`${t.status} in ('watchlist', 'passed', 'seen', 'skipped')`,
    ),
    // The rating scale lives in this one constraint: 0.5 to 10 in half steps.
    check(
      "title_status_rating_scale_check",
      sql`${t.rating} is null or (${t.rating} between 0.5 and 10 and ${t.rating} * 2 = trunc(${t.rating} * 2))`,
    ),
    check(
      "title_status_rating_iff_seen_check",
      sql`(${t.status} = 'seen') = (${t.rating} is not null)`,
    ),
    check("title_status_review_only_seen_check", sql`${t.review} is null or ${t.status} = 'seen'`),
    check("title_status_review_visibility_check", sql`${t.reviewVisibility} in ('private', 'friends')`),
    check(
      "title_status_skip_until_iff_skipped_check",
      sql`(${t.status} = 'skipped') = (${t.skipUntil} is not null)`,
    ),
  ],
);

/** Per-user settings: country and streaming services. One row per user. */
export const userSettings = pgTable(
  "user_settings",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    // ISO 3166-1 alpha-2, the form TMDB's watch-provider data uses.
    country: text("country").notNull().default("US"),
    // TMDB watch provider IDs.
    providerIds: integer("provider_ids")
      .array()
      .notNull()
      .default(sql`'{}'::integer[]`),
    // Discover's mode and filters (core's DeckChoice), so they follow the user
    // across devices. Core normalizes it on every read: '{}' reads as the
    // default (Blend, no filters).
    deckChoice: jsonb("deck_choice")
      .notNull()
      .default(sql`'{}'::jsonb`),
    updatedAt: updatedAt(),
  },
  (t) => [check("user_settings_country_check", sql`${t.country} ~ '^[A-Z]{2}$'`)],
);

/** IMDb ratings, loaded daily from IMDb's title.ratings.tsv.gz. */
export const imdbRatings = pgTable("imdb_ratings", {
  // IMDb title ID, e.g. 'tt0133093'.
  tconst: text("tconst").primaryKey(),
  averageRating: numeric("average_rating", { precision: 3, scale: 1, mode: "number" }).notNull(),
  numVotes: integer("num_votes").notNull(),
});

/** Cached TMDB responses. The TMDB module owns the key format. */
export const tmdbCache = pgTable(
  "tmdb_cache",
  {
    key: text("key").primaryKey(),
    data: jsonb("data").notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("tmdb_cache_expires_at_idx").on(t.expiresAt)],
);

/**
 * A title's facts for the For You ranker (issue 284): the people, keywords, genres, language, countries, studios
 * and networks, collection, and IMDb id of one title, compacted from TMDB's details with credits and keywords.
 * The TMDB module owns it (src/core/tmdb/facts.ts and facts-store.ts), like tmdb_cache. Filled when a title is
 * shortlisted for a deal or sorted, and backfilled by the daily cron.
 *
 * Nothing here is about a user: one row per title, shared by every account, and no taste or score derived from
 * anyone's rows is stored (each deal computes its profile). TMDB's terms cap caching at six months, so a row is
 * never read past FACTS_MAX_AGE_MS, and the daily cron refreshes the titles someone has sorted and deletes the rest
 * before then (maintainTitleFacts in src/core/title-facts/index.ts).
 *
 * Person, keyword, network and company values are TMDB ids. cast_ids holds the top-billed cast in billing order.
 */
export const titleFacts = pgTable(
  "title_facts",
  {
    mediaType: text("media_type", { enum: MEDIA_TYPES }).notNull(),
    tmdbId: integer("tmdb_id").notNull(),
    genres: integer("genres").array().notNull(),
    /** Directors (movie) or creators (series). */
    directors: integer("directors").array().notNull(),
    castIds: integer("cast_ids").array().notNull(),
    writers: integer("writers").array().notNull(),
    keywords: integer("keywords").array().notNull(),
    /** Original language, ISO 639-1. */
    language: text("language"),
    /** Production (movie) or origin (series) countries, ISO 3166-1. */
    countries: text("countries").array().notNull(),
    networks: integer("networks").array().notNull(),
    companies: integer("companies").array().notNull(),
    /** TMDB collection (franchise), movies only. */
    collectionId: integer("collection_id"),
    imdbId: text("imdb_id"),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ name: "title_facts_pkey", columns: [t.mediaType, t.tmdbId] }),
    index("title_facts_fetched_at_idx").on(t.fetchedAt),
    check("title_facts_media_type_check", sql`${t.mediaType} in ('movie', 'tv')`),
    check("title_facts_tmdb_id_check", sql`${t.tmdbId} > 0`),
  ],
);

// ---------------------------------------------------------------------------
// Feature flags (issue 230). A feature still in progress is hidden behind a
// flag named in code (src/core/flags/registry.ts). Who sees it early, and
// whether it is released to everyone, live in these two tables, so a grant, a
// revoke, or a release needs no deploy and no account is ever named in the
// public repo. `flag` is plain text with no check: the code's registry is the
// only list of real flags, and a row for any other name is ignored.
// ---------------------------------------------------------------------------

/** Early access: one row turns one flag on for one account. */
export const featureFlagGrants = pgTable(
  "feature_flag_grants",
  {
    flag: text("flag").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "feature_flag_grants_pkey", columns: [t.flag, t.userId] }),
    index("feature_flag_grants_user_id_idx").on(t.userId),
  ],
);

/** Release: one row turns one flag on for every account. */
export const featureFlagReleases = pgTable("feature_flag_releases", {
  flag: text("flag").primaryKey(),
  releasedAt: timestamp("released_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// Usernames (issue 222, the first slice of Friends, issue 221). The handle
// friends find each other by. A user has at most one, and none until they
// pick one: no row means no username. It has its own table so the users
// table stays Better Auth's alone, and adding it touched no existing row.
// ---------------------------------------------------------------------------

/**
 * One row per user who has picked a username. core/usernames owns it.
 *
 * The check holds the whole rule (3 to 20 lowercase letters, digits, or
 * underscores), so every stored name is lowercase and the unique index is
 * unique in any letter case. The index, not a read before the write, is what
 * refuses a taken name, so two claims at the same moment can't both win.
 * Changing a username updates the row in place, which frees the old name.
 */
export const usernames = pgTable(
  "usernames",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    username: text("username").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("usernames_username_idx").on(t.username),
    check("usernames_username_check", sql`${t.username} ~ '^[a-z0-9_]{3,20}$'`),
  ],
);

/**
 * One row per user the app has asked for a username (issue 236): the last
 * time it asked, as a step of first-run setup or as a reminder. core/usernames
 * owns it (ask.ts has the rule). No row means the app has never asked.
 *
 * On the server, not on the device, so "at most once a week" holds across a
 * person's devices. A table of its own because the usernames table has a row
 * only once a name is picked, and this is about people who have none.
 */
export const usernameAsks = pgTable("username_asks", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  askedAt: timestamp("asked_at", { withTimezone: true }).notNull(),
});

// ---------------------------------------------------------------------------
// What's new (issue 231). The notes themselves live in code
// (src/core/whats-new/notes.ts). The database keeps only which notes each
// user has closed, so a closed note stays closed on every device.
// ---------------------------------------------------------------------------

/**
 * One row per user per note they have closed. core/whats-new owns it.
 *
 * A row per note, not one "seen up to" mark per user: a note tied to a
 * feature flag can reach an account after it closed a newer note, and must
 * still show once. Closing twice (two devices at the same moment) hits the
 * primary key and writes nothing. Rows for a note later deleted from code are
 * harmless leftovers, which is why a note id is never used twice.
 */
export const whatsNewSeen = pgTable(
  "whats_new_seen",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    noteId: text("note_id").notNull(),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "whats_new_seen_pkey", columns: [t.userId, t.noteId] })],
);

// ---------------------------------------------------------------------------
// Friends (issue 224, part of Friends, issue 221).
// ---------------------------------------------------------------------------

/**
 * One row per user who has changed a friends setting from its default.
 * core/friends owns it. No row means the defaults: the display name is the
 * name on the user's Google account (users.name, which stays Better Auth's
 * alone), and the user can be found by name.
 *
 * display_name is null until the user picks one. The check keeps a saved
 * name trimmed and 1 to 40 characters, the same rule as core/friends/rule.ts.
 */
export const friendProfiles = pgTable(
  "friend_profiles",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    displayName: text("display_name"),
    findableByName: boolean("findable_by_name").notNull().default(true),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      "friend_profiles_display_name_check",
      sql`${t.displayName} is null or (char_length(${t.displayName}) between 1 and 40 and ${t.displayName} = btrim(${t.displayName}))`,
    ),
  ],
);

/**
 * One row per pair of users who have a request or a friendship between them.
 * core/friends owns it. The pair is stored in order (user_low < user_high),
 * by byte order, so the primary key allows one row per pair whoever asked first, and two
 * requests sent at the same moment meet on the same row instead of making two.
 *
 * requested_by is the one who sent the request. status:
 *   pending    waiting for the other to answer
 *   declined   the other declined. To the sender it still looks like pending.
 *   withdrawn  the sender cancelled a request that had been declined. Neither
 *              sees anything, and a new request from the same sender goes
 *              straight back to declined, so a decline sticks.
 *   friends    accepted. Each sees the other's lists.
 * Cancelling a pending request and unfriending delete the row, so either can ask again.
 */
export const friendships = pgTable(
  "friendships",
  {
    userLow: text("user_low")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    userHigh: text("user_high")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    requestedBy: text("requested_by").notNull(),
    status: text("status", { enum: FRIENDSHIP_STATUSES }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ name: "friendships_pkey", columns: [t.userLow, t.userHigh] }),
    index("friendships_user_high_idx").on(t.userHigh),
    // Byte order (collate "C"), the order core sorts ids in, whatever the
    // database's default collation would say about letter case.
    check("friendships_order_check", sql`${t.userLow} collate "C" < ${t.userHigh} collate "C"`),
    check("friendships_requested_by_check", sql`${t.requestedBy} in (${t.userLow}, ${t.userHigh})`),
    check("friendships_status_check", sql`${t.status} in ('pending', 'declined', 'withdrawn', 'friends')`),
  ],
);

// ---------------------------------------------------------------------------
// Profile photos (issue 223, part of Friends). The picture itself lives in
// Vercel Blob (src/core/blob). The database keeps which blob is the user's
// photo now, so a reader can be checked before the bytes are served.
// ---------------------------------------------------------------------------

/**
 * One row per user who has ever uploaded a photo. core/photos owns it.
 *
 * photo_id names the photo now: 32 random hex digits, new on every upload, so
 * the URL a screen shows changes with the photo and a cached copy is never
 * the wrong one. pathname is where its bytes are in the blob store. Both are
 * null after the photo is removed. The row stays then, because it also counts
 * uploads (uploads_in_window since uploads_window_started_at), which caps how
 * many uploads one account makes in a day: the Hobby plan's monthly blob
 * operations are few, and running out stops Blob for everyone.
 *
 * Deleting the user deletes the row (cascade) but not the blob. Code that
 * deletes a user calls core first (deleteAccount in
 * core/account/delete.ts, which calls deleteAllPhotosOf), and the
 * nightly sweep deletes any blob no row names.
 */
export const profilePhotos = pgTable(
  "profile_photos",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    photoId: text("photo_id"),
    pathname: text("pathname"),
    uploadsWindowStartedAt: timestamp("uploads_window_started_at", { withTimezone: true }).notNull().defaultNow(),
    uploadsInWindow: integer("uploads_in_window").notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("profile_photos_photo_id_idx").on(t.photoId),
    check("profile_photos_photo_check", sql`(${t.photoId} is null) = (${t.pathname} is null)`),
    check("profile_photos_photo_id_check", sql`${t.photoId} is null or ${t.photoId} ~ '^[0-9a-f]{32}$'`),
    check("profile_photos_uploads_check", sql`${t.uploadsInWindow} >= 0`),
  ],
);

// ---------------------------------------------------------------------------
// Feedback (issue 255): what people send from the app, a bug, a snag, or a
// wish. Only accounts with the `feedback-inbox` flag can read it
// (core/feedback), and it never goes into GitHub: the repo is public.
// ---------------------------------------------------------------------------

/**
 * One row per report. core/feedback owns it.
 *
 * text is trimmed and 1 to 2000 characters, counted as char_length counts
 * them (code points), the same count as core/feedback/rule.ts. screen is the
 * path of the screen the form was opened on, with no query string, or null.
 * version is the commit the server that took the report was running
 * (VERCEL_GIT_COMMIT_SHA), or null locally. source is where it was written:
 * Profile's feedback row, or the weekly prompt (issue 317). Its default is
 * 'profile', so every report from before the column, and a send from a server
 * still running older code, reads as what it was.
 *
 * Deleting the user deletes its reports (cascade): a report can hold personal
 * things, and they leave with the account.
 */
export const feedback = pgTable(
  "feedback",
  {
    id: text("id")
      .primaryKey()
      .default(sql`gen_random_uuid()::text`),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    screen: text("screen"),
    version: text("version"),
    source: text("source", { enum: FEEDBACK_SOURCES }).notNull().default("profile"),
    createdAt: createdAt(),
  },
  (t) => [
    index("feedback_created_at_idx").on(t.createdAt),
    index("feedback_user_id_idx").on(t.userId),
    check("feedback_text_check", sql`char_length(${t.text}) between 1 and 2000`),
    check("feedback_screen_check", sql`${t.screen} is null or (char_length(${t.screen}) <= 200 and left(${t.screen}, 1) = '/')`),
    check("feedback_version_check", sql`${t.version} is null or char_length(${t.version}) <= 64`),
    check("feedback_source_check", sql`${t.source} in ('profile', 'prompt')`),
  ],
);

/**
 * One row per user who has ever sent feedback: how many reports it has sent
 * in its current day (sent_in_window since window_started_at). core/feedback
 * owns it. It caps the reports one account sends in a day, so a stuck button
 * can't fill the table. The count is a row of its own, raised with ON
 * CONFLICT in the same statement that stores the report, so two sends at once
 * can't both slip under the cap: the second waits for the first's row lock
 * and then sees its count.
 */
export const feedbackQuota = pgTable(
  "feedback_quota",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    windowStartedAt: timestamp("window_started_at", { withTimezone: true }).notNull().defaultNow(),
    sentInWindow: integer("sent_in_window").notNull().default(0),
  },
  (t) => [check("feedback_quota_sent_check", sql`${t.sentInWindow} >= 0`)],
);

/**
 * One row per user the app has asked for feedback (issue 317): the last time
 * the weekly prompt showed. core/feedback owns it (ask.ts has the rule). No
 * row means the app has never asked. On the server, not on the device, so
 * "at most once a week" holds across a person's devices, like username_asks.
 */
export const feedbackAsks = pgTable("feedback_asks", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  askedAt: timestamp("asked_at", { withTimezone: true }).notNull(),
});

/**
 * The sort log for the Discover deck (issue 284): one row per sort made from a
 * Discover card, append-only. It records which deck the card came from (the
 * discovery mode on screen and the pool that dealt the card), so For You can be
 * measured (the share of its cards sorted to Watchlist or rated 8+), and a
 * later ranker can learn from it, Skips included. core/library writes it in
 * the same statement as the title_status write it records, so a save that
 * failed or was refused logs nothing, and an Undo deletes the rows of the
 * write it undoes in the same statement as the restore (library/actions.ts).
 *
 * Only core reads it. Friends never see it, and no screen shows it. A save
 * made anywhere else (Search, Lists, a title card, the AI connection) carries
 * no deck context and logs nothing.
 *
 * status and rating are the row the sort wrote, at the moment it wrote it
 * (sorted_at, the same instant as the row's updated_at). A rating edited
 * later lives in title_status, not here. No foreign key to title_status: the
 * row a sort wrote can move or go, and its sort stays logged. Deleting the
 * user deletes its rows (cascade).
 *
 * The key is a running number, not (user, title, sorted_at): two writes on one
 * title can land in the same millisecond (two devices), and each is a sort.
 * It also orders two such rows the way they were logged.
 */
export const deckSortEvents = pgTable(
  "deck_sort_events",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    mediaType: text("media_type", { enum: MEDIA_TYPES }).notNull(),
    tmdbId: integer("tmdb_id").notNull(),
    /** The discovery mode of the deck on screen: one of DISCOVERY_MODES. */
    mode: text("mode").notNull(),
    /** The pool that dealt the card: one of the single modes. Equal to mode unless mode is blend. */
    source: text("source").notNull(),
    status: text("status", { enum: TITLE_STATUSES }).notNull(),
    /** Set exactly when status is "seen": the rating the sort wrote. */
    rating: numeric("rating", { precision: 3, scale: 1, mode: "number" }),
    sortedAt: timestamp("sorted_at", { withTimezone: true }).notNull(),
    /** The client's write id the sort was sent with (issue 337), or null. An Undo by write id deletes by it. */
    writeId: text("write_id"),
  },
  (t) => [
    // A user's sorts of a title in time order: what an Undo deletes, and what a reader of one user's log scans.
    index("deck_sort_events_user_title_idx").on(t.userId, t.mediaType, t.tmdbId, t.sortedAt),
    check("deck_sort_events_media_type_check", sql`${t.mediaType} in ('movie', 'tv')`),
    check("deck_sort_events_tmdb_id_check", sql`${t.tmdbId} > 0`),
    check("deck_sort_events_mode_check", sql`${t.mode} in ('blend', 'popular', 'deep_cuts', 'top_rated', 'for_you')`),
    check("deck_sort_events_source_check", sql`${t.source} in ('popular', 'deep_cuts', 'top_rated', 'for_you')`),
    check("deck_sort_events_source_of_mode_check", sql`${t.mode} = 'blend' or ${t.source} = ${t.mode}`),
    check("deck_sort_events_status_check", sql`${t.status} in ('watchlist', 'passed', 'seen', 'skipped')`),
    check("deck_sort_events_rating_iff_seen_check", sql`(${t.status} = 'seen') = (${t.rating} is not null)`),
  ],
);

/**
 * The write ids a user's card writes and Undos have named (issue 337), so a sort and its Undo can reach the server
 * in either order. A sort sent with a write id claims its row here in the same statement as its write, and an Undo
 * of that id marks the row undone. The primary key orders the two: whichever lands second waits for the first. So
 * an Undo that lands first leaves a mark that the sort then finds, and the sort writes nothing.
 *
 * sort_at is when the sort with this id reached the server (null while only its Undo has), undone_at when an Undo
 * of it first did, and restored_at when an Undo put the title back. Keyed by user, so two users' ids never meet, and
 * bound to one title, so an id can't be replayed on another.
 *
 * A row is only needed while a sort or its Undo may still be on its way, so each sort with a write id deletes its
 * user's rows older than WRITE_ID_TTL_DAYS, except an id still marked on a title row (library/actions.ts,
 * pruneWriteIds). Deleting the user deletes its rows (cascade).
 */
export const titleWrites = pgTable(
  "title_writes",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    writeId: text("write_id").notNull(),
    mediaType: text("media_type", { enum: MEDIA_TYPES }).notNull(),
    tmdbId: integer("tmdb_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    sortAt: timestamp("sort_at", { withTimezone: true }),
    undoneAt: timestamp("undone_at", { withTimezone: true }),
    restoredAt: timestamp("restored_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ name: "title_writes_pkey", columns: [t.userId, t.writeId] }),
    check("title_writes_media_type_check", sql`${t.mediaType} in ('movie', 'tv')`),
    check("title_writes_tmdb_id_check", sql`${t.tmdbId} > 0`),
    check("title_writes_write_id_check", sql`${t.writeId} ~ '^[A-Za-z0-9_-]{1,64}$'`),
    check("title_writes_restored_after_undone_check", sql`${t.restoredAt} is null or ${t.undoneAt} is not null`),
  ],
);

/**
 * Whether an account gets notifications on its phone (issue 369): one row per account that has touched the switch.
 * No row means on. core/notifications owns this table and the three below.
 */
export const notificationSettings = pgTable("notification_settings", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull(),
  updatedAt: updatedAt(),
});

/**
 * The devices to tell (issue 369): one row per browser or home-screen app that said yes, keyed by its address at its
 * push service, so a device is on one account at a time. endpoint, p256dh, and auth are the device's secrets: they
 * never leave the server, and no log prints them. Deleting the user deletes its rows (cascade).
 */
export const pushDevices = pgTable(
  "push_devices",
  {
    endpoint: text("endpoint").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("push_devices_user_id_idx").on(t.userId)],
);

/**
 * When one person last caused another a notification of a kind (issue 369), so a repeat within REPEAT_HOURS sends
 * nothing. user_id is who was told, actor_id who did it. Deleting either deletes the row (cascade).
 */
export const notificationLog = pgTable(
  "notification_log",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    actorId: text("actor_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "notification_log_pkey", columns: [t.userId, t.actorId, t.kind] }),
    index("notification_log_actor_id_idx").on(t.actorId),
  ],
);

/**
 * What friends did with titles two people share (issue 369): one row per title, per event, per person to tell. It
 * waits here until the friend has been quiet for a while, so a sitting's worth goes out as one notification
 * (notifications/titles.ts). user_id is who is told, actor_id who did it. sent_at null: waiting. A sent row stays, so
 * the same title is never told twice. Deleting either account deletes the row (cascade).
 */
export const notificationQueue = pgTable(
  "notification_queue",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    actorId: text("actor_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    event: text("event", { enum: ["added", "rated"] }).notNull(),
    mediaType: text("media_type", { enum: MEDIA_TYPES }).notNull(),
    tmdbId: integer("tmdb_id").notNull(),
    queuedAt: timestamp("queued_at", { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ name: "notification_queue_pkey", columns: [t.userId, t.actorId, t.event, t.mediaType, t.tmdbId] }),
    index("notification_queue_actor_waiting_idx").on(t.actorId).where(sql`${t.sentAt} is null`),
    check("notification_queue_event_check", sql`${t.event} in ('added', 'rated')`),
    check("notification_queue_media_type_check", sql`${t.mediaType} in ('movie', 'tv')`),
    check("notification_queue_tmdb_id_check", sql`${t.tmdbId} > 0`),
  ],
);
