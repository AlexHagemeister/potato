// First-run onboarding (issue 139): the rules, with no browser or framework code. Alex's order, from trying it on
// his phone: first the instructions to save the app to the home screen (the install prompt, issue 138), then a hint
// on each of the four card buttons in turn, then one hint on the Profile tab, where the country and streaming
// services are set. The deck is underneath the whole time, and every step closes with one tap. Onboarding writes
// nothing to the database: its only record is a mark on the device.
//
// "New" is decided from the account's creation time, which the auth tables already keep (isNewAccount), with no
// schema change. Progress lives on the device, keyed by user, so a reload carries on where the person was and an
// existing user on a shared device never inherits someone else's. Once finished, a mark on the device keeps it from
// coming back.

import { INSTALL_SEEN_KEY, readSeenMark, writeSeenMark, type SeenStorage } from "../install/guide";

/** The four card buttons, in their order on screen (VISION: The deck). */
export type HintButton = "pass" | "skip" | "watchlist" | "seen";

/** What a hint points at: one of the four card buttons, or the Profile tab in the tab bar. */
export type HintTarget = HintButton | "profile";

export interface Hint {
  target: HintTarget;
  /** The name the button or tab shows. */
  label: string;
  text: string;
}

/**
 * One hint per button, left to right, matching the buttons on screen, then one on the Profile tab. Skip is the least
 * obvious, so its hint says the card goes on no list and comes back later. How much later is an open tension in
 * VISION, so no length is named. The Profile hint is optional in tone: setting services is an extra, never required.
 */
export const HINTS: readonly Hint[] = [
  { target: "pass", label: "Pass", text: "Not for you. It goes to Passed and won't come back." },
  { target: "skip", label: "Skip", text: "Not ready to decide? It goes on no list and comes back to the deck later." },
  { target: "watchlist", label: "Watchlist", text: "You want to watch it. It goes on your Watchlist." },
  { target: "seen", label: "Seen it", text: "You've watched it. Rate it, and it goes on your Seen list." },
  { target: "profile", label: "Profile", text: "Set your country and streaming services here, if you like." },
];

/** How long after an account is created onboarding may still start on a device that hasn't finished it. */
export const NEW_ACCOUNT_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A new account: created less than NEW_ACCOUNT_DAYS ago. Not "has no rows yet": on an iPhone the home-screen app
 * keeps its own sign-in and storage, apart from Safari's, so someone who sorted a few cards in Safari before
 * installing still gets the hints there. An account exactly NEW_ACCOUNT_DAYS old is no longer new.
 */
export function isNewAccount({ createdAt, now }: { createdAt: Date; now: Date }): boolean {
  return now.getTime() - createdAt.getTime() < NEW_ACCOUNT_DAYS * DAY_MS;
}

/** Where the person is: the index into HINTS of the hint on screen. HINTS.length means finished. */
export interface Progress {
  hint: number;
}

export const FIRST_PROGRESS: Progress = { hint: 0 };

export function isFinished(progress: Progress): boolean {
  return progress.hint >= HINTS.length;
}

/** The hint to show, or null once finished. */
export function currentHint(progress: Progress): Hint | null {
  return HINTS[progress.hint] ?? null;
}

/** The home-screen prompt, as far as onboarding needs to know it. */
export interface InstallFacts {
  /** The prompt has had its one chance to open by itself on this load (it opens first, or not at all). */
  checked: boolean;
  /** The prompt is on screen. */
  open: boolean;
}

/** The What's-new screen (issue 231), as far as onboarding needs to know it. */
export interface WhatsNewFacts {
  /** Notes are waiting to show or are on screen. False once the screen is closed, or when there were none. */
  pending: boolean;
}

/** Another layer of the shell that takes its turn before the hints (the shell's extra layer), as far as onboarding needs to know it. */
export interface OtherLayerFacts {
  /** The layer is still to come or on screen. False once it is closed, or when this load has none. */
  pending: boolean;
}

/**
 * The hint to show now. The home-screen instructions come first: no hint shows until the prompt has had its chance
 * to open, and none while it is up. The prompt skips opening by itself only when the app is already running from the
 * home screen or the prompt was already seen on this device. Then it never opens and the hints start at once.
 * What's new comes second: it waits for the prompt the same way, and no hint shows until it is closed, so a person
 * never has two layers up at once. The same goes for any other layer of the shell that is waiting or up.
 */
export function hintToShow(
  progress: Progress | null,
  install: InstallFacts,
  whatsNew: WhatsNewFacts,
  other: OtherLayerFacts = { pending: false },
): Hint | null {
  if (!progress || !install.checked || install.open || whatsNew.pending || other.pending) return null;
  return currentHint(progress);
}

