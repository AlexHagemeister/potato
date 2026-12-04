import { describe, expect, test } from "bun:test";
import {
  averageDeals,
  bootstrapMean,
  clearsBar,
  coverage,
  intraListDistance,
  pairedDifference,
  quantile,
  scoreUser,
  type TitleInfo,
} from "./metrics";

const keys = (n: number, prefix = "movie:") => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);
const noInfo = () => undefined;
const set = (xs: string[]) => new Set(xs);

describe("scoreUser hits", () => {
  test("recall divides by min(20, hidden positives), so a user with 40 hidden can reach 1", () => {
    const ranked = keys(20);
    const all = scoreUser(ranked, set(keys(40)), set([]), set([]), noInfo);
    expect(all.hits).toBe(20);
    expect(all.recall).toBe(1);
    const two = scoreUser(ranked, set(["movie:3", "movie:99"]), set([]), set([]), noInfo);
    expect(two.hits).toBe(1);
    expect(two.recall).toBe(0.5);
  });

  test("only the top 20 count, and repeats count once", () => {
    const ranked = ["movie:1", "movie:1", ...keys(25).slice(1)];
    const m = scoreUser(ranked, set(["movie:21"]), set([]), set([]), noInfo);
    expect(m.dealt).toBe(20);
    expect(m.hits).toBe(0);
  });

  test("NDCG is 1 for hits at the top and lower further down", () => {
    const top = scoreUser(["movie:1", "movie:2", "movie:3"], set(["movie:1"]), set([]), set([]), noInfo);
    expect(top.ndcg).toBeCloseTo(1);
    const third = scoreUser(["movie:2", "movie:3", "movie:1"], set(["movie:1"]), set([]), set([]), noInfo);
    expect(third.ndcg).toBeCloseTo(1 / Math.log2(4));
  });

  test("pass rate is the share of the deck that is hidden against-signals, null without any", () => {
    const m = scoreUser(keys(20), set([]), set(["movie:1", "movie:2", "movie:50"]), set([]), noInfo);
    expect(m.passRate).toBe(0.1);
    expect(scoreUser(keys(20), set([]), set([]), set([]), noInfo).passRate).toBeNull();
  });

  test("tail recall leaves out hidden positives in the head", () => {
    const m = scoreUser(keys(20), set(["movie:1", "movie:2", "movie:30"]), set([]), set(["movie:1"]), noInfo);
    expect(m.tailRecall).toBe(0.5); // movie:2 found of {movie:2, movie:30}
    expect(scoreUser(keys(20), set(["movie:1"]), set([]), set(["movie:1"]), noInfo).tailRecall).toBeNull();
  });
});

describe("scoreUser variety", () => {
  const info = (map: Record<string, Partial<TitleInfo>>) => (k: string): TitleInfo | undefined =>
    map[k] ? { genres: [], collection: null, popularity: null, ...map[k] } : undefined;

  test("four titles of one collection fail, three pass", () => {
    const ranked = keys(20);
    const three = Object.fromEntries(ranked.map((k, i) => [k, { genres: [i], collection: i < 3 ? 7 : null }]));
    const four = Object.fromEntries(ranked.map((k, i) => [k, { genres: [i], collection: i < 4 ? 7 : null }]));
    expect(scoreUser(ranked, set([]), set([]), set([]), info(three)).varietyFail).toBe(false);
    const m = scoreUser(ranked, set([]), set([]), set([]), info(four));
    expect(m.varietyFail).toBe(true);
    expect(m.maxCollectionShare).toBe(0.2);
  });

  test("one genre on more than 80% of the deck fails", () => {
    const ranked = keys(20);
    const g = (n: number) => Object.fromEntries(ranked.map((k, i) => [k, { genres: i < n ? [18] : [i + 100] }]));
    expect(scoreUser(ranked, set([]), set([]), set([]), info(g(16))).varietyFail).toBe(false);
    const m = scoreUser(ranked, set([]), set([]), set([]), info(g(17)));
    expect(m.varietyFail).toBe(true);
    expect(m.maxGenreShare).toBe(0.85);
  });

  test("a deck all from the head passes: fame is reported, not checked", () => {
    const ranked = keys(20);
    const varied = Object.fromEntries(ranked.map((k, i) => [k, { genres: [i] }]));
    const m = scoreUser(ranked, set([]), set([]), set(keys(20)), info(varied));
    expect(m.varietyFail).toBe(false);
    expect(m.headShare).toBe(1);
  });

  test("a short deck is not checked", () => {
    const ranked = keys(5);
    const same = Object.fromEntries(ranked.map((k) => [k, { genres: [18], collection: 1 }]));
    expect(scoreUser(ranked, set([]), set([]), set([]), info(same)).varietyFail).toBe(false);
  });

  test("mean log popularity skips unknown popularity", () => {
    const m = scoreUser(["movie:1", "movie:2"], set([]), set([]), set([]), info({ "movie:1": { popularity: Math.E - 1 } }));
    expect(m.meanLogPop).toBeCloseTo(1);
  });
});

