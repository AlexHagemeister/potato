// Pure list logic: option checks, filtering, sorting, and cursor paging.
//
// A list is one user's rows in one status, which stays small (hundreds, maybe
// a few thousand). So the database layer loads the whole list and this module
// filters, sorts, and pages it in memory. Filters on genre, era, and services
// need TMDB metadata, which the database does not hold, and filtering after a
// database page would leave pages short. Loading the whole list avoids both.
// The IMDb, year, and title sorts read the same metadata, over the whole list,
// so each page is cut from the whole list's order, never from loaded pages.

import { createFilterMatcher } from "../deck/build-deck";
import { formatTitleKey, titleIdError } from "../title-id";
import { LIST_STATUSES, type Candidate, type DeckFilters, type ListStatus } from "../types";
import { fail, ok, type Result } from "../result";
import {
  DEFAULT_LIST_LIMIT,
  DEFAULT_LIST_SORT,
  LIST_SORTS,
  MAX_LIST_LIMIT,
  type ListEntry,
  type ListOptions,
  type ListSort,
  type TitleRecord,
} from "./types";

export interface ParsedListQuery {
  status: ListStatus;
  filters: DeckFilters;
  sort: ListSort;
  cursor: CursorKey | null;
  limit: number;
}

/** The sort values of the last entry on a page. The next page starts strictly after it. */
export interface CursorKey {
  sort: ListSort;
  values: (number | string)[];
}

const bad = (message: string) => fail<never>({ code: "invalid_list_query", message });

const isWholeNumber = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);

/**
 * Checks filters field by field and returns a clean copy. Filters can arrive
 * as JSON from the API or an MCP call, so a wrong shape (a string where an
 * array belongs, say) must be a typed error, not a TypeError or a substring
 * match inside matchesFilters.
 */
export function parseFilters(input: unknown): Result<DeckFilters> {
  if (input === undefined || input === null) return ok({});
  if (typeof input !== "object" || Array.isArray(input)) return bad("filters must be an object");
  const f = input as Record<string, unknown>;
  const out: DeckFilters = {};

  if (f.mediaTypes !== undefined) {
    if (!Array.isArray(f.mediaTypes) || !f.mediaTypes.every((m) => m === "movie" || m === "tv")) {
      return bad('filters.mediaTypes must be an array of "movie" and "tv"');
    }
    out.mediaTypes = [...(f.mediaTypes as ("movie" | "tv")[])];
  }
  if (f.genreIds !== undefined) {
    if (!Array.isArray(f.genreIds) || !f.genreIds.every((g) => isWholeNumber(g) && g > 0)) {
      return bad("filters.genreIds must be an array of positive whole numbers");
    }
    out.genreIds = [...(f.genreIds as number[])];
  }
  if (f.era !== undefined && f.era !== null) {
    if (typeof f.era !== "object" || Array.isArray(f.era)) return bad("filters.era must be an object");
    const { fromYear, toYear } = f.era as Record<string, unknown>;
    for (const [name, year] of [["fromYear", fromYear], ["toYear", toYear]] as const) {
      if (year !== undefined && year !== null && !isWholeNumber(year)) return bad(`filters.era.${name} must be a whole number or null`);
    }
    out.era = { fromYear: (fromYear as number | null | undefined) ?? null, toYear: (toYear as number | null | undefined) ?? null };
  }
  if (f.onMyServices !== undefined) {
    if (typeof f.onMyServices !== "boolean") return bad("filters.onMyServices must be true or false");
    out.onMyServices = f.onMyServices;
  }
  if (f.minImdbRating !== undefined && f.minImdbRating !== null) {
    const r = f.minImdbRating;
    if (typeof r !== "number" || !Number.isFinite(r) || r < 0 || r > 10) {
      return bad("filters.minImdbRating must be a number from 0 to 10");
    }
    // 0 asks for no minimum. Kept as a number, it would hide every unrated title and bind cursors to a no-op.
    if (r > 0) out.minImdbRating = r;
  }
  return ok(out);
}

