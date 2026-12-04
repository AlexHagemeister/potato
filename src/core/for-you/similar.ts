// The taste profile on the "You might also like" row (issue 284). Pure
// functions. The row stays anchored on the title being viewed: its candidates
// are that title's own recommendations, and the profile re-ranks them, so two
// people see different rows for the same title.

import { FOR_YOU_PARAMS, type ForYouParams } from "./constants";
import { buildProfile, detailValues, profileScore, type DetailValues, type Profile } from "./profile";
import type { SortedTitle, TitleFacts } from "./types";

/** A row candidate as the taste score reads it: its key, and its genres for when its details are missing. */
export interface TasteCandidate {
  key: string;
  genreIds: readonly number[];
}

function valuesOf(c: TasteCandidate, facts: ReadonlyMap<string, TitleFacts>): DetailValues {
  const f = facts.get(c.key);
  if (f) return detailValues(f);
  return { creator: [], cast: [], keyword: [], genre: c.genreIds.map((g) => `${g}`), language: [], studio: [] };
}

/**
 * Each candidate's taste score, from -1 to 1: its profile score (rank.ts's score B) scaled so the strongest one
 * among the candidates is 1 or -1. All 0 when the profile says nothing about any of them.
 */
export function tasteScores(
  candidates: readonly TasteCandidate[],
  sorted: readonly SortedTitle[],
  facts: ReadonlyMap<string, TitleFacts>,
  p: ForYouParams = FOR_YOU_PARAMS,
  profile: Profile = buildProfile(sorted, facts, p),
): Map<string, number> {
  const raw = candidates.map((c) => profileScore(valuesOf(c, facts), profile, p).total);
  const max = raw.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
  return new Map(candidates.map((c, i) => [c.key, max > 0 ? raw[i] / max : 0]));
}
