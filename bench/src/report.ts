// The bench report: markdown tables of every ranker on every dataset, and the bar a new ranker has to clear.

import type { Summary, UserRow, View } from "./evaluate";
import { BAR, clearsBar, pairedDifference, type Estimate, type MetricName } from "./metrics";
import type { Dataset } from "./paths";

type Group = "tune" | "heldout";
type Bucket = "10-20" | "20-50" | "50+";

export interface RankerReport {
  name: string;
  about: string;
  deals: number;
  seconds: number;
  summaries: Record<Group, Record<View, Summary>>;
  byBucket: Record<Bucket, Record<View, Summary>>;
}

/** One ranker held against the bar on one dataset. */
export interface BarVerdict {
  ranker: string;
  /** EASE: offline only, never shipped. Its verdict shows the headroom, not a candidate. */
  ceiling: boolean;
  /** Held-out users paired with the baseline by id. */
  users: number;
  recall: number;
  /** Absolute pass rate, reported only: the bar reads the miss ratio. */
  passRate: number;
  /** Pooled miss ratio: against-hits over all hidden hits, summed over the paired users. */
  missRatio: number;
  /** The baseline's pooled miss ratio over the same users. */
  baselineMissRatio: number;
  /** Candidate minus baseline pooled miss ratio, bootstrapped by user over every paired user. */
  missDiff: Estimate;
  /** Mean recall over the baseline's, minus 1. */
  relative: number;
  /** Candidate minus baseline recall@20, paired bootstrap. */
  diff: Estimate;
  /** PASS: all three conditions hold. FAIL: one does not. INVALID: a deal failed or the tape missed, so no verdict. */
  verdict: "PASS" | "FAIL" | "INVALID";
  /** Why the verdict is INVALID. */
  reason?: string;
  /** The conditions a FAIL missed. */
  missed?: string[];
}

export interface BarReport {
  /** The users the check ran on: held-out for the bar itself, tuning for a development run. */
  group: Group;
  /** The better of today's For You and Popular on held-out recall@20, in the dealt view. */
  baseline: string;
  baselineRecall: number;
  baselinePassRate: number;
  baselineMissRatio: number;
  /** Held-out recall@20 a new For You must reach: the baseline's times 1 + BAR.minRelativeGain. */
  target: number;
  /** Today's For You minus Popular, paired over held-out users. */
  forYouMinusPopular: Estimate;
  /** Every ranker that is not today's For You or Popular, held against the bar (clearsBar). */
  verdicts: BarVerdict[];
}

/** The two rankers the bar's baseline is chosen from. */
const BAR_BASELINES = ["for_you_today", "popular"];

export interface DatasetReport {
  dataset: Dataset;
  split: string;
  users: number;
  catalogueSize: number;
  rankers: RankerReport[];
  rows: Record<string, UserRow[]>;
  bar?: BarReport | null;
}

const meanOf = (rows: readonly UserRow[], m: MetricName) => {
  const xs = rows.map((x) => x.metrics.dealt[m]).filter((v): v is number => v !== null);
  return xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
};

/** Against-hits over all hidden hits, summed over users (the bar's pooled miss ratio). */
function pooledMiss(rows: readonly UserRow[]): number {
  let passes = 0;
  let hidden = 0;
  for (const x of rows) {
    const p = x.metrics.dealt.passes ?? 0;
    passes += p;
    hidden += p + (x.metrics.dealt.hits ?? 0);
  }
  return hidden > 0 ? passes / hidden : Number.NaN;
}

/** What makes a comparison untrustworthy: a deal that failed (it scores pass rate 0) or a tape miss. */
function problems(rows: readonly UserRow[]): string[] {
  const failed = rows.filter((x) => x.error).length;
  const missed = rows.filter((x) => x.tapeMisses > 0).length;
  return [...(failed ? [`${failed} users with a failed deal`] : []), ...(missed ? [`${missed} users with tape misses`] : [])];
}

/**
 * The bar, applied. Picks the baseline (the better of today's For You and Popular on held-out recall@20, as dealt),
 * then holds every other ranker against it with `clearsBar`, pairing users by id. Any failed deal or tape miss, in
 * the candidate, the baseline, or anywhere in the run (`runTapeMisses`), means no verdict.
 *
 * `group` is "heldout" for the real bar. A development run (`bench:eval --groups=tune`) applies the same check to
 * the tuning users, so variants can be compared without looking at held-out users; that is not the bar.
 */
