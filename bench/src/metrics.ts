// The bench's metrics. Pure functions, unit-tested in metrics.test.ts.
//
// Every metric is computed per user on the top K titles a ranker deals
// (K = 20, one deck page), then averaged over users, with a bootstrap 95%
// interval over users. Hit metrics are scored on the full catalogue: a title
// counts only if it is one the user hid, with no sampled negatives (Krichene
// and Rendle, KDD 2020).

export const K = 20;

/** What the bench knows about a dealt title for the variety checks. Unknown fields are empty or null. */
export interface TitleInfo {
  genres: readonly number[];
  /** TMDB collection (franchise) id, or null. */
  collection: number | null;
  /** TMDB popularity, or null when unknown. */
  popularity: number | null;
}

export type InfoLookup = (key: string) => TitleInfo | undefined;

/**
 * The variety checks a deck must pass (the builder's call, recorded in bench/README.md). A deck fails when:
 * - more than MAX_COLLECTION titles come from one TMDB collection (franchise), or
 * - more than MAX_GENRE_SHARE of its titles share one genre.
 * Only decks of at least MIN_CHECKED titles are checked. Fame is not a check: it is a ranker's own penalty to tune
 * (#284 lists it apart from variety), and headShare is reported beside the checks instead. A head check would also
 * reward dealing titles a dataset does not know, since those never count as head.
 */
export const VARIETY = {
  MAX_COLLECTION: 3,
  MAX_GENRE_SHARE: 0.8,
  MIN_CHECKED: 10,
} as const;

export interface UserMetrics {
  /** Hidden positives in the top K. */
  hits: number;
  /** Hidden against-signals in the top K. With hits, the pooled miss ratio the bar's third condition reads. */
  passes: number;
  /** hits / min(K, hidden positives): 1 when the deck is all hits or holds every hidden positive. */
  recall: number;
  ndcg: number;
  /** Share of the top K that are hidden against-signals. Null when the user hid none. */
  passRate: number | null;
  /**
   * Among the top K titles that are any hidden title (a target or an against-signal), the share that are
   * against-signals. Null when the deck hits no hidden title. The bar's third condition reads this, not passRate.
   */
  missRatio: number | null;
  /** Recall over the hidden positives outside the head. Null when every hidden positive is in the head. */
  tailRecall: number | null;
  /** Largest share of the deck from one collection (franchise). */
  maxCollectionShare: number;
  /** Largest share of the deck that has one genre. */
  maxGenreShare: number;
  /** Mean pairwise genre distance (1 - Jaccard) between the deck's titles. */
  ild: number;
  /** Mean ln(1 + TMDB popularity) over titles with a known popularity. Null when none is known. */
  meanLogPop: number | null;
  /** Share of the deck in the dataset's head. */
  headShare: number;
  /** Share of the deck with a TMDB record on tape, so the variety and popularity numbers can be trusted. */
  infoShare: number;
  /** Titles dealt (at most K). */
  dealt: number;
  /** The deck fails a variety check. */
  varietyFail: boolean;
}

