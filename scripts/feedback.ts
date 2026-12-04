// Feedback: what people sent from the app (issue 255), newest first.
//
//   bun run feedback list [count]        -> potato_dev (reads .env.development.local)
//   bun run feedback:prod list [count]   -> neondb, PRODUCTION (reads .env.local)
//
// Read only. Like scripts/flags.ts, it reads exactly one env file (Bun's
// automatic .env loading is off), refuses to connect unless the database
// named in that file is the one the target expects, and checks
// current_database() over the same connection before it reads anything.
//
// What people wrote, and who they are, is printed to the terminal only.
// Never paste it into the repo, a PR, or an issue: the repo is public.

import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { sql } from "drizzle-orm";
import { USAGE, formatReports, parseFeedbackArgs } from "./feedback-kit";
import { TARGETS } from "./flags-kit";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const parsed = parseFeedbackArgs(process.argv.slice(2));
if (!parsed.ok) fail(`${parsed.error}\n\n${USAGE}`);
const target = TARGETS[parsed.target];

if (!existsSync(target.envFile)) {
  fail(`Missing ${target.envFile}. It should hold the ${target.database} connection strings.`);
}
const url = parseEnv(readFileSync(target.envFile, "utf8")).DATABASE_URL;
if (!url) fail(`${target.envFile} has no DATABASE_URL.`);
let urlDatabase: string;
try {
  urlDatabase = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
} catch {
  fail(`${target.envFile} has a DATABASE_URL that is not a URL.`);
}
if (urlDatabase !== target.database) {
  // The name is not printed: a malformed URL can put its password there.
  fail(`Refusing to run: ${target.envFile} does not name the database "${target.database}".`);
}
process.env.DATABASE_URL = url;

const { getDb } = await import("../src/db/client");
const { listFeedbackForOperator } = await import("../src/core/feedback");

const live = (await getDb().execute<{ name: string }>(sql`select current_database() as name`)).rows[0]?.name;
if (live !== target.database) {
  fail(`Refusing to run: connected to "${live ?? "(none)"}", not "${target.database}".`);
}
console.log(`Target: ${target.label} (database ${live})`);

for (const line of formatReports(await listFeedbackForOperator(parsed.limit))) console.log(line);
