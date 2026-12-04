// Today's For You, Popular and the new For You (issue 284), scored on real accounts with the same hide-and-find split.
//
//   bun run bench:accounts         -> potato_dev (reads .env.development.local)
//   bun run bench:accounts:prod    -> neondb, PRODUCTION (reads .env.local)
//
// Read only, in the pattern of scripts/feedback.ts: it reads exactly one env file, refuses unless the database that
// file names is the one the target expects, and runs one READ ONLY transaction that first checks
// current_database(). It reads title_status rows (no names, emails or reviews) into memory and never writes to the
// database. TMDB answers come through the bench's tape outside the repo, never the app's tmdb_cache.
//
// Per account: the most recent 20% of its positives (Seen 8+, Watchlist) and of its ratings under 5 are hidden
// (by when the row last changed), and the rest is its input. Accounts whose input has fewer than 10 ratings are
// skipped, since For You is locked for them. Output goes to the terminal only, as account 1, 2, ... in a shuffled
// order: never an email, a name or an id. Paste only the aggregates anywhere else.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { neon } from "@neondatabase/serverless";
import { TARGETS } from "../../scripts/flags-kit";
import { rankerView, type BenchUser, type Signal } from "./data";
import { createBenchDeck, DEALS } from "./deck";
import { averageDeals, bootstrapMean, pairedDifference, rng, scoreUser, type TitleInfo } from "./metrics";
import { REPO_ROOT } from "./paths";
import { infoFromRecord, openTmdb, titleRecord, type TitleRecord } from "./tmdb";
import { idOf } from "./data";
import { FOR_YOU_PARAMS, rankForYou } from "../../src/core/for-you";
import { prepare as prepareForYou } from "./rankers/for-you";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const targetName = process.argv[2];
if (targetName !== "dev" && targetName !== "prod") fail("Usage: bun bench/src/accounts.ts dev|prod");
const target = TARGETS[targetName];
const envPath = join(REPO_ROOT, target.envFile);
if (!existsSync(envPath)) fail(`Missing ${target.envFile}. It should hold the ${target.database} connection strings.`);
const env = parseEnv(readFileSync(envPath, "utf8"));
const url = env.DATABASE_URL;
if (!url) fail(`${target.envFile} has no DATABASE_URL.`);
let urlDatabase: string;
try {
  urlDatabase = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
} catch {
  fail(`${target.envFile} has a DATABASE_URL that is not a URL.`);
}
if (urlDatabase !== target.database) fail(`Refusing to run: ${target.envFile} does not name the database "${target.database}".`);

const sql = neon(url);
const [dbName, rows] = (await sql.transaction(
  [
    sql`select current_database() as name`,
    sql`select user_id, media_type, tmdb_id, status, rating, updated_at from title_status`,
  ],
  { readOnly: true },
)) as [{ name: string }[], { user_id: string; media_type: string; tmdb_id: number; status: string; rating: string | number | null; updated_at: string | Date }[]];
if (dbName[0]?.name !== target.database) fail(`Refusing to run: connected to "${dbName[0]?.name ?? "(none)"}", not "${target.database}".`);
console.log(`Target: ${target.label} (database ${dbName[0].name}), ${rows.length} title rows read, read only`);

// TMDB through the bench tape (record mode, so titles new to the tape are fetched). The token comes from .env.local.
if (!process.env.TMDB_API_READ_TOKEN) {
  const token = parseEnv(readFileSync(join(REPO_ROOT, ".env.local"), "utf8")).TMDB_API_READ_TOKEN;
  if (token) process.env.TMDB_API_READ_TOKEN = token;
}
const tmdb = openTmdb("record");

const HIDE_SHARE = 0.2;
const byUser = new Map<string, Signal[]>();
for (const r of rows) {
  const s: Signal = {
    k: `${r.media_type}:${r.tmdb_id}`,
    s: r.status as Signal["s"],
    t: Math.floor(new Date(r.updated_at).getTime() / 1000),
  };
  if (r.rating !== null) s.r = Number(r.rating);
  const list = byUser.get(r.user_id) ?? [];
  list.push(s);
  byUser.set(r.user_id, list);
}

// Accounts in a shuffled order, so "account 1" says nothing about who signed up first.
const order = rng(284);
const accounts = [...byUser.values()].map((v) => ({ v, o: order() })).sort((a, b) => a.o - b.o).map(({ v }) => v);

const users: BenchUser[] = [];
let skipped = 0;
for (const signals of accounts) {
  const newestFirst = [...signals].sort((a, b) => (b.t ?? 0) - (a.t ?? 0));
  const positives = newestFirst.filter((s) => s.s === "watchlist" || (s.s === "seen" && (s.r ?? 0) >= 8));
  const against = newestFirst.filter((s) => s.s === "seen" && (s.r ?? 10) < 5);
  const hidePos = positives.slice(0, Math.max(1, Math.round(positives.length * HIDE_SHARE)));
  const hideAg = against.slice(0, Math.round(against.length * HIDE_SHARE));
  const hidden = new Set([...hidePos, ...hideAg].map((s) => s.k));
  const input = signals.filter((s) => !hidden.has(s.k));
  const rated = input.filter((s) => s.s === "seen" && typeof s.r === "number").length;
  if (positives.length < 2 || rated < 10) {
    skipped++;
    continue;
  }
  const n = input.length;
  users.push({
    id: `account${users.length + 1}`,
    bucket: n < 20 ? "10-20" : n < 50 ? "20-50" : "50+",
    group: "heldout",
    input,
    targets: hidePos.map((s) => s.k),
    against: hideAg.map((s) => s.k),
  });
}
console.log(`${users.length} accounts scored, ${skipped} skipped (fewer than 10 ratings left after hiding, or under 2 positives)\n`);

