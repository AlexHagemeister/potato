// Presentation only: the words Profile shows when a username is refused
// (issue 222). The row uses them for its own check before it asks the server,
// and the server action uses them for core's answer, so both read the same.

import type { CoreError } from "@/core/result";
import { USERNAME_MAX_LENGTH, USERNAME_MIN_LENGTH, type UsernameProblem } from "@/core/usernames/rule";

/** The rule in one line, shown under the field. */
export const USERNAME_RULE = `${USERNAME_MIN_LENGTH} to ${USERNAME_MAX_LENGTH} lowercase letters, digits, or underscores.`;

export const USERNAME_TAKEN = "That username is taken. Try another.";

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

/** The words for a username error from core, or null when the error is not about the username itself. */
export function usernameErrorMessage(error: CoreError): string | null {
  if (error.code === "invalid_username") return usernameProblemMessage(error.reason);
  if (error.code === "username_taken") return USERNAME_TAKEN;
  return null;
}