export function parseListQuery(status: unknown, rawOptions: ListOptions | null = {}): Result<ParsedListQuery> {
  if (!(LIST_STATUSES as readonly unknown[]).includes(status)) {
    return bad(`status must be one of ${LIST_STATUSES.join(", ")}`);
  }
  const listStatus = status as ListStatus;
  if (rawOptions !== null && (typeof rawOptions !== "object" || Array.isArray(rawOptions))) {
    return bad("options must be an object");
  }
  const options: ListOptions = rawOptions ?? {};
  if (options.lookupDetails !== undefined && typeof options.lookupDetails !== "function") {
    return bad("lookupDetails must be a function");
  }

  const sort = options.sort ?? DEFAULT_LIST_SORT;
  if (!(LIST_SORTS as readonly unknown[]).includes(sort)) return bad(`unknown sort ${JSON.stringify(sort)}`);
  if (sort.startsWith("rating_") && listStatus !== "seen") return bad("rating sorts apply to the seen list only");

  const limit = options.limit ?? DEFAULT_LIST_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIST_LIMIT) {
    return bad(`limit must be a whole number from 1 to ${MAX_LIST_LIMIT}`);
  }

  let cursor: CursorKey | null = null;
  if (options.cursor !== undefined && options.cursor !== null) {
    cursor = decodeCursor(options.cursor);
    if (!cursor) return bad("cursor is malformed");
    if (cursor.sort !== sort) return bad("cursor belongs to a different sort");
  }

  const filters = parseFilters(options.filters);
  if (!filters.ok) return filters;

  return ok({ status: listStatus, filters: filters.value, sort, cursor, limit });
}

/**
 * True when a filter needs looked-up metadata (TMDB details, or the IMDb
 * rating, which needs the IMDb ID from the details). Media type alone does
 * not: the row has it.
 */
export function filtersNeedDetails(filters: DeckFilters): boolean {
  return Boolean(
    filters.genreIds?.length ||
      typeof filters.era?.fromYear === "number" ||
      typeof filters.era?.toYear === "number" ||
      filters.onMyServices ||
      typeof filters.minImdbRating === "number",
  );
}

/**
 * Keeps the rows that pass the filters. With metadata-dependent filters, a row
 * whose details are unknown fails them, the same way the deck treats unknown
 * metadata (createFilterMatcher).
 */
export function applyListFilters(
  rows: readonly TitleRecord[],
  filters: DeckFilters,
  details: ReadonlyMap<string, Candidate> | null,
  userProviderIds: readonly number[],
): TitleRecord[] {
  if (!filtersNeedDetails(filters)) {
    const types = filters.mediaTypes;
    return types?.length ? rows.filter((r) => types.includes(r.mediaType)) : [...rows];
  }
  if (!details) throw new Error("applyListFilters: these filters need details");
  const matches = createFilterMatcher(filters, userProviderIds);
  return rows.filter((r) => {
    const d = details.get(formatTitleKey(r));
    // Judge the row's own identity, never a lookup that answered for another title.
    return d !== undefined && matches({ ...d, mediaType: r.mediaType, tmdbId: r.tmdbId });
  });
}

/** True when the sort reads looked-up metadata (TMDB details, or the IMDb rating), so it needs the whole list's details. */
export function sortNeedsDetails(sort: ListSort): boolean {
  return sort.startsWith("imdb_") || sort.startsWith("year_") || sort.startsWith("title_");
}

/** True when the sort reads IMDb's rating, so the lookup must read IMDb's dataset (and fail when it can't). */
export function sortNeedsImdbRatings(sort: ListSort): boolean {
  return sort.startsWith("imdb_");
}

/**
 * What a row sorts by: the row's own fields, plus the metadata the IMDb, year, and title sorts read. The library
 * builds it from a row and its looked-up details (sortKey). The Lists tab builds it from a row it shows
 * (applyTitleRecord), so a changed row lands where a server read would put it.
 */
export interface SortFields {
  mediaType: TitleRecord["mediaType"];
  tmdbId: number;
  updatedAt: Date;
  /** Absent when the caller doesn't have it. The created sorts then have no key. */
  createdAt?: Date;
  rating: number | null;
  /** Null when the metadata is unknown. */
  title: string | null;
  year: number | null;
  /** IMDb's rating. Null when IMDb has none (or the metadata is unknown). Absent when it was not read: no IMDb key. */
  imdbRating?: number | null;
}

