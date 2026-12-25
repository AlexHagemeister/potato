// A real Postgres for `bun test`, inside the test process (PGlite: Postgres
// compiled to WebAssembly, in memory), with the migrations in drizzle/
// applied. Rules that live in SQL are tested against the SQL itself, in CI
// too, where there is no database (issue 249).
//
// It can't reach a real database: it opens no connection, takes no URL, and
// reads no environment variable or env file. Tests only: a lint rule
// refuses an import from any other file, and PGlite is a dev dependency.
//
// What it can't show: two statements at the same moment. It is one connection,
// so they run one after the other. The scripts/*-integration.ts checks on
// potato_dev cover those.
//
// Keep PGlite on the Postgres major version Neon runs for us (0.5.x is 18).
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { types, type NeonQueryFunction } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { Db } from "./client";
import * as schema from "./schema";

const MIGRATIONS = fileURLToPath(new URL("../../drizzle", import.meta.url));

async function start(): Promise<{ db: Db; empty: () => Promise<unknown> }> {
  // The locale Neon's databases have.
  const pg = await PGlite.create({ initDbStartParams: ["--locale-provider=builtin", "--builtin-locale=C.UTF-8"] });
  await migrate(drizzlePglite({ client: pg }), { migrationsFolder: MIGRATIONS });

  // The app's own Drizzle driver, and the Neon driver's own reading of each column type, so a row looks the same here
  // as in production (a count(*) is text, a time keeps its microseconds). Only the trip to the server is swapped.
  const oids = (await pg.query<{ oid: number }>("select oid::int as oid from pg_type")).rows.map((r) => r.oid);
  const parsers = Object.fromEntries(oids.map((oid) => [oid, (value: string) => types.getTypeParser(oid)(value)]));
  const client = {
    async query(text: string, params: unknown[], { arrayMode }: { arrayMode: boolean }) {
      const result = await pg.query(text, params, { rowMode: arrayMode ? "array" : "object", parsers });
      return { ...result, rowCount: result.affectedRows };
    },
  };
  const db = drizzle({ client: client as unknown as NeonQueryFunction<false, false>, schema });

  const tables = await pg.query<{ name: string }>("select quote_ident(tablename) as name from pg_tables where schemaname = 'public'");
  // The replica role skips foreign keys, so the tables can go in any order. Much faster than a truncate.
  const deletes = tables.rows.map((t) => `delete from ${t.name};`).join(" ");
  return { db, empty: () => pg.exec(`begin; set local session_replication_role = replica; ${deletes} commit;`) };
}

let started: ReturnType<typeof start> | undefined;

/**
 * The test database with every table empty. Each test calls it first, so none
 * sees another's rows, whatever the order. The first call in a run starts
 * Postgres (about a second), so a file calls it once in
 * `beforeAll(emptyDatabase, 60_000)`, outside any test's own time limit.
 */
export async function emptyDatabase(): Promise<Db> {
  started ??= start();
  const { db, empty } = await started;
  await empty();
  return db;
}
