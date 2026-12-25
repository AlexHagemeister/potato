"use client";

// The Discover screen's client state: the card queue, the page fetches, the
// optimistic sorts, and the one Undo on offer (the last sort's, the sort
// before it when the last one's save failed, or an Undo whose request got no
// answer, offered again). Each write marks its title as on its way in
// library-changes until it settles, so Search shows no stale status for it
// (issue 191). It lives at module scope, not in
// a component, so switching tabs and coming back shows the same card at once,
// with no refetch. It is scoped to one user: a different user id resets it.
// A change to the user's country or services (the settings key) refreshes the
// queued cards, since their streaming data is stale. So does a change to the
// mode or filters (the choice), since they are the wrong cards. Core's
// deckInputChange is the one rule for both. A queued title sorted elsewhere
// (Search, Lists, another device) is checked for on each return to the tab
// and dropped (core's dropTitles). The choice is saved to the
// profile (core's saveDeckChoice), so it follows the user across devices: the
// deck applies a change at once and saves it behind, and rolls it back with
// an error notice if the save fails. The page hands in the saved choice when
// the deck starts.
//
// The paging rules (dedupe, when to ask for more, stale cursors, refresh) are
// core's (src/core/deck-queue). This file only sequences fetches and saves
// and holds what the screen shows. Every save goes to a JSON route the moment
// it is made (title-saves.ts, issues 106 and 113), and the buttons wait a
// limited time for an answer (issue 41). A sort carries a write id made at the
// tap, and its Undo names that id and leaves at the tap too, without waiting
// for the sort: core orders the two (undoWrite, issue 338), and core's
// deckUndoVerdict says how the screen reads their answers.

import { useSyncExternalStore } from "react";
import { startTitleChange } from "../library-changes";
import { noteTitleChangeElsewhere } from "../lists/shown";
import { addPage, afterRefusal, afterUndo, deckInputChange, dropTitles, emptyQueue, forgetTitle } from "@/core/deck-queue";
import { keepOutAfterUndo, needsMore, queuedTitles, refreshQueue, removeCard, restartCursor } from "@/core/deck-queue";
import { resumeQueue, returnToFront, queueStop, startAgain, withShuffleSeed, type DeckQueue } from "@/core/deck-queue";
import { readDeckResponse } from "@/core/deck-queue/card-shape";
import { MAX_HIDDEN_CHECK } from "@/core/deck-service/constants";
import type { DeckPage, DeckPageCard } from "@/core/deck-service/types";
import type { DiscoveryMode, TitleId } from "@/core/types";
import {
  DEFAULT_DECK_CHOICE,
  deckChoiceKey,
  MIN_RATING_LABELS,
  normalizeDeckChoice,
  type DeckChoice,
} from "@/core/filters";
import type { SaveWait } from "@/core/bounded-saves";
import type { DeckSortContext, UndoInput } from "@/core/library";
import { latestSave } from "@/core/latest-save";
import { formatTitleKey, toTitleId } from "@/core/title-id";
import { deckUndoVerdict, undoAfterFailedSort, undoAfterFailedUndo } from "@/core/undo-offer";
import { newWriteId } from "@/core/write-id";
import type { ChoiceSaveResult } from "@/app/api/deck/choice/route";
import type { HiddenResponse } from "@/app/api/deck/hidden/route";
import type { DeckResponse } from "@/app/api/deck/route";
import { postSave } from "@/lib/post-save";
import { bounded, deckSort, deckUndo, deckUndoWrite, NO_ANSWER_SAVE, NO_ANSWER_UNDO, seenSheet, type SheetSaves, type TitleSave } from "../title-saves";
import { deckPageUrl, takeEarlyDeckPage } from "./early-page";
import type { DeckActionResult, SortKind } from "./saves";

/** How long the Undo toast stays up. An error notice stays until dismissed or the next sort. */
const TOAST_MS = 4500;
/** How long the sorted-elsewhere check may take before the deck gives up on it until the next return. */
const CHECK_TIMEOUT_MS = 10_000;
/**
 * How long a page fetch may take before it counts as failed. A request that never settles (the home-screen app
 * suspended mid-flight) would otherwise hold the fetch loop, so no later fill could run.
 */
const PAGE_TIMEOUT_MS = 30_000;
/** Posters to load ahead of the card on screen. */
const PRELOAD_AHEAD = 2;

/**
 * The discovery mode each queued card was dealt in: the mode its page was asked for. Read when the card is sorted, so
 * the sort is logged with the deck the card came from (issue 284), even if the mode changed while it was on screen.
 */
const dealtInMode = new WeakMap<DeckPageCard, DiscoveryMode>();

/**
 * The deck context a sort from this card is logged with: the mode it was dealt in and the pool that dealt it. Whether
 * the two fit together is core's rule (library/validate.ts validateDeckContext), not this screen's: core saves a sort
 * whose context doesn't fit and logs nothing.
 */
function deckContextOf(card: DeckPageCard): DeckSortContext | undefined {
  const mode = dealtInMode.get(card);
  if (mode === undefined) return undefined;
  return { mode, source: card.source };
}

const DONE_LABEL: Record<SortKind, string> = {
  pass: "Passed",
  skip: "Skipped for now",
  watchlist: "Added to Watchlist",
  seen: "Marked as seen",
};

/**
 * The words of an Undo brought back because the tap after it failed: they name its title, since the card on screen and
 * the error beside it are about the other one (issue 179).
 */
const BROUGHT_BACK_LABEL: Record<SortKind, (title: string) => string> = {
  pass: (title) => `Passed ${title}`,
  skip: (title) => `Skipped ${title} for now`,
  watchlist: (title) => `Added ${title} to Watchlist`,
  seen: (title) => `Marked ${title} as seen`,
};

/** The confirmation of the sort an Undo is on offer for, with its Undo: the last sort, or the one before it when the last one failed. */
export interface Toast {
  id: number;
  message: string;
}

/** An error message. It shows beside the Undo toast, never in place of it. */
export interface Notice {
  id: number;
  message: string;
}

/**
 * A sort's result as the deck holds it. A sort's answer crosses plain JSON
 * (the /api/deck/sort route), so the outcome's dates may be ISO strings: core's
 * UndoInput, which Undo and the deck's hiding rule both accept.
 */