export function scoreUser(
  ranked: readonly string[],
  targets: ReadonlySet<string>,
  against: ReadonlySet<string>,
  head: ReadonlySet<string>,
  info: InfoLookup,
): UserMetrics {
  const top = dedupe(ranked).slice(0, K);
  let hits = 0;
  let dcg = 0;
  top.forEach((key, i) => {
    if (targets.has(key)) {
      hits++;
      dcg += 1 / Math.log2(i + 2);
    }
  });
  const ideal = Math.min(K, targets.size);
  let idcg = 0;
  for (let i = 0; i < ideal; i++) idcg += 1 / Math.log2(i + 2);

  const tailTargets = [...targets].filter((k) => !head.has(k));
  const tailHits = top.filter((k) => targets.has(k) && !head.has(k)).length;
  const passes = top.filter((k) => against.has(k)).length;

  const infos = top.map((k) => info(k));
  const collections = new Map<number, number>();
  const genres = new Map<number, number>();
  for (const i of infos) {
    if (!i) continue;
    if (i.collection !== null) collections.set(i.collection, (collections.get(i.collection) ?? 0) + 1);
    for (const g of new Set(i.genres)) genres.set(g, (genres.get(g) ?? 0) + 1);
  }
  const n = top.length;
  const maxCollection = Math.max(0, ...collections.values());
  const maxGenre = Math.max(0, ...genres.values());
  const pops = infos.flatMap((i) => (i && i.popularity !== null && Number.isFinite(i.popularity) ? [Math.log1p(Math.max(0, i.popularity))] : []));
  const headCount = top.filter((k) => head.has(k)).length;

  const maxCollectionShare = n ? maxCollection / n : 0;
  const maxGenreShare = n ? maxGenre / n : 0;
  const headShare = n ? headCount / n : 0;
  const varietyFail =
    n >= VARIETY.MIN_CHECKED &&
    (maxCollection > VARIETY.MAX_COLLECTION || maxGenreShare > VARIETY.MAX_GENRE_SHARE);

  return {
    hits,
    passes,
    recall: ideal ? hits / ideal : 0,
    ndcg: idcg ? dcg / idcg : 0,
    passRate: against.size ? (n ? passes / n : 0) : null,
    missRatio: hits + passes ? passes / (hits + passes) : null,
    tailRecall: tailTargets.length ? tailHits / Math.min(K, tailTargets.length) : null,
    maxCollectionShare,
    maxGenreShare,
    ild: intraListDistance(infos.map((i) => i?.genres ?? [])),
    meanLogPop: pops.length ? pops.reduce((a, b) => a + b, 0) / pops.length : null,
    headShare,
    infoShare: n ? infos.filter(Boolean).length / n : 0,
    dealt: n,
    varietyFail,
  };
}

/** Mean pairwise 1 - Jaccard over genre sets. Two titles with no genres count as distance 0 (unknown, not different). */
export function intraListDistance(genreLists: readonly (readonly number[])[]): number {
  const sets = genreLists.map((g) => new Set(g));
  let sum = 0;
  let pairs = 0;
  for (let i = 0; i < sets.length; i++) {
    for (let j = i + 1; j < sets.length; j++) {
      const a = sets[i];
      const b = sets[j];
      const union = new Set([...a, ...b]).size;
      const inter = [...a].filter((x) => b.has(x)).length;
      sum += union ? 1 - inter / union : 0;
      pairs++;
    }
  }
  return pairs ? sum / pairs : 0;
}

function dedupe(list: readonly string[]): string[] {
  return [...new Set(list)];
}

export type MetricName = Exclude<keyof UserMetrics, "varietyFail"> | "varietyFailRate" | "objective";

/** Averages several deals (shuffle seeds) for one user into one row: the expected value of each metric. */
export function averageDeals(deals: readonly UserMetrics[]): Record<MetricName, number | null> {
  const out = {} as Record<MetricName, number | null>;
  const keys = Object.keys(deals[0]) as (keyof UserMetrics)[];
  for (const key of keys) {
    if (key === "varietyFail") continue;
    const vals = deals.map((d) => d[key]).filter((v): v is number => typeof v === "number");
    out[key] = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  }
  out.varietyFailRate = deals.filter((d) => d.varietyFail).length / deals.length;
  // The tuning objective: hits of hidden positives, and a deck that fails the variety checks scores nothing.
  out.objective = deals.reduce((a, d) => a + (d.varietyFail ? 0 : d.recall), 0) / deals.length;
  return out;
}

/** A small seeded PRNG (mulberry32), so bootstrap intervals are reproducible. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Estimate {
  mean: number;
  lo: number;
  hi: number;
  /** Users with a value. */
  n: number;
}

export const BOOTSTRAP_ROUNDS = 1000;

