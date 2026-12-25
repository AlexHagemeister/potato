// What the Lists tab shows: the user's Watchlist, Seen, and Passed lists, one
// row per title, with what a row displays. It joins the library's list query
// with TMDB metadata, the way settings/profile.ts joins settings with TMDB, so
// the library itself never imports the TMDB module (CLAUDE.md rule 4).
//
// The moves themselves (Watchlist to Seen, Passed to Watchlist, rating and
// review edits, undo) are the library's moveTitle, updateRatingReview, and
// restoreTitleState. Callers use those directly.

import { attachImdbRatings, getRatingsForFilter, type RatingsDatasetProbe, type RatingsStore } from "../imdb/ratings";
import { PostgresRatingsStore } from "../imdb/postgres";
import { getList } from "../library/queries";
import { DEFAULT_LIST_SORT, type DetailsLookupContext, type ListSort, type TitleDetailsLookup, type TitleRecord } from "../library/types";
import { ok, type Result } from "../result";
import { formatTitleKey } from "../title-id";
import { getTmdb, posterUrl, ROW_POSTER_SIZE, type DetailsCore, type TmdbClient } from "../tmdb";
import { LIST_STATUSES, type DeckFilters, type ImdbRating, type ListStatus, type TitleId } from "../types";
import { listSortFor, type ListSorts } from "./sort";

/** Rows per page. Enough to fill several screens, small enough that a cold metadata cache stays quick. */
export const LISTS_PAGE_SIZE = 50;

export { listFromParam } from "./params";

/** One row of a list, ready to display. */
export interface ListRow extends TitleId {
  status: ListStatus;
  /** Set exactly when status is "seen". */
  rating: number | null;
  /** Only ever set when status is "seen". */
  review: string | null;
  updatedAt: Date;
  /**
   * TMDB metadata. Null when it is unknown: TMDB has no such title, or TMDB is
   * down with nothing cached. The row still shows, since the list is the
   * user's record.
   */
  title: string | null;
  year: number | null;
  /** A thumbnail-size poster URL, or null. */
  posterUrl: string | null;
  /**
   * IMDb's rating, when the read looked it up (the IMDb sort, or a minimum IMDb rating filter). Null when IMDb has
   * none or the metadata is unknown. Absent when it wasn't read.
   */
  imdbRating?: number | null;
}

export interface ListRowsPage {
  status: ListStatus;
  /** The order the rows are in. Its cursor belongs to it. */
  sort: ListSort;
  rows: ListRow[];
  /** Pass back as `cursor` for the next page. Null on the last page. */
  nextCursor: string | null;
  /** The library's ListPage.through: a screen holding fewer rows after adding this page missed one. */
  through?: number;
}

let ratingsStore: PostgresRatingsStore | undefined;
/** The app's IMDb ratings store, created on first use (no database access at import time). */
const appRatings = () => (ratingsStore ??= new PostgresRatingsStore());

/** A title's display metadata, plus its IMDb rating when the lookup was asked for it. */
export type TitleInfo = DetailsCore & { imdb?: ImdbRating };

/**
 * Display metadata for many titles, keyed by formatTitleKey. A missing title
 * is unknown. With a country in the context, each title also carries
 * providerIds for that country, and with imdbRatings, its IMDb rating (see
 * DetailsLookupContext).
 */
export type TitleInfoLookup = (
  refs: readonly TitleId[],
  context?: DetailsLookupContext,
) => Promise<ReadonlyMap<string, TitleInfo>>;

/**
 * The lists' lookup over a TMDB client and the IMDb ratings store. Display
 * metadata comes from the cached details, with no streaming refresh. Only when
 * a filter asks for a country (the "on my services" filter) does it add where
 * each title streams there. Only when a filter or a sort asks for IMDb ratings
 * (a minimum IMDb rating, or the IMDb sort) does it read them, through the IMDb
 * module (CLAUDE.md rule 4). It throws when the ratings can't be read, so the
 * list shows a failure instead of emptying under the filter or showing a wrong
 * order under the sort.
 */
export function createTitleInfoLookup(
  tmdb: Pick<TmdbClient, "lookupTitles" | "attachProviderIds">,
  ratings: () => RatingsStore & RatingsDatasetProbe = appRatings,
): TitleInfoLookup {
  return async (refs, context) => {
    const found = await tmdb.lookupTitles(refs);
    if (!context?.country && !context?.imdbRatings) return found;
    // Keyed by the requested ref, as lookupTitles keys it. Both attach steps keep order and length.
    const keys = [...found.keys()];
    const base: TitleInfo[] = [...found.values()];
    // The two reads are independent (one sets providerIds, the other imdb), so they run at once. Either failing
    // fails the lookup, as before.
    // Built before either read starts, so a throw here can't leave the other read's promise unwatched.
    const ratingsInput = context.imdbRatings
      ? { store: ratings(), ids: new Map(base.map((i) => [formatTitleKey(i), i.imdbId])) }
      : null;
    const [withProviders, withRatings] = await Promise.all([
      context.country ? tmdb.attachProviderIds(base, context.country) : base,
      ratingsInput ? attachImdbRatings(ratingsInput.store, base, ratingsInput.ids, getRatingsForFilter) : null,
    ]);
    const infos = withProviders.map((info, i): TitleInfo => {
      if (!withRatings) return info;
      // As attachImdbRatings leaves it: the rating when the dataset has one, else no imdb field at all.
      const merged: TitleInfo = { ...info };
      const imdb = withRatings[i].imdb;
      if (imdb) merged.imdb = imdb;
      else delete merged.imdb;
      return merged;
    });
    return new Map(keys.map((key, i) => [key, infos[i]]));
  };
}

