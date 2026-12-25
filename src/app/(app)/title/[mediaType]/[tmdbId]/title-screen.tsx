"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Card, CardUserState } from "@/core/deck-service/types";
import { cardUserState } from "@/core/deck-service/user-state";
import type { ActionOutcome, TitleRecord } from "@/core/library/types";
import { mayHaveLanded, sortTap, type SortTap } from "@/core/sort-tap";
import { formatTitleKey, toTitleId } from "@/core/title-id";
import type { TitleStatus } from "@/core/types";
import { RatingSheet } from "../../../_components/rating-sheet";
import { Stars } from "../../../_components/stars";
import type { DeckActionResult, SortKind } from "../../../_deck/saves";
import { CardView } from "../../../_deck/card-view";
import { DeckButtons } from "../../../_deck/deck-buttons";
import { NoticePill, UndoPill } from "../../../_components/toast-pills";
import { Screen } from "../../../_shell/screen";
import { getPendingTitles, startTitleChange } from "../../../library-changes";
import { applyTitleChange, getLiveReload, markListsStale } from "../../../lists/shown";
import {
  bounded,
  cardSort,
  cardUndo,
  editSheet,
  NO_ANSWER_REMOVE,
  NO_ANSWER_SAVE,
  NO_ANSWER_UNDO,
  ratingRemove,
  sameRow,
  seenSheet,
  type TitleSave,
} from "../../../title-saves";
import { readTitleRow } from "./actions";
import { undoAfterFailedTap, undoAfterFailedUndo } from "@/core/undo-offer";
import { SimilarRow } from "./similar-row";
import { FriendReviews } from "../../../_components/friend-reviews";
import { ReviewNote } from "../../../_components/review-note";
import { Reviews } from "../../../_components/reviews";

// The full card for one title, opened from Search, Lists, or another title's "You might also like" row. The same card and
// the same four buttons as the deck, except on a Seen title, which shows only
// Edit rating (issue 43), and shows the user's own rating (the status line) and the whole of their review (at the very
// bottom of the screen, with their stars again, issue 329), readable without opening the editor (issue 228). The
// other difference: the card stays on screen after a tap, showing where the title now is, since there is no next card.
// Any title's screen ends with the ratings and reviews of friends who have seen it, in the same Reviews section as the
// user's own review and below it (issue 229). The deck's cards end the same way.
// Each button sends its save to a JSON route the moment it is tapped, in the
// title's own order (title-saves.ts, issue 113), and core decides
// what it does to the title's row. Pass, Skip, and Watchlist show at once and
// roll back with an error if the save fails, and the Undo that was on offer
// at the tap is offered again (issue 44). Seen it waits for the save, like
// the deck. Undo restores the row exactly as it was (VISION invariant 2), and
// an Undo whose request got no answer, or that the server's own fault stopped, is offered again (issues 176, 211), and
// stays on offer until it is tapped or dismissed, or the card is left (issue 199).
// The buttons and the sheet wait a limited time for an answer (issue 41). Past it they come back with a message that
// the save has no answer yet. The save carries on, and when its answer comes the card shows what it says, unless a
// newer save from this card is the one to say it.
// When the card cannot know what the server holds, it reads the title's row again and shows that (readAgain): a save
// ended with no answer at all after its wait ran out, a save failed after an earlier one's answer was passed over,
// the page came up while the last page's save may still have been on its way, or the page is shown again after
// being hidden.
// Every write marks the title in library-changes from the tap until it
// settles, so Search, if Back reaches it meanwhile, shows no status for the
// title until the server has the write (issue 187).
// Core decides what the card shows for a row (cardUserState): getCard applies
// it on the server, and this screen applies it to each action's outcome.

const TOAST_MS = 4500;

/**
 * How long after coming up with the page the card reads its title again. A save the last page sent as it went away
 * (title-saves' hookPageExit) can land after this page's own read, and usually has by then.
 */
const READ_AFTER_LOAD_MS = 2000;

/** Counts the cards mounted, so each one's saves are waited on by that card only (send). */
let cards = 0;

/** Whether the document was opened on this very address: a reload, a link from outside, or the app starting here. */
function openedWithPage(): boolean {
  const first = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  return first !== undefined && first.name === window.location.href;
}

/** Whether an answer says the save landed. */
function landedOk(answer: unknown): boolean {
  return typeof answer === "object" && answer !== null && (answer as { ok?: unknown }).ok === true;
}

