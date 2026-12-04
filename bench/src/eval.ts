// bench:eval: scores rankers on every prepared dataset, offline, and writes a report.
//
//   bun run bench:eval [--datasets=letterboxd,trakt] [--rankers=for_you_today,popular,ease] [--groups=tune]
//
// --groups=tune scores the tuning users only, for development runs: variants are compared there, and the held-out
// users are looked at once, at the end (issue 284). The bar check in such a run is labelled as not the bar.
//
// Reads only the bench data directory (users, the TMDB tape, EASE rankings). Writes results/<time>.json and .md
// there, and prints the report. Nothing is written to the repo.

import { writeFileSync } from "node:fs";
import { openDataset, openTmdbFor } from "./context";
import { evaluateBar, renderReport, type DatasetReport } from "./report";
import { scoreRanker, summarize, VIEWS, type UserRow } from "./evaluate";
import { DATASETS, dataPath, isDataset, type Dataset } from "./paths";
import { BASELINES, rankerOf } from "./rankers";

const args = process.argv.slice(2);
const flag = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const datasets: Dataset[] = (flag("datasets")?.split(",") ?? [...DATASETS]).filter(isDataset);
const rankerNames = flag("rankers")?.split(",") ?? BASELINES;
const groups = (flag("groups")?.split(",") ?? ["tune", "heldout"]).filter((g): g is "tune" | "heldout" => g === "tune" || g === "heldout");
const barGroup = groups.includes("heldout") ? "heldout" : "tune";

const tmdb = openTmdbFor("replay");
const reports: DatasetReport[] = [];
const t0 = Date.now();

for (const dataset of datasets) {
  const missesBefore = tmdb.tape.stats.misses;
  const open = openDataset(dataset, tmdb);
  const users = open.prepared.users.filter((u) => groups.includes(u.group));
  const catalogueSize = open.catalogue.counts.size;
  const report: DatasetReport = { dataset, split: open.prepared.split, users: users.length, catalogueSize, rankers: [], rows: {} };
  for (const name of rankerNames) {
    const ranker = rankerOf(name);
    if (name === "ease" && !open.ctx.ease) {
      console.log(`[${dataset}] ${name}: skipped (no EASE rankings, run bench:ease)`);
      continue;
    }
    const started = Date.now();
    const rows: UserRow[] = await scoreRanker(open, ranker, {}, users);
    const seconds = (Date.now() - started) / 1000;
    const errors = rows.filter((r) => r.error);
    console.log(`[${dataset}] ${name}: ${users.length} users x ${ranker.deals} deals in ${seconds.toFixed(1)}s${errors.length ? `, ${errors.length} users failed (first: ${errors[0].error})` : ""}`);
    report.rows[name] = rows;
    const summaries = Object.fromEntries(
      (["tune", "heldout"] as const).map((group) => [
        group,
        Object.fromEntries(VIEWS.map((view) => [view, summarize(rows.filter((r) => r.group === group), view, catalogueSize)])),
      ]),
    );
    const byBucket = Object.fromEntries(
      (["10-20", "20-50", "50+"] as const).map((bucket) => [
        bucket,
        Object.fromEntries(VIEWS.map((view) => [view, summarize(rows.filter((r) => r.group === barGroup && r.bucket === bucket), view, catalogueSize)])),
      ]),
    );
    report.rankers.push({ name, about: ranker.about, deals: ranker.deals, seconds, summaries, byBucket } as DatasetReport["rankers"][number]);
  }
  report.bar = evaluateBar(report, tmdb.tape.stats.misses - missesBefore, barGroup);
  reports.push(report);
}

const tape = tmdb.tape;
const meta = {
  generatedAt: new Date().toISOString(),
  tapeFirstRecorded: tape.firstRecorded()?.toISOString() ?? null,
  tapeMisses: tape.stats.misses,
  seconds: (Date.now() - t0) / 1000,
};
const markdown = renderReport(reports, meta);
const stamp = meta.generatedAt.replace(/[:.]/g, "-");
writeFileSync(dataPath("results", `${stamp}.md`), markdown);
writeFileSync(
  dataPath("results", `${stamp}.json`),
  JSON.stringify({ meta, reports: reports.map(({ rows, ...r }) => ({ ...r, userRows: rows })) }),
);
console.log(markdown);
console.log(`Report: ${dataPath("results", `${stamp}.md`)}`);
