// The value lists the tables' text columns allow. They live apart from
// schema.ts so code that runs in the browser (a status check in
// core/library/validate.ts) can use them without pulling in every table
// definition, and with it the names of tables a hidden feature owns
// (CLAUDE.md, Feature flags: "nothing of the feature shows").
export const MEDIA_TYPES = ["movie", "tv"] as const;
export const TITLE_STATUSES = ["watchlist", "passed", "seen", "skipped"] as const;
export const REVIEW_VISIBILITIES = ["private", "friends"] as const;
export const FRIENDSHIP_STATUSES = ["pending", "declined", "withdrawn", "friends"] as const;
/** Where a feedback report was written: Profile's feedback row, or the weekly prompt (issue 317). */
export const FEEDBACK_SOURCES = ["profile", "prompt"] as const;
