// Every feature flag the app knows, by name (issue 230). A feature built over
// several PRs is hidden behind a flag until Alex releases it (CLAUDE.md,
// "Feature flags"). The steps to add, grant, release, and remove one are in
// .claude/skills/feature-flags/SKILL.md.
//
// Only the names live here. Which accounts have early access, and whether a
// flag is released, live in the database (feature_flag_grants and
// feature_flag_releases), so neither needs a deploy and no account is named
// in this public repo.
//
// A name that is not in this list is off for everyone, whatever the database
// holds, and naming it in a check is a type error.
//
// friends: the Friends feature (issue 221), from usernames (issue 222) on.
// pull-search: search opens by pulling down, and the Search tab goes (issue 252).
// feedback-inbox: who may read the feedback people send (issue 255). Not a
//   feature waiting for release but a standing permission for the reader.
//   Never release it: a release would show every report, and who sent it,
//   to every account. Grant it to the reader alone.

/** What a flag name may look like: lowercase letters, digits, and inner dashes, 1 to 40 characters. */
export const FLAG_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

export const FEATURE_FLAGS = ["friends", "pull-search", "feedback-inbox"] as const satisfies readonly string[];

/** A flag named in FEATURE_FLAGS. */
export type FlagName = (typeof FEATURE_FLAGS)[number];