type SortResult =
  | { ok: true; outcome: UndoInput }
  /**
   * `undone`: its Undo reached the server first, so it wrote nothing (issue 338). `unanswered`: no answer came, or
   * only the server's own fault, so it may have landed.
   */
  | { ok: false; error: string; stale?: boolean; undone?: boolean; unanswered?: boolean };

interface LastSort {
  /** Its toast's id. A toast put back after a later sort failed gets a new one. */
  id: number;
  kind: SortKind;
  card: DeckPageCard;
  /** The toast's words, to show again if its Undo fails. */
  message: string;
  /**
   * The id the sort was sent with, which its Undo names (issue 338). Null for Seen it, whose toast shows only once
   * its save has answered: its Undo sends that answer's outcome. A sort sent again with a new id takes it here
   * (sortCard), but never once an Undo has named the old one.
   */
  writeId: string | null;
  pending: Promise<SortResult>;
  /**
   * Shared with an Undo offered again, which is a copy: the sort's result once its save settles, and whether its
   * Undo was tapped and not refused (then a failure of its save has nothing to say). `undoNamed`: an Undo was sent
   * at all, whatever became of it, so the sort's write id is never sent with a sort again.
   */
  live: { settled?: SortResult; undoTapped: boolean; undoNamed?: boolean };
  /**
   * The sort whose Undo this one's toast replaced while it was still on offer. If this sort's save fails, that
   * Undo is offered again (issue 44). One sort deep: it holds no `displaced` of its own. Null once that sort's own
   * save fails. Read only when this sort's save fails.
   */
  displaced: LastSort | null;
  /**
   * On an Undo offered again after its first try got no answer (issue 176): the id of that try's error notice, taken
   * down once a retry lands.
   */
  failedUndoNotice?: number;
}

export type DeckView =
  | { kind: "card"; card: DeckPageCard }
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "stalled" }
  /** Stopped under a minimum IMDb rating: the bounded search found nothing more rated that high. */
  | { kind: "reach_spent"; minimum: string }
  | { kind: "done" }
  | { kind: "locked"; remaining: number }
  | { kind: "no_seeds" };

export interface DeckState {
  userId: string | null;
  /** The user's country and services the queued cards were fetched for. */
  settingsKey: string | null;
  /** The mode and filters the queued cards were fetched for. */
  choice: DeckChoice;
  queue: DeckQueue;
  fetching: boolean;
  /** The last page fetch failed. */
  failed: boolean;
  /** A non-card page ("for you" needs ratings first). */
  gate: Extract<DeckPage, { kind: "locked" | "no_seeds" }> | null;
  toast: Toast | null;
  notice: Notice | null;
  /** An undo is on its way to the server. The buttons wait a limited time for it, so a new sort rarely races it. */
  undoing: boolean;
  /**
   * How many sorts have been made since the deck started for this user. Read only, for onboarding's hints: a toast
   * put back after a failed save, or an Undo offered again, gets a new toast id but is not a sort.
   */
  sorts: number;
  /** Seen it's sheet is open on Discover (holdReload): a sort is under way. Read only, for the feedback ask (issue 317). */
  sheetOpen: boolean;
}

function initialState(userId: string | null, settingsKey: string | null, choice: DeckChoice = DEFAULT_DECK_CHOICE): DeckState {
  return {
    userId,
    settingsKey,
    choice,
    queue: emptyQueue(),
    fetching: false,
    failed: false,
    gate: null,
    toast: null,
    notice: null,
    undoing: false,
    sorts: 0,
    sheetOpen: false,
  };
}

let state: DeckState = initialState(null, null);
/** Bumped when the user changes, so a save that finishes later can't touch the next user's deck. */
let generation = 0;
/** Bumped whenever the queue restarts, so a page fetched for the old queue is thrown away. */
let fetchEpoch = 0;
/** A fetch loop is running. */
let filling = false;
/**
 * A locked or no_seeds deck is being asked again (recheckKept). The gate stays on screen until an answer replaces
 * it: a page of cards, or a gate again. A failed answer leaves it.
 */
let gateRecheck = false;
/** Sheets holding the user's input (holdReload), so a signed-out answer must not reload yet. */
const reloadHolders = new Set<ReloadHolder>();
/** A signed-out answer came while the reload was held. The reload runs when the hold ends. */
let reloadPending = false;
/** The newest notice or toast id when the Seen it sheet last opened. A notice with a later id came up under the sheet. */
let lastIdBeforeSheet = 0;
let lastSort: LastSort | null = null;
/** Bumped when the Undo window ends (dropUndo), so an Undo that fails after that is not offered again. */
let undoWindow = 0;
let toastTimer: ReturnType<typeof setTimeout> | undefined;
let nextId = 0;
/**
 * Titles with a sort still saving, by key, with how many: after an Undo the card can be sorted again while the first
 * sort is on its way (issue 338). Check again keeps them out of the new deck.
 */
const saving = new Map<string, number>();
/** The title an Undo is restoring, until the server confirms. A check on return must not drop it. */
let undoingKey: string | null = null;
/**
 * The sorted-elsewhere checks on their way: for each, the titles sorted or
 * undone here since it was sent, which its answer leaves alone.
 */
const checks = new Set<Set<string>>();
/** Counts returns to a kept deck, so a page asked for before one is checked when it lands (fill, issue 55). */
let returns = 0;
const preloaded = new Set<string>();
const listeners = new Set<() => void>();

