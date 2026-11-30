// The app's usernames: the rules in usernames.ts, behind the `friends` flag,
// on Postgres. Start at usernames.ts for the rules.
//
// This file reaches the database. Client code imports rule.ts instead.

import { requireFlag } from "../flags";
import { postgresUsernameStore } from "./postgres";
import { createUsernames } from "./usernames";

export { createUsernames, type Usernames, type UsernameStore } from "./usernames";
export { USERNAME_MAX_LENGTH, USERNAME_MIN_LENGTH, validateUsername, type UsernameProblem } from "./rule";

const usernames = createUsernames({
  requireFlag: (userId) => requireFlag(userId, "friends"),
  store: postgresUsernameStore,
});

/** The user's username, or null. See Usernames.getUsername. */
export const getUsername = usernames.getUsername;

/** Sets or changes the user's username. See Usernames.setUsername. */
export const setUsername = usernames.setUsername;
