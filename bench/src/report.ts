// The bench report: markdown tables of every ranker on every dataset, and the bar a new ranker has to clear.

import type { Summary, UserRow, View } from "./evaluate";
import { BAR, pairedDifference, type Estimate, type MetricName } from "./metrics";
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

export interface BarReport {
  /** The better of today's For You and Popular on held-out recall@20, in the dealt view. */
  baseline: string;
  baselineRecall: number;
  baselinePassRate: number;
  /** Held-out recall@20 a new For You must reach: the baseline's times 1 + BAR.minRelativeGain. */
  target: number;
  /** Today's For You minus Popular, paired over held-out users. */
  forYouMinusPopular: Estimate;
}

export interface DatasetReport {
  dataset: Dataset;
  split: string;
  users: number;
  catalogueSize: number;
  rankers: RankerReport[];
  rows: Record<string, UserRow[]>;
  bar?: BarReport | null;
}

export function evaluateBar(r: DatasetReport): BarReport | null {
  const fy = r.rows.for_you_today?.filter((x) => x.group === "heldout");
  const pop = r.rows.popular?.filter((x) => x.group === "heldout");
  if (!fy || !pop) return null;
  const mean = (rows: UserRow[], m: MetricName) => {
    const xs = rows.map((x) => x.metrics.dealt[m]).filter((v): v is number => v !== null);
    return xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
  };
  const byId = new Map(pop.map((x) => [x.userId, x]));
  const paired = fy.filter((x) => byId.has(x.userId));
  const diff = pairedDifference(
    paired.map((x) => x.metrics.dealt.recall),
    paired.map((x) => byId.get(x.userId)!.metrics.dealt.recall),
  ).diff;
  const better = mean(fy, "recall") >= mean(pop, "recall") ? { name: "for_you_today", rows: fy } : { name: "popular", rows: pop };
  const baselineRecall = mean(better.rows, "recall");
  return {
    baseline: better.name,
    baselineRecall,
    baselinePassRate: mean(better.rows, "passRate"),
    target: baselineRecall * (1 + BAR.minRelativeGain),
    forYouMinusPopular: diff,
  };
}

const pct = (x: number | undefined) => (x === undefined || Number.isNaN(x) ? "n/a" : `${(x * 100).toFixed(1)}%`);
const num = (x: number | undefined, d = 2) => (x === undefined || Number.isNaN(x) ? "n/a" : x.toFixed(d));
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
      out.push(`| ranker | users | recall@20 | NDCG@20 | pass rate@20 | tail recall@20 | max collection | max genre | ILD | mean ln pop | head share | with record | variety fails | coverage |`);
      out.push(`|---|---|---|---|---|---|---|---|---|---|---|---|---|---|`);
      for (const k of r.rankers) {
        for (const group of ["heldout", "tune"] as Group[]) {
          const s = k.summaries[group][view];
          const m = s.metrics;
          out.push(
            `| ${k.name} (${group === "heldout" ? "held-out" : "tuning"}) | ${s.users}${s.errors ? ` (${s.errors} failed)` : ""} | ${ci(m.recall)} | ${ci(m.ndcg)} | ${ci(m.passRate)} | ${ci(m.tailRecall)} | ${pct(m.maxCollectionShare?.mean)} | ${pct(m.maxGenreShare?.mean)} | ${num(m.ild?.mean)} | ${num(m.meanLogPop?.mean)} | ${pct(m.headShare?.mean)} | ${pct(m.infoShare?.mean)} | ${pct(m.varietyFailRate?.mean)} | ${s.coverage.distinct.toLocaleString("en-US")} (${pct(s.coverage.share)}) |`,
          );
        }
      }
      out.push(``);
    }
    out.push(`### By profile size (held-out, as dealt)`, ``);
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
        `**Bar.** Baseline: ${r.bar.baseline}, held-out recall@20 ${pct(r.bar.baselineRecall)}, pass rate ${pct(r.bar.baselinePassRate)}. A new For You needs held-out recall@20 of at least ${pct(r.bar.target)} (+${BAR.minRelativeGain * 100}%), a paired interval above zero, and a pass rate no higher. Today's For You minus Popular: ${ci(d, (x) => `${(x * 100).toFixed(1)} pts`)}.`,
        ``,
      );
    }
    out.push(`Timing: ${r.rankers.map((k) => `${k.name} ${k.seconds.toFixed(1)} s (${k.deals} deal${k.deals > 1 ? "s" : ""} per user)`).join(", ")}.`, ``);
  }
  return out.join("\n");
}
