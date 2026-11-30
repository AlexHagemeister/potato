// Feature flags: who has early access, and what is released (issue 230).
//
//   bun run flags <command>        -> potato_dev (reads .env.development.local)
//   bun run flags:prod <command>   -> neondb, PRODUCTION (reads .env.local)
//
//   list | grant <flag> <email> | revoke <flag> <email>
//   release <flag> | unrelease <flag> | forget <flag>
//
// Grants and releases are rows, so each command takes effect on the next
// request with no deploy. The steps and the rules (only Alex releases) are in
// .claude/skills/feature-flags/SKILL.md and CLAUDE.md.
//
// Like scripts/migrate.ts, it reads exactly one env file (Bun's automatic
// .env loading is off), prints the target, refuses to connect unless the
// database name in that file is the one the target expects, and checks
// current_database() over the same connection before it reads or writes. The
// default is potato_dev. Production takes its own command, and a production
// release also takes --alex-approved.
//
// The list prints account emails to the terminal only. Never paste a real
// account's email into the repo, a PR, or an issue: the repo is public.

import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { sql } from "drizzle-orm";
import { TARGETS, USAGE, formatReport, parseFlagsArgs } from "./flags-kit";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const parsed = parseFlagsArgs(process.argv.slice(2));
if (!parsed.ok) fail(`${parsed.error}\n\n${USAGE}`);
const { command } = parsed;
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
const { FEATURE_FLAGS } = await import("../src/core/flags/registry");
const admin = await import("../src/core/flags/admin");

const live = (await getDb().execute<{ name: string }>(sql`select current_database() as name`)).rows[0]?.name;
if (live !== target.database) {
  fail(`Refusing to run: connected to "${live ?? "(none)"}", not "${target.database}".`);
}
console.log(`Target: ${target.label} (database ${live})`);

const names: readonly string[] = FEATURE_FLAGS;

function done<T>(result: { ok: true; value: T } | { ok: false; reason: string }): T {
  if (!result.ok) fail(`Refused: ${result.reason}`);
  return result.value;
}

switch (command.kind) {
  case "list": {
    for (const line of formatReport(await admin.readEarlyAccess(names))) console.log(line);
    break;
  }
  case "grant": {
    const outcome = done(await admin.grantFlag(names, command.flag, command.email));
    console.log(
      outcome === "granted"
        ? `Granted: ${command.flag} is on for that account from its next request.`
        : `No change: that account already had ${command.flag}.`,
    );
    break;
  }
  case "revoke": {
    const outcome = done(await admin.revokeFlag(command.flag, command.email));
    console.log(
      outcome === "revoked"
        ? `Revoked: that account's grant for ${command.flag} is gone from its next request.`
        : `No change: that account had no grant for ${command.flag}.`,
    );
    break;
  }
  case "release": {
    const outcome = done(await admin.releaseFlag(names, command.flag));
    console.log(
      outcome === "released"
        ? `Released: ${command.flag} is on for every account from the next request.`
        : `No change: ${command.flag} was already released.`,
    );
    break;
  }
  case "unrelease": {
    const outcome = done(await admin.unreleaseFlag(command.flag));
    console.log(
      outcome === "unreleased"
        ? `Release taken back: ${command.flag} is on only for accounts with a grant.`
        : `No change: ${command.flag} was not released.`,
    );
    break;
  }
  case "forget": {
    const { grants, releases } = done(await admin.forgetFlag(names, command.flag));
    console.log(`Forgot ${command.flag}: deleted ${grants} grant rows and ${releases} release rows.`);
    break;
  }
}
