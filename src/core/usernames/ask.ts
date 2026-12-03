// Asking for a username (issue 236): when the app itself brings it up, for an
// account that has none. Part of Friends (issue 221), so behind the `friends`
// flag like the rest of this folder.
//
// The rules, all here in core so the app and the future AI connection get the
// same answers (CLAUDE.md architecture rule 3, VISION invariant 7):
//
//   - An account with a username is never asked, on any device. Whether it
//     has one is read from the database on each app start.
//   - A new account is asked once, as a step of first-run setup ("setup").
//     New means created at or after the moment the flag reached it, which is
//     exactly the accounts What's new never tells about Friends
//     (whats-new.ts): everyone else gets that note, with its button, as their
//     first ask.
//   - After that, an account still without a username gets a reminder
//     ("reminder") at most once every REMINDER_DAYS. The week is counted from
//     the latest of: the last time the app asked (the setup step or a
//     reminder), the last time the account closed What's new, and the moment
//     the flag reached the account. So a reminder never follows the note, or
//     another ask, by less than a week.
//   - Nothing is asked on an app start where a What's-new note is showing
//     (askOnThisStart).
//   - The time of the last ask is kept on the server, per account, not on the
//     device: "at most once a week" then holds across a phone's browser, its
//     home-screen app (which has storage of its own), and a laptop.
//   - Asking never requires an answer. Every ask can be closed, and the app
//     underneath is never held back by it (VISION invariant 8).
//
// The Friends tab asks too, when it is opened without a username (the tab's
// own first step). That ask is not counted here: it is the person's own move.
//
// With the flag off for an account, both functions answer `feature_off`
// before they read or write anything else.
//
// createUsernameAsk binds the rules to the flag, a store, and two reads from
// other parts of core. The app binds the real ones in index.ts. Tests bind
// fakes.

import { suggestUsername } from "../friends/rule";
import { fail, ok, validateUserId, type Result } from "../result";

/** The least time between two asks. Alex, 2026-12-01: "at most once a week". */
export const REMINDER_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

/** How the app asks: as a step of first-run setup, or as a reminder to someone who had the app before. */
export type AskKind = "setup" | "reminder";

/** What the rule needs to know about one account at one moment. */
export interface AskFacts {
  hasUsername: boolean;
  /** When the account was created. */
  createdAt: Date;
  /** When the flag reached the account (flags/since.ts). */
  flagSince: Date;
  /** When the app last asked, or null when it never has. */
  askedAt: Date | null;
  /** When the account last closed What's new, or null when it never has. */
  noteClosedAt: Date | null;
  now: Date;
}

/** Whether an ask is due for this account now, and which. Null: none. Pure. */
export function askDue(facts: AskFacts): AskKind | null {
  if (facts.hasUsername) return null;
  if (facts.askedAt === null && facts.createdAt.getTime() >= facts.flagSince.getTime()) return "setup";
  const last = Math.max(facts.flagSince.getTime(), facts.askedAt?.getTime() ?? 0, facts.noteClosedAt?.getTime() ?? 0);
  return facts.now.getTime() - last >= REMINDER_DAYS * DAY_MS ? "reminder" : null;
}

/** An ask as the app shell gets it. */
export interface UsernameAsk {
  kind: AskKind;
  /** A username made from the person's name, to start the field with. Null when the name gives none. */
  suggestion: string | null;
}

/**
 * The ask for this app start: none while a What's-new note is showing, so a
 * person is never asked twice at once. The note is shown first and the ask
 * waits for a later start.
 */
export function askOnThisStart(ask: UsernameAsk | null, start: { noteShowing: boolean }): UsernameAsk | null {
  return start.noteShowing ? null : ask;
}

/** What the store holds for one account. */
export interface AskAccount {
  createdAt: Date;
  hasUsername: boolean;
  askedAt: Date | null;
}

export interface UsernameAskStore {
  /** The account's facts, or null when no user has this id. */
  read(userId: string): Promise<AskAccount | null>;
  /** Records that the app asked this user at `at`, replacing any earlier time. `unknown_user`: no user has this id. */
  markAsked(userId: string, at: Date): Promise<"saved" | "unknown_user">;
}

/** The answer for one account at one moment. */
export interface AskAnswer {
  /** The account has a username, so nothing is ever asked again. */
  hasUsername: boolean;
  /** The ask that is due now, or null. Always null with a username. */
  ask: UsernameAsk | null;
}

export interface UsernameAsks {
  /** Whether the account has a username, and the ask that is due for it now. Errors: `feature_off`, `invalid_user`, `unknown_user`. */
  getUsernameAsk(userId: unknown): Promise<Result<AskAnswer>>;
  /**
   * Records that the app has just asked this account, which starts the week
   * before the next reminder. Errors: `feature_off`, `invalid_user`, `unknown_user`.
   */
  markUsernameAsked(userId: unknown): Promise<Result<null>>;
}

export function createUsernameAsk(deps: {
  /** When the Friends flag reached this account, or null when it is off for it (flags/since.ts). */
  flagOnSince: (userId: string) => Promise<Date | null>;
  store: UsernameAskStore;
  /** When this account last closed What's new, or null. */
  noteClosedAt: (userId: string) => Promise<Date | null>;
  /** The name others see for this account, to make a suggestion from. Null, or a throw, when it can't be read: the ask then shows with an empty field. */
  displayName: (userId: string) => Promise<string | null>;
  now?: () => Date;
}): UsernameAsks {
  const { flagOnSince, store, noteClosedAt, displayName } = deps;
  const now = deps.now ?? (() => new Date());

  async function getUsernameAsk(userId: unknown): Promise<Result<AskAnswer>> {
    const u = validateUserId(userId);
    const flagSince = u.ok ? await flagOnSince(u.value) : null;
    if (flagSince === null) return fail({ code: "feature_off" });
    if (!u.ok) return u;
    const account = await store.read(u.value);
    if (!account) return fail({ code: "unknown_user" });
    // The common case, an account with a username, ends here with one read.
    if (account.hasUsername) return ok({ hasUsername: true, ask: null });
    // Side by side, so an account without one waits for one more round trip, not two. The name is read even when
    // no ask turns out to be due: only accounts with no username get here. It is only for the suggestion, so a
    // failed read gives an empty field, never a lost ask.
    const [closedAt, name] = await Promise.all([
      noteClosedAt(u.value),
      displayName(u.value).catch((error: unknown) => {
        console.error("usernames: could not read the name for a suggestion:", error);
        return null;
      }),
    ]);
    const kind = askDue({ ...account, flagSince, noteClosedAt: closedAt, now: now() });
    if (kind === null) return ok({ hasUsername: false, ask: null });
    return ok({ hasUsername: false, ask: { kind, suggestion: suggestUsername(name) } });
  }

  async function markUsernameAsked(userId: unknown): Promise<Result<null>> {
    const u = validateUserId(userId);
    const flagSince = u.ok ? await flagOnSince(u.value) : null;
    if (flagSince === null) return fail({ code: "feature_off" });
    if (!u.ok) return u;
    const outcome = await store.markAsked(u.value, now());
    return outcome === "unknown_user" ? fail({ code: "unknown_user" }) : ok(null);
  }

  return { getUsernameAsk, markUsernameAsked };
}
