// Where a changed title's row goes in lists a screen already shows (issues 93 and 110). A title card changes a title
// while the Lists tab is out of view, and Back shows the Lists rows kept on the phone. Applying the card's saved row
// to them makes Back show where the title is now at once, without waiting for a server read.

import { compareKeys, decodeCursor, keyFromFields } from "../library/list";
import { DEFAULT_LIST_SORT, type ListSort, type TitleRecord } from "../library/types";
import { formatTitleKey } from "../title-id";
import { LIST_STATUSES, type ListStatus, type TitleId } from "../types";
import type { ListRow } from "./lists";

/** A list as a screen holds it. `sort` is the order its rows were read in (the default when absent). */
type ShownList = { rows: ListRow[]; nextCursor: string | null; sort?: ListSort };

/** The key a shown row sorts by under `sort`, from the fields it carries (the library's keyFromFields). */
function rowKey(row: ListRow, sort: ListSort): (number | string)[] | null {
  return keyFromFields(
    {
      mediaType: row.mediaType,
      tmdbId: row.tmdbId,
      updatedAt: new Date(row.updatedAt),
      rating: row.rating,
      title: row.title,
      year: row.year,
      imdbRating: row.imdbRating,
    },
    sort,
  );
}

/** Whether the sort keeps an edited row where it was: the time sorts (issue 118 keeps an edit in place). */
const keepsEditInPlace = (sort: ListSort) => sort === "updated_desc" || sort === "updated_asc";

/**
 * The lists with `record`, the title's row as it is now, applied to the row they show for `ref`.
 *
 * - Still on the same list: under the time sorts (the default, newest change first) the row takes the new rating,
 *   review, and time in place, as an edit on the Lists tab does. Under any other sort it goes where that sort puts it
 *   now, so a rating edit under My rating moves the row.
 * - On another list: the row goes where that list's order (its `sort`) puts it. Under the default a fresh move lands
 *   on top, and an Undo, which restores the earlier time, lands back where it was. A place past the list's cursor,
 *   while it has more pages, is left to Show more, which reads from the server.
 * - Skipped, or no row at all (`record` null): the row leaves the lists. A skipped title is on no list.
 *
 * `known` is a row these lists showed for the title earlier and dropped (a Skip, or Remove rating). When the lists
 * don't show the title now, it supplies the title, year, and poster, so an Undo can put the row back. Nothing here
 * checks it against the lists' filters (a row holds no genres, rating, or services), so the caller passes only a row
 * these lists dropped under the filters they have now (issue 121).
 *
 * `unplaced` is true when the row belongs on a list whose order needs a value the rows don't carry (an IMDb sort, and
 * a row read without IMDb ratings). A place is never guessed: the lists come back unchanged, and the caller reads
 * them again from the server.
 *
 * Returns `lists` itself exactly when nothing was applied: the lists don't show the title and no `known` row was
 * given, or `unplaced`. A row is never invented, since its title and poster come from a server read.
 */
export function placeTitleRecord<L extends ShownList>(
  lists: Record<ListStatus, L>,
  ref: TitleId,
  record: TitleRecord | null,
  known?: ListRow | null,
): { lists: Record<ListStatus, L>; unplaced: boolean } {
  const key = formatTitleKey(ref);
  // One pass: where the title is now, and every list without it (a title has one row, so this never shows it twice).
  const out = { ...lists };
  let from: { status: ListStatus; index: number; row: ListRow } | null = null;
  for (const status of LIST_STATUSES) {
    const index = lists[status].rows.findIndex((r) => formatTitleKey(r) === key);
    if (index === -1) continue;
    from ??= { status, index, row: lists[status].rows[index] };
    out[status] = { ...lists[status], rows: lists[status].rows.filter((_, i) => i !== index) };
  }
  const base = from?.row ?? (known && formatTitleKey(known) === key ? known : null);
  if (!base) return { lists, unplaced: false };
  if (!record || !(LIST_STATUSES as readonly string[]).includes(record.status)) return { lists: out, unplaced: false };

  const to = record.status as ListStatus;
  const sort = out[to].sort ?? DEFAULT_LIST_SORT;
  const next: ListRow = { ...base, status: to, rating: record.rating, review: record.review, updatedAt: record.updatedAt };
  const rows = out[to].rows;
  let at = from?.status === to && keepsEditInPlace(sort) ? from.index : -1;
  if (at === -1) {
    const nextKey = rowKey(next, sort);
    const keys = rows.map((r) => rowKey(r, sort));
    if (nextKey === null || keys.some((k) => k === null)) return { lists, unplaced: true };
    at = keys.findIndex((k) => compareKeys(nextKey, k!, sort) < 0);
    if (at === -1) {
      // After every row shown. It still belongs at the end when it sorts no later than the list's cursor, since Show
      // more reads only past the cursor (an Undo can restore the very row the cursor names). Past it, Show more
      // brings it.
      const cursor = out[to].nextCursor === null ? null : decodeCursor(out[to].nextCursor);
      const loaded =
        out[to].nextCursor === null || (cursor?.sort === sort && compareKeys(nextKey, cursor.values, sort) <= 0);
      if (!loaded) return { lists: out, unplaced: false };
      at = rows.length;
    }
  }
  out[to] = { ...out[to], rows: [...rows.slice(0, at), next, ...rows.slice(at)] };
  return { lists: out, unplaced: false };
}

/** placeTitleRecord's lists alone: `lists` itself when nothing was applied (see there). */
export function applyTitleRecord<L extends ShownList>(
  lists: Record<ListStatus, L>,
  ref: TitleId,
  record: TitleRecord | null,
  known?: ListRow | null,
): Record<ListStatus, L> {
  return placeTitleRecord(lists, ref, record, known).lists;
}
