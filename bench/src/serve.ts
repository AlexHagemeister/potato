// bench:serve: a long-running evaluator for the tuner. It loads the datasets and the TMDB tape once, then answers
// one JSON request per stdin line with one JSON line on stdout, so a tuner can run hundreds of trials without
// reloading anything.
//
//   bun run bench:serve [--datasets=letterboxd]
//
// Request:  {"id": 1, "ranker": "dummy", "params": {"decay": 0.9}, "dataset": "letterboxd", "group": "tune", "view": "dealt"}
// Response: {"id": 1, "objective": 0.031, "recall": 0.034, "ndcg": ..., "passRate": ..., "varietyFailRate": ..., "users": 300, "errors": 0, "tapeMisses": 0, "seconds": 1.2}
//
// The objective is mean recall@20 over the group's users, with a deck that fails the variety checks scoring 0
// (metrics.ts, averageDeals). tapeMisses counts TMDB requests the trial asked for that the tape lacks: a ranker
// that reaches past the recorded fixtures is scored on less than it wanted. Logs go to stderr; stdout carries only responses.

import { createInterface } from "node:readline";
import { openDataset, openTmdbFor, type OpenDataset } from "./context";
import { scoreRanker, VIEWS, type View } from "./evaluate";
import { bootstrapMean } from "./metrics";
import { DATASETS, isDataset, type Dataset } from "./paths";
import { rankerOf } from "./rankers";

const args = process.argv.slice(2);
const flag = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const datasets: Dataset[] = (flag("datasets")?.split(",") ?? [...DATASETS]).filter(isDataset);

const tmdb = openTmdbFor("replay");
const opened = new Map<Dataset, OpenDataset>();
for (const d of datasets) opened.set(d, openDataset(d, tmdb));
console.error(`bench:serve ready: ${datasets.join(", ")}`);
process.stdout.write(JSON.stringify({ ready: true, datasets }) + "\n");

interface Request {
  id?: unknown;
  ranker?: string;
  params?: Record<string, number>;
  dataset?: string;
  group?: "tune" | "heldout";
  view?: View;
}

const rl = createInterface({ input: process.stdin });
// One request at a time, in order: the tuner waits for each answer.
let queue: Promise<void> = Promise.resolve();
rl.on("line", (line) => {
  queue = queue.then(() => handle(line));
});
rl.on("close", () => {
  void queue.then(() => process.exit(0));
});

async function handle(line: string): Promise<void> {
  let req: Request;
  try {
    req = JSON.parse(line) as Request;
  } catch {
    process.stdout.write(JSON.stringify({ error: "not JSON" }) + "\n");
    return;
  }
  const started = Date.now();
  const missesBefore = tmdb.tape.stats.misses;
  try {
    const dataset = req.dataset ?? datasets[0];
    if (!isDataset(dataset) || !opened.has(dataset)) throw new Error(`dataset ${dataset} is not loaded`);
    const group = req.group ?? "tune";
    const view = req.view ?? "dealt";
    if (!VIEWS.includes(view)) throw new Error(`unknown view ${view}`);
    const open = opened.get(dataset)!;
    const users = open.prepared.users.filter((u) => u.group === group);
    const rows = await scoreRanker(open, rankerOf(req.ranker ?? ""), req.params ?? {}, users);
    const mean = (m: "objective" | "recall" | "ndcg" | "passRate" | "varietyFailRate") => bootstrapMean(rows.map((r) => r.metrics[view][m]), 0).mean;
    process.stdout.write(
      JSON.stringify({
        id: req.id,
        objective: mean("objective"),
        recall: mean("recall"),
        ndcg: mean("ndcg"),
        passRate: mean("passRate"),
        varietyFailRate: mean("varietyFailRate"),
        users: rows.length,
        errors: rows.filter((r) => r.error).length,
        tapeMisses: tmdb.tape.stats.misses - missesBefore,
        seconds: (Date.now() - started) / 1000,
      }) + "\n",
    );
  } catch (err) {
    process.stdout.write(JSON.stringify({ id: req.id, error: (err as Error).message }) + "\n");
  }
}
