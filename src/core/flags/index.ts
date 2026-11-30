// The app's feature flags: the names in registry.ts, read from Postgres.
// Start at flags.ts for the rule.

import { createFlags } from "./flags";
import { postgresFlagStore, postgresFlagTimesStore } from "./postgres";
import { FEATURE_FLAGS } from "./registry";
import { createFlagSince } from "./since";

export { createFlags, type Flags, type FlagState, type FlagStore } from "./flags";
export { createFlagSince, type FlagTimes, type FlagTimesStore } from "./since";
export { FEATURE_FLAGS, FLAG_NAME_PATTERN, type FlagName } from "./registry";

export const flags = createFlags(FEATURE_FLAGS, postgresFlagStore);

/** Whether the flag is on for this account (null: signed out). See Flags.isOn. */
export const isFlagOn = flags.isOn;

/** Ok when the flag is on for this account, otherwise `feature_off`. See Flags.require. */
export const requireFlag = flags.require;

/** When the flag reached this account, or null when it is off for it. See since.ts. */
export const flagOnSince = createFlagSince(FEATURE_FLAGS, postgresFlagTimesStore);