function set(patch: Partial<DeckState>) {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** What the screen shows now. */
export function viewOf(s: DeckState): DeckView {
  const card = s.queue.cards[0];
  if (card) return { kind: "card", card };
  if (s.gate?.kind === "locked") return { kind: "locked", remaining: s.gate.remaining };
  if (s.gate?.kind === "no_seeds") return { kind: "no_seeds" };
  if (s.fetching) return { kind: "loading" };
  if (s.failed) return { kind: "error" };
  const stop = queueStop(s.queue, s.choice.filters.minRating !== "any");
  if (stop === "reach_spent") return { kind: "reach_spent", minimum: MIN_RATING_LABELS[s.choice.filters.minRating] };
  if (stop === "stalled") return { kind: "stalled" };
  if (s.queue.exhausted) return { kind: "done" };
  return { kind: "loading" };
}

export function useDeck(): DeckState {
  return useSyncExternalStore(subscribe, () => state, () => state);
}

/**
 * Called each time Discover mounts (the app opens, or the user taps back to
 * the tab). Binds the store to the signed-in user, refreshes the queued cards
 * if the country or services changed, re-checks a locked or no_seeds deck
 * (ratings made elsewhere may unlock it), drops queued cards sorted elsewhere
 * meanwhile (dropSortedElsewhere), and fills the queue.
 *
 * `savedChoice` is the mode and filters saved to the profile. The deck takes
 * it when it starts for a user (the app opens or reloads). Later visits keep
 * the deck's own choice, which is never older than the profile's: a page
 * rendered while a save is on its way could carry the old one. A choice
 * changed on another device shows after a reload.
 */
export function startDeck(userId: string, settingsKey: string, savedChoice: DeckChoice, firstSeed: string | null = null) {
  hookPageExit();
  if (state.userId !== userId) {
    reset(userId, settingsKey, savedChoice, firstSeed);
  } else if (!rebase(settingsKey, state.choice)) {
    // A refresh above already dropped the queued cards, so only a kept queue needs the check.
    recheckKept();
  }
  // Coming back to the tab is also a retry after a failed fetch.
  void fill();
}

/**
 * The app came back to the foreground with Discover open (the home-screen app
 * resumed, or the browser tab shown again). Discover did not remount, so
 * startDeck did not run. Does what startDeck does for a return with the same
 * user and settings (issue 55): re-checks a locked or no_seeds deck, or drops
 * titles sorted meanwhile on another device, and fills the queue, which is
 * also a retry after a failed fetch (back online).
 */
export function resumeDeck() {
  if (!state.userId) return;
  recheckKept();
  void fill();
}

/**
 * A return to a kept deck. A locked or no_seeds deck asks again, since ratings
 * made elsewhere may unlock it, and stays on screen until the answer replaces
 * it (gateRecheck). Otherwise the queued titles are checked for sorts made
 * elsewhere (dropSortedElsewhere). The caller fills the queue.
 */
function recheckKept() {
  if (state.gate) {
    // The gate stays on screen while the deck asks again (fill), so a slow or failed answer never hides it.
    fetchEpoch++;
    gateRecheck = true;
    set({ queue: restartCursor(state.queue) });
  } else {
    returns++;
    void dropSortedElsewhere();
  }
}

/**
 * Asks the server which queued titles were sorted since they were dealt (in
 * Search, Lists, or on another device) and drops them, the card on screen
 * included (core's dropTitles, VISION invariant 3). One small request per
 * return to the tab, no deck refetch, and not throttled: a return is when a
 * title may have been sorted elsewhere, so a skipped check could leave one on
 * screen. Checks may overlap (a return while one is out): each drops what it
 * finds. If it fails, the deck keeps its cards: the next return asks again.
 *
 * The answer may predate a change made here, so a local change wins: a title
 * touched (see touch) after the check was sent stays put, and so does a title
 * whose Undo is still on its way (the check may have read the row before the
 * Undo restores it).
 */
async function dropSortedElsewhere() {
  const titles = queuedTitles(state.queue, MAX_HIDDEN_CHECK);
  if (titles.length === 0) return;
  const gen = generation;
  const touched = new Set<string>();
  checks.add(touched);
  let body: HiddenResponse;
  try {
    const res = await fetch("/api/deck/hidden", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ titles }),
      cache: "no-store",
      // A request that never settles (the home-screen app suspended mid-flight) must not block every later check.
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    body = (await res.json()) as HiddenResponse;
  } catch {
    return;
  } finally {
    checks.delete(touched);
  }
  if (!body.ok || gen !== generation) return;
  const keep = undoingKey ? [...touched, undoingKey] : touched;
  const queue = dropTitles(state.queue, body.hidden.map(formatTitleKey), keep);
  if (queue === state.queue) return;
  set({ queue });
  preload();
  void fill();
}

/**
 * A local change to a title: a sort, a Seen save, or an Undo, both when it
 * starts and when its save settles. Any check on its way leaves the title
 * alone, since its answer may predate the change. Every such change calls it.
 */
function touch(key: string) {
  for (const touched of checks) touched.add(key);
}

/** The choice the profile is known to hold. A failed save rolls back to it. */
let profileChoice: DeckChoice = DEFAULT_DECK_CHOICE;

/**
 * A new mode or new filters from the Discover controls. The queue refreshes
 * at once (a locked "for you" is left for the new mode), and the choice is
 * saved to the profile behind it.
 */
export function chooseDeck(next: DeckChoice) {
  if (!state.userId || state.settingsKey === null) return;
  const choice = normalizeDeckChoice(next);
  if (!rebase(state.settingsKey, choice)) return;
  void fill();
  saveChoice(choice);
}

/** Switches the deck to this mode, keeping its filters, as the mode picker does. Nothing when it shows that mode already. */
export function chooseMode(mode: DeckChoice["mode"]) {
  if (!state.userId || state.choice.mode === mode) return;
  chooseDeck({ ...state.choice, mode });
}

/** Each choice's number, in the order made. The latest one made decides what the deck shows. */
let lastSaveMade = 0;
let lastSaveConfirmed = 0;

interface ChoiceSave {
  choice: DeckChoice;
  seq: number;
  gen: number;
}

/**
 * Choice saves: one on its way at a time, and only the newest choice waits
 * behind it (core's latestSave), so a run of quick changes ends with the last
 * one saved. When the page goes away, the waiting choice leaves at once
 * (flushSaves, issue 106).
 */
const choiceSaves = latestSave<ChoiceSave, ChoiceSaveResult>(
  ({ choice }) =>
    postSave("/api/deck/choice", { choice }).then(
      (answer) => readChoiceResult(answer) ?? { ok: false, error: "Couldn't save your mode and filters. Check your connection." },
    ),
  settleChoice,
);

