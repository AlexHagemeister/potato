// Usernames (issue 222): the handle friends find each other by. The first
// slice of Friends (issue 221), so every function here is behind the
// `friends` flag.
//
// The rules, all here in core so the app and the future AI connection get the
// same answers (CLAUDE.md architecture rule 3, VISION invariant 7):
//
//   - A user has no username until they pick one. The app asks for one
//     (ask.ts, issue 236), and every ask can be closed: nothing requires one.
//   - A username follows rule.ts. Anything else is refused and nothing is saved.
//   - A username belongs to one user at a time. The database refuses a taken
//     one (the unique index on usernames.username), so two claims made at the
//     same moment can't both win. There is no read before the write.
//   - Picking a new username replaces the old one, which anyone can then claim.
//
// With the flag off for an account, both functions answer `feature_off`
// before they check the input or touch the usernames table.
//
// createUsernames binds the rules to a flag check and a store. The app binds
// the real ones in index.ts. Tests bind a test flag and a store in memory.

import { fail, ok, validateUserId, type Result } from "../result";
import { validateUsername } from "./rule";

export interface UsernameStore {
  /** The user's username, or null when they have none. */
  read(userId: string): Promise<string | null>;
  /**
   * Makes `username` this user's username in one statement, replacing any
   * they had. `taken`: another user holds it, and nothing changed.
   * `unknown_user`: no user has this id.
   */
  claim(userId: string, username: string): Promise<"claimed" | "taken" | "unknown_user">;
}

export interface Usernames {
  /** The user's username, or null when they have not picked one. */
  getUsername(userId: unknown): Promise<Result<string | null>>;
  /**
   * Sets or changes the user's username and returns it as saved. Errors:
   * `invalid_username` (rule.ts), `username_taken` (another user holds it, and
   * the user keeps the one they had), `unknown_user`. Setting the username the
   * user already has succeeds and changes nothing.
   */
  setUsername(userId: unknown, username: unknown): Promise<Result<string>>;
}

export function createUsernames(deps: {
  /** Ok when the Friends flag is on for this account, otherwise `feature_off`. */
  requireFlag: (userId: unknown) => Promise<Result<null>>;
  store: UsernameStore;
}): Usernames {
  const { requireFlag, store } = deps;

  async function getUsername(userId: unknown): Promise<Result<string | null>> {
    const allowed = await requireFlag(userId);
    if (!allowed.ok) return allowed;
    const u = validateUserId(userId);
    if (!u.ok) return u;
    return ok(await store.read(u.value));
  }

  async function setUsername(userId: unknown, username: unknown): Promise<Result<string>> {
    const allowed = await requireFlag(userId);
    if (!allowed.ok) return allowed;
    const u = validateUserId(userId);
    if (!u.ok) return u;
    const valid = validateUsername(username);
    if (!valid.ok) return valid;
    const outcome = await store.claim(u.value, valid.value);
    if (outcome === "taken") return fail({ code: "username_taken" });
    if (outcome === "unknown_user") return fail({ code: "unknown_user" });
    return ok(valid.value);
  }

  return { getUsername, setUsername };
}
