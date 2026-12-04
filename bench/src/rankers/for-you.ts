// The new For You ranker (src/core/for-you) on the bench, and its variants.
//
// The core ranker is pure; this file feeds it from the tape the way the app's
// service will feed it from its caches: the user's sorted titles and their
// raw details, page 1 of TMDB's recommendations for each voter, the planned
// discover and credits lookups, and the details of the shortlist. Everything
// it reads is fixed by the user and PLAN_PARAMS, never by the tuned settings,
// so a tuning trial reads exactly what `bench:fetch foryou` recorded.
//
// What it reads is kept in memory per user, so a trial is pure scoring. A
// request the tape lacks is counted as a tape miss (a missing details record
// too), which makes the bar's verdict INVALID.

import {
  FOR_YOU_PARAMS,
  PLAN_PARAMS,
  planDiscover,
  queryKey,
  rankForYou,
  chooseVoters,
  shortlistFor,
  type DiscoverQuery,
  type Discovered,
  type ForYouInput,
  type ForYouParams,
  type PoolTitle,
  type SortedTitle,
  type TitleFacts,
} from "../../../src/core/for-you";
import type { TitleSummary } from "../../../src/core/tmdb/types";
import { formatTitleKey } from "../../../src/core/title-id";
import { idOf, type RankerUser } from "../data";
import { DEALS } from "../deck";
import { missScope, type TapeMode } from "../tape";
import { discoverBy, personCredits, titleRecord, type BenchTmdb, type TitleRecord } from "../tmdb";
import { asDeal, type Params, type RankContext, type Ranker } from "./types";

export function toPoolTitle(s: TitleSummary): PoolTitle {
  return { key: formatTitleKey(s), mediaType: s.mediaType, genreIds: s.genreIds, popularity: s.popularity, voteAverage: s.tmdbVoteAverage, voteCount: s.tmdbVoteCount };
}

export function toFacts(r: TitleRecord): TitleFacts {
  return {
    mediaType: r.mediaType,
    genres: r.genres,
    directors: r.directors,
    cast: r.cast,
    writers: r.writers,
    keywords: r.keywords,
    language: r.language,
    countries: r.countries,
    networks: r.networks,
    companies: r.companies,
    collection: r.collection,
    popularity: r.popularity,
    voteAverage: r.voteAverage,
    voteCount: r.voteCount,
  };
}

/** A user's input as Potato rows. Dataset times are seconds; the ranker's are milliseconds. */
export function toSorted(user: RankerUser): SortedTitle[] {
  return user.input.map((s) => ({ key: s.k, status: s.s, rating: typeof s.r === "number" ? s.r : null, ...(s.t ? { at: s.t * 1000 } : {}) }));
}

/** Where the inputs come from: the tape, replayed (eval, serve) or recorded (bench:fetch foryou). */
export interface Source {
  tmdb: BenchTmdb;
  mode: TapeMode;
}

/** Counts a request the tape could not answer against the current user (the bar treats it as a miss). */
function countMiss(tmdb: BenchTmdb): void {
  tmdb.tape.stats.misses++;
  const scope = missScope.getStore();
  if (scope) scope.misses++;
}

const recordMemo = new WeakMap<BenchTmdb, Map<string, TitleFacts | null | undefined>>();
async function facts(src: Source, key: string): Promise<TitleFacts | null | undefined> {
  let memo = recordMemo.get(src.tmdb);
  if (!memo) recordMemo.set(src.tmdb, (memo = new Map()));
  if (memo.has(key) && !(src.mode === "record" && memo.get(key) === undefined)) return memo.get(key);
  const r = await titleRecord(src.tmdb, idOf(key), src.mode);
  const f = r ? toFacts(r) : r;
  memo.set(key, f);
  return f;
}

async function recommendations(src: Source, key: string): Promise<PoolTitle[] | null> {
  try {
    return (await src.tmdb.client.recommendations(idOf(key), {}, 1)).results.map(toPoolTitle);
  } catch {
    return null; // a tape miss, already counted by the tape
  }
}

async function discover(src: Source, q: DiscoverQuery): Promise<PoolTitle[] | null> {
  try {
    if (q.kind === "credits") return (await personCredits(src.tmdb, q.person)).map(toPoolTitle);
    const by =
      q.kind === "language"
        ? ({ kind: "language", code: q.code } as const)
        : ({ kind: q.kind === "cast" ? "person" : q.kind, id: q.id } as const);
    return (await discoverBy(src.tmdb, q.mediaType, by, 1)).results.map(toPoolTitle);
  } catch {
    return null;
  }
}

/** Everything one user's deal reads, before any setting is applied. */
export interface Prepared {
  input: ForYouInput;
  queries: DiscoverQuery[];
  shortlist: string[];
  /** Requests the tape lacked while preparing (counted again on every deal, so each trial sees them). */
  misses: number;
}

const preparedMemo = new WeakMap<BenchTmdb, Map<string, Prepared>>();

