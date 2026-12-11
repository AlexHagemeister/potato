// The app's usernames: the rules in usernames.ts, on Postgres. Start at usernames.ts for the rules.
//
// This file reaches the database. Client code imports rule.ts instead.

import { getFriendSettings } from "../friends";
import { lastNoteClosedAt } from "../whats-new";
import { createUsernameAsk, FRIENDS_RELEASED_AT, type UsernameAsk } from "./ask";
import { postgresUsernameAskStore } from "./ask-postgres";
import { postgresUsernameStore } from "./postgres";
import { createUsernames } from "./usernames";

export { createUsernames, type Usernames, type UsernameStore } from "./usernames";
export {
  askDue,
  askOnThisStart,
  createUsernameAsk,
  FRIENDS_RELEASED_AT,
  REMINDER_DAYS,
  type AskAnswer,
  type AskFacts,
  type AskKind,
  type UsernameAsk,
  type UsernameAsks,
  type UsernameAskStore,
} from "./ask";
export { USERNAME_MAX_LENGTH, USERNAME_MIN_LENGTH, validateUsername, type UsernameProblem } from "./rule";

const usernames = createUsernames({ store: postgresUsernameStore });

/** The user's username, or null. See Usernames.getUsername. */
export const getUsername = usernames.getUsername;

/** Sets or changes the user's username. See Usernames.setUsername. */
export const setUsername = usernames.setUsername;

/** Sets the user's first username, never replacing one. See Usernames.pickFirstUsername. */
export const pickFirstUsername = usernames.pickFirstUsername;

// Asking for a username (issue 236). Start at ask.ts for the rules.
//
// friendsSince is the `friends` flag's release time, kept when the flag was
// removed, as the What's-new note for Friends keeps it for its date. An
// account created after that time is new, and everyone else's week starts no
// earlier.
const asks = createUsernameAsk({
  friendsSince: FRIENDS_RELEASED_AT,
  store: postgresUsernameAskStore,
  noteClosedAt: lastNoteClosedAt,
  displayName: async (userId) => {
    const settings = await getFriendSettings(userId);
    return settings.ok ? settings.value.displayName : null;
  },
});

/** Whether the account has a username, and the ask due for it now. See UsernameAsks.getUsernameAsk. */
export const getUsernameAsk = asks.getUsernameAsk;

/** What the app shell is told about asking. */
export interface ShellAsk {
  /** The ask that is due now, or null. */
  ask: UsernameAsk | null;
  /** Nothing is left to ask this account: it has a username. An ask on screen goes away. */
  settled: boolean;
}

/**
 * The same, for the app shell, which must render whatever happens here: any
 * failure or refusal reads as nothing to ask (logged). So the ask can never keep the deck from
 * opening (VISION invariant 8). It comes up on a later start.
 */
export async function getUsernameAskForShell(userId: string): Promise<ShellAsk> {
  try {
    const result = await asks.getUsernameAsk(userId);
    if (result.ok) return { ask: result.value.ask, settled: result.value.hasUsername };
    console.error("usernames: could not read the ask:", result.error);
  } catch (error) {
    console.error("usernames: could not read the ask:", error);
  }
  return { ask: null, settled: false };
}

/** Records that the app has just asked this account. See UsernameAsks.markUsernameAsked. */
export const markUsernameAsked = asks.markUsernameAsked;
