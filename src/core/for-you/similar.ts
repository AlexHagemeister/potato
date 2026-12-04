// The taste profile on the "You might also like" row (issue 284). Pure
// functions. The row stays anchored on the title being viewed: its candidates
// come from that title's recommendations and from what it shares (a director
// or creator, a keyword). The profile then re-ranks them, so two people see
// different rows for the same title.

import { FOR_YOU_PARAMS, type ForYouParams } from "./constants";
import { buildProfile, detailValues, profileScore, type DetailValues, type Profile } from "./profile";
import type { DiscoverQuery, SortedTitle, TitleFacts } from "./types";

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

/**
 * The lookups that widen a title's row beyond its recommendations: at most one by a person (its director, or for a
 * series one of its creators, by combined credits) and one by a keyword. Each is the value of the viewed title the
 * profile weighs highest; a keyword only when the profile likes it (a title has dozens, most of them incidental),
 * a person when the profile likes them or, failing that, the first one TMDB lists.
 */
export function anchorQueries(viewedKey: string, viewed: TitleFacts, profile: Profile): DiscoverQuery[] {
  const mediaType = viewedKey.startsWith("tv:") ? "tv" : "movie";
  const best = (values: readonly number[], weigh: (v: number) => number): { v: number; w: number } | null => {
    let out: { v: number; w: number } | null = null;
    for (const v of values) {
      const w = weigh(v);
      if (out === null || w > out.w) out = { v, w };
    }
    return out;
  };
  const queries: DiscoverQuery[] = [];
  const person = best(viewed.directors, (v) => profile.creator.get(`d${v}`) ?? 0);
  if (person) queries.push(mediaType === "movie" ? { mediaType, kind: "crew", id: person.v } : { kind: "credits", person: person.v });
  const keyword = best(viewed.keywords, (v) => profile.keyword.get(`${v}`) ?? 0);
  if (keyword && keyword.w > 0) queries.push({ mediaType, kind: "keyword", id: keyword.v });
  return queries;
}