const STATUS_OF: Record<SortKind, TitleStatus> = { pass: "passed", skip: "skipped", watchlist: "watchlist", seen: "seen" };
const KIND_OF: Record<TitleStatus, SortKind> = { passed: "pass", skipped: "skip", watchlist: "watchlist", seen: "seen" };

const DONE_LABEL: Record<SortKind, string> = {
  pass: "Passed",
  skip: "Skipped for now",
  watchlist: "Added to Watchlist",
  seen: "Marked as seen",
};

const dateFormat = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });

interface Toast {
  id: number;
  message: string;
  /** The action the Undo reverses. */
  outcome: ActionOutcome;
  /** An Undo offered again after its first try failed: up until it is tapped or dismissed, or the card is left. */
  stays?: boolean;
}

interface Notice {
  id: number;
  message: string;
}

const noSubscribe = () => () => {};

/**
 * False on the server and while hydrating, true after. The skip date is
 * formatted only in the browser, in the phone's own time zone: the server runs
 * in UTC, so its "Nov 22" can be the phone's "Nov 21".
 */
function useInBrowser(): boolean {
  return useSyncExternalStore(
    noSubscribe,
    () => true,
    () => false,
  );
}

/**
 * Whether the history entry before this card is a Potato screen, so Back can
 * return to it. The Navigation API answers exactly (canGoBack counts only
 * same-origin entries, and survives a reload). Without it, the card counts as
 * in-app only when it was reached by a client navigation, that is, the
 * document opened on another URL. That fallback never leaves the app: at worst
 * Back goes to Search instead of the previous screen.
 */
function canGoBackInApp(): boolean {
  const navigation = (window as { navigation?: { canGoBack?: unknown } }).navigation;
  if (typeof navigation?.canGoBack === "boolean") return navigation.canGoBack;
  const first = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  return first !== undefined && first.type !== "reload" && first.name !== window.location.href;
}

/** Where the title is now, above the card. */
function StatusLine({ state }: { state: CardUserState | null }) {
  const inBrowser = useInBrowser();
  if (!state) return null;
  let text: ReactNode;
  switch (state.status) {
    case "watchlist":
      text = "On your Watchlist";
      break;
    case "passed":
      text = "In your Passed list";
      break;
    case "skipped":
      text = state.skipUntil && inBrowser ? `Skipped until ${dateFormat.format(new Date(state.skipUntil))}` : "Skipped for now";
      break;
    case "seen":
      text = (
        <>
          <span>Seen</span>
          {state.rating !== null && <Stars rating={state.rating} />}
        </>
      );
      break;
  }
  return (
    <p data-status={state.status} className="mb-3 flex items-center gap-2 rounded-xl bg-surface px-3 py-2 text-sm font-medium">
      {text}
    </p>
  );
}

/** The one action on a Seen title's card, in place of the four sort buttons. */
function EditRatingButton({ disabled, onTap }: { disabled: boolean; onTap: () => void }) {
  return (
    <div className="flex h-full items-center">
      <button
        type="button"
        disabled={disabled}
        onClick={onTap}
        className="flex h-14 w-full items-center justify-center gap-2 rounded-2xl bg-surface-raised text-sm font-medium text-accent transition-transform active:scale-95 disabled:opacity-40"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M4 20h4L19 9l-4-4L4 16v4z" />
          <path d="M13.5 6.5l4 4" />
        </svg>
        <span className="text-foreground">Edit rating</span>
      </button>
    </div>
  );
}

/** What the rating sheet was opened for. */
type SheetFor = { mode: "mark" } | { mode: "edit"; shown: EditShown };
/** The rating and review an Edit rating sheet opened with. */
type EditShown = { rating: number; review: string | null };

/** Whether the card shows the title Seen with exactly the rating and review an Edit rating sheet opened with. */
function showsAsOpened(state: CardUserState | null, shown: EditShown): boolean {
  return state?.status === "seen" && state.rating === shown.rating && state.review === shown.review;
}

const onLists = () => window.location.pathname === "/lists";

/**
 * A change to `ref` the Lists rows kept on the phone couldn't take: Lists reads the server when it next mounts (Back,
 * or the Lists tab), or now if it is the screen showing, which it can be only once the card has left (a save that
 * settled after Back). A Lists screen that came up while the write was still marked on its way reads again itself
 * once it settles (lists-screen's catch-up), so it is asked only when the mark has run out (MARK_MS). Its reload
 * clears the mark when it lands, so a failed one leaves it for the next mount.
 */
