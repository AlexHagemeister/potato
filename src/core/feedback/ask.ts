// Asking for feedback (issue 317): about once a week, the app itself asks a
// person what they think, with a box to type in, instead of waiting for them
// to find Profile's feedback row (issue 255). What they send goes through
// sendFeedback (feedback.ts), so the daily cap and the inbox are unchanged.
//
// The rules, all here in core so the app and the future AI connection get the
// same answers (CLAUDE.md architecture rule 3, VISION invariant 7):
//
//   - At most once every ASK_EVERY_DAYS per account. The time of the last ask
//     is kept on the server, per account, so the week holds across a phone's
//     browser, its home-screen app, and a laptop.
//   - An ask counts from the moment the app is about to show it, whatever
//     the person does next: sending, closing it, or closing the app. So
//     closing it counts as being asked (ask-show.ts says when it shows).
//   - The app claims the ask before it shows (claimFeedbackAsk), and the
//     claim succeeds only when no ask counted within the week, in one
//     statement. So a second page or device, open since before the first
//     one asked, does not ask again: its answer from its own start is stale.
//   - Never in an account's first days: not while it is a new account, the
//     same window first-run onboarding uses (onboarding/rules.ts,
//     NEW_ACCOUNT_DAYS). Never in its first sessions either: not until it has
//     sorted at least MIN_SORTED_TITLES titles, so the question "are you
//     digging Potato?" reaches someone who has used it enough to say. Both
//     read what the database already keeps (the user row, the title rows).
//   - Never on an app start where a What's-new note shows or the app asks for
//     a username (askOnThisStart): one ask at a time. It waits for a later
//     start, and since nothing was shown, nothing was counted.
//   - Asking never requires an answer, and the app underneath is never held
//     back by it (VISION invariant 8).
//
// createFeedbackAsk binds the rules to a store. The app binds the real one in
// index.ts. Tests bind the same store to a throwaway database
// (src/db/test-database.ts).

import { isNewAccount } from "../onboarding/rules";
import { fail, ok, validateUserId, type Result } from "../result";

/** The least time between two asks. Alex, 2026-12-04: "About once a week". */
export const ASK_EVERY_DAYS = 7;

/** How many titles an account has sorted (on any list, Skipped too) before it is ever asked. About one sitting's worth. */
export const MIN_SORTED_TITLES = 10;

const DAY_MS = 24 * 60 * 60 * 1000;

/** What the time rule needs to know about one account at one moment. */
export interface FeedbackAskFacts {
  /** When the account was created. */
  createdAt: Date;
  /** When the app last asked, or null when it never has. */
  askedAt: Date | null;
  now: Date;
}

/**
 * Whether the account's time has come: past its first days, and a week or more since the last ask. Pure. The
 * sorted-titles floor is the other half of the rule (createFeedbackAsk), read only when this says yes.
 */
export function askDueByTime(facts: FeedbackAskFacts): boolean {
  if (isNewAccount({ createdAt: facts.createdAt, now: facts.now })) return false;
  if (facts.askedAt === null) return true;
  return facts.now.getTime() - facts.askedAt.getTime() >= ASK_EVERY_DAYS * DAY_MS;
}

/**
 * Whether to ask on this app start: never while a What's-new note shows or a username ask is due, so a person is
 * never asked twice at once. Those come first, and this waits for a later start.
 */
export function askOnThisStart(due: boolean, start: { noteShowing: boolean; usernameAsking: boolean }): boolean {
  return due && !start.noteShowing && !start.usernameAsking;
}

/** What the store holds for one account. */
export interface FeedbackAskAccount {
  createdAt: Date;
  askedAt: Date | null;
}

export interface FeedbackAskStore {
  /** The account's facts, or null when no user has this id. */
  read(userId: string): Promise<FeedbackAskAccount | null>;
  /** Whether the account has at least `atLeast` title rows, on any list. */
  hasSorted(userId: string, atLeast: number): Promise<boolean>;
  /**
   * Records an ask at `at`, in one statement, only when the last one was `everyDays` or more before it (or there was
   * none). `claimed`: this ask counts. `too_soon`: one counted less than `everyDays` ago, and nothing was written.
   * Two at once: only one is `claimed`. `unknown_user`: no user has this id.
   */
  claimAsk(userId: string, at: Date, everyDays: number): Promise<"claimed" | "too_soon" | "unknown_user">;
}

export interface FeedbackAsks {
  /** Whether the app should ask this account for feedback now. Errors: `invalid_user`, `unknown_user`. */
  getFeedbackAsk(userId: unknown): Promise<Result<{ due: boolean }>>;
  /**
   * Claims the ask the app is about to show: records it, which starts the week before the next one, unless another
   * page or device asked within the week. `counts: false` then, and the app does not show it. Errors: `invalid_user`,
   * `unknown_user`.
   */
  claimFeedbackAsk(userId: unknown): Promise<Result<{ counts: boolean }>>;
}

export function createFeedbackAsk(deps: { store: FeedbackAskStore; now?: () => Date }): FeedbackAsks {
  const { store } = deps;
  const now = deps.now ?? (() => new Date());

  async function getFeedbackAsk(userId: unknown): Promise<Result<{ due: boolean }>> {
    const u = validateUserId(userId);
    if (!u.ok) return u;
    const account = await store.read(u.value);
    if (!account) return fail({ code: "unknown_user" });
    // The common case, an account asked this week, ends here with one read. The count is read only when the time is right.
    if (!askDueByTime({ ...account, now: now() })) return ok({ due: false });
    return ok({ due: await store.hasSorted(u.value, MIN_SORTED_TITLES) });
  }

  async function claimFeedbackAsk(userId: unknown): Promise<Result<{ counts: boolean }>> {
    const u = validateUserId(userId);
    if (!u.ok) return u;
    const outcome = await store.claimAsk(u.value, now(), ASK_EVERY_DAYS);
    if (outcome === "unknown_user") return fail({ code: "unknown_user" });
    return ok({ counts: outcome === "claimed" });
  }

  return { getFeedbackAsk, claimFeedbackAsk };
}