/** A choice save's answer, checked. Undefined when no readable answer came. */
function readChoiceResult(answer: unknown): ChoiceSaveResult | undefined {
  if (typeof answer !== "object" || answer === null) return undefined;
  const a = answer as Record<string, unknown>;
  if (a.ok === true) return { ok: true };
  return a.ok === false && typeof a.error === "string" ? { ok: false, error: a.error } : undefined;
}

/** Saves a choice to the profile, behind any save on its way. */
function saveChoice(choice: DeckChoice) {
  choiceSaves.save({ choice, seq: ++lastSaveMade, gen: generation });
}

/** The latest choice made whose save failed, so the deck rolled back. 0 when none has. */
let lastSaveRolledBack = 0;

/**
 * A choice save came back. Only the latest choice made can roll the deck
 * back: if its save fails, the deck goes back to the last choice the profile
 * confirmed and says so. An older save's failure is ignored, since a newer
 * save follows it and decides what the profile holds.
 *
 * After a flush, an older save can answer after the latest one (issue 106).
 * If the latest failed and rolled the deck back, and an older one then
 * succeeds, the profile holds that older choice, so the deck moves to it too.
 */
function settleChoice({ choice, seq, gen }: ChoiceSave, result: ChoiceSaveResult) {
  if (gen !== generation) return;
  if (result.ok) {
    if (seq > lastSaveConfirmed) {
      lastSaveConfirmed = seq;
      profileChoice = choice;
      if (lastSaveRolledBack === lastSaveMade && state.settingsKey !== null && rebase(state.settingsKey, choice)) void fill();
    }
    return;
  }
  if (seq !== lastSaveMade) return;
  lastSaveRolledBack = seq;
  showNotice(result.error);
  if (state.settingsKey !== null && rebase(state.settingsKey, profileChoice)) void fill();
}

/**
 * The page is going away, or may be about to (hidden: iOS can close a
 * home-screen app in the background without another event). A choice queued
 * behind another choice save leaves now. If the page lives on, its answer is
 * handled as usual. A save for a title waiting behind another one for the
 * same title leaves the same way (title-saves.ts).
 */
export function flushSaves() {
  choiceSaves.flush();
}

let exitHooked = false;

/**
 * Listens once, for the life of the page, for it going away. Not tied to
 * Discover being on screen: a choice save can still be waiting after a switch
 * to another tab. pagehide and a hidden visibilitychange are the events iOS
 * fires reliably for a home-screen app. beforeunload is not.
 */
function hookPageExit() {
  if (exitHooked || typeof window === "undefined") return;
  exitHooked = true;
  window.addEventListener("pagehide", flushSaves);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushSaves();
  });
}

/**
 * Applies new settings or a new choice through core's one staleness rule
 * (deckInputChange). Returns true when the queue refreshed.
 */
function rebase(settingsKey: string, choice: DeckChoice): boolean {
  const change = deckInputChange(
    { settingsKey: state.settingsKey ?? "", choiceKey: deckChoiceKey(state.choice) },
    { settingsKey, choiceKey: deckChoiceKey(choice) },
  );
  if (!change.refresh) return false;
  if (change.dropUndo) dropUndo();
  fetchEpoch++;
  gateRecheck = false;
  set({ settingsKey, choice, queue: refreshQueue(state.queue, change.newDeal), gate: null, failed: false });
  return true;
}

function reset(userId: string, settingsKey: string, savedChoice: DeckChoice, firstSeed: string | null = null) {
  generation++;
  fetchEpoch++;
  gateRecheck = false;
  lastSort = null;
  clearTimeout(toastTimer);
  // A choice still waiting was the last user's.
  choiceSaves.clear();
  saving.clear();
  undoingKey = null;
  preloaded.clear();
  profileChoice = normalizeDeckChoice(savedChoice);
  state = { ...initialState(userId, settingsKey, profileChoice), fetching: filling };
  // The page's seed for the first deal, so the first page asked for is the one its HTML already asked for
  // (early-page.ts). Without one, fill makes a seed as for any new deal.
  if (firstSeed !== null) state = { ...state, queue: withShuffleSeed(state.queue, () => firstSeed) };
  for (const l of listeners) l();
}

/**
 * The deck ran out: ask for a new deal. Saves still in flight keep
 * their handlers and stay out of the new deck, so a sort that hasn't landed
 * can't be dealt again. Other titles dealt earlier may come back (a skip that
 * expired, a title moved in Lists); the service already leaves out the rest.
 */
export function startOver() {
  fetchEpoch++;
  set({ failed: false, queue: startAgain(state.queue, saving.keys()) });
  void fill();
}

/** Retry after a failed fetch, or after too many empty pages. */
export function retry() {
  set({ failed: false, queue: resumeQueue(state.queue) });
  void fill();
}

/** A shuffle seed for a new deal: 12 random URL-safe characters. The service checks it. */
function newShuffleSeed(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_");
}

/** Stands for an early answer that took longer than a page may. */
const EARLY_LATE = Symbol("late");

