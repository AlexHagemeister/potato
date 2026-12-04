// The prepared users and catalogues (written by bench/py/prepare.py).

import { readFileSync, existsSync } from "node:fs";
import { parseTitleKey } from "../../src/core/title-id";
import type { MediaType, TitleId } from "../../src/core/types";
import { dataPath, type Dataset } from "./paths";

/** One thing a user told the dataset, as a Potato row: Seen with a rating (0.5 to 10), or on the Watchlist. */
export interface Signal {
  /** Title key, "movie:603". */
  k: string;
  /** Datasets give seen and watchlist rows; real accounts (bench:accounts) also give passed and skipped. */
  s: "seen" | "watchlist" | "passed" | "skipped";
  r?: number;
  /** Epoch seconds, when the dataset has times. */
  t?: number;
}

export interface BenchUser {
  /** Bench-local id ("le0042"). Never a dataset username. */
  id: string;
  bucket: "10-20" | "20-50" | "50+";
  group: "tune" | "heldout";
  input: Signal[];
  /** Hidden positives: rated 8+ or added to the Watchlist. */
  targets: string[];
  /** Hidden against-signals: rated under 5. */
  against: string[];
}

export interface PreparedDataset {
  dataset: Dataset;
  split: string;
  users: BenchUser[];
}

export function loadUsers(dataset: Dataset): PreparedDataset {
  const file = dataPath("prepared", `${dataset}.users.json`);
  if (!existsSync(file)) throw new Error(`${file} is missing: run bun run bench:prepare first`);
  return JSON.parse(readFileSync(file, "utf8")) as PreparedDataset;
}

export interface Catalogue {
  /** Every title in the dataset, with its number of ratings (and Watchlist adds, for Trakt). */
  counts: Map<string, number>;
  /** The 10% most-rated titles: the "head" the long-tail recall leaves out. */
  head: Set<string>;
}

/** The share of the catalogue, by rating count, that counts as the popular head. */
export const HEAD_SHARE = 0.1;

export function loadCatalogue(dataset: Dataset): Catalogue {
  const raw = JSON.parse(readFileSync(dataPath("prepared", `${dataset}.catalogue.json`), "utf8")) as { items: Record<string, number> };
  const counts = new Map(Object.entries(raw.items));
  return { counts, head: headOf(counts, HEAD_SHARE) };
}

/** The top `share` of titles by count (ties broken by key, so the cut is stable). */
export function headOf(counts: ReadonlyMap<string, number>, share: number): Set<string> {
  const sorted = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  return new Set(sorted.slice(0, Math.ceil(sorted.length * share)).map(([k]) => k));
}

/** The media types a dataset covers. Movie-only datasets deal movie-only decks, or Popular would spend half its cards on series. */
export function datasetMediaTypes(dataset: Dataset): MediaType[] {
  return dataset === "trakt" ? ["movie", "tv"] : ["movie"];
}

export function idOf(key: string): TitleId {
  const id = parseTitleKey(key);
  if (!id) throw new Error(`bad title key ${key}`);
  return id;
}

/** Precomputed rankings (EASE), keyed by user id: the top titles, best first. */
export function loadRankings(file: string): Map<string, string[]> | null {
  const path = dataPath("prepared", file);
  if (!existsSync(path)) return null;
  const raw = JSON.parse(readFileSync(path, "utf8")) as { users: Record<string, string[]> };
  return new Map(Object.entries(raw.users));
}
