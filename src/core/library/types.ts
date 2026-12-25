// Shapes the library core takes and returns. A title is always the pair
// (media type, TMDB ID) (CLAUDE.md architecture rule 1).

import type { REVIEW_VISIBILITIES } from "@/db/constants";
import type { Candidate, DeckFilters, DiscoveryMode, ListStatus, PoolName, TitleId, TitleStatus } from "../types";

/** The rating scale: half a star to 10 stars, in half steps (Alex, 2026-11-07, widening his ruling on issue 3). */
export const RATING_MIN = 0.5;
export const RATING_MAX = 10;

/** Longest review the core accepts, in UTF-16 code units. A guard against runaway input, not a style rule. */
export const REVIEW_MAX_LENGTH = 10_000;

/**
 * Who may read a review besides its writer (CLAUDE.md rule 6, VISION invariant 9): "private" is nobody, "friends" is
 * the writer's friends (issue 229). The title_status_review_visibility_check constraint holds the same list.
 */
export type ReviewVisibility = (typeof REVIEW_VISIBILITIES)[number];

/**
 * The visibility a row gets when it becomes Seen, and when a review is written on a Seen row that had none: friends
 * see every review (Alex's ruling, 2026-12-02). Rows written before issue 229 were relabeled from "private" by
 * migration 0009, and the column's default is "friends", so "private" is held by no row unless an Undo puts one back.
 */
export const NEW_REVIEW_VISIBILITY: ReviewVisibility = "friends";

/** One title_status row, as the core hands it out. */
export interface TitleRecord extends TitleId {
  status: TitleStatus;
  /** Set exactly when status is "seen". */
  rating: number | null;
  /** Only ever set when status is "seen". */
  review: string | null;
  /** Who may read the review. Set by the write that made the row Seen or first gave it a review, and kept by every later edit. */
  reviewVisibility: ReviewVisibility;
  /** Set exactly when status is "skipped": the moment the title returns to the deck. */
  skipUntil: Date | null;
  /** When the user first acted on this title. Status changes keep it. */
  createdAt: Date;
  /** When the row last changed (status, rating, or review). */
  updatedAt: Date;
}

/**
 * A TitleRecord after a trip through JSON (an API response, the UI's undo
 * stack, an MCP call): dates may be ISO strings with an explicit offset, as
 * JSON.stringify writes them ("2026-11-27T10:00:00.000Z"). restoreTitleState
 * accepts it, and refuses a date string with no offset or one naming a day or
 * time that does not exist.
 */
export type TitleRecordInput = Omit<TitleRecord, "skipUntil" | "createdAt" | "updatedAt"> & {
  skipUntil: Date | string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
};

/**
 * What every action returns. `previous` is the row before the action, or null
 * when there was none. `current` is the row after, or null when the action
 * removed it. Passing the whole outcome to restoreTitleState undoes the action
 * (VISION invariant 2), as long as the row is still `current`.
 */
export interface ActionOutcome {
  previous: TitleRecord | null;
  current: TitleRecord | null;
}

/** An ActionOutcome after a trip through JSON, as restoreTitleState accepts it. */
export interface UndoInput {
  previous: TitleRecord | TitleRecordInput | null;
  current: TitleRecord | TitleRecordInput | null;
}

/** Options every write takes. */
export interface ActionOptions {
  /**
   * The clock the write stamps the row with. It exists so tests can fix the
   * clock. An adapter (a server action, an API route, the AI connection) must
   * never fill it from a request: the caller could then date its own rows,
   * and restoreTitleState compares updated_at to decide what an undo may
   * touch. Leave it out and the write uses the server's clock (issue 22).
   */
  now?: Date;
}

/**
 * Where a Discover card came from, sent with a sort made from it (issue 284): the discovery mode of the deck on
 * screen, and the pool that dealt the card (DeckPageCard.source). `source` equals `mode` unless `mode` is blend.
 */
export interface DeckSortContext {
  mode: DiscoveryMode;
  source: PoolName;
}

/** The option a write made from a Discover card takes. */
export interface DeckOptions {
  /**
   * The card was on the Discover deck, dealt from this deck and pool. The write then also logs the sort to
   * deck_sort_events, in the same statement, so the log holds a row exactly when the write landed. Left out (Search,
   * Lists, a title card, the AI connection), nothing is logged. A context that is not a mode and its pool counts as
   * left out: the write still goes through, nothing is logged, and the reason goes to the server log.
   */
  deck?: DeckSortContext;
}

/**
 * The option a card write that can be undone by its id takes (issue 337), a Lists move to Seen (issue 366), and a
 * rating edit (issue 368).
 */
export interface WriteIdOptions {
  /**
   * The client's own id for this write, made when the button is tapped (a random UUID: 1 to 64 letters, digits,
   * dashes, or underscores). It lets undoWrite undo the write by naming it, so the Undo can be sent before the
   * write's answer comes, and the two can reach the server in either order. Each tap gets a new id. The same id
   * sent again is the same tap: it answers as the first send did, without writing twice, unless it was undone
   * meanwhile (write_undone). A send its guard refused gives its id back, so the same tap may be sent again with
   * the same id. Send neither the write nor its Undo later than WRITE_ID_TTL_DAYS after the tap (library/actions.ts).
   * Left out, the write can be undone only by its outcome (restoreTitleState).
   *
   * A Seen it, Watchlist-to-Seen, or Edit rating sheet sends one id with each of its Saves (issues 366 and 368): a
   * Save sent after one that landed with no answer gets that one's answer, whatever rating it carries, and the sheet
   * edits the row from there.
   */
  writeId?: string;
}