/** The early first page's answer (early-page.ts): its body, null when it failed, or EARLY_LATE after PAGE_TIMEOUT_MS. */
async function earlyAnswer(answer: Promise<unknown>): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<typeof EARLY_LATE>((resolve) => {
    timer = setTimeout(() => resolve(EARLY_LATE), PAGE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([answer, late]);
  } finally {
    clearTimeout(timer);
  }
}

async function fetchPage(queue: DeckQueue, choice: DeckChoice): Promise<DeckResponse> {
  const url = deckPageUrl(choice, queue.cursor, queue.shuffleSeed);
  // On a full load the page asked for the first deal already, while this code was loading. A failed early request
  // is asked again here, as any failed page would be on retry. One that took too long fails like a page that did.
  const early = takeEarlyDeckPage(url);
  let body: unknown = early ? await earlyAnswer(early) : null;
  if (body === EARLY_LATE) return { ok: false, error: "unavailable" };
  if (body === null) {
    try {
      const res = await fetch(url, {
        cache: "no-store",
        signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
      });
      body = await res.json();
    } catch {
      return { ok: false, error: "unavailable" };
    }
  }
  // Checked, not cast (issue 129): this client may be older than the server it talks to.
  const read = readDeckResponse(body);
  if (read.kind === "malformed") {
    // Not a deck answer: a failed page, which the screen retries.
    console.error("deck: malformed /api/deck answer:", read.reason);
    return { ok: false, error: "unavailable" };
  }
  if (read.kind === "refused") return { ok: false, error: DECK_ERRORS.has(read.error) ? (read.error as DeckError) : "unavailable" };
  // A malformed card is left out and the rest of the page goes on, so one bad card can't stall the deck (issue 41).
  for (const { index, reason } of read.dropped) console.error(`deck: dropped malformed card ${index}:`, reason);
  return { ok: true, page: read.page };
}

type DeckError = Extract<DeckResponse, { ok: false }>["error"];
/** The refusals the route sends. Any other reads as unavailable: a failed page to retry. */
const DECK_ERRORS: ReadonlySet<string> = new Set<DeckError>(["invalid_deck_query", "signed_out", "unavailable"]);

/**
 * Fetches pages until the queue has enough cards, the deck ends, or a fetch
 * fails. One loop at a time: if the queue restarts while a page is on its way
 * (a refresh, a new user), that page is thrown away and the loop asks again.
 * A gate on screen stops the loop, unless it is being asked again
 * (gateRecheck): then only an answer replaces it, and a failed fetch leaves it.
 */
async function fill() {
  if (filling || !state.userId) return;
  filling = true;
  let restarted = false;
  set({ fetching: true });
  try {
    // A failed fetch doesn't stop later fills: the next sort or tab visit tries again.
    while (state.userId && (!state.gate || gateRecheck) && needsMore(state.queue)) {
      // A new deal gets its seed here, once, unless the page gave the first deal's (reset). The queue keeps it until
      // the next new deal.
      if (state.queue.shuffleSeed === null) set({ queue: withShuffleSeed(state.queue, newShuffleSeed) });
      const epoch = fetchEpoch;
      const askedMode = state.choice.mode;
      const askedAt = returns;
      const body = await fetchPage(state.queue, state.choice);
      if (epoch !== fetchEpoch) {
        restarted = false;
        continue;
      }
      if (!body.ok) {
        // The session ended while the app stayed open: reload, so the shell shows the sign-in screen.
        if (body.error === "signed_out") {
          reloadWhenClear();
          return;
        }
        // A failed re-check leaves the gate on screen. The next return asks again.
        if (state.gate) return;
        // A stale cursor (an old cursor version, or settings changed): start again once, without it.
        const next = afterRefusal(state.queue, body.error, restarted);
        if (next) {
          restarted = true;
          set({ queue: next });
          continue;
        }
        set({ failed: true });
        return;
      }
      gateRecheck = false;
      if (body.page.kind !== "cards") {
        set({ gate: body.page, failed: false });
        return;
      }
      for (const card of body.page.cards) dealtInMode.set(card, askedMode);
      set({ gate: null, queue: addPage(state.queue, body.page), failed: false });
      preload();
      // The app came back while this page was on its way, so it may hold a title sorted elsewhere before that.
      if (askedAt !== returns) void dropSortedElsewhere();
    }
  } catch (err) {
    // An unexpected throw shows the error with Try again, not an endless skeleton. (A malformed card no longer
    // throws here: fetchPage drops it.)
    console.error("deck: fill failed:", err);
    if (!state.gate) set({ failed: true });
  } finally {
    filling = false;
    gateRecheck = false;
    set({ fetching: false });
  }
}

/**
 * The session ended while the app stayed open: reload, so the shell shows the sign-in screen. Not while a sheet
 * holds the user's input (holdReload): the reload waits until it closes, so a typed review is never lost to it.
 * Meanwhile the sheet's Save answers that the user is signed out, with the review still there to copy.
 */
function reloadWhenClear() {
  if (reloadHolders.size > 0) {
    reloadPending = true;
    return;
  }
  window.location.reload();
}

/** Who holds the reload: Discover's Seen it sheet, or the weekly feedback ask with words typed in it (issue 317). */
export type ReloadHolder = "seen" | "feedback-ask";

/**
 * A sheet holding the user's input opened (true) or closed (false): Discover's Seen it sheet by default. While any
 * holds it, a signed-out answer does not reload the page (reloadWhenClear). When the last lets go, a reload held
 * meanwhile runs.
 */
export function holdReload(held: boolean, by: ReloadHolder = "seen") {
  if (held) reloadHolders.add(by);
  else reloadHolders.delete(by);
  const seenOpen = reloadHolders.has("seen");
  if (seenOpen && !state.sheetOpen) lastIdBeforeSheet = nextId;
  if (state.sheetOpen !== seenOpen) set({ sheetOpen: seenOpen });
  if (reloadHolders.size > 0 || !reloadPending) return;
  reloadPending = false;
  window.location.reload();
}

/** Starts loading the next posters, so the next card shows with its image. */
function preload() {
  for (const card of state.queue.cards.slice(0, PRELOAD_AHEAD + 1)) {
    if (!card.posterUrl || preloaded.has(card.posterUrl)) continue;
    preloaded.add(card.posterUrl);
    const img = new Image();
    img.decoding = "async";
    img.src = card.posterUrl;
  }
}

function showToast(message: string, id = ++nextId): number {
  clearTimeout(toastTimer);
  set({ toast: { id, message } });
  toastTimer = setTimeout(() => dismissToast(id), TOAST_MS);
  return id;
}

export function dismissToast(id: number) {
  if (state.toast?.id !== id) return;
  if (lastSort?.id === id) lastSort = null;
  set({ toast: null });
}

/**
 * Ends the Undo window: the Undo on offer goes, and with it the one a failed save could have brought back, or a
 * failed Undo still on its way (undoWindow).
 */
function dropUndo() {
  undoWindow++;
  lastSort = null;
  clearTimeout(toastTimer);
  if (state.toast) set({ toast: null });
}

/**
 * A sort's save failed: only its own Undo goes away, and if it was the last sort, the Undo its toast replaced comes
 * back for a full window (issue 44, VISION invariant 2). Which Undo is on offer is core's rule (undoAfterFailedSort,
 * src/core/undo-offer); this applies it to the toast. The Undo window is the toast's: lastSort goes null when the
 * toast runs out, the Undo is tapped, or the settings or the user change, so a sort whose save took longer than
 * TOAST_MS to fail brings nothing back.
 *
 * The title card has no such time limit (title-screen.tsx): it stays on the one title, so its Undo comes back however
 * long the failed save took, while the deck moves on and its Undo window is the toast's.
 */
function offerAfterFailedSort(failed: LastSort) {
  const after = undoAfterFailedSort(lastSort, failed);
  if (after.kind === "drop") dropUndo();
  else if (after.kind === "forget") after.from.displaced = null;
  else if (after.kind === "offer") {
    lastSort = after.undo;
    after.undo.message = BROUGHT_BACK_LABEL[after.undo.kind](after.undo.card.title);
    // The new toast's id, so the toast running out ends this Undo too (dismissToast).
    after.undo.id = showToast(after.undo.message);
  }
}

/** An error stays up until dismissed or the next sort, so a sheet on top can't hide it until it expires. */
function showNotice(message: string): number {
  const id = ++nextId;
  set({ notice: { id, message } });
  return id;
}

export function dismissNotice(id: number) {
  if (state.notice?.id === id) set({ notice: null });
}

/**
 * A sort was made: the previous error is old news, unless it came up under the Seen it sheet this sort was made in,
 * where nobody has seen it yet (issue 41). Its toast offers Undo. `writeId` is null for Seen it, already saved.
 */
function sorted(kind: SortKind, card: DeckPageCard, pending: Promise<SortResult>, writeId: string | null): LastSort {
  const unseen = kind === "seen" && state.notice !== null && state.notice.id > lastIdBeforeSheet;
  set({ notice: unseen ? state.notice : null, sorts: state.sorts + 1 });
  // The Undo still on offer, if any. It comes back if this sort's save fails (core's undoAfterFailedSort). One sort
  // deep: it no longer brings back the one it replaced.
  const displaced = lastSort;
  if (displaced) displaced.displaced = null;
  const message = DONE_LABEL[kind];
  const id = showToast(message);
  const sort: LastSort = { id, kind, card, message, writeId, pending, live: { undoTapped: false }, displaced };
  lastSort = sort;
  void pending.then((result) => {
    sort.live.settled = result;
  });
  void fill();
  return sort;
}

/**
 * startTitleChange (library-changes), and the Lists rows kept on the phone told too (issue 294): the router can show
 * the Lists tab from its copy for 30 seconds, and a dealt card is on no row that copy shows, so the rows are marked
 * stale when the write starts and again when it settles. Calling the returned
 * `finish` again does nothing, as with startTitleChange's.
 */
function startDeckTitleChange(ref: TitleId): () => void {
  const finish = startTitleChange(ref);
  noteTitleChangeElsewhere();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    finish();
    noteTitleChangeElsewhere();
  };
}