export function evaluateBar(r: DatasetReport, runTapeMisses = 0, group: Group = "heldout"): BarReport | null {
  const heldout = (name: string) => r.rows[name]?.filter((x) => x.group === group);
  const fy = heldout("for_you_today");
  const pop = heldout("popular");
  if (!fy || !pop) return null;
  const popById = new Map(pop.map((x) => [x.userId, x]));
  const paired = fy.filter((x) => popById.has(x.userId));
  const diff = pairedDifference(
    paired.map((x) => x.metrics.dealt.recall),
    paired.map((x) => popById.get(x.userId)!.metrics.dealt.recall),
  ).diff;
  const better = meanOf(fy, "recall") >= meanOf(pop, "recall") ? { name: "for_you_today", rows: fy } : { name: "popular", rows: pop };
  const baselineRecall = meanOf(better.rows, "recall");
  const baseById = new Map(better.rows.map((x) => [x.userId, x]));

  const verdicts: BarVerdict[] = [];
  for (const name of Object.keys(r.rows)) {
    if (BAR_BASELINES.includes(name)) continue;
    const cand = (heldout(name) ?? []).filter((x) => baseById.has(x.userId));
    const base = cand.map((x) => baseById.get(x.userId)!);
    const count = (rows: UserRow[], m: "hits" | "passes") => rows.map((x) => x.metrics.dealt[m] ?? 0);
    const result = clearsBar({
      candidateRecall: cand.map((x) => x.metrics.dealt.recall),
      baselineRecall: base.map((x) => x.metrics.dealt.recall),
      candidateHits: count(cand, "hits"),
      candidatePasses: count(cand, "passes"),
      baselineHits: count(base, "hits"),
      baselinePasses: count(base, "passes"),
    });
    const why = [
      ...problems(cand).map((p) => `${name}: ${p}`),
      ...problems(base).map((p) => `${better.name}: ${p}`),
      ...(runTapeMisses ? [`${runTapeMisses} tape misses in the run`] : []),
      ...(cand.length === 0 ? ["no held-out users in common with the baseline"] : []),
    ];
    const md = result.missDiff;
    const missed = [
      ...(result.gain ? [] : [`recall under +${BAR.minRelativeGain * 100}%`]),
      ...(result.separated ? [] : ["interval of the recall difference is not wholly above zero"]),
      ...(result.missOk ? [] : [`miss ratio higher than the baseline's, ${(md.mean * 100).toFixed(1)} pts [${(md.lo * 100).toFixed(1)}, ${(md.hi * 100).toFixed(1)}]`]),
    ];
    verdicts.push({
      ranker: name,
      ceiling: name === "ease",
      users: cand.length,
      recall: meanOf(cand, "recall"),
      passRate: meanOf(cand, "passRate"),
      missRatio: result.candidateMiss,
      baselineMissRatio: result.baselineMiss,
      missDiff: result.missDiff,
      relative: result.relative,
      diff: result.diff,
      verdict: why.length ? "INVALID" : result.clears ? "PASS" : "FAIL",
      ...(why.length ? { reason: why.join("; ") } : {}),
      ...(!why.length && missed.length ? { missed } : {}),
    });
  }
  return {
    group,
    baseline: better.name,
    baselineRecall,
    baselinePassRate: meanOf(better.rows, "passRate"),
    baselineMissRatio: pooledMiss(better.rows),
    target: baselineRecall * (1 + BAR.minRelativeGain),
    forYouMinusPopular: diff,
    verdicts,
  };
}

const pct = (x: number | undefined) => (x === undefined || Number.isNaN(x) ? "n/a" : `${(x * 100).toFixed(1)}%`);
const num = (x: number | undefined, d = 2) => (x === undefined || Number.isNaN(x) ? "n/a" : x.toFixed(d));
const pts = (x: number) => `${(x * 100).toFixed(1)} pts`;
const ci = (e: Estimate | undefined, f: (x: number) => string = (x) => pct(x)) =>
  !e || e.n === 0 ? "n/a" : `${f(e.mean)} [${f(e.lo)}, ${f(e.hi)}]`;

