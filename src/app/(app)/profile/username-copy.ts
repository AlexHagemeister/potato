// Presentation only: the words Profile shows when a username is refused
// (issue 222). The row uses them for its own check before it asks the server,
// and the server action uses them for core's answer, so both read the same.

import type { CoreError } from "@/core/result";
import { USERNAME_MAX_LENGTH, USERNAME_MIN_LENGTH, validateUsername, type UsernameProblem } from "@/core/usernames/rule";

/** The rule in one line, shown under the field. */
export const USERNAME_RULE = `${USERNAME_MIN_LENGTH} to ${USERNAME_MAX_LENGTH} lowercase letters, digits, or underscores.`;

export const USERNAME_TAKEN = "That username is taken. Try another.";

export const USERNAME_EDGE_SPACE = "Remove the space before or after the name.";

export function usernameProblemMessage(reason: UsernameProblem): string {
  switch (reason) {
    case "too_short":
      return `Too short. Use at least ${USERNAME_MIN_LENGTH} characters.`;
    case "too_long":
      return `Too long. Use at most ${USERNAME_MAX_LENGTH} characters.`;
    case "bad_characters":
    case "not_text":
      return "Use only lowercase letters, digits, and underscores.";
  }
}

/**
 * What the row says about a name before it asks the server, or null when the
 * name follows the rule. A name that would pass without the space or line
 * break around it (a paste from a message) gets its own line, since nothing
 * the user can see is wrong with it. Nothing is trimmed for them: core never
 * trims, and the name saved is the name typed.
 */
export function usernameDraftProblem(draft: string): string | null {
  const valid = validateUsername(draft);
  if (valid.ok) return null;
  if (draft !== draft.trim() && validateUsername(draft.trim()).ok) return USERNAME_EDGE_SPACE;
  return usernameErrorMessage(valid.error) ?? "Couldn't save that. Try again.";
}

/** The words for a username error from core, or null when the error is not about the username itself. */
export function usernameErrorMessage(error: CoreError): string | null {
  if (error.code === "invalid_username") return usernameProblemMessage(error.reason);
  if (error.code === "username_taken") return USERNAME_TAKEN;
  return null;
}
