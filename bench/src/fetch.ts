// bench:fetch: records the TMDB answers the bench replays offline.
//
//   bun run bench:fetch [phase ...] [--datasets=letterboxd,trakt] [--dry] [--profile-cap=N]
//
// Phases (default: decks titles):
//   decks     Runs today's For You and Popular through the app's deck service for every prepared user and deal,
//             recording every list page they read, plus pages 1-3 of TMDB recommendations for each user's top 5
//             rated titles (under every deal's tie-break).
//   titles    A compact record (genres, collection, people, keywords, companies) of every title the rankers deal,
//             for the variety metrics.
//   profile   Records and recommendations pages 1-3 for users' input titles (at most --profile-cap per user, the
//             highest-rated first): what a taste profile and signed votes over every sorted title will read.
//   discover  Discover pages by each user's most frequent people, keywords, networks and companies among their
//             liked inputs (needs profile first), and the combined credits of their most frequent people.
//   foryou    Everything the new For You reads (bench/src/rankers/for-you.ts): every input title's record, page 1
//             of each voter's recommendations, the planned discover and credits lookups, the shortlist's records.
//
// Resumable: anything already on the tape is not asked again. --dry counts what is missing without asking TMDB.

import { mapWithConcurrency } from "../../src/core/concurrency";
import type { TitleId } from "../../src/core/types";
import { formatTitleKey } from "../../src/core/title-id";
import { openDataset, openTmdbFor } from "./context";
import { idOf, rankerView, type BenchUser } from "./data";
import { DEALS, FOR_YOU_SEEDS, topRatedSeen } from "./deck";
import { DATASETS, isDataset, type Dataset } from "./paths";
import { asDeal, forYouToday, popular, type RankContext } from "./rankers";
import { buildPath } from "../../src/core/tmdb/http";
import { TMDB_LANGUAGE } from "../../src/core/tmdb/constants";
import { discoverBy, personCredits, titleRecord, type DiscoverBy, type TitleRecord } from "./tmdb";
import { prepare as prepareForYou } from "./rankers/for-you";

const args = process.argv.slice(2);
const flag = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const dry = args.includes("--dry");
const phases = args.filter((a) => !a.startsWith("--"));
const want = phases.length ? phases : ["decks", "titles"];
const datasets: Dataset[] = (flag("datasets")?.split(",") ?? [...DATASETS]).filter(isDataset);
const profileCap = Number(flag("profile-cap") ?? 60);
const USER_CONCURRENCY = 16;

const tmdb = openTmdbFor(dry ? "replay" : "record");
const started = Date.now();
const progress = (label: string, done: number, total: number) => {
  if (done % 50 === 0 || done === total) {
    const s = tmdb.tape.stats;
    console.log(`  ${label} ${done}/${total}  recorded ${s.recorded}  on tape ${s.hits}  missing ${s.misses}  429s ${s.rateLimited}  ${((Date.now() - started) / 1000).toFixed(0)}s`);
  }
};

/** Pages 1-3 of a title's recommendations, through the tape. In a dry run a miss is counted, not fetched. */
/**
 * Records a seed's recommendation pages 1 to 3 (to its last page). The client runs with retries off, so a failed
 * page is tried again here (three tries, a growing pause) and then logged with the error and left: one bad page
 * never abandons the rest of a user's recording. Returns the number of pages that failed for good.
 */
async function recommendationPages(id: TitleId, who: string): Promise<number> {
  let failed = 0;
  for (let page = 1; page <= 3; page++) {
    let last: number | null = null;
    let error = "";
    for (let attempt = 1; attempt <= (dry ? 1 : 3) && last === null; attempt++) {
      try {
        last = (await tmdb.client.recommendations(id, {}, page)).totalPages;
      } catch (err) {
        error = (err as Error).message;
        if (!dry && attempt < 3) await new Promise((r) => setTimeout(r, 1000 * attempt));
      }
    }
    if (last === null) {
      failed++;
      if (!dry) console.warn(`  ${who}: recommendations for ${formatTitleKey(id)} page ${page} failed after 3 tries: ${error}`);
      break;
    }
    if (page >= last) break;
  }
  return failed;
}

