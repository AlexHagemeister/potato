// The flag decision (issue 230). One rule, in core, so the app and the future
// AI connection get the same answer (VISION invariant 7):
//
//   a flag is on for an account when the flag is named in code AND
//   (it is released to everyone OR that account has a grant).
//
// A permission (NEVER_RELEASE in registry.ts) goes by the grant alone: a
// release row for one, which only raw SQL could write, counts for nothing.
//
// Everything else is off: a name that is not in code (even if the database
// still holds rows for it), an account with no grant, and a signed-out caller
// before release.
//
// Nothing is cached. Every call reads the database, so a grant, a revoke, or
// a release shows on the next request, with no deploy.
//
// createFlags binds the rule to a list of names and a store. The app binds
// the real ones in index.ts. Tests bind test-only names and the same store on a
// throwaway database (src/db/test-database.ts).

import { fail, ok, type Result } from "../result";
import { NEVER_RELEASE } from "./registry";

/** What the database holds for one flag and one account. */
export interface FlagState {
  /** The flag has a release row: on for every account, unless it is in NEVER_RELEASE. */
  released: boolean;
  /** This account has a grant row for the flag. Always false with no account. */
  granted: boolean;
}

export interface FlagStore {
  /** Reads one flag's state for one account, or for no account (null). */
  read(flag: string, userId: string | null): Promise<FlagState>;
}

export interface Flags<Name extends string> {
  /** The names in code. */
  readonly names: readonly Name[];
  /**
   * Whether the flag is on for this account. `userId` is null (or anything
   * but a non-empty string) for a signed-out caller, who gets a flag only
   * once it is released. Throws only when the database read fails.
   */
  isOn(userId: unknown, flag: Name): Promise<boolean>;
  /**
   * The refusal for a flagged feature's core functions: ok when the flag is
   * on for this account, otherwise the `feature_off` error. Call it first, so
   * the server refuses the action whoever asks (a direct link, a hand-made
   * request, the AI connection).
   */
  require(userId: unknown, flag: Name): Promise<Result<null>>;
}

export function createFlags<const Name extends string>(
  names: readonly Name[],
  store: FlagStore,
): Flags<Name> {
  const known: ReadonlySet<string> = new Set(names);

  async function isOn(userId: unknown, flag: Name): Promise<boolean> {
    // The runtime half of "an unknown name is off": a caller that got past
    // the types (a cast, a value from a request) still gets false, and the
    // database is not asked.
    if (typeof flag !== "string" || !known.has(flag)) return false;
    const account = typeof userId === "string" && userId.length > 0 ? userId : null;
    const state = await store.read(flag, account);
    return (state.released === true && !NEVER_RELEASE.has(flag)) || (account !== null && state.granted === true);
  }

  async function require(userId: unknown, flag: Name): Promise<Result<null>> {
    return (await isOn(userId, flag)) ? ok(null) : fail({ code: "feature_off" });
  }

  return { names, isOn, require };
}
