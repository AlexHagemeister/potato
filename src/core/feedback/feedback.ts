// Feedback (issue 255): anyone signed in can tell Alex about a bug, a snag,
// or a wish, and the accounts with the `feedback-inbox` flag can read what
// was sent.
//
// The rules, here in core so the app and the future AI connection get the
// same answers (CLAUDE.md architecture rule 3, VISION invariant 7):
//
//   - Sending is for every signed-in account, with no flag. The text is
//     trimmed and 1 to MAX_FEEDBACK_LENGTH characters (rule.ts). The screen it
//     came from is kept as a path only, and the version is the commit this
//     server runs, which the caller can't choose.
//   - At most FEEDBACK_PER_DAY reports a day per account. The count and the
//     report are written in one statement (postgres.ts), so a burst of sends
//     can't pass the cap.
//   - Reading is only for an account with the `feedback-inbox` flag. That
//     flag is a standing permission, not a feature waiting for release: it
//     must never be released, since a release would show every report, and
//     who sent it, to every account. Everyone else gets `feature_off`.
//   - Each report keeps where it was written: Profile's row ("profile") or
//     the weekly prompt ("prompt", issue 317, ask.ts). Anything else the
//     caller says is "profile" (rule.ts feedbackSource).
//   - The reports leave with the account that sent them (a cascade on the
//     user row, core/account/delete.ts).
//
// createFeedback binds the rules to a flag check, a store, and the version.
// The app binds the real ones in index.ts. Tests bind the same store to a
// throwaway database (src/db/test-database.ts).
import { fail, ok, validateUserId, type Result } from "../result";
import { checkFeedbackText, FEEDBACK_PER_DAY, feedbackSource, screenPath, type FeedbackSource } from "./rule";

/** One report as the inbox shows it. */
export interface FeedbackReport {
  id: string;
  text: string;
  /** The path of the screen the form was opened on, or null. */
  screen: string | null;
  /** The commit the server that took the report ran, or null (a local run). */
  version: string | null;
  /** Where it was written: Profile's row, or the weekly prompt. */
  source: FeedbackSource;
  /** When it was sent, as an ISO string. */
  sentAt: string;
  sender: {
    /** The name friends see when the sender has set one, otherwise the Google name. */
    name: string;
    username: string | null;
    /** The sign-in email, given only when the sender has no username to tell them apart by. */
    email: string | null;
  };
}

/** A new report, checked, as the store writes it. */
export interface NewFeedback {
  userId: string;
  text: string;
  screen: string | null;
  version: string | null;
  source: FeedbackSource;
}

export interface FeedbackStore {
  /**
   * Counts one report against the account's day and stores it, in one
   * statement. `too_many` when the account has sent `max` already since its
   * day began (the day begins at its first report after the last day ended),
   * and then nothing is stored. `unknown_user` when no user has this id.
   */
  add(report: NewFeedback, max: number): Promise<{ id: string } | "too_many" | "unknown_user">;
  /** The newest `limit` reports, newest first. */
  newest(limit: number): Promise<FeedbackReport[]>;
}

export interface FeedbackDeps {
  /** Ok when the `feedback-inbox` flag is on for this account, otherwise `feature_off`. */
  requireInbox: (userId: unknown) => Promise<Result<null>>;
  store: FeedbackStore;
  /** The commit this server runs, or null. */
  version: () => string | null;
}

/** The most reports the inbox shows at once. It has no paging yet. */
export const INBOX_LIMIT = 200;

export function createFeedback(deps: FeedbackDeps) {
  /**
   * Stores a report from this user. `text` and `screen` come straight from
   * the caller and are checked here: invalid text is `invalid_feedback`, and
   * a screen that is not an in-app path is stored as null, and a source other than "prompt" as "profile" (rule.ts).
   */
  async function sendFeedback(
    userId: unknown,
    input: { text: unknown; screen?: unknown; source?: unknown },
  ): Promise<Result<{ id: string }>> {
    const user = validateUserId(userId);
    if (!user.ok) return user;
    const checked = checkFeedbackText(input.text);
    if (!checked.ok) return fail({ code: "invalid_feedback", reason: checked.reason });
    const added = await deps.store.add(
      {
        userId: user.value,
        text: checked.text,
        screen: screenPath(input.screen),
        version: deps.version(),
        source: feedbackSource(input.source),
      },
      FEEDBACK_PER_DAY,
    );
    if (added === "too_many") return fail({ code: "too_much_feedback" });
    if (added === "unknown_user") return fail({ code: "unknown_user" });
    return ok(added);
  }

  /** The newest reports, newest first, for an account with the `feedback-inbox` flag. Everyone else gets `feature_off`. */
  async function listFeedback(readerId: unknown): Promise<Result<FeedbackReport[]>> {
    const reader = validateUserId(readerId);
    if (!reader.ok) return reader;
    const allowed = await deps.requireInbox(reader.value);
    if (!allowed.ok) return allowed;
    return ok(await deps.store.newest(INBOX_LIMIT));
  }

  return { sendFeedback, listFeedback };
}

export type Feedback = ReturnType<typeof createFeedback>;
