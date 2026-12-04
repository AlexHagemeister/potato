// Scoring and dealing For You (issue 284). Pure functions: the same input,
// settings and seed always give the same deal.
//
// A shortlisted candidate gets two scores. Votes (A): each voter's
// recommendation list votes with the voter's signed weight, decaying by place.
// Profile (B): how well its details match the taste profile. The two are
// fused by rank, then a quality term is added and a fame penalty taken off.
// The deal draws in score order with seeded Gumbel noise (fresh each deal,
// strong titles still lead), and diversifies as it goes: hard caps on
// collection, genre and person, and an MMR near-repeat penalty.

import { seededUnit } from "../deck/shuffle";
import { CAPS, DEAL_WINDOW, QUALITY_PRIOR, QUALITY_PRIOR_VOTES, RRF_K, type ForYouParams } from "./constants";
import { buildPool, chooseVoters, shortlistPool, type Pool } from "./pool";
import { buildProfile, detailValues, profileScore, signalWeight, summaryValues, DETAIL_KINDS, type DetailValues, type Profile } from "./profile";
import type { ForYouInput, ScoredTitle, SortedTitle, TitleFacts } from "./types";

/** Ranks 1..n by value, highest first; ties share their average rank. */
function ranks(values: readonly number[]): number[] {
  const order = values.map((v, i) => ({ v, i })).sort((a, b) => b.v - a.v);
  const out = new Array<number>(values.length);
  for (let s = 0; s < order.length; ) {
    let e = s;
    while (e + 1 < order.length && order[e + 1].v === order[s].v) e++;
    const r = (s + e) / 2 + 1;
    for (let k = s; k <= e; k++) out[order[k].i] = r;
    s = e + 1;
  }
  return out;
}

function valuesOf(key: string, pool: Pool, facts: ReadonlyMap<string, TitleFacts>): DetailValues {
  const e = pool.get(key)!;
  const f = facts.get(key);
  const v = f ? detailValues(f) : summaryValues(e.title);
  // What the lookups that found it say, in case its details are missing.
  for (const kind of DETAIL_KINDS) for (const x of e.known[kind]) if (!v[kind].includes(x)) v[kind] = [...v[kind], x];
  return v;
}

/** Scores the shortlisted candidates, best first. */
export function scoreCandidates(
  input: ForYouInput,
  pool: Pool,
  shortlist: readonly string[],
  profile: Profile,
  p: ForYouParams,
): ScoredTitle[] {
  if (shortlist.length === 0) return [];
  const weight = new Map(input.sorted.map((s) => [s.key, signalWeight(s, p)]));
  const votes = shortlist.map((key) =>
    pool.get(key)!.votes.reduce((a, x) => a + (weight.get(x.voter) ?? 0) * Math.pow(p.decay, x.place), 0),
  );
  const prof = shortlist.map((key) => profileScore(valuesOf(key, pool, input.facts), profile, p).total);
  const rv = ranks(votes);
  const rp = ranks(prof);
  const pops = shortlist.map((key) => Math.log1p(Math.max(0, pool.get(key)!.title.popularity)));
  const meanPop = pops.reduce((a, b) => a + b, 0) / pops.length;
  const sdPop = Math.sqrt(pops.reduce((a, b) => a + (b - meanPop) ** 2, 0) / pops.length) || 1;
  return shortlist
    .map((key, i) => {
      const t = pool.get(key)!.title;
      // Rank fusion, scaled so the top title is close to 1.
      const fused = RRF_K * ((1 - p.balance) / (RRF_K + rv[i]) + p.balance / (RRF_K + rp[i]));
      const q = input.quality ? input.quality(key) : { rating: t.voteAverage, votes: t.voteCount };
      const shrunk = q ? (q.rating * q.votes + QUALITY_PRIOR * QUALITY_PRIOR_VOTES) / (q.votes + QUALITY_PRIOR_VOTES) : QUALITY_PRIOR;
      const quality = p.quality * (shrunk - QUALITY_PRIOR);
      const fame = Math.max(0, p.fame) * ((pops[i] - meanPop) / sdPop);
      return { key, score: fused + quality - fame, parts: { votes: votes[i], profile: prof[i], quality, fame } };
    })
    .sort((a, b) => b.score - a.score || (a.key < b.key ? -1 : 1));
}

/** What the diversifier compares: genres, collection, and the people a near-repeat would share. */
interface Shape {
  genres: Set<number>;
  collection: number | null;
  people: Set<string>;
}

