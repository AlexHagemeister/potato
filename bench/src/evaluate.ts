// Scores rankers on prepared users, offline. Shared by bench:eval (every ranker, a report) and bench:serve (one
// ranker and params at a time, for the tuner).

import type { BenchUser } from "./data";
import { averageDeals, bootstrapMean, coverage, scoreUser, type Estimate, type MetricName } from "./metrics";
import type { OpenDataset } from "./context";
import type { Params, Ranker } from "./rankers";
import { mapWithConcurrency } from "../../src/core/concurrency";

export const VIEWS = ["dealt", "catalogue"] as const;
export type View = (typeof VIEWS)[number];

export interface UserRow {
  userId: string;
  group: BenchUser["group"];
  bucket: BenchUser["bucket"];
  /** Input signals the user has (the profile size). */
  inputSize: number;
  metrics: Record<View, Record<MetricName, number | null>>;
  /** The first deal's deck in each view, for coverage. */
  decks: Record<View, string[]>;
  error?: string;
}

/** Every user's metrics for one ranker and params. A user whose deal fails is kept, with the error, and scores nothing. */
export async function scoreRanker(
  open: OpenDataset,
  ranker: Ranker,
  params: Params,
  users: readonly BenchUser[],
  concurrency = 8,
): Promise<UserRow[]> {
  const { ctx, info } = open;
  const head = ctx.catalogue.head;
  return mapWithConcurrency(users, concurrency, async (user) => {
    const targets = new Set(user.targets);
    const against = new Set(user.against);
    const per: Record<View, ReturnType<typeof scoreUser>[]> = { dealt: [], catalogue: [] };
    const decks: Record<View, string[]> = { dealt: [], catalogue: [] };
    let error: string | undefined;
    for (let d = 0; d < ranker.deals; d++) {
      try {
        const deal = await ranker.rank(user, ctx, params, d);
        per.dealt.push(scoreUser(deal.dealt, targets, against, head, info));
        per.catalogue.push(scoreUser(deal.inCatalogue, targets, against, head, info));
        if (d === 0) {
          decks.dealt = deal.dealt;
          decks.catalogue = deal.inCatalogue;
        }
      } catch (err) {
        error = (err as Error).message;
        per.dealt.push(scoreUser([], targets, against, head, info));
        per.catalogue.push(scoreUser([], targets, against, head, info));
      }
    }
    return {
      userId: user.id,
      group: user.group,
      bucket: user.bucket,
      inputSize: user.input.length,
      metrics: { dealt: averageDeals(per.dealt), catalogue: averageDeals(per.catalogue) },
      decks,
      error,
    };
  });
}

export const REPORTED: MetricName[] = [
  "recall",
  "ndcg",
  "passRate",
  "tailRecall",
  "maxCollectionShare",
  "maxGenreShare",
  "ild",
  "meanLogPop",
  "headShare",
  "infoShare",
  "varietyFailRate",
  "dealt",
  "objective",
];

export interface Summary {
  users: number;
  errors: number;
  metrics: Partial<Record<MetricName, Estimate>>;
  coverage: { distinct: number; share: number };
}

export function summarize(rows: readonly UserRow[], view: View, catalogueSize: number): Summary {
  const metrics: Partial<Record<MetricName, Estimate>> = {};
  for (const m of REPORTED) metrics[m] = bootstrapMean(rows.map((r) => r.metrics[view][m]));
  return {
    users: rows.length,
    errors: rows.filter((r) => r.error).length,
    metrics,
    coverage: coverage(rows.map((r) => r.decks[view]), catalogueSize),
  };
}