const tmdbLookup: TitleInfoLookup = (refs, context) => createTitleInfoLookup(getTmdb())(refs, context);

/** `withImdb`: the read looked up IMDb ratings, so the row says what IMDb has, a rating or none. */
export function toListRow(record: TitleRecord, info: TitleInfo | undefined, withImdb = false): ListRow {
  const row: ListRow = {
    mediaType: record.mediaType,
    tmdbId: record.tmdbId,
    // getList only returns rows of the list it was asked for, all list statuses.
    status: record.status as ListStatus,
    rating: record.rating,
    review: record.review,
    updatedAt: record.updatedAt,
    title: info?.title ?? null,
    year: info?.year ?? null,
    posterUrl: info ? posterUrl(info.posterPath, ROW_POSTER_SIZE) : null,
  };
  if (withImdb) row.imdbRating = info?.imdb?.rating ?? null;
  return row;
}

export interface ListRowsOptions {
  /**
   * The deck's filters (VISION: "The filters that shape the deck also work on
   * each list"). A cursor holds sort values only, so pass the same filters
   * that produced it.
   */
  filters?: DeckFilters;
  /**
   * The order (the library's LIST_SORTS). Defaults to the newest change first. The IMDb, year, and title sorts look
   * up the whole list's metadata. A cursor belongs to the sort that produced it.
   */
  sort?: ListSort;
  /** The `nextCursor` from the previous page. */
  cursor?: string | null;
  /** Where metadata comes from. Defaults to the TMDB module (cached). Tests pass a stand-in. */
  lookup?: TitleInfoLookup;
  /** Whose services "on my services" means (the library's ListOptions.servicesOf). Defaults to the list's owner. */
  servicesOf?: string;
}

/**
 * One page of a list, in the order `sort` names (the newest change first by
 * default). The library pages and sorts, over the whole list. This adds each
 * row's title, year, and poster, and its IMDb rating when the read looked it up.
 */
export async function getListRows(
  userId: string,
  status: ListStatus,
  options: ListRowsOptions = {},
): Promise<Result<ListRowsPage>> {
  const lookup = options.lookup ?? tmdbLookup;
  // getList hands entries the deck's Candidate view of the metadata, which has
  // no poster. Keep the full objects here, keyed the same way.
  const infos = new Map<string, TitleInfo>();
  let withImdb = false;
  const lookupDetails: TitleDetailsLookup = async (refs, context) => {
    const found = await lookup(refs, context);
    if (context?.imdbRatings) withImdb = true;
    for (const [key, info] of found) infos.set(key, info);
    return found;
  };
  const sort = options.sort ?? DEFAULT_LIST_SORT;
  const page = await getList(userId, status, {
    filters: options.filters,
    sort,
    cursor: options.cursor,
    limit: LISTS_PAGE_SIZE,
    lookupDetails,
    servicesOf: options.servicesOf,
  });
  if (!page.ok) return page;
  return ok({
    status: page.value.status,
    sort,
    rows: page.value.entries.map((entry) => toListRow(entry, infos.get(formatTitleKey(entry)), withImdb)),
    nextCursor: page.value.nextCursor,
    ...(page.value.through !== undefined && { through: page.value.through }),
  });
}

/**
 * The first page of every list, read in parallel, so switching lists needs no request. The filters apply to all
 * three. Each list has its own sort (`sorts`); a sort a list doesn't offer (My rating off Seen), or none, reads the
 * newest change first.
 */
export async function getAllLists(
  userId: string,
  options: Pick<ListRowsOptions, "lookup" | "filters" | "servicesOf"> & { sorts?: Partial<ListSorts> } = {},
): Promise<Result<Record<ListStatus, ListRowsPage>>> {
  const { sorts, ...rest } = options;
  const pages = await Promise.all(
    LIST_STATUSES.map((status) => getListRows(userId, status, { ...rest, sort: listSortFor(status, sorts?.[status]) })),
  );
  const out = {} as Record<ListStatus, ListRowsPage>;
  for (const page of pages) {
    if (!page.ok) return page;
    out[page.value.status] = page.value;
  }
  return ok(out);
}