/**
 * The text a title sorts by in the title sorts: accents and case folded, then compared by code unit. Never a
 * locale collation, which can differ between the server and a browser and would then repeat or lose rows at a
 * page boundary. Null for no title.
 */
export function titleSortText(title: string | null | undefined): string | null {
  if (typeof title !== "string") return null;
  const text = title.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim();
  return text === "" ? null : text;
}

/**
 * The values a row sorts by, ending in its identity so the order is total. Null when the fields lack what the sort
 * needs (a created sort without createdAt, an IMDb sort whose rating was not read).
 *
 * The IMDb, year, and title keys lead with a flag, 0 with a value and 1 without, that always ascends, so a title
 * with no value sorts last in both directions. Their ties break on identity alone, never on a time: a move the Lists
 * tab shows before its save answers carries a provisional time, and the order must not depend on it.
 */
export function keyFromFields(f: SortFields, sort: ListSort): (number | string)[] | null {
  const identity = [f.mediaType, f.tmdbId];
  switch (sort) {
    case "updated_desc":
    case "updated_asc":
      return [f.updatedAt.getTime(), ...identity];
    case "created_desc":
    case "created_asc":
      return f.createdAt ? [f.createdAt.getTime(), ...identity] : null;
    case "rating_desc":
    case "rating_asc":
      // Ties on rating show the most recently changed first, in both directions.
      return [f.rating ?? 0, -f.updatedAt.getTime(), ...identity];
    case "imdb_desc":
    case "imdb_asc":
      if (f.imdbRating === undefined) return null;
      return f.imdbRating === null || !Number.isFinite(f.imdbRating) ? [1, 0, ...identity] : [0, f.imdbRating, ...identity];
    case "year_desc":
    case "year_asc":
      return f.year === null || !Number.isFinite(f.year) ? [1, 0, ...identity] : [0, f.year, ...identity];
    case "title_asc":
    case "title_desc": {
      const text = titleSortText(f.title);
      return text === null ? [1, "", ...identity] : [0, text, ...identity];
    }
  }
}

/** The values a row sorts by in the updated sorts: last change, then identity. */
export function updatedSortKey(row: Pick<TitleRecord, "updatedAt" | "mediaType" | "tmdbId">): (number | string)[] {
  return [row.updatedAt.getTime(), row.mediaType, row.tmdbId];
}

/**
 * The values a row sorts by, ending in its identity so the order is total. `details` is the row's looked-up
 * metadata, which the IMDb, year, and title sorts read. Without it (TMDB has no such title, or its lookup failed)
 * the row has no value under those sorts, and sorts last.
 */
export function sortKey(row: TitleRecord, sort: ListSort, details?: Candidate): (number | string)[] {
  const key = keyFromFields(
    {
      mediaType: row.mediaType,
      tmdbId: row.tmdbId,
      updatedAt: row.updatedAt,
      createdAt: row.createdAt,
      rating: row.rating,
      title: details?.title ?? null,
      year: details?.year ?? null,
      imdbRating: details?.imdb?.rating ?? null,
    },
    sort,
  );
  // Every field is present here, so every sort has a key.
  return key!;
}

/** Which value of a sort's key follows the sort's direction. The rest always ascend. */
const directedIndex = (sort: ListSort) => (sortNeedsDetails(sort) ? 1 : 0);

/**
 * Compares two sort keys. One value follows the sort direction: the first, or for the IMDb, year, and title sorts
 * the second, after the always-ascending "has a value" flag. The rest always ascend. Text compares by code unit.
 */
export function compareKeys(a: readonly (number | string)[], b: readonly (number | string)[], sort: ListSort): number {
  const descending = sort.endsWith("_desc");
  const directed = directedIndex(sort);
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    let c = 0;
    if (typeof x === "number" && typeof y === "number") c = x - y;
    else c = String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0;
    if (c !== 0) return i === directed && descending ? -c : c;
  }
  return 0;
}

export function encodeCursor(key: CursorKey): string {
  return Buffer.from(JSON.stringify([key.sort, ...key.values]), "utf8").toString("base64url");
}

