// Reading the "You might also like" row (similar-row.tsx), kept apart from the component so the rule has a unit test.

import type { SimilarResponse } from "@/app/api/similar/route";
import type { SimilarTitle } from "@/core/similar/types";
import { formatTitleKey } from "@/core/title-id";
import type { TitleId } from "@/core/types";

/** A row as read, with the change version it was read at (library-changes). */
export type SimilarRead = { key: string; version: number; titles: SimilarTitle[] };

/**
 * The row's titles, or null when the lookup failed (no connection, or the server couldn't answer). A failure is not
 * an empty row: the row read before it stays (keptOnFailure).
 */
export async function fetchSimilar(ref: TitleId, signal: AbortSignal): Promise<SimilarTitle[] | null> {
  try {
    const res = await fetch(`/api/similar?${new URLSearchParams({ title: formatTitleKey(ref) })}`, { cache: "no-store", signal });
    const body = (await res.json()) as SimilarResponse;
    return body.ok ? body.titles : null;
  } catch {
    return null;
  }
}

/**
 * The read to keep after a lookup: the new one, or, when the lookup failed, the one read before, unchanged, with
 * the version it was read at. So a card write that fails offline (its finish still moves the change version, and the
 * row reads again) never blanks the row, and any title sorted since that earlier read stays left out (issue 187's
 * review, finding 1). Null when nothing was read before and the lookup failed: the row shows nothing, as before.
 */
export function keptOnFailure(previous: SimilarRead | null, key: string, version: number, titles: SimilarTitle[] | null): SimilarRead | null {
  if (titles === null) return previous?.key === key ? previous : null;
  return { key, version, titles };
}
