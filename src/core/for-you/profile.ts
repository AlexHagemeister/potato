// Signals and the taste profile (issue 284). Pure functions.
//
// Every sorted title is a signal with a signed weight: a Seen title by its
// rating (under 5 pushes against), the Watchlist for, a Pass against, a Skip a
// little against. The profile sums those weights over every sorted title for
// each detail value (a director, a keyword, a network...), and scales each sum
// by its lift: how much more often the value turns up among liked titles than
// among everything sorted, so values on nearly every title (Drama, a prolific
// actor) do not swamp the rest.

import { MAX_LIFT, PROFILE_CAST, type ForYouParams } from "./constants";
import type { PoolTitle, SortedTitle, TitleFacts } from "./types";

/** The kinds of detail the profile weighs, each with its own tuned weight. */
export const DETAIL_KINDS = ["creator", "cast", "keyword", "genre", "language", "studio"] as const;
export type DetailKind = (typeof DETAIL_KINDS)[number];

/** Each kind's values, as strings ("d123" a director, "w45" a writer, "lfr" a language, "n49" a network). */
export type DetailValues = Record<DetailKind, string[]>;

/** A signal's signed weight. */
export function signalWeight(s: Pick<SortedTitle, "status" | "rating">, p: ForYouParams): number {
  switch (s.status) {
    case "watchlist":
      return p.watchlist;
    case "passed":
      return p.passed;
    case "skipped":
      return p.skipped;
    case "seen": {
      if (s.rating === null) return 0;
      if (s.rating >= 5) return Math.pow((s.rating - 5) / 5, p.curve);
      return (-p.against * (5 - s.rating)) / 4.5;
    }
  }
}

export function detailValues(f: TitleFacts): DetailValues {
  return {
    creator: [...f.directors.map((x) => `d${x}`), ...f.writers.map((x) => `w${x}`)],
    cast: f.cast.slice(0, PROFILE_CAST).map((x) => `${x}`),
    keyword: f.keywords.map((x) => `${x}`),
    genre: f.genres.map((x) => `${x}`),
    language: [...(f.language ? [`l${f.language}`] : []), ...f.countries.map((c) => `c${c}`)],
    studio: [...f.networks.map((x) => `n${x}`), ...f.companies.map((x) => `co${x}`)],
  };
}

/** What a list summary says about a title: its genres only. */
export function summaryValues(t: PoolTitle): DetailValues {
  return { creator: [], cast: [], keyword: [], genre: t.genreIds.map((x) => `${x}`), language: [], studio: [] };
}

/** Per kind, each value's weight: the signed sum times its lift, scaled so the kind's strongest value is 1 or -1. */
export type Profile = Record<DetailKind, Map<string, number>>;

/** The profile's raw parts per value, for planning lookups and for the bench's diagnostics. */
export interface ValueStats {
  sum: number;
  liked: number;
  all: number;
  lift: number;
}

export function profileStats(sorted: readonly SortedTitle[], facts: ReadonlyMap<string, TitleFacts>, p: ForYouParams): Record<DetailKind, Map<string, ValueStats>> {
  const stats = Object.fromEntries(DETAIL_KINDS.map((k) => [k, new Map<string, ValueStats>()])) as Record<DetailKind, Map<string, ValueStats>>;
  let nAll = 0;
  let nLiked = 0;
  for (const s of sorted) {
    const f = facts.get(s.key);
    if (!f) continue;
    const w = signalWeight(s, p);
    nAll++;
    if (w > 0) nLiked++;
    const values = detailValues(f);
    for (const kind of DETAIL_KINDS) {
      for (const v of new Set(values[kind])) {
        const st = stats[kind].get(v) ?? { sum: 0, liked: 0, all: 0, lift: 1 };
        st.sum += w;
        st.all++;
        if (w > 0) st.liked++;
        stats[kind].set(v, st);
      }
    }
  }
  for (const kind of DETAIL_KINDS) {
    for (const st of stats[kind].values()) {
      // Smoothed shares, so a value on one title out of one is not an infinite lift.
      const likedShare = (st.liked + 1) / (nLiked + 2);
      const allShare = (st.all + 1) / (nAll + 2);
      st.lift = Math.min(MAX_LIFT, Math.max(1 / MAX_LIFT, likedShare / allShare));
    }
  }
  return stats;
}

export function buildProfile(sorted: readonly SortedTitle[], facts: ReadonlyMap<string, TitleFacts>, p: ForYouParams): Profile {
  const stats = profileStats(sorted, facts, p);
  const profile = {} as Profile;
  for (const kind of DETAIL_KINDS) {
    const m = new Map<string, number>();
    let max = 0;
    for (const [v, st] of stats[kind]) {
      // A liked value grows with its lift; a disliked one grows as its lift falls (it turns up mostly in dislikes).
      const x = st.sum > 0 ? st.sum * st.lift : st.sum / st.lift;
      if (x === 0) continue;
      m.set(v, x);
      max = Math.max(max, Math.abs(x));
    }
    if (max > 0) for (const [v, x] of m) m.set(v, x / max);
    profile[kind] = m;
  }
  return profile;
}

/** How well a title's details match the profile: per kind, the sum of its values' weights over the root of their count. */
export function profileScore(values: DetailValues, profile: Profile, p: ForYouParams): { total: number; byKind: Record<DetailKind, number> } {
  const byKind = {} as Record<DetailKind, number>;
  let total = 0;
  for (const kind of DETAIL_KINDS) {
    const vs = new Set(values[kind]);
    let s = 0;
    for (const v of vs) s += profile[kind].get(v) ?? 0;
    const x = vs.size ? s / Math.sqrt(vs.size) : 0;
    byKind[kind] = x;
    total += p[kind] * x;
  }
  return { total, byKind };
}