function shapeOf(key: string, pool: Pool, facts: ReadonlyMap<string, TitleFacts>): Shape {
  const f = facts.get(key);
  const t = pool.get(key)?.title;
  return {
    genres: new Set(f?.genres ?? t?.genreIds ?? []),
    collection: f?.collection ?? null,
    people: new Set(f ? [...f.directors.map((x) => `d${x}`), ...f.cast.slice(0, 3).map((x) => `c${x}`)] : []),
  };
}

/** Likeness of two titles, 0 to 1: half genre overlap (Jaccard), half sharing a collection, director or lead. */
function likeness(a: Shape, b: Shape): number {
  const inter = [...a.genres].filter((g) => b.genres.has(g)).length;
  const union = new Set([...a.genres, ...b.genres]).size;
  const shared = (a.collection !== null && a.collection === b.collection) || [...a.people].some((x) => b.people.has(x));
  return 0.5 * (union ? inter / union : 0) + 0.5 * (shared ? 1 : 0);
}

/** A standard Gumbel draw from a seeded unit in (0, 1). */
const gumbel = (u: number) => -Math.log(-Math.log(u));

/**
 * The deal: every scored title, in the order it would be dealt. Greedy: at each step, the title with the best
 * score plus seeded Gumbel noise (scale p.draw) minus the near-repeat penalty: its mean likeness to the titles
 * already in the current window of DEAL_WINDOW (MMR with a mean, not a max: with a max, once two genres are both in
 * the window every title looks equally near and the spreading stops). With hard caps, a title that would break a cap in its window waits, unless every
 * remaining title would.
 */
export function dealForYou(
  scored: readonly ScoredTitle[],
  pool: Pool,
  facts: ReadonlyMap<string, TitleFacts>,
  p: ForYouParams,
  seed: string,
): string[] {
  const left = scored.map((s) => ({
    key: s.key,
    noisy: s.score + p.draw * gumbel(seededUnit(seed, s.key)),
    shape: shapeOf(s.key, pool, facts),
    /** Its summed likeness to the titles in the current window. */
    near: 0,
  }));
  const out: string[] = [];
  // Counts in the current window, for the caps.
  let inWindow = 0;
  let collections = new Map<number, number>();
  let genres = new Map<number, number>();
  let people = new Map<string, number>();
  const blocked = (s: Shape) => {
    if (!p.hardCaps) return false;
    if (s.collection !== null && (collections.get(s.collection) ?? 0) >= CAPS.collection) return true;
    for (const g of s.genres) if ((genres.get(g) ?? 0) >= CAPS.genre) return true;
    for (const x of s.people) if ((people.get(x) ?? 0) >= CAPS.person) return true;
    return false;
  };
  while (left.length) {
    let best = -1;
    let bestValue = -Infinity;
    for (const pass of [true, false]) {
      for (let i = 0; i < left.length; i++) {
        if (pass && blocked(left[i].shape)) continue;
        const value = left[i].noisy - (inWindow ? (p.nearRepeat * left[i].near) / inWindow : 0);
        if (value > bestValue) {
          bestValue = value;
          best = i;
        }
      }
      if (best >= 0) break;
    }
    const [pick] = left.splice(best, 1);
    out.push(pick.key);
    if (++inWindow >= DEAL_WINDOW) {
      inWindow = 0;
      collections = new Map();
      genres = new Map();
      people = new Map();
      for (const l of left) l.near = 0;
      continue;
    }
    const s = pick.shape;
    if (s.collection !== null) collections.set(s.collection, (collections.get(s.collection) ?? 0) + 1);
    for (const g of s.genres) genres.set(g, (genres.get(g) ?? 0) + 1);
    for (const x of s.people) people.set(x, (people.get(x) ?? 0) + 1);
    if (p.nearRepeat) for (const l of left) l.near += likeness(l.shape, s);
  }
  return out;
}

/**
 * The For You deal for one user: candidates from the voters' lists and the discover results, the shortlist ranked
 * in full, then dealt with `seed`. `input.facts` should hold the user's sorted titles and the shortlist (see
 * `shortlistFor`); a missing title is scored on what its list summary says.
 */
export function rankForYou(input: ForYouInput, p: ForYouParams, seed: string): { order: string[]; scored: ScoredTitle[] } {
  const pool = buildPool(input, chooseVoters(input.sorted));
  const shortlist = shortlistPool(pool, input.sorted);
  const profile = buildProfile(input.sorted, input.facts, p);
  const scored = scoreCandidates(input, pool, shortlist, profile, p);
  return { order: dealForYou(scored, pool, input.facts, p, seed), scored };
}

/** The candidates a deal will want details for, once the voters' lists and the discover results are in. */
export function shortlistFor(input: Omit<ForYouInput, "facts" | "quality">): string[] {
  return shortlistPool(buildPool({ ...input, facts: new Map() }, chooseVoters(input.sorted)), input.sorted);
}