/** Gathers a user's inputs through the tape, the way the app's service will. `useDiscover` false: the recommendation lists only. */
export async function prepare(src: Source, user: RankerUser, ctx: Pick<RankContext, "mediaTypes">, useDiscover: boolean): Promise<Prepared> {
  let memo = preparedMemo.get(src.tmdb);
  if (!memo) preparedMemo.set(src.tmdb, (memo = new Map()));
  const memoKey = `${user.id}|${useDiscover ? 1 : 0}|${ctx.mediaTypes.join(",")}`;
  const have = memo.get(memoKey);
  if (have && src.mode === "replay") return have;

  let misses = 0;
  const sorted = toSorted(user);
  const factMap = new Map<string, TitleFacts>();
  for (const s of sorted) {
    const f = await facts(src, s.key);
    if (f) factMap.set(s.key, f);
    // Missing from the tape (TMDB's 404s are stored as null): the profile would thin out unseen, so it counts as a
    // miss and any miss makes the bar's verdict INVALID, the same threshold as every other tape miss.
    else if (f === undefined) misses++;
  }
  const recMap = new Map<string, PoolTitle[]>();
  for (const v of chooseVoters(sorted)) {
    const list = await recommendations(src, v.key);
    if (list) recMap.set(v.key, list);
    else misses++;
  }
  const queries = useDiscover ? planDiscover(sorted, factMap, ctx.mediaTypes) : [];
  const discovered: Discovered[] = [];
  for (const q of queries) {
    const results = await discover(src, q);
    if (results) discovered.push({ query: q, results });
    else misses++;
  }
  const base = { sorted, recommendations: recMap, discovered, mediaTypes: ctx.mediaTypes };
  const shortlist = shortlistFor(base);
  for (const key of shortlist) {
    const f = await facts(src, key);
    if (f) factMap.set(key, f);
    else if (f === undefined) misses++;
  }
  const prepared: Prepared = { input: { ...base, facts: factMap }, queries, shortlist, misses };
  memo.set(memoKey, prepared);
  return prepared;
}

/** The tuned settings with a trial's or a variant's overrides. */
export function paramsFrom(base: Partial<ForYouParams>, params: Params): ForYouParams {
  const out = { ...FOR_YOU_PARAMS, ...base } as ForYouParams;
  for (const [k, v] of Object.entries(params)) if (k in FOR_YOU_PARAMS) (out as unknown as Record<string, number>)[k] = v;
  return out;
}

function forYouRanker(name: string, about: string, fixed: Partial<ForYouParams>, useDiscover = true): Ranker {
  return {
    name,
    about,
    deals: DEALS,
    async rank(user, ctx, params, deal) {
      const prepared = await prepare({ tmdb: ctx.tmdb, mode: "replay" }, user, ctx, useDiscover && (params.useDiscover ?? 1) !== 0);
      if (prepared.misses) for (let i = 0; i < prepared.misses; i++) countMiss(ctx.tmdb);
      // Variant settings win over a trial's, so a variant stays what it says.
      const p = paramsFrom(fixed, { ...params, ...(fixed as Params) });
      const { order } = rankForYou(prepared.input, p, `${user.id}d${deal}`);
      return asDeal(order, ctx);
    },
  };
}

/** The new ranker and the variants #284 asks for, side by side through the same harness. */
export const FOR_YOU_RANKERS: Ranker[] = [
  forYouRanker("for_you_new", "The new For You: votes and profile fused by rank, quality, fame penalty, hard caps and MMR, seeded draw", {}),
  forYouRanker("fy_votes_only", "Variant: TMDB votes only (balance 0)", { balance: 0 }),
  forYouRanker("fy_profile_only", "Variant: taste profile only (balance 1)", { balance: 1 }),
  forYouRanker("fy_recs_only", "Variant: candidates from recommendation lists only, no discover", {}, false),
  forYouRanker("fy_no_profile", "Ablation: no taste profile at all (every detail weight 0): votes, quality and caps", {
    creator: 0,
    cast: 0,
    keyword: 0,
    genre: 0,
    language: 0,
    studio: 0,
  }),
  forYouRanker("fy_soft_caps", "Variant: near-repeat penalty only, no hard caps", { hardCaps: 0 }),
  forYouRanker("fy_no_against", "Ablation: ratings under 5 carry no weight", { against: 0 }),
  forYouRanker("fy_no_watchlist", "Ablation: Watchlist rows carry no weight", { watchlist: 0 }),
  forYouRanker("fy_no_quality", "Ablation: no quality term", { quality: 0 }),
  // The tuner set fame to 0, so this shows what a fame penalty costs rather than ablating one.
  forYouRanker("fy_fame", "Variant: a fame penalty of 0.15 (the tuned value is 0)", { fame: 0.15 }),
  forYouRanker("fy_untuned", "Variant: the hand-set values before tuning (PLAN_PARAMS)", { ...PLAN_PARAMS }),
  forYouRanker("fy_no_creator", "Ablation: profile without director, creator and writers", { creator: 0 }),
  forYouRanker("fy_no_cast", "Ablation: profile without cast", { cast: 0 }),
  forYouRanker("fy_no_keyword", "Ablation: profile without keywords", { keyword: 0 }),
  forYouRanker("fy_no_genre", "Ablation: profile without genres", { genre: 0 }),
  forYouRanker("fy_no_language", "Ablation: profile without language and country", { language: 0 }),
  forYouRanker("fy_no_studio", "Ablation: profile without network and studio", { studio: 0 }),
];

export { queryKey };
