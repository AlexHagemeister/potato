// The app's feedback: the rules in feedback.ts, on Postgres. Start at
// feedback.ts for the rules.
//
// This file reaches the database. Client code imports rule.ts instead.
import { requireFlag } from "../flags";
import { deployedVersion } from "../version/refresh";
import { createFeedback } from "./feedback";
import { postgresFeedbackStore } from "./postgres";

export { createFeedback, INBOX_LIMIT, type Feedback, type FeedbackDeps, type FeedbackReport, type FeedbackStore } from "./feedback";

const feedback = createFeedback({
  requireInbox: (userId) => requireFlag(userId, "feedback-inbox"),
  store: postgresFeedbackStore,
  // The same commit GET /api/version reports.
  version: () => deployedVersion(process.env),
});

/** Stores a report from this user. See createFeedback's sendFeedback. */
export const sendFeedback = feedback.sendFeedback;

/** The newest reports, for an account with the `feedback-inbox` flag. See createFeedback's listFeedback. */
export const listFeedback = feedback.listFeedback;

/**
 * The newest reports with no flag check, for scripts/feedback.ts only (an
 * operator at a terminal, like scripts/flags.ts). The app and the AI
 * connection never call it.
 */
export function listFeedbackForOperator(limit: number) {
  return postgresFeedbackStore.newest(limit);
}