const records = new Map<string, TitleRecord | null | undefined>();
const info = (k: string): TitleInfo | undefined => infoFromRecord(records.get(k));
const deck = createBenchDeck(tmdb.client, (k) => records.get(k)?.collection);
const results: { fy: number; pop: number; neu: number; fyPass: number | null; popPass: number | null; neuPass: number | null; inputSize: number }[] = [];

for (const user of users) {
  const scores: Record<"for_you" | "popular", ReturnType<typeof averageDeals>> = {} as never;
  for (const mode of ["for_you", "popular"] as const) {
    const per = [];
    for (let d = 0; d < DEALS; d++) {
      const deal = await deck.dealDeck(rankerView(user), mode, ["movie", "tv"], d, () => true);
      for (const k of deal.dealt) if (!records.has(k)) records.set(k, await titleRecord(tmdb, idOf(k), "record"));
      per.push(scoreUser(deal.dealt, new Set(user.targets), new Set(user.against), new Set(), info));
    }
    scores[mode] = averageDeals(per);
  }
  // The new For You (src/core/for-you) at its tuned settings, fed through the tape in record mode.
  const prep = await prepareForYou({ tmdb, mode: "record" }, rankerView(user), { mediaTypes: ["movie", "tv"] }, true);
  const perNew = [];
  for (let d = 0; d < DEALS; d++) {
    const dealt = rankForYou(prep.input, FOR_YOU_PARAMS, `${user.id}d${d}`).order.slice(0, 20);
    for (const k of dealt) if (!records.has(k)) records.set(k, await titleRecord(tmdb, idOf(k), "record"));
    perNew.push(scoreUser(dealt, new Set(user.targets), new Set(user.against), new Set(), info));
  }
  const neu = averageDeals(perNew);
  const fy = scores.for_you;
  const pop = scores.popular;
  results.push({ fy: fy.recall ?? 0, pop: pop.recall ?? 0, neu: neu.recall ?? 0, fyPass: fy.passRate, popPass: pop.passRate, neuPass: neu.passRate, inputSize: user.input.length });
  console.log(
    `${user.id}: input ${user.input.length}, hidden ${user.targets.length} positives and ${user.against.length} against | For You recall@20 ${pct(fy.recall)}, pass ${pct(fy.passRate)} | Popular recall@20 ${pct(pop.recall)}, pass ${pct(pop.passRate)} | new For You recall@20 ${pct(neu.recall)}, pass ${pct(neu.passRate)}`,
  );
}

function pct(x: number | null | undefined): string {
  return x === null || x === undefined ? "n/a" : `${(x * 100).toFixed(1)}%`;
}

if (results.length) {
  const fy = bootstrapMean(results.map((r) => r.fy));
  const pop = bootstrapMean(results.map((r) => r.pop));
  const d = pairedDifference(results.map((r) => r.fy), results.map((r) => r.pop)).diff;
  console.log(`\nAggregate over ${results.length} accounts (safe to share):`);
  console.log(`  For You recall@20 ${pct(fy.mean)} [${pct(fy.lo)}, ${pct(fy.hi)}], pass rate ${pct(bootstrapMean(results.map((r) => r.fyPass)).mean)}`);
  console.log(`  Popular recall@20 ${pct(pop.mean)} [${pct(pop.lo)}, ${pct(pop.hi)}], pass rate ${pct(bootstrapMean(results.map((r) => r.popPass)).mean)}`);
  console.log(`  For You minus Popular: ${(d.mean * 100).toFixed(1)} pts [${(d.lo * 100).toFixed(1)}, ${(d.hi * 100).toFixed(1)}]`);
  const neu = bootstrapMean(results.map((r) => r.neu));
  const span = (e: { mean: number; lo: number; hi: number }) => `${(e.mean * 100).toFixed(1)} pts [${(e.lo * 100).toFixed(1)}, ${(e.hi * 100).toFixed(1)}]`;
  console.log(`  New For You recall@20 ${pct(neu.mean)} [${pct(neu.lo)}, ${pct(neu.hi)}], pass rate ${pct(bootstrapMean(results.map((r) => r.neuPass)).mean)}`);
  console.log(`  New minus today's For You: ${span(pairedDifference(results.map((r) => r.neu), results.map((r) => r.fy)).diff)}`);
  console.log(`  New minus Popular: ${span(pairedDifference(results.map((r) => r.neu), results.map((r) => r.pop)).diff)}`);
  const sizes = results.map((r) => r.inputSize).sort((a, b) => a - b);
  console.log(`  Input size: median ${sizes[sizes.length >> 1]}`);
}