/** The shape of each sort's key before the title's identity, as sortKey builds it. A cursor must match it exactly. */
type Slot = "number" | "flag" | "text";
const CURSOR_SHAPE: Record<ListSort, readonly Slot[]> = {
  updated_desc: ["number"],
  updated_asc: ["number"],
  created_desc: ["number"],
  created_asc: ["number"],
  // A rating, then a negated time.
  rating_desc: ["number", "number"],
  rating_asc: ["number", "number"],
  imdb_desc: ["flag", "number"],
  imdb_asc: ["flag", "number"],
  year_desc: ["flag", "number"],
  year_asc: ["flag", "number"],
  title_asc: ["flag", "text"],
  title_desc: ["flag", "text"],
};

const fitsSlot = (slot: Slot, v: unknown) =>
  slot === "flag" ? v === 0 || v === 1 : slot === "text" ? typeof v === "string" : typeof v === "number" && Number.isFinite(v);

/** A flag of 1 ("no value") is followed by the placeholder keyFromFields writes for it: 0, or "" for text. */
const placeholderAfterNoValue = (shape: readonly Slot[], values: readonly unknown[]) =>
  shape.every((slot, i) => slot !== "flag" || values[i] === 0 || values[i + 1] === (shape[i + 1] === "text" ? "" : 0));

/** Base64url to text, with web APIs only, so a browser can read a cursor too (applyTitleRecord). Throws on bad input. */
function fromBase64url(text: string): string {
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
}

export function decodeCursor(cursor: unknown): CursorKey | null {
  if (typeof cursor !== "string" || cursor === "") return null;
  try {
    const parsed: unknown = JSON.parse(fromBase64url(cursor));
    if (!Array.isArray(parsed) || parsed.length < 2) return null;
    const [sort, ...values] = parsed as unknown[];
    if (!(LIST_SORTS as readonly unknown[]).includes(sort)) return null;
    // Must match sortKey's shape for this sort (CURSOR_SHAPE), then the title's identity.
    const shape = CURSOR_SHAPE[sort as ListSort];
    const leading = shape.length;
    if (values.length !== leading + 2) return null;
    if (!shape.every((slot, i) => fitsSlot(slot, values[i]))) return null;
    if (!placeholderAfterNoValue(shape, values)) return null;
    const [mediaType, tmdbId] = values.slice(leading);
    if (titleIdError({ mediaType, tmdbId }) !== null) return null;
    return { sort: sort as ListSort, values: values as (number | string)[] };
  } catch {
    return null;
  }
}

/**
 * Sorts the rows and returns one page, starting strictly after the cursor.
 * The cursor holds sort values, not an offset, so a row added or removed
 * between pages neither repeats nor skips the rows around it. `through` counts
 * the rows from the list's top to this page's end.
 */
export function pageRows(
  rows: readonly TitleRecord[],
  sort: ListSort,
  cursor: CursorKey | null,
  limit: number,
  /** The whole list's details, which the IMDb, year, and title sorts read. A row missing from it sorts last. */
  details: ReadonlyMap<string, Candidate> | null = null,
): { rows: TitleRecord[]; nextCursor: string | null; through: number } {
  const keyed = rows.map((row) => ({ row, key: sortKey(row, sort, details?.get(formatTitleKey(row))) }));
  keyed.sort((a, b) => compareKeys(a.key, b.key, sort));
  const start = cursor ? keyed.findIndex((k) => compareKeys(k.key, cursor.values, sort) > 0) : 0;
  if (start === -1) return { rows: [], nextCursor: null, through: keyed.length };
  const page = keyed.slice(start, start + limit);
  const hasMore = start + limit < keyed.length;
  const last = page[page.length - 1];
  return {
    rows: page.map((k) => k.row),
    nextCursor: hasMore && last ? encodeCursor({ sort, values: last.key }) : null,
    through: start + page.length,
  };
}

/** Attaches looked-up details to each entry that has them. */
export function withDetails(rows: readonly TitleRecord[], details: ReadonlyMap<string, Candidate> | null): ListEntry[] {
  if (!details) return rows.map((r) => ({ ...r }));
  return rows.map((r) => {
    const d = details.get(formatTitleKey(r));
    return d ? { ...r, details: d } : { ...r };
  });
}