test("intra-list distance", () => {
  expect(intraListDistance([[1], [1]])).toBe(0);
  expect(intraListDistance([[1], [2]])).toBe(1);
  expect(intraListDistance([[1, 2], [2, 3]])).toBeCloseTo(1 - 1 / 3);
  expect(intraListDistance([[1]])).toBe(0);
});

test("averageDeals takes the expected value over deals, and a failing deck scores 0 in the objective", () => {
  const base = scoreUser(keys(20), set(["movie:1", "movie:2"]), set([]), set([]), () => undefined);
  const failing = { ...base, varietyFail: true };
  const row = averageDeals([base, failing]);
  expect(row.recall).toBe(1);
  expect(row.objective).toBe(0.5);
  expect(row.varietyFailRate).toBe(0.5);
  expect(row.passRate).toBeNull();
});

describe("bootstrap", () => {
  test("the interval holds the mean and narrows with more users", () => {
    const small = bootstrapMean([0, 1, 0, 1, 0, 1]);
    expect(small.mean).toBe(0.5);
    expect(small.lo).toBeLessThan(0.5);
    expect(small.hi).toBeGreaterThan(0.5);
    const big = bootstrapMean(Array.from({ length: 600 }, (_, i) => i % 2));
    expect(big.hi - big.lo).toBeLessThan(small.hi - small.lo);
  });

  test("nulls are left out and the result is reproducible", () => {
    const a = bootstrapMean([1, null, 3]);
    expect(a.n).toBe(2);
    expect(a.mean).toBe(2);
    expect(bootstrapMean([1, 2, 3, 9])).toEqual(bootstrapMean([1, 2, 3, 9]));
  });

  test("a paired difference of a constant shift has a tight interval away from zero", () => {
    const b = Array.from({ length: 200 }, (_, i) => (i % 10) / 10);
    const a = b.map((x) => x + 0.1);
    const { diff, relative } = pairedDifference(a, b);
    expect(diff.mean).toBeCloseTo(0.1);
    expect(diff.lo).toBeCloseTo(0.1);
    expect(relative.mean).toBeCloseTo(0.1 / 0.45);
  });

  test("the bar needs 25% relative, an interval above zero, and a miss ratio no higher", () => {
    const base = Array.from({ length: 300 }, (_, i) => (i % 4 === 0 ? 0.4 : 0.2));
    const better = base.map((x) => x * 1.5);
    const miss = (v: number) => base.map((_, i) => (i % 3 === 0 ? null : v + (i % 2) * 0.1));
    const bar = (cand: number[], cm: (number | null)[], bm: (number | null)[]) =>
      clearsBar({ candidateRecall: cand, baselineRecall: base, candidateMissRatio: cm, baselineMissRatio: bm });
    // Same miss ratio (or lower): clears, whatever the absolute number of against hits.
    expect(bar(better, miss(0.2), miss(0.2)).clears).toBe(true);
    expect(bar(better, miss(0.1), miss(0.2)).clears).toBe(true);
    // A clearly higher miss ratio fails even with the gain.
    const worse = bar(better, miss(0.4), miss(0.2));
    expect(worse.clears).toBe(false);
    expect(worse.missOk).toBe(false);
    // No user where both decks hit anything hidden: the miss ratio cannot fail.
    expect(bar(better, base.map(() => null), miss(0.2)).clears).toBe(true);
    const slightly = base.map((x) => x * 1.1);
    expect(bar(slightly, miss(0.2), miss(0.2)).clears).toBe(false);
  });

  test("miss ratio: against hits over all hidden hits in the deck, null when it hits none", () => {
    const m = scoreUser(keys(20), set(["movie:1", "movie:2", "movie:3"]), set(["movie:4", "movie:99"]), set([]), noInfo);
    expect(m.missRatio).toBe(0.25);
    expect(scoreUser(keys(20), set(["movie:50"]), set(["movie:60"]), set([]), noInfo).missRatio).toBeNull();
  });
});

test("quantile and coverage", () => {
  expect(quantile([0, 10], 0.5)).toBe(5);
  expect(coverage([["movie:1", "movie:2"], ["movie:2", "movie:3"]], 10)).toEqual({ distinct: 3, share: 0.3 });
});
