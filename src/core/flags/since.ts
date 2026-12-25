// Since when a flag has been on for an account (issue 231). What's new needs
// it: a note tied to a flag went out, for an account, when the flag reached
// that account.
//
// The same rule as the decision in flags.ts, over the same two tables, with
// the rows' own times in place of yes and no:
//
//   a flag reached an account at the earlier of its release (the release
//   row's released_at) and that account's grant (the grant row's created_at).
//   For a permission (NEVER_RELEASE in registry.ts) only the grant counts.
//
// Null means the flag is off for the account: a name that is not in code, no
// grant and no release, or a signed-out caller before release. So a non-null
// answer here and a true from isOn always go together.
//
// Nothing is cached, as in flags.ts. A revoke and a later grant give the
// later grant's time, and a release taken back and made again gives the later
// release's time.

import { NEVER_RELEASE } from "./registry";

/** The times the database holds for one flag and one account. */
export interface FlagTimes {
  /** When the flag was released to everyone, or null while it is not. */
  releasedAt: Date | null;
  /** When this account was granted the flag, or null with no grant or no account. */
  grantedAt: Date | null;
}

export interface FlagTimesStore {
  /** Reads one flag's times for one account, or for no account (null). */
  readTimes(flag: string, userId: string | null): Promise<FlagTimes>;
}

function isDate(value: unknown): value is Date {
  return value instanceof Date && !Number.isNaN(value.getTime());
}

export function createFlagSince<const Name extends string>(names: readonly Name[], store: FlagTimesStore) {
  const known: ReadonlySet<string> = new Set(names);

  /**
   * When the flag reached this account, or null when it is off for it.
   * `userId` is null (or anything but a non-empty string) for a signed-out
   * caller. Throws only when the database read fails.
   */
  return async function onSince(userId: unknown, flag: Name): Promise<Date | null> {
    if (typeof flag !== "string" || !known.has(flag)) return null;
    const account = typeof userId === "string" && userId.length > 0 ? userId : null;
    const times = await store.readTimes(flag, account);
    const reached = [NEVER_RELEASE.has(flag) ? null : times.releasedAt, account === null ? null : times.grantedAt].filter(isDate);
    if (reached.length === 0) return null;
    return new Date(Math.min(...reached.map((d) => d.getTime())));
  };
}