/**
 * The last sort of a card that got no answer, or only a server fault, by the very card put back on top. It may have landed, so the same button
 * tapped again on that card is the same tap, and sends its write id: core then answers with the sort that landed
 * instead of refusing it as already on the list, or, for a Skip, skipping again. A title dealt again is another card.
 */
const unansweredSorts = new WeakMap<DeckPageCard, { kind: SortKind; writeId: string }>();

/**
 * Pass, Skip, or Watchlist. The next card shows at once and the write runs
 * behind it. If the write fails, the card comes back on top with an error
 * notice, and the Undo of the sort before it is offered again if this tap
 * replaced it (issue 44). If the settings changed meanwhile, the card's
 * streaming data is stale, so the deck starts its deal again, which brings the
 * title back with fresh data if the deck still holds it. If the title was put
 * on a list elsewhere while the card was on screen, core refuses (issues 74
 * and 83): the card stays gone and a notice says where the title is. Once its
 * Undo is tapped, any other failure says nothing: the card is back, as asked.
 */
export function sortCard(kind: Exclude<SortKind, "seen">, card: DeckPageCard) {
  const gen = generation;
  const settingsKey = state.settingsKey;
  const key = formatTitleKey(card);
  // Made at the tap, and never kept past the page, so neither the sort nor its Undo is sent days later (core's
  // WRITE_ID_TTL_DAYS). A tap made again after a failure is a new tap, with a new id, unless the first may have
  // landed and the button is the same (unansweredSorts).
  const unanswered = unansweredSorts.get(card);
  unansweredSorts.delete(card);
  const again = unanswered?.kind === kind;
  const writeId = again ? unanswered.writeId : newWriteId();
  saving.set(key, (saving.get(key) ?? 0) + 1);
  touch(key);
  set({ queue: removeCard(state.queue, card) });
  preload();

  // Search shows no status for the title until the save settles (library-changes, issue 191).
  const finishChange = startDeckTitleChange(toTitleId(card));
  // Sent now, so a reload or a closed app right after the tap can't drop it (issue 106). It waits only behind
  // another save for this same title (title-saves.ts), which a Discover card almost never has.
  const send = (id: string) => deckSort(kind, toTitleId(card), id, deckContextOf(card)).send();
  const pending = send(writeId)
    .then((answer) => {
      // Refused with the id of an earlier tap: that tap is no longer the title's last write, or never was one. So
      // this one is judged as the new tap it is, with an id of its own. Not once its Undo has named the old id, and
      // not after a server fault (`retry`): that is no refusal, and this tap may have landed.
      if (!again || answer === null || answer.ok || answer.retry || mine.live.undoNamed || gen !== generation) return answer;
      mine.writeId = newWriteId();
      return send(mine.writeId);
    })
    .then((answer): SortResult => {
      if (answer === null) return { ok: false, error: "Couldn't save. Check your connection.", unanswered: true };
      return !answer.ok && answer.retry ? { ...answer, unanswered: true } : answer;
    })
    .then((result) => {
      // Search, and a "You might also like" row kept for Back, read the title again (library-changes).
      finishChange();
      if (gen !== generation) return result;
      const left = (saving.get(key) ?? 1) - 1;
      if (left > 0) saving.set(key, left);
      else saving.delete(key);
      touch(key);
      // Saved, or its Undo reached the server first and it wrote nothing, as asked (core's write_undone). If that Undo
      // got no answer and is offered again, the screen catches up: the notice and toast go, and the card is back
      // unless the title's row keeps it out (the deck's check asks, since no Undo answer named the row).
      if (!result.ok && result.undone && lastSort?.writeId === mine.writeId) {
        if (lastSort.failedUndoNotice !== undefined) dismissNotice(lastSort.failedUndoNotice);
        dropUndo();
        set({ queue: returnToFront(state.queue, card) });
        void dropSortedElsewhere();
      }
      if (result.ok || result.undone) return result;
      // Only this sort's own Undo goes away. A newer sort keeps its toast, but can no longer bring this one's
      // Undo back. If this was the last sort, the Undo its toast replaced is offered again (issue 44), even after
      // a stale refusal: that Undo is for the card before (core's undoAfterFailedSort says why).
      offerAfterFailedSort(mine);
      if (result.unanswered && mine.writeId !== null && !mine.live.undoNamed) {
        unansweredSorts.set(card, { kind, writeId: mine.writeId });
      }
      if (result.stale) {
        // The title was sorted elsewhere and core left it there (issues 74 and 83). It is on a list,
        // so the card stays out of the deck (VISION invariant 3), even if an Undo tapped meanwhile put it back on top.
        set({ queue: removeCard(state.queue, card) });
        showNotice(result.error);
        void fill();
      } else if (mine.live.undoTapped) {
        // The card is back, as asked, and the Undo by write id undoes the sort if it landed after all.
      } else if (state.settingsKey === settingsKey) {
        set({ queue: returnToFront(state.queue, card) });
        showNotice(result.error);
      } else {
        // A page on its way was asked for before the restart, so it is thrown away.
        fetchEpoch++;
        set({ queue: forgetTitle(state.queue, card) });
        showNotice(`${result.error.replace(/\.$/, "")}: ${card.title}.`);
        void fill();
      }
      return result;
    });

  const mine = sorted(kind, card, pending, writeId);
}

