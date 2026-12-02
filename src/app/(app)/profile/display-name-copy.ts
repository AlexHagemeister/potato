// Presentation only: the words Profile shows when a display name is refused
// (issue 224). The row uses them for its own check before it asks the server,
// and the server action uses them for core's answer, so both read the same.
import { DISPLAY_NAME_MAX_LENGTH, validateDisplayName, type DisplayNameProblem } from "@/core/friends/rule";

export function displayNameErrorMessage(reason: DisplayNameProblem): string {
  switch (reason) {
    case "empty":
      return "Enter a name.";
    case "too_long":
      return `Too long. Use at most ${DISPLAY_NAME_MAX_LENGTH} characters.`;
    case "bad_characters":
    case "not_text":
      return "That name has a character that can't be used.";
  }
}

/** What the row says about a name before it asks the server, or null when it is fine. */
export function displayNameDraftProblem(draft: string): string | null {
  const valid = validateDisplayName(draft);
  return valid.ok ? null : valid.error.code === "invalid_display_name" ? displayNameErrorMessage(valid.error.reason) : "Couldn't save that. Try again.";
}