/** Options for Pass, Skip, and Watchlist. */
export interface SortOptions extends ActionOptions, DeckOptions, WriteIdOptions {
  /**
   * The caller showed the title on no list, as a Discover card always does
   * (issue 83). The write then goes ahead only
   * while the title is on no list: no row, or a Skip, returned or not (issue
   * 99). A title put on any list since stays where it is, and the result is
   * wrong_state with the status it has now and an empty `expected`. Send a
   * `writeId` with it: without one, the same write sent again after it landed
   * is refused by its own row. Only strictly `true` counts. Left out, the
   * write replaces any row but a Seen one, as the title card and the AI
   * connection need.
   */
  shownOnNoList?: boolean;
}

/**
 * The rating and review a caller showed the user, as updateRatingReview and
 * removeRatingReview take them. The edit or removal goes ahead only while the
 * title's row still holds exactly these, so it never overwrites or erases a
 * rating or review the user did not see (issues 43 and 103).
 */
export interface ShownRatingReview {
  rating: number;
  /** Left out, null, or blank means the caller showed no review. */
  review?: string | null;
}

/** The two list moves VISION names (Your lists). */
export type MoveRequest =
  | { from: "watchlist"; to: "seen"; rating: number; review?: string | null }
  | { from: "passed"; to: "watchlist" };

/** A rating and review edit. An absent field is left as it is. A null review clears it. */
export interface RatingReviewPatch {
  rating?: number;
  review?: string | null;
}

/**
 * List orderings. Rating sorts (the user's own rating) apply to the Seen list only. The IMDb, year, and title sorts
 * read TMDB metadata (and, for IMDb, IMDb's dataset), so they need a details lookup over the whole list. Under them
 * a title with no value (no IMDb rating, no year, or unknown metadata) stays in the list and sorts last in both
 * directions.
 */
export const LIST_SORTS = [
  "updated_desc",
  "updated_asc",
  "created_desc",
  "created_asc",
  "rating_desc",
  "rating_asc",
  "imdb_desc",
  "imdb_asc",
  "year_desc",
  "year_asc",
  "title_asc",
  "title_desc",
] as const;
export type ListSort = (typeof LIST_SORTS)[number];

export const DEFAULT_LIST_SORT: ListSort = "updated_desc";
export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 200;

/**
 * Looks up TMDB metadata for many titles at once. The result is keyed by
 * formatTitleKey ("movie:603"). A title missing from the map has unknown
 * metadata. The app layer passes the TMDB module's lookup in, so this module
 * never imports the TMDB module (CLAUDE.md rule 4 keeps one owner per service).
 */
export type TitleDetailsLookup = (
  refs: readonly TitleId[],
  context?: DetailsLookupContext,
) => Promise<ReadonlyMap<string, Candidate>>;

/** What a details lookup needs beyond the titles. */
export interface DetailsLookupContext {
  /**
   * Set when a filter reads streaming availability ("on my services"): the
   * user's country. The lookup must then fill each candidate's providerIds for
   * this country, or leave them undefined (unknown) when it cannot.
   */
  country?: string;
  /**
   * Set when a filter or the sort reads the IMDb rating (a minimum IMDb rating, the IMDb sort). The
   * lookup must then fill each candidate's `imdb` from IMDb's dataset, leave
   * it absent for a title IMDb has no rating for, and throw when the ratings
   * can't be read, so a list never reads "no rating" on IMDb's behalf.
   */
  imdbRatings?: boolean;
}

export interface ListOptions {
  /** The same filters the deck uses (VISION: "The filters that shape the deck also work on each list"). */
  filters?: DeckFilters;
  sort?: ListSort;
  /** The `nextCursor` from the previous page. Opaque. */
  cursor?: string | null;
  limit?: number;
  /**
   * Required when a filter needs metadata (genre, era, on my services, a minimum IMDb rating) or the sort does (IMDb,
   * year, title). When given, each entry carries its details.
   */
  lookupDetails?: TitleDetailsLookup;
  /**
   * Whose streaming services and country "on my services" means. Defaults to the list's owner. A friend's list is
   * read with the viewer's id here, so the filter means the viewer's services, and nothing of the owner's settings is used.
   */
  servicesOf?: string;
}

export interface ListEntry extends TitleRecord {
  /** Present when a details lookup ran and knew the title. */
  details?: Candidate;
}

export interface ListPage {
  status: ListStatus;
  entries: ListEntry[];
  /** Pass back as `cursor` for the next page. Null on the last page. */
  nextCursor: string | null;
  /**
   * How many rows the list holds from its top through this page. Set when the filters or the sort read looked-up
   * details, which can differ between two page reads (a lookup that failed on one, the daily IMDb refresh) and move
   * a row to before the cursor. A reader holding fewer rows after adding the page missed one, and reads again from
   * the top.
   */
  through?: number;
}
