// Integration checks for feature flags against the real tables (issue 230).
//
// Runs only against potato_dev, never production:
//   bun run test:db:flags
// It reads the URL from .env.development.local alone, refuses any URL whose
// database is not potato_dev, and checks current_database() over the same
// connection before writing anything. It uses two throwaway test users and
// test-only flag names made up for this run, and deletes all of them at the
// end. No real flag is touched: the names here are not in the app's registry.
//
// Not a *.test.ts file, so CI's `bun test` (which has no database) skips it.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { inArray, sql } from "drizzle-orm";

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
const { featureFlagGrants, featureFlagReleases, users } = await import("../src/db/schema");
const { createFlags, flags: appFlags } = await import("../src/core/flags");
const { postgresFlagStore } = await import("../src/core/flags/postgres");
const admin = await import("../src/core/flags/admin");

const db = getDb();
const live = (await db.execute<{ name: string }>(sql`select current_database() as name`)).rows[0]?.name;
if (live !== REQUIRED_DATABASE) {
  console.error(`Refusing to run: connected to "${live}", not "${REQUIRED_DATABASE}".`);
  process.exit(1);
}
console.log(`Connected to ${live}.`);

const runId = randomUUID().slice(0, 8);
const A = { id: `itest-flags-a-${runId}`, email: `dev-test-flags-a-${runId}@example.com`, name: "Flags A" };
const B = { id: `itest-flags-b-${runId}`, email: `dev-test-flags-b-${runId}@example.com`, name: "Flags B" };
const NOBODY = `dev-test-flags-nobody-${runId}@example.com`; // never inserted

// Test-only flags. FLAG is "in code" for this run, GONE is a name code never had.
const FLAG = `itest-flag-${runId}`;
const OTHER = `itest-other-${runId}`;
const GONE = `itest-gone-${runId}`;
const NAMES = [FLAG, OTHER] as const;
const flags = createFlags(NAMES, postgresFlagStore);

function value<T>(result: { ok: true; value: T } | { ok: false; reason: string }): T {
  if (!result.ok) throw new Error(`expected ok, got: ${result.reason}`);
  return result.value;
}
function refusal(result: { ok: true; value: unknown } | { ok: false; reason: string }): string {
  if (result.ok) throw new Error(`expected a refusal, got ${JSON.stringify(result.value)}`);
  return result.reason;
}
const on = async (userId: string | null, flag: (typeof NAMES)[number] = FLAG) => flags.isOn(userId, flag);
const report = async (flag: string) => (await admin.readEarlyAccess(NAMES)).find((r) => r.flag === flag);
const nobodyCount = async () =>
  (await db.execute<{ n: number }>(sql`select count(*)::int as n from users where lower(email) in (${NOBODY}, ${A.email})`)).rows[0]?.n;

let checks = 0;
const check = (name: string) => console.log(`  ok ${++checks}: ${name}`);