function listsMissed(key: string) {
  markListsStale();
  if (onLists() && !getPendingTitles().has(key)) getLiveReload()?.();
}

/**
 * Titles whose card saw a write land, or couldn't tell whether one did, by title key, with the status the card last
 * knew the server to hold: a card for the title that the router brings back from its copy starts from that and reads
 * the row again to confirm (issue 265). A card kept for Back (or the browser's Forward) mounts from the router's copy,
 * which holds the title as it was when that copy was read, older than the write. The card that left doesn't refresh the router to fix that: a
 * refresh also empties the router's cache of every screen kept for Back, and with no connection the next Back then
 * lands on the browser's own offline page (issues 198, 265, 269). Each kept screen reads for itself instead: a card
 * here, Lists when marked stale (lists/shown.ts), Search and a "You might also like" row when a write settles
 * (library-changes), Discover's deck when it comes back.
 */
const readOnReturn = new Map<string, CardUserState | null>();

/**
 * The cards already shown on this page, by the server render's own object. The router hands Back and Forward the
 * same object it kept, and a fresh render brings a new one, which already holds the title as the server has it.
 */
const cardsShown = new WeakSet<Card>();

export function TitleScreen({ card }: { card: Card }) {
  const router = useRouter();
  const ref = toTitleId(card);
  // getCard has already applied core's rules (an expired skip is null). A copy the router kept (Back, Forward) of a
  // card for a title written to since is older than the write: it starts from the row the write left (readOnReturn).
  const [restored] = useState(() => cardsShown.has(card));
  const [opened] = useState<CardUserState | null>(() => {
    const kept = readOnReturn.get(formatTitleKey(ref));
    return restored && kept !== undefined ? kept : card.userState;
  });
  useEffect(() => {
    cardsShown.add(card);
  }, [card]);
  const [state, setState] = useState(opened);
  const [busy, setBusy] = useState(false);
  // The rating sheet, and what it was opened for: "mark" (Seen it on a title not Seen) or "edit" (a Seen title's
  // rating, with the rating and review it opened with). Fixed at open, so a refusal that shows the title's true
  // state behind the sheet can't turn the next Save or Remove into a write over a review the user was never shown:
  // core saves or removes only while the title still has exactly what the sheet opened with (issues 43 and 103).
  const [sheet, setSheet] = useState<SheetFor | null>(null);
  const seenOpen = sheet !== null;
  const [toast, setToast] = useState<Toast | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const seq = useRef(0);

  /** The card has left the screen (Back, or a tap forward). A save can still settle after that (issue 93). */
  const gone = useRef(false);

  const titleKey = formatTitleKey(ref);

  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);

  /**
   * What a failed tap rolls back to: the title as the server last held it, as far as this card knows (rowKnown, or
   * taken at a tap made while no save is unanswered and nothing is unsure, so never a status that a tap only showed
   * and no save confirmed), and the Undo last on offer at a tap, until a write lands.
   */
  const saved = useRef<{ state: CardUserState | null; toast: Toast | null }>({ state: opened, toast: null });

  /**
   * A write landed, or a refusal read where the title is now: `record` is the title's row as the server holds it.
   * The Lists rows kept for Back take it at once (issues 93 and 110), whether or not this card is still on screen, so
   * Back to Lists shows the title where it is now, and an Edit tapped there opens on what this card saved. A title
   * the kept rows neither show nor dropped earlier (not loaded, or on no list) marks them stale instead, so Lists
   * reads the server when it next mounts (Back, or the Lists tab, whose kept copy can mount before the card leaves,
   * issue 294), or at once if Lists is already up (listsMissed). A row they dropped (Skip, Remove rating) comes back
   * from there on Undo. A copy of a card for this title that the router brings back starts from `record` (readOnReturn).
   */
  function landed(record: TitleRecord | null) {
    // A "You might also like" row on screen, and Search, read again when the write's mark is finished (write), which
    // notes the change: the row drops this title if it is now on a list, and Search shows its new status.
    if (!applyTitleChange(ref, record)) listsMissed(titleKey);
    readOnReturn.set(titleKey, cardUserState(ref, record, new Date()));
    rowKnown(record);
  }

  /**
   * The title may have changed, and nothing says to what. The write's finish notes the change (write), so Search reads
   * the title again. Lists, which can't tell where the title is either, is marked to, and so is the next card for
   * this title (readOnReturn), which shows the last status known here until its read answers.
   */
  function missed() {
    listsMissed(titleKey);
    readOnReturn.set(titleKey, saved.current.state);
  }

  useEffect(() => {
    // An Undo offered again stays: no connection is back within a toast's time, and after Remove rating it is the only
    // way back to the rating and review (issue 199).
    if (!toast || toast.stays) return;
    const timer = setTimeout(() => setToast((t) => (t?.id === toast.id ? null : t)), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  function done(kind: SortKind, outcome: ActionOutcome) {
    landed(outcome.current);
    setState(cardUserState(ref, outcome.current, new Date()));
    setNotice(null);
    setToast({ id: ++seq.current, message: outcome.previous?.status === "seen" && kind === "seen" ? "Rating saved" : DONE_LABEL[kind], outcome });
  }

  function fail(message: string) {
    setNotice({ id: ++seq.current, message });
  }

  /**
   * Runs one write to this title. The title is marked as having a write on its way from before the request is sent
   * until `handle` has dealt with its answer, whatever it was (issue 187). The finish also notes the change, so the
   * screens kept for Back (Search, a "You might also like" row) read the title again.
   */
  async function write<T>(handle: () => Promise<T>): Promise<T> {
    const finish = startTitleChange(ref);
    try {
      return await handle();
    } finally {
      finish();
    }
  }

  /** Counts this card's saves as each is sent, so an answer can tell whether a newer save has been made since. */
  const writes = useRef(0);
  /** This card's saves that have not ended yet. */
  const unanswered = useRef(0);
  /**
   * What the card shows may not be what the server holds: a save's answer leaves open that it landed (mayHaveLanded),
   * an older save's answer was passed over because a newer save had been made, a refusal couldn't read where the title
   * is now (showTrueState), or the read of a card brought back failed. Until a save lands or the title is read again,
   * which is tried when the connection comes back and when the notice or the sheet is dismissed.
   */
  const unsure = useRef(false);
  /**
   * The last Pass, Skip, or Watchlist, while it may have landed: the same button tapped again is the same tap (core's
   * sort-tap.ts). Its button can be tapped again even once the card shows that it landed, since that brings its Undo.
   */
  const [lastTap, setLastTap] = useState<SortTap<Exclude<SortKind, "seen">> | null>(null);
  /** This card's own number, in the name its saves are waited on by (send). */
  const [scope] = useState(() => ++cards);

  /**
   * Reads the title's row again and shows it. One read, not a watch. It changes nothing when a save was made since
   * it was sent, or one is still on its way: that save's answer says where the title is, and the read may be older
   * than it. An Undo on offer for a row the title no longer has goes (core would refuse it). With `offer`, the Undo
   * kept from before a failed tap comes back if the title still has the row it undoes. `orElse` runs when the read
   * failed.
   */
  async function readAgain(offer: boolean, orElse?: () => void) {
    // A save on its way says where the title is when it answers. A card that has left shows nothing.
    if (gone.current || unanswered.current > 0) return;
    const at = writes.current;
    let read: Awaited<ReturnType<typeof readTitleRow>>;
    try {
      read = await readTitleRow(ref);
    } catch {
      read = null;
    }
    if (gone.current || at !== writes.current || unanswered.current > 0) return;
    if (!read) return orElse?.();
    const row = read.row;
    unsure.current = false;
    const now = cardUserState(ref, row, new Date());
    // Only a change is passed on: the rows Lists keeps for Back have nothing to take from a read that found none.
    if (JSON.stringify(now) !== JSON.stringify(shown.current)) {
      landed(row);
      setState(now);
    } else rowKnown(row);
    const kept = offer ? saved.current.toast : null;
    if (!kept) return;
    const again = { ...kept, id: ++seq.current };
    setToast((t) => t ?? again);
  }

  /**
   * The title's row is known: it is what a failed tap rolls back to, and an Undo for another row goes, both the one on
   * offer and the one kept from before a failed tap. Core would refuse it now. But an Undo of a removal matches any "no row", so if kept, it would match
   * again after a later removal, and put back the older rating and review in place of the ones just removed.
   */
  function rowKnown(row: TitleRecord | null) {
    setToast((t) => (t && sameRow(t.outcome.current, row) ? t : null));
    const kept = saved.current.toast;
    saved.current = {
      state: cardUserState(ref, row, new Date()),
      toast: kept && sameRow(kept.outcome.current, row) ? kept : null,
    };
  }

  // The latest readAgain and the state now shown, for a read that answers after a later render.
  const readAgainRef = useRef(readAgain);
  const shown = useRef(state);
  useEffect(() => {
    readAgainRef.current = readAgain;
    shown.current = state;
  });
  useEffect(() => {
    // Shown again after being hidden (another app, a locked phone): a save sent as the page was hidden has no order
    // with the ones before it (title-saves' hookPageExit), and the title may have changed on another device.
    const onShown = () => {
      if (document.visibilityState === "visible") void readAgainRef.current(false);
    };
    document.addEventListener("visibilitychange", onShown);
    const timer = openedWithPage() ? setTimeout(() => void readAgainRef.current(false), READ_AFTER_LOAD_MS) : undefined;
    // The connection is back: an unsure card's last read failed.
    const onOnline = () => {
      if (unsure.current) void readAgainRef.current(true);
    };
    window.addEventListener("online", onOnline);
    return () => {
      document.removeEventListener("visibilitychange", onShown);
      window.removeEventListener("online", onOnline);
      clearTimeout(timer);
    };
  }, []);
  // The router brought this card back from its copy after a card for the title saw a write land (readOnReturn): read
  // the row again (issue 265), since the title may have changed elsewhere since the row it started from. If the read
  // fails, the card is unsure, and reads again as any unsure card does (below).
  useEffect(() => {
    if (!restored || !readOnReturn.has(titleKey)) return;
    void readAgainRef.current(false, () => {
      unsure.current = true;
    });
  }, [restored, titleKey]);
  /** Saves from the rating sheet whose answer it is still waiting for. */
  const sheetWaits = useRef(0);
  /** Counts changes to the open sheet's rating or review, so a save that lands late can tell whether any came after it. */
  const sheetEdits = useRef(0);

  /**
   * Sends one save and waits for `handle` to deal with its answer, for a limited time (issue 41). `handle` runs once,
   * when the answer comes (null: no readable answer came), however late, and is told whether this is still the
   * card's latest save, and whether a wait on it ran out (`slow`): then no answer means it may have landed, not that it failed. An answer to an older one must not change what the card shows: the newer save's answer
   * will. The same save made again while it is still this title's newest sends nothing: it waits on the first
   * (bounded-saves). `onLate` gets what `handle` returned when the answer came with nothing waiting for it.
   *
   * After `handle`, when the card can no longer tell what the server holds (`unsure`), the title is read again.
   */
  function send<R, T>(
    save: TitleSave<R>,
    handle: (result: R | null, latest: boolean, slow: boolean) => T,
    onLate?: (handled: T) => void,
  ) {
    return bounded.run(
      // Named for this card: the same save from another card for the title (one left with Back) is not this one's.
      `card ${scope} ${save.signature}`,
      (wait) =>
        write(async () => {
          const mine = ++writes.current;
          unanswered.current++;
          const result = await save.send();
          unanswered.current--;
          const latest = mine === writes.current;
          if (!latest || mayHaveLanded(result as { ok: boolean } | null)) unsure.current = true;
          else if (landedOk(result)) unsure.current = false;
          // A write landed, so an Undo kept from before it is older than the title's row (rowKnown).
          if (landedOk(result)) saved.current.toast = null;
          const handled = handle(result, latest, wait.slow);
          // The save may have landed. Or it failed after an older one's answer was passed over, or was refused with no
          // row. Read the title again, so the card doesn't go on showing a status or rating that is gone. If that read fails too,
          // the screens kept for Back are told the title may have changed, and the card, still unsure, reads again
          // when the connection comes back or the notice is dismissed. Never a router refresh: with no connection it
          // becomes a full page load, which lands on the browser's own offline page (issue 265).
          if (latest && unsure.current) void readAgain(true, missed);
          return handled;
        }),
      onLate,
      save.key,
    );
  }

  /**
   * A save from the rating sheet. `handle` resolves to the sheet's error, or null when the sheet should close. With
   * no answer in time, the sheet gets `noAnswer`, so its buttons come back with the rating and review still there.
   * If the save then lands, the sheet closes, unless it is waiting on another save, whose answer it shows, or its
   * rating or review was changed since that Save: then it stays open, so nothing typed is dropped. A late error shows
   * as a notice.
   */
  async function sendFromSheet<R>(
    save: TitleSave<R>,
    noAnswer: string,
    handle: (result: R | null, latest: boolean, slow: boolean) => string | null,
  ): Promise<string | null> {
    const opened = sheet;
    const edits = sheetEdits.current;
    sheetWaits.current++;
    const waited = await send(save, handle, (late) => {
      if (late !== null) fail(late);
      else if (sheetWaits.current === 0 && sheetEdits.current === edits) setSheet((open) => (open === opened ? null : open));
    });
    sheetWaits.current--;
    if (waited.timedOut) return noAnswer;
    if (waited.result === null) setSheet(null);
    return waited.result;
  }

  async function onTap(kind: SortKind) {
    if (busy) return;
    if (kind === "seen") {
      setSheet(
        state?.status === "seen" && state.rating !== null
          ? { mode: "edit", shown: { rating: state.rating, review: state.review } }
          : { mode: "mark" },
      );
      return;
    }
    // What the card shows now is what the server holds, with the Undo on offer now, unless an earlier save has no
    // answer yet or the card is unsure: then the last state that was known stays the one to roll back to. The Undo
    // on offer is kept either way: after an Undo that got no answer the card is always one of the two, and that Undo
    // may be the only way back to a rating and review (issue 199). It comes down with the tap and comes back if the save fails (undoAfterFailedTap), however long the save took. The
    // deck differs: it moves on at once, so there the Undo comes back only within the failed sort's own toast.
    if (unanswered.current === 0 && !unsure.current) saved.current = { state, toast };
    else if (toast) saved.current.toast = toast;
    // Shows at once. The save runs behind it and rolls back if it fails.
    setState({ status: STATUS_OF[kind], rating: null, review: null, skipUntil: null });
    setToast(null);
    setBusy(true);
    // A Seen title's card shows no sort buttons, and core refuses to move a Seen title (issue 43). A refusal
    // means the title was marked Seen elsewhere while this card was open.
    const tap = sortTap(lastTap, kind);
    setLastTap(tap);
    const waited = await send(cardSort(tap, ref), (answer, latest, slow) => {
      if (!mayHaveLanded(answer)) setLastTap((kept) => (kept === tap ? null : kept));
      // An older save's answer: the card already shows a newer tap, and that save's answer settles it.
      if (!latest) return;
      setBusy(false);
      if (answer === null && slow) {
        // No answer at all, long after the card said so: the save may have landed. The card keeps showing the tap
        // and reads the title again (send), which shows what the server holds, not a guess.
        fail(NO_ANSWER_SAVE);
        return;
      }
      const result: DeckActionResult = answer ?? { ok: false, error: "Couldn't save. Check your connection." };
      if (result.ok) done(kind, result.outcome);
      else {
        // Back to the last state known saved, never to one an unanswered tap only showed.
        setState(saved.current.state);
        if (result.stale) showTrueState(result);
        setToast(undoAfterFailedTap(saved.current.toast, result, () => ++seq.current));
        fail(result.error);
      }
    });
    if (waited.timedOut) {
      // The buttons come back. The card keeps showing the tap, which may still land, and its answer corrects it.
      setBusy(false);
      fail(NO_ANSWER_SAVE);
    }
  }

  /** The saves of the open sheet, by what it was opened for: made at its first Save, and replaced when another sheet opens. */
  const markSaves = useRef<{ sheet: SheetFor; saves: ReturnType<typeof seenSheet> } | null>(null);
  const editSaves = useRef<{ sheet: SheetFor; saves: ReturnType<typeof editSheet> } | null>(null);

  async function saveSeen(rating: number, review: string): Promise<string | null> {
    // A Seen title's rating is edited the way the Lists tab edits it: core changes it only while the title is
    // still Seen with the rating and review the sheet opened with (issue 103). Seen it on any other title moves it
    // only while it is not Seen yet (issue 65). Either way, a rating or review written elsewhere (another device)
    // is never silently overwritten.
    if (!sheet) return "Couldn't save. Try again.";
    if (sheet.mode === "edit") return editSeen(sheet, sheet.shown, rating, review);
    // One sheet's saves: a second Save follows from what its first one left (title-saves' ratingSheet).
    if (markSaves.current?.sheet !== sheet) markSaves.current = { sheet, saves: seenSheet(ref) };
    return sendFromSheet(markSaves.current.saves.save(rating, review), NO_ANSWER_SAVE, (answer, latest, slow) => {
      const result: DeckActionResult = answer ?? { ok: false, error: slow ? NO_ANSWER_SAVE : "Couldn't save. Check your connection." };
      if (!result.ok) {
        // Marked Seen elsewhere: the card behind the sheet shows that now, and the sheet stays open with the
        // message, so a review the user typed is still there to copy. Cancel closes it.
        if (result.stale && latest) showTrueState(result);
        return result.error;
      }
      if (latest) done("seen", result.outcome);
      return null;
    });
  }

  /**
   * A write or Undo refused because the title changed elsewhere: show where it is now, from the row the refusal
   * carries. If the row couldn't be read, the card is unsure, and the send the refusal answered reads the title again
   * (send). That read keeps the sheet and the notice the caller shows (issue 80).
   */
  function showTrueState(result: { current?: ActionOutcome["current"] }) {
    if (result.current === undefined) {
      missed();
      unsure.current = true;
      return;
    }
    landed(result.current);
    setState(cardUserState(ref, result.current, new Date()));
  }

  function editSeen(opened: SheetFor, shown: EditShown, rating: number, review: string): Promise<string | null> {
    if (editSaves.current?.sheet !== opened) editSaves.current = { sheet: opened, saves: editSheet(ref, shown) };
    return sendFromSheet(editSaves.current.saves.save(rating, review), NO_ANSWER_SAVE, (result, latest, slow) => {
      if (result === null) return slow ? NO_ANSWER_SAVE : "Couldn't save. Check your connection.";
      if (result.ok) {
        if (latest) done("seen", result.value);
        return null;
      }
      // Changed elsewhere (issues 79 and 103): taken off Seen, or still Seen with another rating or review. As for
      // Seen it above, the card behind shows where the title is now, and the sheet stays open with the message and
      // the text. It keeps what it opened with, or what its own earlier Save left, so a second Save is refused too:
      // saving over the other device's change (a removal made on purpose, or a newer review) would erase something
      // the user never saw.
      if (result.stale && latest) showTrueState(result);
      return result.error;
    });
  }

  /**
   * Remove rating and review, confirmed in the sheet (issue 43). Core removes them only while the title still has
   * the rating and review this sheet was opened with, so it never erases ones written elsewhere since.
   */
  function removeSeen(shown: EditShown): Promise<string | null> {
    return sendFromSheet(ratingRemove(ref, shown.rating, shown.review), NO_ANSWER_REMOVE, (result, latest, slow) => {
      if (result === null) return slow ? NO_ANSWER_REMOVE : "Couldn't remove. Check your connection.";
      if (result.ok) {
        if (!latest) return null;
        landed(result.value.current);
        setState(cardUserState(ref, result.value.current, new Date()));
        setNotice(null);
        setToast({ id: ++seq.current, message: "Rating removed", outcome: result.value });
        return null;
      }
      if (!result.stale) return result.error;
      // Changed elsewhere since the sheet opened: close it (a null here does), show where the title is now, and say
      // why nothing was removed. The sheet doesn't stay open, since its rating and review are no longer the stored ones.
      if (latest) {
        showTrueState(result);
        fail(result.error);
      }
      return null;
    });
  }

  async function undo() {
    if (!toast || busy) return;
    const spent = toast;
    const { outcome } = spent;
    const after = state;
    setToast(null);
    setState(cardUserState(ref, outcome.previous, new Date()));
    setBusy(true);
    const waited = await send(cardUndo(ref, outcome), (answer, latest, slow) => {
      if (!latest) return;
      // No answer came back (a dropped connection), as against an answer that refused the Undo.
      const unanswered = answer === null;
      const result: DeckActionResult = answer ?? { ok: false, error: slow ? NO_ANSWER_UNDO : "Couldn't undo. Check your connection." };
      setBusy(false);
      if (result.ok) {
        landed(result.outcome.current);
        setState(cardUserState(ref, result.outcome.current, new Date()));
        setNotice(null);
        // The Undo offered again when this one's wait ran out is spent now.
        if (slow) setToast(null);
      } else {
        setState(after);
        // Refused because the title changed since (another device): `after` is stale too, so show where it is now
        // (issue 49). Any other failure changed nothing that the card knows of, so `after` stays. An Undo that got
        // no answer, or that the server's own fault stopped (`retry`), is offered again (issues 176 and 211).
        if (result.stale) showTrueState(result);
        setToast(undoAfterFailedUndo({ ...spent, stays: true }, { unanswered, retry: result.retry }, () => ++seq.current));
        fail(result.error);
      }
    });
    if (waited.timedOut) {
      // The buttons come back, the card shows the title where it was before the Undo, and the same Undo is offered
      // again. Tapped while the first is still on its way, it waits on that one and sends nothing new. If the first
      // lands after all, the card shows it then.
      setBusy(false);
      setState(after);
      setToast(undoAfterFailedUndo({ ...spent, stays: true }, { unanswered: true }, () => ++seq.current));
      fail(NO_ANSWER_UNDO);
    }
  }

  function dismissUndo() {
    setToast(null);
    // Not to be offered again by a later read.
    saved.current.toast = null;
  }

  function cancelSheet() {
    setSheet(null);
    // As when the notice is dismissed (below): the read that followed a failed removal may have failed too.
    if (unsure.current) void readAgain(true);
  }

  function dismissNotice() {
    setNotice(null);
    // The read that followed the failure failed too, and the phone may never have read as offline (a server error,
    // Wi-Fi with no internet), so no `online` event would come.
    if (unsure.current) void readAgain(true);
  }

  function back() {
    if (canGoBackInApp()) router.back();
    // Opened by a direct link, with nothing in the app to go back to: Discover, since no tab leads to the Search page.
    else router.push("/");
  }

  return (
    <Screen
      pinnedBar
      actions={
        // A Seen title's card offers only Edit rating (Alex's ruling on issue 43): no single tap here can erase a
        // rating or review. Removing them is a separate, confirmed step inside the Edit rating sheet.
        state?.status === "seen" ? (
          <EditRatingButton disabled={busy || seenOpen} onTap={() => void onTap("seen")} />
        ) : (
          <DeckButtons
            disabled={busy || seenOpen}
            current={state ? KIND_OF[state.status] : null}
            again={lastTap?.kind}
            onTap={(k) => void onTap(k)}
          />
        )
      }
    >
      {/*
        The top bar: Back, and the Undo toast beside it, clear of the card and the four buttons (issue 50).
        Sticky like Search's search bar, so Undo stays in view when the tap came from far down the card.
      */}
      <div data-slot="title-bar" className="sticky top-0 z-10 -mx-4 bg-background px-4 pb-3">
        <div className="flex h-8 items-center justify-between gap-2">
          <button type="button" onClick={back} className="-ml-2 flex h-11 shrink-0 items-center gap-1 px-2 text-accent">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M15 5l-7 7 7 7" />
            </svg>
            Back
          </button>
          {!seenOpen && toast && (
            <UndoPill
              key={toast.id}
              message={toast.message}
              onUndo={() => void undo()}
              onDismiss={toast.stays ? dismissUndo : undefined}
            />
          )}
        </div>
        {!seenOpen && notice && (
          <div className="mt-3 flex justify-end">
            <NoticePill key={notice.id} message={notice.message} onDismiss={dismissNotice} />
          </div>
        )}
      </div>

      <StatusLine state={state} />
      <CardView card={card} />
      <SimilarRow mediaType={card.mediaType} tmdbId={card.tmdbId} />
      {/*
        Reviews go last, below everything else (Alex's ruling on PR 233), so other people's reviews join the user's
        own here (issue 229), each with its stars (issue 329). From `state`, not the card as loaded: a saved edit, an
        Undo, or Remove rating shows at once.
      */}
      <Reviews
        yours={state?.status === "seen" ? state.review : null}
        rating={state?.status === "seen" ? state.rating : null}
        more={<FriendReviews title={{ mediaType: card.mediaType, tmdbId: card.tmdbId }} />}
      />

      {sheet && (
        <RatingSheet
          heading={sheet.mode === "edit" ? "Edit rating" : "Mark as seen"}
          title={card.title}
          subtitle={[card.year, card.mediaType === "movie" ? "Movie" : "Series"].filter(Boolean).join(" · ")}
          posterUrl={card.posterUrl}
          initialRating={sheet.mode === "edit" ? sheet.shown.rating : null}
          initialReview={sheet.mode === "edit" ? sheet.shown.review : null}
          onCancel={cancelSheet}
          onSave={saveSeen}
          onEdit={() => sheetEdits.current++}
          note={<ReviewNote />}
          // Only while the card shows the title Seen with the rating and review this sheet opened with. After an edit
          // refused because the title changed elsewhere, there is either nothing left to remove (it left Seen) or a
          // rating and review this sheet never showed (Seen again elsewhere), so Remove goes.
          onRemove={
            sheet.mode === "edit" && showsAsOpened(state, sheet.shown)
              ? () => removeSeen(sheet.shown)
              : undefined
          }
        />
      )}
    </Screen>
  );
}
