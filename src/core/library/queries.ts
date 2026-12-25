// Reads over a user's library. Each takes the user id explicitly, like the
// actions, so the app, the API, and a future AI connection share them.

import { and, asc, count, desc, eq, gte, inArray, or, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { MEDIA_TYPES, titleStatus } from "@/db/schema";
import { getUserSettings } from "../settings/user-settings";
import type { Candidate, ListStatus, MediaType, TitleId, UserTitleState } from "../types";
import { fail, ok, validateUserId, type CoreError, type Result } from "../result";
import {
  applyListFilters,
  filtersNeedDetails,
  pageRows,
  parseListQuery,
  sortNeedsDetails,
  sortNeedsImdbRatings,
  withDetails,
} from "./list";
import { recordFromDrizzle } from "./rows";
import { isChangedElsewhere } from "./transitions";
import type { DetailsLookupContext, ListOptions, ListPage, TitleRecord } from "./types";
import { validateTitleRef } from "./validate";

/**
 * Every row the user has, in the shape the deck engine reads (only the fields
 * it needs), as selected: skipUntil is null on every row but a skipped one
 * (issue 26). A skipped row with no skipUntil, which the schema forbids,
 * would stay off the deck: the engine hides a skip it cannot read.
 */
export async function getUserTitleStates(userId: string): Promise<Result<UserTitleState[]>> {
  const u = validateUserId(userId);
  if (!u.ok) return u;
  const rows = await getDb()
    .select({
      mediaType: titleStatus.mediaType,
      tmdbId: titleStatus.tmdbId,
      status: titleStatus.status,
      skipUntil: titleStatus.skipUntil,
    })
    .from(titleStatus)
    .where(eq(titleStatus.userId, u.value));
  return ok(rows);
}

/** One of the user's rows as the For You ranker reads it (issue 284): the deck's fields plus the rating and when it last changed. */
export interface TasteRow extends UserTitleState {
  rating: number | null;
  updatedAt: Date;
}

/**
 * Every row the user has, with its rating and when it last changed: the For You ranker's signals (issue 284).
 * Like getUserTitleStates, one query.
 */
export async function getUserTasteRows(userId: string): Promise<Result<TasteRow[]>> {
  const u = validateUserId(userId);
  if (!u.ok) return u;
  const rows = await getDb()
    .select({
      mediaType: titleStatus.mediaType,
      tmdbId: titleStatus.tmdbId,
      status: titleStatus.status,
      skipUntil: titleStatus.skipUntil,
      rating: titleStatus.rating,
      updatedAt: titleStatus.updatedAt,
    })
    .from(titleStatus)
    .where(eq(titleStatus.userId, u.value));
  return ok(rows);
}

/**
 * Whether the user has any title row at all, on any list or skipped. One
 * query that stops at the first row, for a check that only needs yes or no
 * (a new account, issue 171), instead of reading every row to count them.
 */
export async function hasAnyTitleRow(userId: string): Promise<Result<boolean>> {
  const u = validateUserId(userId);
  if (!u.ok) return u;
  const rows = await getDb()
    .select({ one: sql<number>`1` })
    .from(titleStatus)
    .where(eq(titleStatus.userId, u.value))
    .limit(1);
  return ok(rows.length > 0);
}

/**
 * The user's rows for these titles only, in the deck engine's shape. Titles
 * with no row are absent. One query: the deck checks the cards it has queued
 * when Discover becomes active again. The caller validates and caps `refs`.
 */
export async function getTitleStatesFor(userId: string, refs: readonly TitleId[]): Promise<Result<UserTitleState[]>> {
  const u = validateUserId(userId);
  if (!u.ok) return u;
  // The ID alone is ambiguous (architecture rule 1), so the query matches the
  // pair: one IN list per media type, each on the full primary key.
  const byType = MEDIA_TYPES.flatMap((mediaType) => {
    const ids = [...new Set(refs.filter((r) => r.mediaType === mediaType).map((r) => r.tmdbId))];
    return ids.length > 0 ? [and(eq(titleStatus.mediaType, mediaType), inArray(titleStatus.tmdbId, ids))] : [];
  });
  if (byType.length === 0) return ok([]);
  const rows = await getDb()
    .select({
      mediaType: titleStatus.mediaType,
      tmdbId: titleStatus.tmdbId,
      status: titleStatus.status,
      skipUntil: titleStatus.skipUntil,
    })
    .from(titleStatus)
    .where(and(eq(titleStatus.userId, u.value), or(...byType)));
  return ok(rows); // As selected, like getUserTitleStates.
}

/** The user's row for one title, or null when the title is on no list and not skipped. For a card opened from search. */
export async function getTitleState(userId: string, ref: TitleId): Promise<Result<TitleRecord | null>> {
  const u = validateUserId(userId);
  if (!u.ok) return u;
  const r = validateTitleRef(ref);
  if (!r.ok) return r;
  const rows = await getDb()
    .select()
    .from(titleStatus)
    .where(
      and(
        eq(titleStatus.userId, u.value),
        eq(titleStatus.mediaType, r.value.mediaType),
        eq(titleStatus.tmdbId, r.value.tmdbId),
      ),
    )
    .limit(1);
  return ok(rows[0] ? recordFromDrizzle(rows[0]) : null);
}

/**
 * For a refused write: whether the refusal means the title changed elsewhere
 * (isChangedElsewhere), and if so, the title's row as it is now, so a screen
 * can show where the title went instead of what it last showed. Null when
 * the refusal means something else (bad input, an unknown user).
 *
 * `current` is the row read after the refusal (null when the title is on no
 * list), or undefined when that read failed. A refusal is already the
 * answer, so a failed read never turns it into an outage: the caller still
 * says nothing was saved.
 */
export async function readChangedElsewhere(
  userId: string,
  ref: TitleId,
  error: CoreError,
): Promise<{ current: TitleRecord | null | undefined } | null> {
  if (!isChangedElsewhere(error)) return null;
  try {
    const now = await getTitleState(userId, ref);
    return { current: now.ok ? now.value : undefined };
  } catch {
    return { current: undefined };
  }
}

/** How many titles the user has rated (Seen rows always carry a rating). Gates "for you". */
export async function getRatedCount(userId: string): Promise<Result<number>> {
  const u = validateUserId(userId);
  if (!u.ok) return u;
  const [row] = await getDb()
    .select({ n: count() })
    .from(titleStatus)
    .where(and(eq(titleStatus.userId, u.value), eq(titleStatus.status, "seen")));
  return ok(Number(row?.n ?? 0));
}

/**
 * The user's highest-rated Seen titles of these media types, at most `limit`,
 * and, given `minRating`, only those rated at least that. Ties on rating go to
 * the most recently changed, then by identity: the order of the Seen list's
 * rating_desc sort. Reads only the identities, so the deck can call it on every
 * page. Seeds "for you", and gives the similar-titles row the titles the user
 * liked.
 */
export async function getTopRatedSeen(
  userId: string,
  mediaTypes: readonly MediaType[],
  limit: number,
  minRating?: number,
): Promise<Result<TitleId[]>> {
  const u = validateUserId(userId);
  if (!u.ok) return u;
  if (mediaTypes.length === 0 || !Number.isSafeInteger(limit) || limit <= 0) return ok([]);
  if (minRating !== undefined && !Number.isFinite(minRating)) return ok([]);
  const rows = await getDb()
    .select({ mediaType: titleStatus.mediaType, tmdbId: titleStatus.tmdbId })
    .from(titleStatus)
    .where(
      and(
        eq(titleStatus.userId, u.value),
        eq(titleStatus.status, "seen"),
        inArray(titleStatus.mediaType, [...mediaTypes]),
        minRating === undefined ? undefined : gte(titleStatus.rating, minRating),
      ),
    )
    .orderBy(desc(titleStatus.rating), desc(titleStatus.updatedAt), asc(titleStatus.mediaType), asc(titleStatus.tmdbId))
    .limit(limit);
  return ok(rows.map(({ mediaType, tmdbId }) => ({ mediaType, tmdbId })));
}

/**
 * One page of a list (Watchlist, Passed, or Seen), with each row's timestamps,
 * rating, and review. Filters are the deck's own (matchesFilters). Genre, era,
 * and "on my services" need TMDB metadata, so they need `lookupDetails`, which
 * the app layer wires to the TMDB module. "On my services" passes the user's
 * country to the lookup, so it can say where each title streams there, and a
 * user with no services gets an empty page with no lookup. The lookup runs once per call, over
 * the whole list when a filter needs it, or over the page's titles otherwise.
 * With a metadata filter, each page looks up the whole list again. That relies
 * on the TMDB module's cache to keep repeat lookups cheap. Two lookups can still
 * differ, so such a page also says how many rows it reaches through (ListPage).
 *
 * The IMDb, year, and title sorts read the same metadata, so they also look up
 * the whole list, in the same one lookup as any filter. The IMDb sort asks the
 * lookup for IMDb ratings, which throws when they can't be read, so the list
 * fails instead of showing a wrong order. A sort never drops a row: a title
 * with no value under the sort (no IMDb rating, no year, unknown metadata)
 * sorts last in both directions.
 */
export async function getList(
  userId: string,
  status: ListStatus,
  options: ListOptions | null = {},
): Promise<Result<ListPage>> {
  const u = validateUserId(userId);
  if (!u.ok) return u;
  const query = parseListQuery(status, options);
  if (!query.ok) return query;
  const { filters, sort, cursor, limit } = query.value;
  const lookup = options?.lookupDetails;
  const needsDetails = filtersNeedDetails(filters) || sortNeedsDetails(sort);
  if (needsDetails && !lookup) return fail({ code: "details_lookup_required" });

  const rows = (
    await getDb()
      .select()
      .from(titleStatus)
      .where(and(eq(titleStatus.userId, u.value), eq(titleStatus.status, query.value.status)))
  ).map(recordFromDrizzle);

  let details: ReadonlyMap<string, Candidate> | null = null;
  let providerIds: number[] = [];
  if (needsDetails && lookup) {
    // "On my services" needs the user's services, and the lookup needs their
    // country to know where each title streams, so settings come first.
    let context: DetailsLookupContext | undefined;
    if (filters.onMyServices) {
      // The viewer's services on a friend's list (ListOptions.servicesOf), else the owner's own.
      const whose = options?.servicesOf === undefined ? u : validateUserId(options.servicesOf);
      if (!whose.ok) return whose;
      const settings = await getUserSettings(whose.value);
      if (!settings.ok) return settings;
      providerIds = settings.value.providerIds;
      // No services: nothing can match, so skip the lookup (the deck does the same).
      if (providerIds.length === 0) return ok({ status: query.value.status, entries: [], nextCursor: null });
      context = { country: settings.value.country };
    }
    // A minimum IMDb rating, and the IMDb sort, need each title's rating from IMDb's dataset.
    if (typeof filters.minImdbRating === "number" || sortNeedsImdbRatings(sort)) context = { ...context, imdbRatings: true };
    details = await lookup(
      rows.map(({ mediaType, tmdbId }) => ({ mediaType, tmdbId })),
      context,
    );
  }

  const page = pageRows(applyListFilters(rows, filters, details, providerIds), sort, cursor, limit, details);
  if (!details && lookup && page.rows.length > 0) {
    details = await lookup(page.rows.map(({ mediaType, tmdbId }) => ({ mediaType, tmdbId })));
  }
  return ok({
    status: query.value.status,
    entries: withDetails(page.rows, details),
    nextCursor: page.nextCursor,
    ...(needsDetails && { through: page.through }),
  });
}