/**
 * Seen it, from its sheet. Unlike the other buttons this waits for the save,
 * so the sheet can keep what the user entered and show the error if it
 * fails. Resolves to that error, or null once saved (the card has left).
 *
 * If the title was marked Seen somewhere else meanwhile, core saves nothing
 * and keeps the rating and review there (issue 65). The card leaves the deck
 * behind the sheet, since the title is on a list (VISION invariant 3). The
 * sheet stays open with the message, so a review the user typed is still
 * there to copy (issue 74). Cancel closes it.
 *
 * The sheet waits a limited time (issue 41). After that this resolves to a
 * message that the save has no answer yet, so the sheet gives its buttons
 * back with everything typed still there, and the save carries on. When its
 * answer comes with nobody waiting, `onLate` gets what the sheet would have:
 * null once saved (the card has left, so the sheet should close), or the
 * error, which also shows as a notice. Save tapped again with the same rating
 * and review meanwhile sends nothing new: it waits on the same save. `opened`
 * is the same object for every Save of one opening of the sheet.
 */
export async function markCardSeen(
  card: DeckPageCard,
  rating: number,
  review: string | null,
  onLate?: (error: string | null) => void,
  opened: object = {},
): Promise<string | null> {
  const gen = generation;
  // One open sheet's saves: a second Save follows from what the first one left (title-saves' ratingSheet). Not kept
  // past the sheet: after an Undo the card can come back, and its next sheet starts from the title as it is then.
  if (seenSaves?.opened !== opened) seenSaves = { opened, sheet: seenSheet(toTitleId(card), deckContextOf(card)) };
  const save = seenSaves.sheet.save(rating, review ?? "");
  const waited = await bounded.run(
    `deck ${save.signature}`,
    (wait) => saveCardSeen(card, save, wait),
    (error) => {
      if (error !== null && gen === generation) lateSeenFailure = { key: save.key, notice: showNotice(error) };
      onLate?.(error);
    },
    save.key,
  );
  return waited.timedOut ? NO_ANSWER_SAVE : waited.result;
}

/** The saves of the Seen it sheet last saved from. `opened` stands for one opening of the sheet. */
let seenSaves: { opened: object; sheet: SheetSaves<DeckActionResult> } | null = null;
/**
 * The last notice of a Seen it save that failed after its wait ran out, and its title (formatTitleKey). It goes once a
 * save of that title lands, from the same opening of the sheet or a later one. One is enough: one notice shows at a time.
 */
let lateSeenFailure: { key: string; notice: number } | null = null;

/** Sends a Seen it save and handles its answer, whenever it comes. Resolves to the error, or null once saved. */
async function saveCardSeen(card: DeckPageCard, save: TitleSave<DeckActionResult>, wait: SaveWait): Promise<string | null> {
  const gen = generation;
  const key = formatTitleKey(card);
  touch(key);
  const finishChange = startDeckTitleChange(toTitleId(card));
  // No answer at all, after the sheet said so (`wait.slow`): the save may have landed, so the words don't say it failed.
  const result: DeckActionResult = (await save.send()) ?? {
    ok: false,
    error: wait.slow ? NO_ANSWER_SAVE : "Couldn't save. Check your connection.",
  };
  touch(key);
  finishChange();
  if (!result.ok && !result.stale) return result.error;
  if (gen !== generation) return result.ok ? null : result.error;
  set({ queue: removeCard(state.queue, card) });
  if (!result.ok) {
    preload();
    void fill();
    return result.error;
  }
  preload();
  if (lateSeenFailure?.key === key) dismissNotice(lateSeenFailure.notice);
  sorted("seen", card, Promise.resolve(result), null).live.settled = result;
  return null;
}

/**
 * Undoes the sort whose Undo is on offer (the last sort, or the one before it when the last one's save failed). The
 * card comes back on top at once, and the Undo is sent at once (issue 338), by the sort's write id, even while the
 * sort is on its way, so a reload right after the tap keeps it (issue 112). Seen it's Undo sends its save's outcome.
 *
 * Core's deckUndoVerdict reads the answer beside the sort's. Undone, or nothing was written: the card stays back,
 * unless the row the Undo left keeps it out of the deck. Otherwise the sort stands: the card leaves again and the
 * error shows, and an Undo with no answer, or stopped by the server's own fault (`retry`), is offered again with a
 * full toast window and the same write id (issues 176 and 211).
 */