/** Mean over users with a 95% percentile bootstrap interval. Null values (metric undefined for that user) are left out. */
export function bootstrapMean(values: readonly (number | null)[], rounds = BOOTSTRAP_ROUNDS, seed = 284): Estimate {
  const xs = values.filter((v): v is number => v !== null);
  if (xs.length === 0) return { mean: Number.NaN, lo: Number.NaN, hi: Number.NaN, n: 0 };
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const r = rng(seed);
  const means: number[] = [];
  for (let b = 0; b < rounds; b++) {
    let s = 0;
    for (let i = 0; i < xs.length; i++) s += xs[Math.floor(r() * xs.length)];
    means.push(s / xs.length);
  }
  means.sort((a, b) => a - b);
  return { mean, lo: quantile(means, 0.025), hi: quantile(means, 0.975), n: xs.length };
}

/**
 * The paired difference of two rankers' means (a minus b) on the same users, with a 95% bootstrap interval that
 * resamples users once per round for both. Users where either value is null are left out. Also the relative
 * difference (a / b - 1) with its interval.
 */
export function pairedDifference(
  a: readonly (number | null)[],
  b: readonly (number | null)[],
  rounds = BOOTSTRAP_ROUNDS,
  seed = 284,
): { diff: Estimate; relative: Estimate } {
  if (a.length !== b.length) throw new Error("pairedDifference: the two rankers must be scored on the same users");
  const pairs: [number, number][] = [];
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x !== null && y !== null) pairs.push([x, y]);
  }
  const nan = { mean: Number.NaN, lo: Number.NaN, hi: Number.NaN, n: 0 };
  if (pairs.length === 0) return { diff: nan, relative: nan };
  const sum = (ps: [number, number][], i: 0 | 1) => ps.reduce((s, p) => s + p[i], 0);
  const meanA = sum(pairs, 0) / pairs.length;
  const meanB = sum(pairs, 1) / pairs.length;
  const r = rng(seed);
  const diffs: number[] = [];
  const rels: number[] = [];
  for (let k = 0; k < rounds; k++) {
    let sa = 0;
    let sb = 0;
    for (let i = 0; i < pairs.length; i++) {
      const p = pairs[Math.floor(r() * pairs.length)];
      sa += p[0];
      sb += p[1];
    }
    diffs.push((sa - sb) / pairs.length);
    rels.push(sb > 0 ? sa / sb - 1 : Number.POSITIVE_INFINITY);
  }
  diffs.sort((x, y) => x - y);
  rels.sort((x, y) => x - y);
  return {
    diff: { mean: meanA - meanB, lo: quantile(diffs, 0.025), hi: quantile(diffs, 0.975), n: pairs.length },
    relative: { mean: meanB > 0 ? meanA / meanB - 1 : Number.POSITIVE_INFINITY, lo: quantile(rels, 0.025), hi: quantile(rels, 0.975), n: pairs.length },
  };
}

/** Linear-interpolated quantile of a sorted array. */
export function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return Number.NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Catalogue coverage: distinct titles dealt across users, and their share of the dataset's catalogue. */
export function coverage(decks: readonly (readonly string[])[], catalogueSize: number): { distinct: number; share: number } {
  const all = new Set<string>();
  for (const d of decks) for (const k of d.slice(0, K)) all.add(k);
  return { distinct: all.size, share: catalogueSize ? all.size / catalogueSize : 0 };
}

/**
 * The bar a new For You must clear (orchestrator's call, written before the new ranker is run): held-out recall@20
 * at least 25% above the better of today's For You and Popular, the bootstrap interval of the difference
 * excluding zero, and a miss ratio no higher than that baseline's.
 *
 * The third condition was first an absolute pass rate. Offline, an against-signal is a title the person chose to
 * watch and then rated low, so it is still close to their taste: a ranker that finds more of what someone watches
 * finds more of those too, and an absolute pass rate penalises exactly that ranker (orchestrator's call,
 * 2026-12-04). The miss ratio asks instead: of the hidden titles a deck finds, is a larger share disliked?
 *
 * It is pooled: each ranker's against-hits summed over all users, over its hidden hits (targets and
 * against-signals) summed over all users, with the two rankers' ratios bootstrapped together by user. Pooling
 * checks every user, including those the baseline never hits, which a per-user ratio paired over users where both
 * decks hit left out (the #311 re-check, carried into the ranker PR). It fails only when the 95% interval of
 * candidate minus baseline lies wholly above zero. When either ranker hits nothing hidden at all it cannot fail
 * (the recall conditions decide).
 */
