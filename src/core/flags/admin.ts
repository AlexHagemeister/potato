// Managing flags in the database: grant, revoke, release, and the early-access
// report (issue 230). Only scripts/flags.ts calls this module. The app and the
// AI connection never do: no user can change who sees a feature.
//
// Each function takes the list of flag names in code, so a typo can't grant
// or release a flag that does not exist. Accounts are named by their exact
// email, given on the command line and never written to the repo. A grant
// never creates a user.

import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { featureFlagGrants, featureFlagReleases, users } from "@/db/schema";

export type FlagAdminResult<T> = { ok: true; value: T } | { ok: false; reason: string };

const refuse = (reason: string): FlagAdminResult<never> => ({ ok: false, reason });

function unknownFlag(names: readonly string[], flag: string): string {
  const list = names.length > 0 ? names.join(", ") : "(none)";
  return `"${flag}" is not a flag in code (src/core/flags/registry.ts). Flags in code: ${list}`;
}

async function findUserId(email: string): Promise<string | null> {
  const rows = await getDb().select({ id: users.id }).from(users).where(eq(users.email, email));
  return rows[0]?.id ?? null;
}

/** Turns the flag on for the account with this exact email. Granting twice changes nothing. */
export async function grantFlag(
  names: readonly string[],
  flag: string,
  email: string,
): Promise<FlagAdminResult<"granted" | "already_granted">> {
  if (!names.includes(flag)) return refuse(unknownFlag(names, flag));
  const userId = await findUserId(email);
  if (!userId) return refuse("No account has that email. A grant never creates one.");
  const inserted = await getDb()
    .insert(featureFlagGrants)
    .values({ flag, userId })
    .onConflictDoNothing()
    .returning({ flag: featureFlagGrants.flag });
  return { ok: true, value: inserted.length > 0 ? "granted" : "already_granted" };
}

/**
 * Removes the account's grant. Works for a name that is no longer in code
 * too, so old rows can be cleaned up. A released flag stays on for the
 * account: release covers everyone.
 */
export async function revokeFlag(
  flag: string,
  email: string,
): Promise<FlagAdminResult<"revoked" | "had_no_grant">> {
  const userId = await findUserId(email);
  if (!userId) return refuse("No account has that email.");
  const deleted = await getDb()
    .delete(featureFlagGrants)
    .where(and(eq(featureFlagGrants.flag, flag), eq(featureFlagGrants.userId, userId)))
    .returning({ flag: featureFlagGrants.flag });
  return { ok: true, value: deleted.length > 0 ? "revoked" : "had_no_grant" };
}

/** Turns the flag on for every account. Only on Alex's word (CLAUDE.md). Releasing twice changes nothing. */
export async function releaseFlag(
  names: readonly string[],
  flag: string,
): Promise<FlagAdminResult<"released" | "already_released">> {
  if (!names.includes(flag)) return refuse(unknownFlag(names, flag));
  const inserted = await getDb()
    .insert(featureFlagReleases)
    .values({ flag })
    .onConflictDoNothing()
    .returning({ flag: featureFlagReleases.flag });
  return { ok: true, value: inserted.length > 0 ? "released" : "already_released" };
}

/** Takes a release back: the flag is on only for accounts with a grant again. */
export async function unreleaseFlag(
  flag: string,
): Promise<FlagAdminResult<"unreleased" | "was_not_released">> {
  const deleted = await getDb()
    .delete(featureFlagReleases)
    .where(eq(featureFlagReleases.flag, flag))
    .returning({ flag: featureFlagReleases.flag });
  return { ok: true, value: deleted.length > 0 ? "unreleased" : "was_not_released" };
}

/**
 * Deletes every row for a flag that has been removed from code: its grants
 * and its release. Refuses a flag still in code, where deleting the release
 * row would turn a released feature off for everyone.
 */
export async function forgetFlag(
  names: readonly string[],
  flag: string,
): Promise<FlagAdminResult<{ grants: number; releases: number }>> {
  if (names.includes(flag)) {
    return refuse(
      `"${flag}" is still a flag in code. Remove it from src/core/flags/registry.ts, ` +
        "merge, and let the deploy finish first. To take a release back, use unrelease.",
    );
  }
  const grants = await getDb()
    .delete(featureFlagGrants)
    .where(eq(featureFlagGrants.flag, flag))
    .returning({ flag: featureFlagGrants.flag });
  const releases = await getDb()
    .delete(featureFlagReleases)
    .where(eq(featureFlagReleases.flag, flag))
    .returning({ flag: featureFlagReleases.flag });
  return { ok: true, value: { grants: grants.length, releases: releases.length } };
}

export interface FlagReport {
  flag: string;
  /** False for a name the database holds rows for but code no longer names. Such a flag is off for everyone. */
  inCode: boolean;
  /** When it was released to everyone, or null while it is in early access. */
  releasedAt: Date | null;
  /** The emails of the accounts with a grant, sorted. For the terminal only: never paste them into the repo, a PR, or an issue. */
  grantedTo: string[];
}

/**
 * "What's in early access?": every flag in code, then every other name the
 * database holds rows for, each with its release time and who has a grant.
 */
export async function readEarlyAccess(names: readonly string[]): Promise<FlagReport[]> {
  const db = getDb();
  const releases = await db.select().from(featureFlagReleases);
  const grants = await db
    .select({ flag: featureFlagGrants.flag, email: users.email })
    .from(featureFlagGrants)
    .innerJoin(users, eq(users.id, featureFlagGrants.userId))
    .orderBy(sql`${users.email}`);

  const releasedAt = new Map(releases.map((r) => [r.flag, r.releasedAt]));
  const grantedTo = new Map<string, string[]>();
  for (const g of grants) grantedTo.set(g.flag, [...(grantedTo.get(g.flag) ?? []), g.email]);

  const inCode = new Set(names);
  const leftover = [...new Set([...releasedAt.keys(), ...grantedTo.keys()])]
    .filter((flag) => !inCode.has(flag))
    .sort();
  return [...names, ...leftover].map((flag) => ({
    flag,
    inCode: inCode.has(flag),
    releasedAt: releasedAt.get(flag) ?? null,
    grantedTo: grantedTo.get(flag) ?? [],
  }));
}
