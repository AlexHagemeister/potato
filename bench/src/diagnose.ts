// bench:diagnose: which details carry signal. A diagnostic only (issue 284): nothing here sets a ranker weight.
//
//   bun run bench:diagnose [--datasets=letterboxd]
//
// For each TUNING user, every shortlisted candidate of the new For You becomes one row: its vote score, its
// profile match per kind of detail (creator, cast, keyword, genre, language, studio), its quality and its log
// popularity, all at FOR_YOU_PARAMS. The label is whether it is one of the user's hidden positives. It prints each
// feature's AUC on its own and the coefficients of an L2 logistic regression on standardized features. Held-out
// users are never read.

import {
  FOR_YOU_PARAMS,
  QUALITY_PRIOR,
  QUALITY_PRIOR_VOTES,
  buildPool,
  buildProfile,
  chooseVoters,
  detailValues,
  profileScore,
  signalWeight,
  DETAIL_KINDS,
} from "../../src/core/for-you";
import { openDataset, openTmdbFor } from "./context";
import { rankerView } from "./data";
import { DATASETS, isDataset, type Dataset } from "./paths";
import { prepare } from "./rankers/for-you";

const args = process.argv.slice(2);
const flag = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const datasets: Dataset[] = (flag("datasets")?.split(",") ?? [...DATASETS]).filter(isDataset);
const tmdb = openTmdbFor("replay");
const p = FOR_YOU_PARAMS;
const FEATURES = ["votes", ...DETAIL_KINDS, "quality", "lnPop"] as const;

for (const dataset of datasets) {
  const open = openDataset(dataset, tmdb);
  const X: number[][] = [];
  const y: number[] = [];
  for (const user of open.prepared.users.filter((u) => u.group === "tune")) {
    const prep = await prepare({ tmdb, mode: "replay" }, rankerView(user), open.ctx, true);
    const { input } = prep;
    const pool = buildPool(input, chooseVoters(input.sorted));
    const profile = buildProfile(input.sorted, input.facts, p);
    const weight = new Map(input.sorted.map((s) => [s.key, signalWeight(s, p)]));
    const targets = new Set(user.targets);
    for (const key of prep.shortlist) {
      const e = pool.get(key);
      const f = input.facts.get(key);
      if (!e || !f) continue;
      const votes = e.votes.reduce((a, x) => a + (weight.get(x.voter) ?? 0) * Math.pow(p.decay, x.place), 0);
      const byKind = profileScore(detailValues(f), profile, p).byKind;
      const q = (e.title.voteAverage * e.title.voteCount + QUALITY_PRIOR * QUALITY_PRIOR_VOTES) / (e.title.voteCount + QUALITY_PRIOR_VOTES);
      X.push([votes, ...DETAIL_KINDS.map((k) => byKind[k]), q, Math.log1p(e.title.popularity)]);
      y.push(targets.has(key) ? 1 : 0);
    }
  }
  const pos = y.filter((v) => v === 1).length;
  console.log(`\n## ${dataset}: ${X.length} shortlisted candidates of tuning users, ${pos} hidden positives (${((pos / X.length) * 100).toFixed(2)}%)\n`);
  const cols = FEATURES.map((_, j) => X.map((r) => r[j]));
  const means = cols.map((c) => c.reduce((a, b) => a + b, 0) / c.length);
  const sds = cols.map((c, j) => Math.sqrt(c.reduce((a, b) => a + (b - means[j]) ** 2, 0) / c.length) || 1);
  const Z = X.map((r) => r.map((v, j) => (v - means[j]) / sds[j]));
  const w = logistic(Z, y, 1.0);
  console.log(`| feature | AUC alone | logistic coefficient (standardized) |`);
  console.log(`|---|---|---|`);
  FEATURES.forEach((name, j) => console.log(`| ${name} | ${auc(cols[j], y).toFixed(3)} | ${w[j + 1].toFixed(3)} |`));
}

/** Area under the ROC curve of one feature, by ranks (ties averaged). */
function auc(x: number[], y: number[]): number {
  const idx = x.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const rank = new Array<number>(x.length);
  for (let s = 0; s < idx.length; ) {
    let e = s;
    while (e + 1 < idx.length && idx[e + 1].v === idx[s].v) e++;
    for (let k = s; k <= e; k++) rank[idx[k].i] = (s + e) / 2 + 1;
    s = e + 1;
  }
  const nPos = y.filter((v) => v === 1).length;
  const nNeg = y.length - nPos;
  const sumPos = y.reduce((a, v, i) => a + (v === 1 ? rank[i] : 0), 0);
  return nPos && nNeg ? (sumPos - (nPos * (nPos + 1)) / 2) / (nPos * nNeg) : Number.NaN;
}

/** L2-regularized logistic regression by gradient descent. Returns [intercept, ...weights]. */
function logistic(Z: number[][], y: number[], l2: number, steps = 400, rate = 0.5): number[] {
  const d = Z[0]?.length ?? 0;
  const w = new Array<number>(d + 1).fill(0);
  const n = Z.length;
  for (let t = 0; t < steps; t++) {
    const g = new Array<number>(d + 1).fill(0);
    for (let i = 0; i < n; i++) {
      let z = w[0];
      for (let j = 0; j < d; j++) z += w[j + 1] * Z[i][j];
      const err = 1 / (1 + Math.exp(-z)) - y[i];
      g[0] += err;
      for (let j = 0; j < d; j++) g[j + 1] += err * Z[i][j];
    }
    w[0] -= (rate * g[0]) / n;
    for (let j = 0; j < d; j++) w[j + 1] -= rate * (g[j + 1] / n + (l2 * w[j + 1]) / n);
  }
  return w;
}