export const BAR = { minRelativeGain: 0.25 } as const;

/**
 * The pooled ratio of two summed counts (num over den, summed over users) for two rankers on the same users, a
 * minus b, with a 95% bootstrap interval that resamples users once per round for both. Every user counts, one
 * whose deck hits nothing included (it adds 0 to both sums). A round where either denominator is 0 is skipped.
 */
export function pooledRatioDifference(
  aNum: readonly number[],
  aDen: readonly number[],
  bNum: readonly number[],
  bDen: readonly number[],
  rounds = BOOTSTRAP_ROUNDS,
  seed = 284,
): { a: number; b: number; diff: Estimate } {
  const n = aNum.length;
  if (aDen.length !== n || bNum.length !== n || bDen.length !== n) {
    throw new Error("pooledRatioDifference: the two rankers must be scored on the same users");
  }
  const sum = (xs: readonly number[]) => xs.reduce((s, x) => s + x, 0);
  const ratio = (num: number, den: number) => (den > 0 ? num / den : Number.NaN);
  const a = ratio(sum(aNum), sum(aDen));
  const b = ratio(sum(bNum), sum(bDen));
  if (n === 0 || Number.isNaN(a) || Number.isNaN(b)) return { a, b, diff: { mean: Number.NaN, lo: Number.NaN, hi: Number.NaN, n } };
  const r = rng(seed);
  const diffs: number[] = [];
  for (let k = 0; k < rounds; k++) {
    let an = 0;
    let ad = 0;
    let bn = 0;
    let bd = 0;
    for (let i = 0; i < n; i++) {
      const j = Math.floor(r() * n);
      an += aNum[j];
      ad += aDen[j];
      bn += bNum[j];
      bd += bDen[j];
    }
    if (ad > 0 && bd > 0) diffs.push(an / ad - bn / bd);
  }
  diffs.sort((x, y) => x - y);
  return { a, b, diff: { mean: a - b, lo: quantile(diffs, 0.025), hi: quantile(diffs, 0.975), n } };
}

export function clearsBar(args: {
  candidateRecall: readonly (number | null)[];
  baselineRecall: readonly (number | null)[];
  /** Per user: hidden positives in the deck, averaged over deals. */
  candidateHits: readonly number[];
  /** Per user: hidden against-signals in the deck, averaged over deals. */
  candidatePasses: readonly number[];
  baselineHits: readonly number[];
  baselinePasses: readonly number[];
}): {
  clears: boolean;
  relative: number;
  diff: Estimate;
  missDiff: Estimate;
  candidateMiss: number;
  baselineMiss: number;
  gain: boolean;
  separated: boolean;
  missOk: boolean;
} {
  const { diff, relative } = pairedDifference(args.candidateRecall, args.baselineRecall);
  const den = (h: readonly number[], p: readonly number[]) => h.map((x, i) => x + p[i]);
  const pooled = pooledRatioDifference(
    args.candidatePasses,
    den(args.candidateHits, args.candidatePasses),
    args.baselinePasses,
    den(args.baselineHits, args.baselinePasses),
  );
  const missDiff = pooled.diff;
  const gain = relative.mean >= BAR.minRelativeGain;
  const separated = diff.lo > 0;
  // A tolerance far below any real difference: equal ratios can differ in the last bits of a float.
  const missOk = !(missDiff.lo > 1e-9);
  return { clears: gain && separated && missOk, relative: relative.mean, diff, missDiff, candidateMiss: pooled.a, baselineMiss: pooled.b, gain, separated, missOk };
}