export function renderReport(reports: DatasetReport[], meta: { generatedAt: string; tapeFirstRecorded: string | null; tapeMisses: number; seconds: number }): string {
  const out: string[] = [];
  out.push(`# For You bench report`, ``);
  out.push(`Generated ${meta.generatedAt}. TMDB tape first recorded ${meta.tapeFirstRecorded ?? "never"}; ${meta.tapeMisses} requests missing from the tape. ${meta.seconds.toFixed(0)} s.`, ``);
  out.push(`Recall, NDCG and pass rate at 20 with bootstrap 95% intervals over users. "Dealt" is the first deck page as the app deals it; "catalogue" pages on to the first 20 titles the dataset knows.`, ``);

  for (const r of reports) {
    out.push(`## ${r.dataset}`, ``, `${r.users} users, catalogue ${r.catalogueSize.toLocaleString("en-US")} titles. Split: ${r.split}.`, ``);
    for (const view of ["dealt", "catalogue"] as View[]) {
      out.push(`### ${view === "dealt" ? "As dealt" : "Catalogue only"}`, ``);
      out.push(`| ranker | users | recall@20 | NDCG@20 | pass rate@20 | miss ratio | tail recall@20 | max collection | max genre | ILD | mean ln pop | head share | with record | variety fails | coverage |`);
      out.push(`|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|`);
      for (const k of r.rankers) {
        for (const group of ["heldout", "tune"] as Group[]) {
          const s = k.summaries[group]?.[view];
          if (!s || s.users === 0) continue;
          const m = s.metrics;
          out.push(
            `| ${k.name} (${group === "heldout" ? "held-out" : "tuning"}) | ${s.users}${s.errors ? ` (${s.errors} failed)` : ""}${s.thinned ? ` (${s.thinned} with tape misses)` : ""} | ${ci(m.recall)} | ${ci(m.ndcg)} | ${ci(m.passRate)} | ${ci(m.missRatio)} | ${ci(m.tailRecall)} | ${pct(m.maxCollectionShare?.mean)} | ${pct(m.maxGenreShare?.mean)} | ${num(m.ild?.mean)} | ${num(m.meanLogPop?.mean)} | ${pct(m.headShare?.mean)} | ${pct(m.infoShare?.mean)} | ${pct(m.varietyFailRate?.mean)} | ${s.coverage.distinct.toLocaleString("en-US")} (${pct(s.coverage.share)}) |`,
          );
        }
      }
      out.push(``);
    }
    const g = r.bar?.group === "tune" ? "tuning" : "held-out";
    out.push(`### By profile size (${g}, as dealt)`, ``);
    out.push(`| ranker | 10-20 recall@20 | 20-50 recall@20 | 50+ recall@20 | 10-20 NDCG | 20-50 NDCG | 50+ NDCG |`);
    out.push(`|---|---|---|---|---|---|---|`);
    for (const k of r.rankers) {
      const b = (bucket: Bucket, m: MetricName) => {
        const s = k.byBucket[bucket].dealt;
        return `${ci(s.metrics[m])} (n=${s.users})`;
      };
      out.push(`| ${k.name} | ${b("10-20", "recall")} | ${b("20-50", "recall")} | ${b("50+", "recall")} | ${b("10-20", "ndcg")} | ${b("20-50", "ndcg")} | ${b("50+", "ndcg")} |`);
    }
    out.push(``);
    if (r.bar) {
      const d = r.bar.forYouMinusPopular;
      out.push(
        `**${r.bar.group === "tune" ? "Bar check on TUNING users (development run, not the bar)" : "Bar"}.** Baseline: ${r.bar.baseline}, ${g} recall@20 ${pct(r.bar.baselineRecall)}, pooled miss ratio ${pct(r.bar.baselineMissRatio)}, pass rate ${pct(r.bar.baselinePassRate)}. A new For You needs ${g} recall@20 of at least ${pct(r.bar.target)} (+${BAR.minRelativeGain * 100}%), a paired interval above zero, and a pooled miss ratio no higher (the interval of the difference, bootstrapped by user, not wholly above zero). Today's For You minus Popular: ${ci(d, pts)}.`,
        ``,
      );
      if (r.bar.verdicts.length === 0) out.push(`**Bar verdict: none.** No ranker other than the two baselines ran.`, ``);
      for (const v of r.bar.verdicts) {
        out.push(
          `**Bar verdict, ${v.ranker}${v.ceiling ? " (ceiling, never shipped)" : ""}: ${v.verdict}.** ${g} recall@20 ${pct(v.recall)} (${v.relative >= 0 ? "+" : ""}${(v.relative * 100).toFixed(0)}% on ${r.bar.baseline}), minus ${r.bar.baseline} ${ci(v.diff, pts)}, pooled miss ratio ${pct(v.missRatio)} vs ${pct(v.baselineMissRatio)} (minus ${r.bar.baseline} ${ci(v.missDiff, pts)}, n=${v.missDiff.n}), pass rate ${pct(v.passRate)}, ${v.users} paired users.${v.missed ? ` Fails on: ${v.missed.join("; ")}.` : ""}${v.reason ? ` No verdict: ${v.reason}.` : ""}`,
          ``,
        );
      }
    }
    out.push(`Timing: ${r.rankers.map((k) => `${k.name} ${k.seconds.toFixed(1)} s (${k.deals} deal${k.deals > 1 ? "s" : ""} per user)`).join(", ")}.`, ``);
  }
  return out.join("\n");
}
