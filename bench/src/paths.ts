// Where the bench keeps its data: outside the repo, always. Datasets, the users
// prepared from them, TMDB fixtures and results all live here, so nothing
// derived from a dataset or from TMDB can be committed.

import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, isAbsolute } from "node:path";

export const REPO_ROOT = resolve(dirname(new URL(import.meta.url).pathname), "..", "..");

/** The bench data directory: POTATO_BENCH_DATA, or ~/potato-bench-data. Refuses one inside the repo. */
export function dataDir(): string {
  const raw = process.env.POTATO_BENCH_DATA || join(homedir(), "potato-bench-data");
  const dir = resolve(raw.replace(/^~(?=$|\/)/, homedir()));
  const rel = relative(REPO_ROOT, dir);
  if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) {
    throw new Error(`Refusing: the bench data directory ${dir} is inside the repo. Use a directory outside it.`);
  }
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function dataPath(...parts: string[]): string {
  const p = join(dataDir(), ...parts);
  mkdirSync(dirname(p), { recursive: true });
  return p;
}

export const DATASETS = ["letterboxd", "movielens", "trakt"] as const;
export type Dataset = (typeof DATASETS)[number];

export function isDataset(s: string): s is Dataset {
  return (DATASETS as readonly string[]).includes(s);
}