export type OnboardingEvent =
  /**
   * A card was sorted, with any button. A button hint that was on screen for the sort has been used: the person has
   * tried a button, even if they then undo the sort. One that was not (another layer of the shell was up and the
   * hint waited behind it, or the deck had no card) is left for later, so no hint is used up unseen. The Profile hint
   * is about the tab, not the buttons, so a sort leaves it up.
   */
  | { kind: "tapped"; hintOnScreen: boolean }
  /** The hint's "Got it". */
  | { kind: "next" }
  /** "Hide tips": the rest of the hints go too, and onboarding is finished. */
  | { kind: "hide_hints" };

/**
 * The next progress. A sort made with the hint on screen, or a "Got it", moves on from a button hint; only "Got it" moves on from the Profile hint,
 * which is the last, so it finishes onboarding. Pure, so the same events always give the same progress, and an
 * event that changes nothing returns the same object.
 */
export function advance(progress: Progress, event: OnboardingEvent): Progress {
  if (isFinished(progress)) return progress;
  switch (event.kind) {
    case "tapped":
      if (!event.hintOnScreen || HINTS[progress.hint]?.target === "profile") return progress;
      return { hint: progress.hint + 1 };
    case "next":
      return { hint: progress.hint + 1 };
    case "hide_hints":
      return { hint: HINTS.length };
  }
}

/**
 * Whether the deck's sort count changing from `last` to `now` means a new sort. The deck counts each sort as it is
 * made (Seen it once its rating is saved), and nothing else. Toast ids are not used: a toast put back after a failed
 * save, or an Undo offered again after it got no answer, gets a new id but is not a sort. The count starts at 0 when
 * the deck starts for a user, so a drop is a restart, not a sort. The caller starts from the count it first sees.
 */
export function isNewSort(last: number, now: number): boolean {
  return now > last;
}

/** What the device holds for this user. `done` is null when storage can't be read, or won't keep a write. */
export interface DeviceRecord {
  done: boolean | null;
  progress: Progress | null;
}

/**
 * Whether onboarding runs on this load, and from where. Null means it doesn't. Never when the device can't keep
 * a mark (it would start over on every load), never once finished, and otherwise only for a new account. Progress
 * already on the device carries on even if the account has since passed NEW_ACCOUNT_DAYS.
 */
export function startingProgress({ isNew, device }: { isNew: boolean; device: DeviceRecord }): Progress | null {
  if (device.done !== false) return null;
  if (device.progress) return device.progress;
  return isNew ? FIRST_PROGRESS : null;
}

// ---- The device's record ----
// The same storage helpers as the home-screen prompt (PR 141), with the same handling of storage that reads but
// won't save: readSeenMark proves an unmarked storage with a test write. They are written for the install key, so
// a thin adapter moves them onto this user's onboarding key.

const KEY_PREFIX = "potato.onboarding.v1";

export function doneKey(userId: string): string {
  return `${KEY_PREFIX}.${userId}.done`;
}

export function progressKey(userId: string): string {
  return `${KEY_PREFIX}.${userId}.progress`;
}

/** A SeenStorage whose install key, and every key under it, sits under `key` instead. */
function rekeyed(storage: SeenStorage, key: string): SeenStorage {
  const map = (k: string) => (k.startsWith(INSTALL_SEEN_KEY) ? key + k.slice(INSTALL_SEEN_KEY.length) : k);
  return {
    getItem: (k) => storage.getItem(map(k)),
    setItem: (k, v) => storage.setItem(map(k), v),
    removeItem: (k) => storage.removeItem(map(k)),
  };
}

/**
 * Reads a progress value back, or null when it is missing or not one this build can use. Only the hint index is
 * read, so a value an earlier build of this PR wrote (with more fields) carries on at its hint.
 */
export function parseProgress(raw: string | null): Progress | null {
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const hint = (value as Record<string, unknown>).hint;
  if (typeof hint !== "number" || !Number.isInteger(hint) || hint < 0 || hint >= HINTS.length) return null;
  return { hint };
}

export function readDeviceRecord(storage: SeenStorage, userId: string): DeviceRecord {
  const done = readSeenMark(rekeyed(storage, doneKey(userId)));
  if (done !== false) return { done, progress: null };
  try {
    return { done, progress: parseProgress(storage.getItem(progressKey(userId))) };
  } catch {
    return { done: null, progress: null };
  }
}

/** Keeps the progress, so a reload carries on. Best effort: a refused write only means a reload starts over. */
export function writeProgress(storage: SeenStorage, userId: string, progress: Progress): void {
  try {
    storage.setItem(progressKey(userId), JSON.stringify(progress));
  } catch {
    // Nothing to do.
  }
}

/** Marks onboarding finished on this device, and drops the progress. False when the storage refused the mark. */
export function writeDone(storage: SeenStorage, userId: string): boolean {
  const marked = writeSeenMark(rekeyed(storage, doneKey(userId)));
  try {
    storage.removeItem(progressKey(userId));
  } catch {
    // The done mark wins over any progress left behind (readDeviceRecord).
  }
  return marked;
}
