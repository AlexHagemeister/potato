// Integration checks for the title_facts table (issue 284), the reads the For You ranker makes, and the listed titles
// the nightly details warm-up reads (issue 206, src/core/lists/warm-details.ts), against the real tables.
//
// Runs only against potato_dev, never production:
//   bun run test:db:title-facts
// It reads the URL from .env.development.local alone, refuses any URL whose
// database is not potato_dev, and checks current_database() over the same
// connection before writing anything. Its title rows use TMDB ids no real
// title has (from 1,900,000,000), fetched long ago, so its deletes touch none
// of the table's other rows. It deletes them, and its throwaway test user,
// at the end.
//
// Not a *.test.ts file, so CI's `bun test` (which has no database) skips it.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import type { StoredFacts } from "../src/core/tmdb/facts";

const REQUIRED_DATABASE = "potato_dev";
const env = parseEnv(readFileSync(".env.development.local", "utf8"));
const url = env.DATABASE_URL;
if (!url) throw new Error(".env.development.local has no DATABASE_URL");
if (decodeURIComponent(new URL(url).pathname.replace(/^\//, "")) !== REQUIRED_DATABASE) {
  console.error(`Refusing to run: .env.development.local does not name "${REQUIRED_DATABASE}".`);
  process.exit(1);
}
process.env.DATABASE_URL = url;

const { getDb } = await import("../src/db/client");
const { titleFacts, users } = await import("../src/db/schema");
const library = await import("../src/core/library");
const { PostgresTitleFactsStore } = await import("../src/core/tmdb/postgres-facts-store");

const { listedTitles } = await import("../src/core/lists/warm-details");

const db = getDb();
const live = (await db.execute<{ name: string }>(sql`select current_database() as name`)).rows[0]?.name;
if (live !== REQUIRED_DATABASE) {
  console.error(`Refusing to run: connected to "${live}", not "${REQUIRED_DATABASE}".`);
  process.exit(1);
}
console.log(`Connected to ${live}.`);

const runId = randomUUID().slice(0, 8);
const U = { id: `itest-tf-${runId}`, email: `dev-test-tf-${runId}@example.com`, name: `Title facts ${runId}` };
const BASE = 1_900_000_000;
let nextId = BASE + Math.floor(Math.random() * 1_000_000) * 100;
type Ref = { mediaType: "movie" | "tv"; tmdbId: number };
const title = (mediaType: "movie" | "tv" = "movie"): Ref => ({ mediaType, tmdbId: ++nextId });
/** Long ago, so the store's age cutoffs reach only these test rows. */
const LONG_AGO = new Date("2001-01-01T00:00:00Z");
const day = (n: number) => new Date(LONG_AGO.getTime() + n * 24 * 60 * 60 * 1000);

const facts = (mediaType: "movie" | "tv", o: Partial<StoredFacts> = {}): StoredFacts => ({
  mediaType,
  genres: [18, 35],
  directors: [525],
  cast: [6193, 24045],
  writers: [527],
  keywords: [1701, 4565],
  language: "en",
  countries: ["US", "GB"],
  networks: mediaType === "tv" ? [49] : [],
  companies: [9996],
  collection: mediaType === "movie" ? 263 : null,
  imdbId: "tt1375666",
  ...o,
});

let checks = 0;
const check = (label: string) => console.log(`  ok ${++checks}: ${label}`);
function must<T>(result: { ok: true; value: T } | { ok: false; error: unknown }): T {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
  return result.value;
}

const store = new PostgresTitleFactsStore();
await db.insert(users).values([U]);
try {
  // 1. A row goes in and comes out as it went in. The same id under the other media type is another title.
  {
    const m = title("movie");
    const t: Ref = { mediaType: "tv", tmdbId: m.tmdbId };
    await store.putMany([
      { id: m, row: { facts: facts("movie"), fetchedAt: day(0) } },
      { id: t, row: { facts: facts("tv", { directors: [1], imdbId: null, language: null }), fetchedAt: day(1) } },
    ]);
    const got = await store.getMany([m, t, title()]);
    assert.equal(got.size, 2);
    assert.deepEqual(got.get(`movie:${m.tmdbId}`), { facts: facts("movie"), fetchedAt: day(0) });
    assert.deepEqual(got.get(`tv:${t.tmdbId}`)?.facts.directors, [1]);
    assert.equal(got.get(`tv:${t.tmdbId}`)?.facts.imdbId, null);
  }
  check("rows round-trip, keyed by (media type, TMDB id)");

  // 2. Writing a title again replaces its row; a batch naming a title twice keeps one.
  {
    const r = title();
    await store.putMany([{ id: r, row: { facts: facts("movie"), fetchedAt: day(0) } }]);
    await store.putMany([
      { id: r, row: { facts: facts("movie", { keywords: [1] }), fetchedAt: day(2) } },
      { id: r, row: { facts: facts("movie", { keywords: [2] }), fetchedAt: day(3) } },
    ]);
    const got = (await store.getMany([r])).get(`movie:${r.tmdbId}`);
    assert.deepEqual(got?.facts.keywords, [2]);
    assert.deepEqual(got?.fetchedAt, day(3));
  }
  check("an upsert replaces the row, and a batch with one title twice is one row");

  // 3. The upkeep's reads and deletes: rows by age, oldest first; unsorted ones go, sorted ones stay; sorted titles
  // with no row are found.
  {
    const sortedOld = title();
    const unsortedOld = title();
    const fresh = title();
    const noFacts = title("tv");
    must(await library.markSeen(U.id, sortedOld, { rating: 8, review: null }));
    must(await library.watchlistTitle(U.id, noFacts));
    await store.putMany([
      { id: sortedOld, row: { facts: facts("movie"), fetchedAt: day(10) } },
      { id: unsortedOld, row: { facts: facts("movie"), fetchedAt: day(11) } },
      { id: fresh, row: { facts: facts("movie"), fetchedAt: day(100) } },
    ]);
    const old = await store.fetchedBefore(day(50), 1000);
    const mine = old.filter((r) => r.tmdbId >= BASE).map((r) => r.tmdbId);
    assert.ok(mine.indexOf(sortedOld.tmdbId) >= 0 && mine.indexOf(sortedOld.tmdbId) < mine.indexOf(unsortedOld.tmdbId), "oldest first");
    assert.ok(!mine.includes(fresh.tmdbId));

    const deleted = await store.deleteUnsortedFetchedBefore(day(50));
    assert.ok(deleted >= 1);
    const after = await store.getMany([sortedOld, unsortedOld, fresh]);
    assert.ok(after.has(`movie:${sortedOld.tmdbId}`), "a sorted title's row stays for its refresh");
    assert.ok(!after.has(`movie:${unsortedOld.tmdbId}`));

    const missing = await store.sortedWithoutFacts(10_000);
    assert.ok(missing.some((r) => r.mediaType === "tv" && r.tmdbId === noFacts.tmdbId));
    assert.ok(!missing.some((r) => r.mediaType === "movie" && r.tmdbId === sortedOld.tmdbId));

    await store.deleteFetchedBefore(day(50));
    assert.ok(!(await store.getMany([sortedOld])).has(`movie:${sortedOld.tmdbId}`), "past the cap goes, sorted or not");
    assert.ok((await store.getMany([fresh])).has(`movie:${fresh.tmdbId}`));
  }
  check("the upkeep's age reads and deletes keep sorted titles until the cap, and find sorted titles with no row");

  // 4. The ranker's read of the user's rows: status, rating, and when each changed.
  {
    const rows = must(await library.getUserTasteRows(U.id));
    const seen = rows.find((r) => r.status === "seen");
    assert.equal(seen?.rating, 8);
    assert.ok(seen?.updatedAt instanceof Date);
    const wl = rows.find((r) => r.status === "watchlist");
    assert.equal(wl?.rating, null);
  }
  check("getUserTasteRows reads status, rating, and when the row changed");

  // 5. The titles the nightly warm-up of cached details reads (issue 206): Watchlist, Passed and Seen, not Skipped,
  // each title once under its full key, the most recently changed first.
  {
    const watch = title("tv");
    const pass = title();
    const seen = title();
    const skip = title();
    const twin: Ref = { mediaType: "movie", tmdbId: watch.tmdbId };
    must(await library.watchlistTitle(U.id, watch));
    must(await library.passTitle(U.id, pass));
    must(await library.markSeen(U.id, seen, { rating: 7, review: null }));
    must(await library.skipTitle(U.id, skip));
    must(await library.watchlistTitle(U.id, twin));
    const keys = (await listedTitles()).map((r) => `${r.mediaType}:${r.tmdbId}`);
    const at = [twin, seen, pass, watch].map((r) => keys.indexOf(`${r.mediaType}:${r.tmdbId}`));
    assert.ok(at.every((i) => i >= 0), "every listed title is there");
    assert.deepEqual([...at].sort((a, b) => a - b), at, "most recently changed first");
    assert.ok(!keys.includes(`movie:${skip.tmdbId}`), "a skipped title is on no list");
    assert.equal(new Set(keys).size, keys.length, "each title once");
  }
  check("the details warm-up reads every listed title once, newest change first, and no skipped one");

  // 6. The database's own refusals.
  {
    const insert = (o: Record<string, unknown>) =>
      db.insert(titleFacts).values({
        mediaType: "movie",
        tmdbId: ++nextId,
        genres: [],
        directors: [],
        castIds: [],
        writers: [],
        keywords: [],
        countries: [],
        networks: [],
        companies: [],
        fetchedAt: LONG_AGO,
        ...o,
      } as typeof titleFacts.$inferInsert);
    await assert.rejects(insert({ mediaType: "person" }));
    await assert.rejects(insert({ tmdbId: 0 }));
    await assert.rejects(insert({ fetchedAt: null }));
  }
  check("the table refuses an unknown media type, a TMDB id under 1, and a row with no fetch time");
} finally {
  await db.delete(users).where(eq(users.id, U.id));
  await db.delete(titleFacts).where(and(gte(titleFacts.tmdbId, BASE), inArray(titleFacts.mediaType, ["movie", "tv"])));
  const left = await db.select({ id: titleFacts.tmdbId }).from(titleFacts).where(gte(titleFacts.tmdbId, BASE));
  assert.equal(left.length, 0, "test title_facts rows left behind");
  console.log("Cleaned up the test user, its title rows, and the test title_facts rows.");
}
console.log(`All ${checks} title facts checks passed.`);