await db.insert(users).values([A, B]);
try {
  // 1. Off: nothing granted, nothing released.
  assert.equal(await on(A.id), false);
  assert.equal(await on(B.id), false);
  assert.equal(await on(null), false);
  assert.deepEqual(await flags.require(A.id, FLAG), { ok: false, error: { code: "feature_off" } });
  check("with no grant and no release the flag is off and the server refuses");

  // 2. A grant turns it on for that account only, on the next read.
  assert.equal(value(await admin.grantFlag(NAMES, FLAG, A.email)), "granted");
  assert.equal(await on(A.id), true);
  assert.equal(await on(B.id), false);
  assert.equal(await on(null), false);
  assert.equal(await on(A.id, OTHER), false);
  assert.deepEqual(await flags.require(A.id, FLAG), { ok: true, value: null });
  assert.deepEqual(await flags.require(B.id, FLAG), { ok: false, error: { code: "feature_off" } });
  assert.equal(value(await admin.grantFlag(NAMES, FLAG, A.email)), "already_granted");
  check("a grant turns the flag on for that account only, with no deploy; a second grant changes nothing");

  // 3. The report names the flag and who has it.
  assert.deepEqual(await report(FLAG), { flag: FLAG, inCode: true, releasedAt: null, grantedTo: [A.email] });
  assert.deepEqual(await report(OTHER), { flag: OTHER, inCode: true, releasedAt: null, grantedTo: [] });
  check("the early-access report lists each flag in code and who has it");

  // 4. Refusals: an unknown flag, an email with no account. Neither writes a row or creates a user.
  assert.match(refusal(await admin.grantFlag(NAMES, GONE, A.email)), /not a flag in code/);
  assert.match(refusal(await admin.releaseFlag(NAMES, GONE)), /not a flag in code/);
  assert.match(refusal(await admin.grantFlag(NAMES, FLAG, NOBODY)), /No account has that email/);
  assert.match(refusal(await admin.revokeFlag(NAMES, FLAG, NOBODY)), /No account has that email/);
  // Still only user A among these addresses: no refusal created an account.
  assert.equal(await nobodyCount(), 1);
  assert.equal(await report(GONE), undefined);
  check("a flag that is not in code, and an email with no account, are refused and write nothing");

  // 5. Revoke turns it off again on the next read.
  assert.equal(value(await admin.revokeFlag(NAMES, FLAG, A.email)), "revoked");
  assert.equal(await on(A.id), false);
  assert.equal(value(await admin.revokeFlag(NAMES, FLAG, A.email)), "had_no_grant");
  check("a revoke turns the flag off for that account on the next read");

  // 6. Release turns it on for everyone. A revoke does not undo it. Unrelease does.
  value(await admin.grantFlag(NAMES, FLAG, A.email));
  assert.equal(value(await admin.releaseFlag(NAMES, FLAG)), "released");
  assert.equal(await on(A.id), true);
  assert.equal(await on(B.id), true);
  assert.equal(await on(null), true);
  assert.equal(await on(B.id, OTHER), false);
  assert.equal(value(await admin.releaseFlag(NAMES, FLAG)), "already_released");
  assert.ok((await report(FLAG))?.releasedAt instanceof Date);
  value(await admin.revokeFlag(NAMES, FLAG, A.email));
  assert.equal(await on(A.id), true);
  check("a release turns the flag on for every account, and a revoke does not take it back");

  assert.match(refusal(await admin.forgetFlag(NAMES, FLAG)), /still a flag in code/);
  assert.equal(await on(B.id), true);
  assert.equal(value(await admin.unreleaseFlag(NAMES, FLAG)), "unreleased");
  assert.equal(await on(A.id), false);
  assert.equal(await on(B.id), false);
  assert.equal(value(await admin.unreleaseFlag(NAMES, FLAG)), "was_not_released");
  check("forget refuses a flag still in code; unrelease takes a release back");

  // 7. Rows for a name that is not in code are ignored by the decision, shown by the report, and cleared by forget.
  await db.insert(featureFlagGrants).values({ flag: GONE, userId: A.id });
  await db.insert(featureFlagReleases).values({ flag: GONE });
  assert.equal(await flags.isOn(A.id, GONE as never), false);
  // The app's own registry does not name it either.
  assert.equal(await appFlags.isOn(A.id, GONE as never), false);
  assert.equal(await appFlags.isOn(A.id, FLAG as never), false);
  const gone = await report(GONE);
  assert.equal(gone?.inCode, false);
  assert.deepEqual(gone?.grantedTo, [A.email]);
  assert.deepEqual(value(await admin.forgetFlag(NAMES, GONE)), { grants: 1, releases: 1 });
  assert.equal(await report(GONE), undefined);
  check("rows for a name that is not in code are off for everyone, reported, and cleared by forget");

  // 8. The store itself: with a name in code it would say yes, so the refusal above is the registry's.
  await db.insert(featureFlagReleases).values({ flag: GONE });
  assert.deepEqual(await postgresFlagStore.read(GONE, null), { released: true, granted: false });
  value(await admin.forgetFlag(NAMES, GONE));
  check("the store reads a release row as released; only the registry kept the unknown name off");

  // 9. A name that is not in code and has no rows is refused, not reported as "no change".
  assert.match(refusal(await admin.unreleaseFlag(NAMES, GONE)), /not a flag in code.*no rows exist/);
  assert.match(refusal(await admin.revokeFlag(NAMES, GONE, A.email)), /not a flag in code.*no rows exist/);
  // With leftover rows the same name can still be cleaned up.
  await db.insert(featureFlagGrants).values({ flag: GONE, userId: A.id });
  await db.insert(featureFlagReleases).values({ flag: GONE });
  assert.equal(value(await admin.unreleaseFlag(NAMES, GONE)), "unreleased");
  assert.equal(value(await admin.revokeFlag(NAMES, GONE, A.email)), "revoked");
  assert.match(refusal(await admin.unreleaseFlag(NAMES, GONE)), /no rows exist/);
  check("revoke and unrelease refuse a name that is neither in code nor has rows, and still clean up leftovers");

  // 10. A name with leftover rows is not free for a new flag. A flag added under it would start on.
  assert.equal(value(await admin.checkNameIsFree(GONE)), "free");
  await db.insert(featureFlagGrants).values({ flag: GONE, userId: A.id });
  assert.match(refusal(await admin.checkNameIsFree(GONE)), /NOT free.*1 grant rows.*for those accounts/);
  await db.insert(featureFlagReleases).values({ flag: GONE });
  assert.match(refusal(await admin.checkNameIsFree(GONE)), /NOT free.*1 grant rows and a release row.*every account/);
  // What the warning guards against: bound to a registry that names it, the leftover rows turn it on.
  const reused = createFlags([GONE] as const, postgresFlagStore);
  assert.equal(await reused.isOn(B.id, GONE), true);
  assert.deepEqual(value(await admin.forgetFlag(NAMES, GONE)), { grants: 1, releases: 1 });
  assert.equal(await reused.isOn(B.id, GONE), false);
  assert.equal(value(await admin.checkNameIsFree(GONE)), "free");
  check("check-name fails for a name with leftover rows, and passes once forget has cleared them");

  // 11. A miss on capitals alone says so.
  assert.match(refusal(await admin.grantFlag(NAMES, FLAG, A.email.toUpperCase())), /different capitals/);
  assert.match(refusal(await admin.revokeFlag(NAMES, FLAG, A.email.toUpperCase())), /different capitals/);
  check("an email that differs from an account's only in capitals is refused with that reason");

  // 12. Deleting an account deletes its grants.
  value(await admin.grantFlag(NAMES, FLAG, B.email));
  await db.delete(users).where(inArray(users.id, [B.id]));
  assert.deepEqual((await report(FLAG))?.grantedTo, []);
  check("deleting an account deletes its grants");

  console.log(`All ${checks} flag checks passed.`);
} finally {
  await db.delete(featureFlagReleases).where(inArray(featureFlagReleases.flag, [FLAG, OTHER, GONE]));
  await db.delete(featureFlagGrants).where(inArray(featureFlagGrants.flag, [FLAG, OTHER, GONE]));
  await db.delete(users).where(inArray(users.id, [A.id, B.id]));
  console.log("Cleaned up the test users and flags.");
}
