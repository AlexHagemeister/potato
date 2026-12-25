// Managing flags in the database: grant, revoke, release, and the early-access
// report (issue 230). Only scripts/flags.ts calls this module. The app and the
// AI connection never do: no user can change who sees a feature.
//
// Every function that changes rows takes the list of flag names in code and
// refuses a name it can't account for, so a typo never reads as done. grant
// and release need a name in code. revoke and unrelease also take a name
// that still has rows, so leftovers can be cleaned up. forget takes only a
// name that is not in code. Accounts are named by their exact email, given
// on the command line and never written to the repo. A grant never creates
// a user.

import { and, eq, sql } from "drizzle-orm";
import { getDb, type Db } from "@/db/client";
import { featureFlagGrants, featureFlagReleases, users } from "@/db/schema";
import { neverReleaseReason } from "./registry";

export type FlagAdminResult<T> = { ok: true; value: T } | { ok: false; reason: string };

const refuse = (reason: string): FlagAdminResult<never> => ({ ok: false, reason });

function unknownFlag(names: readonly string[], flag: string): string {
  const list = names.length > 0 ? names.join(", ") : "(none)";
  return `"${flag}" is not a flag in code (src/core/flags/registry.ts). Flags in code: ${list}`;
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

/** The tool's functions on the database `db` gives. Tests give their own (src/db/test-database.ts). */
export function createFlagAdmin(db: () => Db) {
  /**
   * The account with this exact email. Emails match exactly, capitals included.
   * A miss says so when an account differs only in capitals, without printing
   * the stored address.
   */
  async function findUser(email: string): Promise<{ id: string } | { reason: string }> {
    const database = db();
    const rows = await database.select({ id: users.id }).from(users).where(eq(users.email, email));
    if (rows[0]) return { id: rows[0].id };
    const near = await database
      .select({ id: users.id })
      .from(users)
      .where(sql`lower(${users.email}) = ${email.toLowerCase()}`);
    return {
      reason:
        near.length > 0
          ? "No account has exactly that email, but one has it with different capitals. Give the email as the account signs in with it."
          : "No account has that email. A grant never creates one.",
    };
  }

  /** The rows the database holds for one name, in code or not. */
  async function readFlagRows(flag: string): Promise<{ grants: number; released: boolean }> {
    const result = await db().execute<{ grants: number; released: boolean }>(
      sql`select (select count(*)::int from feature_flag_grants where flag = ${flag}) as grants,
                 exists (select 1 from feature_flag_releases where flag = ${flag}) as released`,
    );
    const row = result.rows[0];
    return { grants: row?.grants ?? 0, released: row?.released === true };
  }

  /** Null when the name is a flag in code or still has rows, otherwise the refusal: nothing to act on, likely a typo. */
  async function unaccountedFor(names: readonly string[], flag: string): Promise<string | null> {
    if (names.includes(flag)) return null;
    const rows = await readFlagRows(flag);
    return rows.grants > 0 || rows.released ? null : `${unknownFlag(names, flag)}, and no rows exist for that name`;
  }

  /**
   * For a name about to be added to code: ok when the database holds no rows
   * for it. Rows are keyed by name alone, so a name used before and never
   * forgotten would turn the new flag on for the old grantees, or for everyone,
   * the moment it deploys.
   */
  async function checkNameIsFree(flag: string): Promise<FlagAdminResult<"free">> {
    const rows = await readFlagRows(flag);
    if (rows.grants === 0 && !rows.released) return { ok: true, value: "free" };
    const held = [rows.grants > 0 ? `${rows.grants} grant rows` : null, rows.released ? "a release row" : null]
      .filter(Boolean)
      .join(" and ");
    return refuse(
      `"${flag}" is NOT free: the database holds ${held} for that name. A flag added under it would be on ` +
        (rows.released ? "for every account" : "for those accounts") +
        " from the deploy that adds it. Pick another name.",
    );
  }

  /** Turns the flag on for the account with this exact email. Granting twice changes nothing. */
  async function grantFlag(
    names: readonly string[],
    flag: string,
    email: string,
  ): Promise<FlagAdminResult<"granted" | "already_granted">> {
    if (!names.includes(flag)) return refuse(unknownFlag(names, flag));
    const user = await findUser(email);
    if ("reason" in user) return refuse(user.reason);
    const inserted = await db()
      .insert(featureFlagGrants)
      .values({ flag, userId: user.id })
      .onConflictDoNothing()
      .returning({ flag: featureFlagGrants.flag });
    return { ok: true, value: inserted.length > 0 ? "granted" : "already_granted" };
  }

  /**
   * Removes the account's grant. Works for a name that is no longer in code
   * but still has rows, so old rows can be cleaned up. Refuses a name that is
   * neither. A released flag stays on for the account: release covers everyone.
   */
  async function revokeFlag(
    names: readonly string[],
    flag: string,
    email: string,
  ): Promise<FlagAdminResult<"revoked" | "had_no_grant">> {
    const unknown = await unaccountedFor(names, flag);
    if (unknown) return refuse(unknown);
    const user = await findUser(email);
    if ("reason" in user) return refuse(user.reason);
    const deleted = await db()
      .delete(featureFlagGrants)
      .where(and(eq(featureFlagGrants.flag, flag), eq(featureFlagGrants.userId, user.id)))
      .returning({ flag: featureFlagGrants.flag });
    return { ok: true, value: deleted.length > 0 ? "revoked" : "had_no_grant" };
  }

  /** Turns the flag on for every account. Only on Alex's word (CLAUDE.md). Releasing twice changes nothing. */
  async function releaseFlag(
    names: readonly string[],
    flag: string,
  ): Promise<FlagAdminResult<"released" | "already_released">> {
    if (!names.includes(flag)) return refuse(unknownFlag(names, flag));
    // Before the database is reached: a permission flag is never released, whatever the caller's approval says.
    const never = neverReleaseReason(flag);
    if (never) return refuse(never);
    const inserted = await db()
      .insert(featureFlagReleases)
      .values({ flag })
      .onConflictDoNothing()
      .returning({ flag: featureFlagReleases.flag });
    return { ok: true, value: inserted.length > 0 ? "released" : "already_released" };
  }

  /**
   * Takes a release back: the flag is on only for accounts with a grant again.
   * Only on Alex's word, like a release. Refuses a name that is not in code
   * and has no rows, so a typo in a rollback never reads as "was not released".
   */
  async function unreleaseFlag(
    names: readonly string[],
    flag: string,
  ): Promise<FlagAdminResult<"unreleased" | "was_not_released">> {
    const unknown = await unaccountedFor(names, flag);
    if (unknown) return refuse(unknown);
    const deleted = await db()
      .delete(featureFlagReleases)
      .where(eq(featureFlagReleases.flag, flag))
      .returning({ flag: featureFlagReleases.flag });
    return { ok: true, value: deleted.length > 0 ? "unreleased" : "was_not_released" };
  }

  /**
   * Deletes every row for a flag that has been removed from code: its grants
   * and its release. Refuses a flag still in code, where deleting the release
   * row would turn a released feature off for everyone. `names` is only as
   * current as the checkout, so on production scripts/flags.ts first refuses
   * unless the local registry file matches origin/main's.
   */
  async function forgetFlag(
    names: readonly string[],
    flag: string,
  ): Promise<FlagAdminResult<{ grants: number; releases: number }>> {
    if (names.includes(flag)) {
      return refuse(
        `"${flag}" is still a flag in code. Remove it from src/core/flags/registry.ts, ` +
          "merge, and let the deploy finish first. To take a release back, use unrelease.",
      );
    }
    // One statement, so the grants and the release go together or not at all.
    const result = await db().execute<{ grants: number; releases: number }>(
      sql`with g as (delete from feature_flag_grants where flag = ${flag} returning 1),
               r as (delete from feature_flag_releases where flag = ${flag} returning 1)
          select (select count(*)::int from g) as grants, (select count(*)::int from r) as releases`,
    );
    const row = result.rows[0];
    return { ok: true, value: { grants: row?.grants ?? 0, releases: row?.releases ?? 0 } };
  }

  /**
   * "What's in early access?": every flag in code, then every other name the
   * database holds rows for, each with its release time and who has a grant.
   */
  async function readEarlyAccess(names: readonly string[]): Promise<FlagReport[]> {
    const database = db();
    const releases = await database.select().from(featureFlagReleases);
    const grants = await database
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

  return { readFlagRows, checkNameIsFree, grantFlag, revokeFlag, releaseFlag, unreleaseFlag, forgetFlag, readEarlyAccess };
}

export const { readFlagRows, checkNameIsFree, grantFlag, revokeFlag, releaseFlag, unreleaseFlag, forgetFlag, readEarlyAccess } =
  createFlagAdmin(getDb);