export async function undoLastSort() {
  const sort = lastSort;
  if (!sort) return;
  const gen = generation;
  const windowAtTap = undoWindow;
  lastSort = null;
  sort.live.undoTapped = true;
  sort.live.undoNamed = true;
  clearTimeout(toastTimer);
  const key = formatTitleKey(sort.card);
  touch(key);
  undoingKey = key;
  const settled = sort.live.settled;
  const known = settled?.ok ? settled.outcome : null;
  const queue = known ? afterUndo(state.queue, sort.card, known.previous, new Date()) : returnToFront(state.queue, sort.card);
  set({ toast: null, undoing: true, queue });

  // Search shows no status for the title until the Undo settles (library-changes, issue 191): until its request
  // ends, however late, or until this try ends without one of its own.
  const finishChange = startDeckTitleChange(toTitleId(sort.card));
  // Seen it's toast shows only once its save answered, so its outcome is known.
  const save = sort.writeId !== null ? deckUndoWrite(toTitleId(sort.card), sort.writeId) : known && deckUndo(toTitleId(sort.card), known);
  let sent = false;
  let answer: DeckActionResult | null = null;
  let noAnswer = "Couldn't undo. Check your connection.";
  // What this try put on screen, for an answer that comes after its wait ran out (undoneLate).
  const shown: { notice?: number; again?: LastSort } = {};
  try {
    if (!save) return;
    // An Undo offered again and tapped while its first request is still on its way sends nothing new: it waits
    // on that request (bounded-saves).
    const waited = await bounded.run(
      `deck ${save.signature}`,
      () => {
        sent = true;
        return save.send().finally(finishChange);
      },
      (late) => undoneLate(sort, late, shown, gen),
      save.key,
    );
    if (waited.timedOut) noAnswer = NO_ANSWER_UNDO;
    else answer = waited.result;
  } finally {
    // Settled, or no longer waited for: a check sent while the Undo was on
    // its way may have read the old row, so it must still leave the title
    // alone (touch) once undoingKey no longer covers it.
    touch(key);
    if (!sent) finishChange();
    if (undoingKey === key) undoingKey = null;
    if (gen === generation) set({ undoing: false });
  }
  const verdict = await pairVerdict(sort, answer, gen, windowAtTap);
  if (verdict === null) return;
  if (verdict === "undone" || verdict === "nothing_written") {
    // A retry landed: the notice its first try put up is no longer true.
    if (sort.failedUndoNotice !== undefined) dismissNotice(sort.failedUndoNotice);
    // The row may keep the card out (the title was on a list elsewhere): the Undo's answer names it, or else the
    // deck's check asks.
    if (answer?.ok) set({ queue: keepOutAfterUndo(state.queue, sort.card, answer.outcome.current, new Date()) });
    else void dropSortedElsewhere();
    void fill();
    return;
  }
  // The sort stands, so the card leaves the deck again, and a failure of its save speaks for itself.
  sort.live.undoTapped = false;
  set({ queue: removeCard(state.queue, sort.card) });
  const notice = showNotice(answer && !answer.ok ? answer.error : noAnswer);
  shown.notice = notice;
  // Offered again only when it can be tried again (core's undoAfterFailedUndo, the title card's rule too). Not when
  // the Undo window ended meanwhile (new settings, dropUndo), or another Undo is on offer. A new user never gets
  // here: reset() moves the generation, checked above.
  if (undoWindow !== windowAtTap || lastSort !== null) return;
  const again = undoAfterFailedUndo<LastSort>({ ...sort, displaced: null, failedUndoNotice: notice }, { retry: verdict === "try_again" }, () => ++nextId);
  if (!again) return;
  lastSort = again;
  shown.again = again;
  // The toast's id is the sort's, so the toast running out ends this Undo too (dismissToast).
  showToast(again.message, again.id);
}

/**
 * An Undo's answer came after its wait ran out, when the screen had already said it had no answer, taken the card
 * out again, and offered the Undo again. If it undid the sort, or the sort wrote nothing, the screen catches up: the
 * notice and the offered Undo go, and the card comes back unless the title's row keeps it out of the deck. A refusal
 * shows its own words in place of "no answer yet". No readable answer at all changes nothing.
 */
async function undoneLate(sort: LastSort, late: DeckActionResult | null, shown: { notice?: number; again?: LastSort }, gen: number) {
  if (gen !== generation || late === null) return;
  touch(formatTitleKey(sort.card));
  const verdict = await pairVerdict(sort, late, gen, undoWindow);
  if (verdict === null) return;
  if (verdict !== "undone" && verdict !== "nothing_written") {
    if (!late.ok && shown.notice !== undefined && state.notice?.id === shown.notice) showNotice(late.error);
    return;
  }
  if (shown.notice !== undefined) dismissNotice(shown.notice);
  if (shown.again && lastSort === shown.again) dropUndo();
  // A stale sort keeps the card out (sortCard), and so does a row the Undo left on a list.
  if (late.ok) set({ queue: afterUndo(state.queue, sort.card, late.outcome.current, new Date()) });
  else if (!sort.live.settled?.ok && !sort.live.settled?.stale) set({ queue: returnToFront(state.queue, sort.card) });
  if (!late.ok) void dropSortedElsewhere();
  preload();
}

/**
 * Core's deckUndoVerdict on an Undo's answer and its sort's live one. A refusal beside a sort still on its way waits
 * for the sort, and then gives null if the screen moved on meanwhile (a new user, the card sorted again, or the Undo
 * window ended), so a late answer never undoes what a newer tap did.
 */
async function pairVerdict(sort: LastSort, undo: DeckActionResult | null, gen: number, window: number) {
  const sortsAtAsk = state.sorts;
  const verdict = deckUndoVerdict(undo, sort.live.settled);
  if (verdict !== "ask_sort") return gen === generation ? verdict : null;
  const later = deckUndoVerdict(undo, await sort.pending);
  return gen === generation && state.sorts === sortsAtAsk && undoWindow === window ? later : null;
}
