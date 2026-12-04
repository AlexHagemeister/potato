// What a deal fetches and which titles it considers (issue 284). Pure functions.
//
// Every choice here reads PLAN_PARAMS, never the tuned settings, so what a deal
// asks TMDB for does not move when the ranker is retuned:
// - chooseVoters: the sorted titles whose recommendation lists vote (cached,
//   so they cost no fresh lookup).
// - planDiscover: the profile's discover and person-credits lookups, capped at
//   FRESH_LOOKUPS per deal.
// - buildPool: the union of those lists, minus sorted titles (a skipped one is
//   left to `dealable`, see there), other media types, and titles under
//   MIN_VOTES.
// - shortlistPool: the DETAILS_CAP candidates that get a details lookup and
//   are ranked in full (rank.ts).

import { DETAILS_CAP, FRESH_LOOKUPS, MAX_VOTERS, MIN_VOTES, PLAN_PARAMS, RRF_K } from "./constants";
import { DETAIL_KINDS, profileStats, signalWeight, type DetailKind, type DetailValues } from "./profile";
import type { DiscoverQuery, ForYouInput, PoolTitle, SortedTitle, TitleFacts } from "./types";
import type { MediaType } from "../title-id";
import { queryKey } from "../tmdb/facts";

const mediaOf = (key: string): MediaType => (key.startsWith("tv:") ? "tv" : "movie");

/** The sorted titles that vote, strongest signal first (newest first among equals), at most MAX_VOTERS. */
export function chooseVoters(sorted: readonly SortedTitle[], limit = MAX_VOTERS): SortedTitle[] {
  return sorted
    .map((s) => ({ s, w: Math.abs(signalWeight(s, PLAN_PARAMS)) }))
    .filter((x) => x.w > 0)
    .sort((a, b) => b.w - a.w || (b.s.at ?? 0) - (a.s.at ?? 0) || (a.s.key < b.s.key ? -1 : 1))
    .slice(0, limit)
    .map((x) => x.s);
}

/** The order a media type's lookups are taken in, by kind. */
const MOVIE_PLAN: Array<"keyword" | "cast" | "crew" | "company" | "language"> = ["keyword", "cast", "crew", "keyword", "cast", "crew", "company", "language"];
const TV_PLAN: Array<"keyword" | "network" | "credits" | "company" | "language"> = ["keyword", "network", "credits", "keyword", "network", "credits", "company", "language"];

/** A language lookup is worth a slot only when the language leans liked (an English-speaker's "en" does not). */
const LANGUAGE_MIN_LIFT = 1.2;

/**
 * The profile's discover lookups for one deal, at most `budget`. Per media type, the strongest liked values of
 * each kind (on at least 2 liked titles), taken in a fixed order of kinds; the budget is split between movies and
 * series by the share of the user's sorted titles of each type.
 */
export function planDiscover(
  sorted: readonly SortedTitle[],
  facts: ReadonlyMap<string, TitleFacts>,
  mediaTypes: readonly MediaType[],
  budget = FRESH_LOOKUPS,
): DiscoverQuery[] {
  const perType = new Map<MediaType, DiscoverQuery[]>();
  for (const mt of mediaTypes) {
    const mine = sorted.filter((s) => mediaOf(s.key) === mt);
    const stats = profileStats(mine, facts, PLAN_PARAMS);
    const ranked = (kind: DetailKind, prefix: string) =>
      [...stats[kind]]
        .filter(([v, st]) => v.startsWith(prefix) && st.liked >= 2 && st.sum > 0)
        .map(([v, st]) => ({ v: v.slice(prefix.length), score: st.sum * st.lift }))
        .sort((a, b) => b.score - a.score || (a.v < b.v ? -1 : 1));
    // Value lists per plan kind. A cast id has no prefix; directors are "d".
    const lists: Record<string, string[]> = {
      keyword: ranked("keyword", "").map((x) => x.v),
      cast: ranked("cast", "").map((x) => x.v),
      crew: ranked("creator", "d").map((x) => x.v),
      company: ranked("studio", "co").map((x) => x.v),
      network: ranked("studio", "n").map((x) => x.v),
      credits: mergeRanked(ranked("creator", "d"), ranked("cast", "")),
      language: ranked("language", "l").filter((x) => (stats.language.get(`l${x.v}`)?.lift ?? 0) >= LANGUAGE_MIN_LIFT).map((x) => x.v),
    };
    const used: Record<string, number> = {};
    const out: DiscoverQuery[] = [];
    for (const kind of mt === "movie" ? MOVIE_PLAN : TV_PLAN) {
      const i = used[kind] ?? 0;
      const v = lists[kind][i];
      if (v === undefined) continue;
      used[kind] = i + 1;
      if (kind === "credits") out.push({ kind: "credits", person: Number(v) });
      else if (kind === "language") out.push({ mediaType: mt, kind: "language", code: v });
      else out.push({ mediaType: mt, kind, id: Number(v) });
    }
    perType.set(mt, out);
  }
  // Split the budget by the share of sorted titles of each media type (at least one each when a type has any).
  const counts = mediaTypes.map((mt) => sorted.filter((s) => mediaOf(s.key) === mt).length);
  const total = counts.reduce((a, b) => a + b, 0);
  const shares = mediaTypes.map((_, i) => (total ? counts[i] / total : 1 / mediaTypes.length));
  const quota = shares.map((s) => Math.floor(s * budget));
  let left = budget - quota.reduce((a, b) => a + b, 0);
  for (const i of shares.map((s, i) => ({ s, i })).sort((a, b) => b.s - a.s).map((x) => x.i)) {
    if (left <= 0) break;
    quota[i]++;
    left--;
  }
  // A type with rows and lookups to make gets at least one slot, taken from the type with the most.
  mediaTypes.forEach((mt, i) => {
    if (quota[i] > 0 || counts[i] === 0 || perType.get(mt)!.length === 0) return;
    const richest = quota.indexOf(Math.max(...quota));
    if (quota[richest] <= 1) return;
    quota[richest]--;
    quota[i]++;
  });
  const out: DiscoverQuery[] = [];
  mediaTypes.forEach((mt, i) => out.push(...perType.get(mt)!.slice(0, quota[i])));
  // Give unused slots to whichever type has lookups left.
  for (const mt of mediaTypes) {
    for (const q of perType.get(mt)!) {
      if (out.length >= budget) break;
      if (!out.some((o) => queryKey(o) === queryKey(q))) out.push(q);
    }
  }
  return out.slice(0, budget);
}

