// The rankers the bench scores. A ranker is a function from one user (their
// id and input signals only: `RankerUser`), a context, and a params object to
// a deck: the titles it would deal, best first. Neither the user nor the
// context carries a hidden title or a count that includes one, so a ranker
// cannot read its own answers. Adding a ranker is adding an entry here;
// `bench:eval` and the tuning server (`bench:serve`) pick it up by name.

import type { MediaType } from "../../../src/core/types";
import { formatTitleKey } from "../../../src/core/title-id";
import type { RankerUser } from "../data";

import { DEALS, FOR_YOU_SEEDS, topRatedSeen, type Deal, type createBenchDeck } from "../deck";
import type { Dataset } from "../paths";
import type { BenchTmdb } from "../tmdb";
import { FOR_YOU_RANKERS } from "./for-you";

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

const inCatalogue = (ctx: RankContext) => ctx.known;

/** A ranked list as both views: the first 20, and the first 20 the dataset knows. */
export function asDeal(ranked: readonly string[], ctx: RankContext): Deal {
  const known = inCatalogue(ctx);
  return { dealt: ranked.slice(0, 20), inCatalogue: ranked.filter(known).slice(0, 20) };
}

export const forYouToday: Ranker = {
  name: "for_you_today",
  about: "Today's For You: the app's deck service, top 5 rated seeds, TMDB recommendations, seeded shuffle",
  deals: DEALS,
  rank: (user, ctx, _params, deal) => ctx.deck.dealDeck(user, "for_you", ctx.mediaTypes, deal, inCatalogue(ctx)),
};

export const popular: Ranker = {
  name: "popular",
  about: "Today's Popular: the app's deck service, TMDB discover by popularity, seeded shuffle",
  deals: DEALS,
  rank: (user, ctx, _params, deal) => ctx.deck.dealDeck(user, "popular", ctx.mediaTypes, deal, inCatalogue(ctx)),
};

export const ease: Ranker = {
  name: "ease",
  about: "Ceiling: EASE (Steck 2019) on the dataset's own ratings only, offline only, never shipped",
  deals: 1,
  async rank(user, ctx) {
    if (!ctx.ease) throw new Error(`no EASE rankings for ${ctx.dataset}: run bun run bench:ease`);
    return asDeal(ctx.ease.get(user.id) ?? [], ctx);
  },
};

/**
 * A stand-in with tunable params, to prove the tuning loop end to end. Not a For You candidate. It reads the same
 * TMDB recommendation pages today's For You reads (the user's top 5 rated titles, pages 1 to 3, unshuffled) and
 * scores each recommended title by `decay` to the power of its place in each seed's list, summed over seeds,
 * plus `popWeight` times its log popularity.
 */
export const dummy: Ranker = {
  name: "dummy",
  about: "Tuning-loop stand-in: votes over the For You seeds' recommendation lists, with a popularity weight",
  deals: 1,
  async rank(user, ctx, params) {
    const decay = params.decay ?? 0.95;
    const popWeight = params.popWeight ?? 0;
    const seen = new Set(user.input.map((s) => s.k));
    const score = new Map<string, number>();
    const pop = new Map<string, number>();
    for (const seed of topRatedSeen(user, ctx.mediaTypes, FOR_YOU_SEEDS, 0)) {
      let place = 0;
      for (let page = 1, last = 3; page <= last; page++) {
        let results;
        try {
          const list = await ctx.tmdb.client.recommendations(seed, {}, page);
          results = list.results;
          last = Math.min(last, list.totalPages);
        } catch {
          break; // not on the tape: the list ends here for this ranker
        }
        for (const t of results) {
          const key = formatTitleKey(t);
          if (seen.has(key) || !ctx.mediaTypes.includes(t.mediaType)) continue;
          score.set(key, (score.get(key) ?? 0) + Math.pow(decay, place++));
          pop.set(key, Math.log1p(Math.max(0, t.popularity)));
        }
      }
    }
    const ranked = [...score.keys()].sort(
      (a, b) => score.get(b)! + popWeight * pop.get(b)! - (score.get(a)! + popWeight * pop.get(a)!) || (a < b ? -1 : 1),
    );
    return asDeal(ranked, ctx);
  },
};

export const RANKERS: Record<string, Ranker> = Object.fromEntries([forYouToday, popular, ease, dummy, ...FOR_YOU_RANKERS].map((r) => [r.name, r]));

/** The rankers bench:eval scores by default (the dummy is for the tuning loop only). */
export const BASELINES = ["for_you_today", "popular", "ease"];

export function rankerOf(name: string): Ranker {
  const r = RANKERS[name];
  if (!r) throw new Error(`unknown ranker ${name}; known: ${Object.keys(RANKERS).join(", ")}`);
  return r;
}

