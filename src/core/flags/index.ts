// The app's feature flags: the names in registry.ts, read from Postgres.
// Start at flags.ts for the rule.

import { createFlags } from "./flags";
import { postgresFlagStore } from "./postgres";
import { FEATURE_FLAGS } from "./registry";

export { createFlags, type Flags, type FlagState, type FlagStore } from "./flags";
export { FEATURE_FLAGS, FLAG_NAME_PATTERN, type FlagName } from "./registry";

export const flags = createFlags(FEATURE_FLAGS, postgresFlagStore);

/** Whether the flag is on for this account (null: signed out). See Flags.isOn. */
export const isFlagOn = flags.isOn;

/** Ok when the flag is on for this account, otherwise `feature_off`. See Flags.require. */
export const requireFlag = flags.require;