function mergeRanked(a: { v: string; score: number }[], b: { v: string; score: number }[]): string[] {
  const best = new Map<string, number>();
  for (const x of [...a, ...b]) best.set(x.v, Math.max(best.get(x.v) ?? -Infinity, x.score));
  return [...best].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1)).map(([v]) => v);
}

/** A stable string for a query: defined in the TMDB module, which caches the lookups by it. */
export { queryKey };

/** What a discover result is known to have, from the query that found it (a keyword search's results have the keyword). */
function provenance(q: DiscoverQuery): Partial<Record<DetailKind, string>> {
  switch (q.kind) {
    case "cast":
      return { cast: `${q.id}` };
    case "crew":
      return { creator: `d${q.id}` };
    case "keyword":
      return { keyword: `${q.id}` };
    case "network":
      return { studio: `n${q.id}` };
    case "company":
      return { studio: `co${q.id}` };
    case "language":
      return { language: `l${q.code}` };
    case "credits":
      return {};
  }
}

export interface PoolEntry {
  title: PoolTitle;
  /** Each vote: the voter's key and the title's place (0-based) on its list. */
  votes: { voter: string; place: number }[];
  /** Each discover lookup that found it, with its place. */
  found: { query: number; place: number }[];
  /** Detail values known from the lookups that found it. */
  known: DetailValues;
}

export type Pool = Map<string, PoolEntry>;

/**
 * The candidates: every voter's list and every discover result, minus sorted titles, other media types, titles
 * under MIN_VOTES, and any the input's `dealable` refuses. With `dealable`, a skipped title is not left out as
 * sorted: `dealable` decides (the app's hiding rule keeps a Skip out until its return date, then lets it back, and
 * the Skip's own signal still counts against it).
 */
export function buildPool(input: ForYouInput, voters: readonly SortedTitle[]): Pool {
  const sortedKeys = new Set(input.sorted.filter((s) => !(input.dealable && s.status === "skipped")).map((s) => s.key));
  const pool: Pool = new Map();
  const entry = (t: PoolTitle): PoolEntry | null => {
    if (sortedKeys.has(t.key) || !input.mediaTypes.includes(t.mediaType) || t.voteCount < MIN_VOTES) return null;
    if (input.dealable && !input.dealable(t)) return null;
    let e = pool.get(t.key);
    if (!e) {
      e = { title: t, votes: [], found: [], known: Object.fromEntries(DETAIL_KINDS.map((k) => [k, []])) as unknown as DetailValues };
      pool.set(t.key, e);
    }
    return e;
  };
  for (const v of voters) {
    const list = input.recommendations.get(v.key);
    if (!list) continue;
    const placed = new Set<string>();
    list.forEach((t, place) => {
      if (placed.has(t.key)) return;
      placed.add(t.key);
      entry(t)?.votes.push({ voter: v.key, place });
    });
  }
  // The lookup budget is core's: past FRESH_LOOKUPS, a caller's extra lookups are ignored.
  input.discovered.slice(0, FRESH_LOOKUPS).forEach((d, query) => {
    const known = provenance(d.query);
    d.results.forEach((t, place) => {
      const e = entry(t);
      if (!e) return;
      e.found.push({ query, place });
      for (const [kind, v] of Object.entries(known) as [DetailKind, string][]) if (!e.known[kind].includes(v)) e.known[kind].push(v);
    });
  });
  return pool;
}

/**
 * The candidates that get a details lookup, at most `limit`: a reciprocal rank fusion of two fixed rankings, the
 * signed votes (PLAN_PARAMS) and the discover lookups (more lookups first, then a better place). Fixed, so the
 * details a deal reads never depend on the tuned settings.
 */
export function shortlistPool(pool: Pool, sorted: readonly SortedTitle[], limit = DETAILS_CAP): string[] {
  const weight = new Map(sorted.map((s) => [s.key, signalWeight(s, PLAN_PARAMS)]));
  const votes: [string, number][] = [];
  const found: [string, number][] = [];
  for (const [key, e] of pool) {
    const v = e.votes.reduce((a, x) => a + (weight.get(x.voter) ?? 0) * Math.pow(PLAN_PARAMS.decay, x.place), 0);
    if (v > 0) votes.push([key, v]);
    if (e.found.length) found.push([key, e.found.length + e.found.reduce((a, x) => a + 1 / (1 + x.place), 0) / e.found.length]);
  }
  const fused = new Map<string, number>();
  for (const list of [votes, found]) {
    list.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    list.forEach(([key], rank) => fused.set(key, (fused.get(key) ?? 0) + 1 / (RRF_K + rank + 1)));
  }
  return [...fused].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, limit).map(([k]) => k);
}
