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
// feedback-inbox: who may read the feedback people send (issue 255). Not a
//   feature waiting for release but a standing permission for the reader.
//   Never release it: a release would show every report, and who sent it,
//   to every account. Grant it to the reader alone.
// notifications: phone notifications for friend requests and friends'
//   activity (issue 369). Who is told decides: an account without the flag
//   is sent nothing, whoever acted.

/** What a flag name may look like: lowercase letters, digits, and inner dashes, 1 to 40 characters. */
export const FLAG_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

export const FEATURE_FLAGS = ["feedback-inbox", "notifications"] as const satisfies readonly string[];

/** A flag named in FEATURE_FLAGS. */
export type FlagName = (typeof FEATURE_FLAGS)[number];

/**
 * Flags that are permissions, not features waiting for release: on for the
 * accounts granted them and never for everyone. The flags tool refuses to
 * release one, on any database and with --alex-approved too (admin.ts
 * releaseFlag), the decision ignores a release row for one (flags.ts,
 * since.ts), and they are never removed as scaffolding.
 *
 * feedback-inbox: a release would show every report people sent, and who
 * sent it, to every account.
 */
export const NEVER_RELEASE: ReadonlySet<string> = new Set<FlagName>(["feedback-inbox"]);

/** Why a flag may never be released, or null when it may. */
export function neverReleaseReason(flag: string): string | null {
  return NEVER_RELEASE.has(flag)
    ? `${flag} is a permission, not a feature, and is never released (NEVER_RELEASE in src/core/flags/registry.ts). Releasing it would give every account what only its grants should have. Grant it to an account instead.`
    : null;
}
