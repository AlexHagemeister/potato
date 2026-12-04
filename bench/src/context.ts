// Opens one dataset for ranking: its users, its catalogue, the TMDB tape, and
// the title records the variety metrics read. Shared by fetch, eval and serve.

import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { join } from "node:path";
import { datasetMediaTypes, loadCatalogue, loadRankings, loadUsers, type Catalogue, type PreparedDataset } from "./data";
import { createBenchDeck } from "./deck";
import type { InfoLookup } from "./metrics";
import { REPO_ROOT, type Dataset } from "./paths";
import type { RankContext } from "./rankers";
import { infoFromRecord, openTmdb, type BenchTmdb, type TitleRecord } from "./tmdb";
import type { TapeMode } from "./tape";

export interface OpenDataset {
  prepared: PreparedDataset;
  /** Counts and head over every event, hidden ones included: for scoring, never passed to a ranker. */
  catalogue: Catalogue;
  ctx: RankContext;
  info: InfoLookup;
  /** Reloads the title records from the tape (after a fetch added some). */
  reloadInfo(): void;
}

export function openDataset(dataset: Dataset, tmdb: BenchTmdb): OpenDataset {
  const prepared = loadUsers(dataset);
  const catalogue = loadCatalogue(dataset);
  let records = tmdb.tape.allTitles() as Map<string, TitleRecord | null>;
  const collectionOf = (key: string) => records.get(key)?.collection;
  const deck = createBenchDeck(tmdb.client, collectionOf);
  const ctx: RankContext = {
    dataset,
    mediaTypes: datasetMediaTypes(dataset),
    known: (key) => catalogue.known.has(key),
    deck,
    tmdb,
    ease: loadRankings(`${dataset}.ease.json`),
  };
  return {
    prepared,
    catalogue,
    ctx,
    info: (key) => infoFromRecord(records.get(key)),
    reloadInfo() {
      records = tmdb.tape.allTitles() as Map<string, TitleRecord | null>;
    },
  };
}

/** The TMDB client for a mode. Record mode reads TMDB_API_READ_TOKEN from .env.local, and nothing else from it. */
export function openTmdbFor(mode: TapeMode): BenchTmdb {
  if (mode === "record" && !process.env.TMDB_API_READ_TOKEN) {
    const file = join(REPO_ROOT, ".env.local");
    if (existsSync(file)) {
      const token = parseEnv(readFileSync(file, "utf8")).TMDB_API_READ_TOKEN;
      if (token) process.env.TMDB_API_READ_TOKEN = token;
    }
  }
  return openTmdb(mode);
}