function seedTitles(user: BenchUser, ctx: RankContext): TitleId[] {
  const out = new Map<string, TitleId>();
  for (let d = 0; d < DEALS; d++) for (const id of topRatedSeen(user, ctx.mediaTypes, FOR_YOU_SEEDS, d)) out.set(formatTitleKey(id), id);
  return [...out.values()];
}

let missingTitles = 0;
async function record(id: TitleId): Promise<TitleRecord | null | undefined> {
  const r = await titleRecord(tmdb, id, dry ? "replay" : "record");
  if (r === undefined) missingTitles++;
  return r;
}

for (const dataset of datasets) {
  let open;
  try {
    open = openDataset(dataset, tmdb);
  } catch (err) {
    console.log(`[${dataset}] skipped: ${(err as Error).message}`);
    continue;
  }
  const { prepared, ctx } = open;
  const users = prepared.users;
  console.log(`[${dataset}] ${users.length} users`);

  if (want.includes("decks")) {
    let done = 0;
    let failed = 0;
    let failedPages = 0;
    await mapWithConcurrency(users, USER_CONCURRENCY, async (user) => {
      // Each page and each deal is tried on its own: one failure is logged and the rest of the user still records.
      // Await first, then add: `failedPages += await ...` reads the total before the await, so concurrent users
      // would overwrite each other's counts.
      for (const id of seedTitles(user, ctx)) {
        const n = await recommendationPages(id, user.id);
        failedPages += n;
      }
      let userFailed = false;
      for (let d = 0; d < DEALS; d++) {
        for (const r of [forYouToday, popular]) {
          try {
            await r.rank(rankerView(user), ctx, {}, d);
          } catch (err) {
            userFailed = true;
            if (!dry) console.warn(`  ${user.id}: ${r.name} deal ${d} failed: ${(err as Error).message}`);
          }
        }
      }
      if (userFailed) failed++;
      progress("decks", ++done, users.length);
    });
    console.log(
      `[${dataset}] decks: ${failed} users with a failed deal, ${failedPages} recommendation pages failed after retries${dry ? " (dry run: a miss fails the deal)" : ""}`,
    );
  }

  if (want.includes("titles")) {
    // Every title any ranker deals (replayed from the tape).
    const keys = new Set<string>();
    const deals = await mapWithConcurrency(users, USER_CONCURRENCY, async (user) => {
      const out: string[] = [];
      for (const r of [forYouToday, popular]) {
        for (let d = 0; d < r.deals; d++) {
          try {
            const deal = await r.rank(rankerView(user), ctx, {}, d);
            out.push(...deal.dealt, ...deal.inCatalogue);
          } catch {
            // a deal not on the tape yet: run the decks phase
          }
        }
      }
      if (ctx.ease) {
        const deal = asDeal(ctx.ease.get(user.id) ?? [], ctx);
        out.push(...deal.dealt, ...deal.inCatalogue);
      }
      return out;
    });
    for (const list of deals) for (const k of list) keys.add(k);
    const todo = [...keys].filter((k) => tmdb.tape.getTitle(k) === undefined);
    console.log(`[${dataset}] titles: ${keys.size} titles, ${todo.length} without a record`);
    if (!dry) {
      let done = 0;
      await mapWithConcurrency(todo, 6, async (k) => {
        await record(idOf(k));
        progress("titles", ++done, todo.length);
      });
    }
  }

  if (want.includes("profile")) {
    const keys = new Set<string>();
    for (const user of users) {
      const ranked = [...user.input].sort((a, b) => (b.r ?? 8.5) - (a.r ?? 8.5) || (b.t ?? 0) - (a.t ?? 0));
      for (const s of ranked.slice(0, profileCap)) keys.add(s.k);
    }
    const todoRecords = [...keys].filter((k) => tmdb.tape.getTitle(k) === undefined);
    console.log(`[${dataset}] profile: ${keys.size} input titles (cap ${profileCap} per user), ${todoRecords.length} without a record`);
    if (dry) {
      let pages = 0;
      for (const k of keys) {
        const id = idOf(k);
        if (!tmdb.tape.get(buildPath(`/${id.mediaType}/${id.tmdbId}/recommendations`, { language: TMDB_LANGUAGE, page: 1 }))) pages++;
      }
      console.log(`  about ${todoRecords.length} record requests and ${pages} to ${pages * 3} recommendation pages to fetch`);
    } else {
      let done = 0;
      await mapWithConcurrency([...keys], 6, async (k) => {
        await record(idOf(k));
        await recommendationPages(idOf(k), "profile");
        progress("profile", ++done, keys.size);
      });
    }
  }

  if (want.includes("discover")) {
    const queries = new Map<string, { mediaType: "movie" | "tv"; by: DiscoverBy } | { person: number }>();
    for (const user of users) {
      const liked = user.input.filter((s) => s.s === "watchlist" || (s.r ?? 0) >= 8);
      const recs = liked.map((s) => tmdb.tape.getTitle(s.k) as TitleRecord | null | undefined).filter((r): r is TitleRecord => !!r);
      const top = (pick: (r: TitleRecord) => number[], n: number) => {
        const c = new Map<number, number>();
        for (const r of recs) for (const x of new Set(pick(r))) c.set(x, (c.get(x) ?? 0) + 1);
        return [...c].filter(([, v]) => v >= 2).sort((a, b) => b[1] - a[1]).slice(0, n).map(([x]) => x);
      };
      for (const mt of ctx.mediaTypes) {
        const ofType = (pick: (r: TitleRecord) => number[]) => (r: TitleRecord) => (r.mediaType === mt ? pick(r) : []);
        if (mt === "movie") {
          for (const id of top(ofType((r) => r.cast), 3)) queries.set(`movie|person|${id}`, { mediaType: mt, by: { kind: "person", id } });
          for (const id of top(ofType((r) => r.directors), 2)) queries.set(`movie|crew|${id}`, { mediaType: mt, by: { kind: "crew", id } });
          for (const id of top(ofType((r) => r.companies), 1)) queries.set(`movie|company|${id}`, { mediaType: mt, by: { kind: "company", id } });
        } else {
          for (const id of top(ofType((r) => r.networks), 2)) queries.set(`tv|network|${id}`, { mediaType: mt, by: { kind: "network", id } });
          for (const id of top(ofType((r) => [...r.cast.slice(0, 5), ...r.directors]), 2)) queries.set(`person|${id}`, { person: id });
        }
        for (const id of top(ofType((r) => r.keywords), 3)) queries.set(`${mt}|keyword|${id}`, { mediaType: mt, by: { kind: "keyword", id } });
      }
    }
    console.log(`[${dataset}] discover: ${queries.size} distinct queries (page 1 each)`);
    if (!dry) {
      let done = 0;
      await mapWithConcurrency([...queries.values()], 6, async (q) => {
        try {
          if ("person" in q) await personCredits(tmdb, q.person);
          else await discoverBy(tmdb, q.mediaType, q.by, 1);
        } catch (err) {
          console.warn(`  discover failed: ${(err as Error).message}`);
        }
        progress("discover", ++done, queries.size);
      });
    }
  }

  if (want.includes("foryou")) {
    // What the new For You reads (bench/src/rankers/for-you.ts), with and without discover: every input title's
    // record, page 1 of each voter's recommendations, the planned discover and credits lookups, and the shortlist's
    // records. Fixed by the user and PLAN_PARAMS, so one pass covers every tuning trial.
    let done = 0;
    let missing = 0;
    await mapWithConcurrency(users, dry ? 16 : 6, async (user) => {
      for (const useDiscover of [true, false]) {
        const p = await prepareForYou({ tmdb, mode: dry ? "replay" : "record" }, rankerView(user), ctx, useDiscover);
        missing += p.misses;
      }
      progress("foryou", ++done, users.length);
    });
    console.log(`[${dataset}] foryou: ${users.length} users, ${missing} requests ${dry ? "missing from the tape" : "failed"}`);
  }
}

if (missingTitles > 0) console.log(`${missingTitles} title records missing`);
const s = tmdb.tape.stats;
console.log(`done in ${((Date.now() - started) / 1000).toFixed(0)}s: recorded ${s.recorded}, already on tape ${s.hits}, missing ${s.misses}, 429s ${s.rateLimited}`);
