// The app's feedback: the rules in feedback.ts, on Postgres. Start at
// feedback.ts for the rules.
//
// This file reaches the database. Client code imports rule.ts instead.
import { requireFlag } from "../flags";
import { deployedVersion } from "../version/refresh";
import { createFeedbackAsk } from "./ask";
import { postgresFeedbackAskStore } from "./ask-postgres";
import { createFeedback } from "./feedback";
import { postgresFeedbackStore } from "./postgres";

export { createFeedback, INBOX_LIMIT, type Feedback, type FeedbackDeps, type FeedbackReport, type FeedbackStore } from "./feedback";
export {
  ASK_EVERY_DAYS,
  askDueByTime,
  askOnThisStart,
  createFeedbackAsk,
  MIN_SORTED_TITLES,
  type FeedbackAskStore,
  type FeedbackAsks,
} from "./ask";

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

// Asking for feedback once a week (issue 317). Start at ask.ts for the rules.
const asks = createFeedbackAsk({ store: postgresFeedbackAskStore });

/** Whether the app should ask this account for feedback now. See FeedbackAsks.getFeedbackAsk. */
export const getFeedbackAsk = asks.getFeedbackAsk;

/** Claims the ask the app is about to show, unless one counted within the week. See FeedbackAsks.claimFeedbackAsk. */
export const claimFeedbackAsk = asks.claimFeedbackAsk;

/**
 * Whether the account is due an ask, for the app shell, which must render whatever happens here: any failure reads as
 * not due (logged), so the ask can never keep the deck from opening (VISION invariant 8). It comes up on a later start.
 */
export async function getFeedbackAskForShell(userId: string): Promise<boolean> {
  try {
    const result = await asks.getFeedbackAsk(userId);
    if (result.ok) return result.value.due;
    console.error("feedback: could not read the ask:", result.error.code);
  } catch (error) {
    // The error's kind only: a failed query's message carries its parameters.
    console.error(`feedback: could not read the ask (${error instanceof Error ? error.name : typeof error})`);
  }
  return false;
}

/**
 * The newest reports with no flag check, for scripts/feedback.ts only (an
 * operator at a terminal, like scripts/flags.ts). The app and the AI
 * connection never call it.
 */
export function listFeedbackForOperator(limit: number) {
  return postgresFeedbackStore.newest(limit);
}
