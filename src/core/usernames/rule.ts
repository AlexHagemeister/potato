// What a username may look like (issue 222). Pure: no database and no
// framework, so the Profile screen can run the same check before it asks the
// server, and the server runs it again.
//
// The database holds the same rule (usernames_username_check in
// src/db/schema.ts). Change both together.

import { fail, ok, type Result } from "../result";

export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 20;

/** Why a username was refused. */
export type UsernameProblem =
  /** Not a string. */
  | "not_text"
  /** Holds something other than a lowercase letter (a to z), a digit, or an underscore. Capitals and spaces count. */
  | "bad_characters"
  | "too_short"
  | "too_long";

const ALLOWED_CHARACTERS = /^[a-z0-9_]*$/;

/**
 * Checks a username: 3 to 20 characters, each a lowercase letter (a to z), a
 * digit, or an underscore. Nothing is changed on the way: a name with capitals
 * or a space around it is refused, not lowercased or trimmed, so what is
 * saved is exactly what was typed. The characters are checked before the
 * length, so a short name with a capital is told about the capital.
 */
export function validateUsername(input: unknown): Result<string> {
  const bad = (reason: UsernameProblem) => fail<string>({ code: "invalid_username", reason });
  if (typeof input !== "string") return bad("not_text");
  if (!ALLOWED_CHARACTERS.test(input)) return bad("bad_characters");
  if (input.length < USERNAME_MIN_LENGTH) return bad("too_short");
  if (input.length > USERNAME_MAX_LENGTH) return bad("too_long");
  return ok(input);
}
