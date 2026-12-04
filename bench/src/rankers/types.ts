// What every ranker shares: its context, its params, and the two views of a deal. In its own module so a ranker
// file (for-you.ts) can use it without importing index.ts, which imports every ranker (an import cycle).

import type { MediaType } from "../../../src/core/types";
import type { RankerUser } from "../data";
import type { Deal, createBenchDeck } from "../deck";
import type { Dataset } from "../paths";
import type { BenchTmdb } from "../tmdb";

export interface RankContext {
  dataset: Dataset;
  mediaTypes: MediaType[];
  /** Whether the dataset held a title at its cutoff (what the catalogue view keeps). No counts: they include hidden events. */
  known: (key: string) => boolean;
  deck: ReturnType<typeof createBenchDeck>;
  tmdb: BenchTmdb;
  /** EASE's precomputed top titles per user, or null when ease.py has not run for this dataset. */
  ease: Map<string, string[]> | null;
}

export type Params = Record<string, number>;

export interface Ranker {
  name: string;
  /** What it is, for the results table. */
  about: string;
  /** Deals per user. A shuffled ranker is scored on the average over several. */
  deals: number;
  rank(user: RankerUser, ctx: RankContext, params: Params, deal: number): Promise<Deal>;
}

/** A ranked list as both views: the first 20, and the first 20 the dataset knows. */
export function asDeal(ranked: readonly string[], ctx: RankContext): Deal {
  return { dealt: ranked.slice(0, 20), inCatalogue: ranked.filter(ctx.known).slice(0, 20) };
}
