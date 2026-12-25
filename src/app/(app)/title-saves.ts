// How the app's screens send a save that touches a title's row (issue 113):
// Discover's Seen it and Undo, a title card's buttons and Undo, and the Lists
// tab's moves, rating edits, removals, and Undo. One module for all of them,
// because the order they keep is per title across screens: a title card
// opened from Lists saves the same row the Lists tab does.
//
// - Each save goes to its JSON route with fetch's keepalive (src/lib/post-save),
//   the moment it is made, so it is never left waiting in the browser behind
//   another title's save and lost when the page closes.
// - Two saves for one title reach the server in the order made: the second
//   leaves when the first has ended (core's ordered-saves). When the page is
//   hidden or goes away, a save still waiting leaves at once instead, and
//   core's own checks decide what stands. A title card's Pass, Skip, or
//   Watchlist that moves a listed title has no such check, so if the page
//   lives on, one that left that way is sent once more after the older saves
//   have ended (SORT_AGAIN, and CLAIMED_AGAIN for one that has the check).
// - The one exception: Discover's Undo by write id leaves at once, past its
//   sort, since core orders the two itself (issue 338). A later save for the
//   title still waits for it.
// - The screen waits a limited time for an answer (`bounded`, core's
//   bounded-saves, issue 41), then gives its controls back and says so. The
//   save carries on, and its answer is still handled when it comes.
//
// - A rating sheet's Save is judged against what the sheet's own earlier
//   save left, not against the title as the sheet opened on it (ratingSheet).
//
// Answers cross JSON, so they are read back with checks, and with their dates
// as Dates (core's library/wire). An answer this client cannot read counts as
// no answer.

import type { ActionOutcome, DeckSortContext, TitleRecord, UndoInput } from "@/core/library";
import { readActionOutcome, readTitleRecordOrNull } from "@/core/library/wire";
import { boundedSaves } from "@/core/bounded-saves";
import { orderedSaves, type SendAgain } from "@/core/ordered-saves";
import { formatTitleKey } from "@/core/title-id";
import type { TitleId } from "@/core/types";
import { newWriteId } from "@/core/write-id";
import { postSave, SAVE_LIMIT_MS } from "@/lib/post-save";
import type { DeckActionResult, SortKind } from "./_deck/saves";
import type { ActionResult } from "./lists/saves";

/** A save's wait ran out: it may have landed or not. Shown in place of an answer, never beside one. */
export const NO_ANSWER_SAVE = "No answer yet. Your save may still go through.";
export const NO_ANSWER_UNDO = "No answer yet. The undo may still go through.";
export const NO_ANSWER_REMOVE = "No answer yet. The removal may still go through.";

const lane = orderedSaves();

/** The limit on every wait for a save's answer. One for the app, so the same save tapped again waits on the first. */
export const bounded = boundedSaves(SAVE_LIMIT_MS);

let exitHooked = false;

/**
 * Listens once, for the life of the page, for it going away (the deck store's hookPageExit gives the reasons for
 * these two events). Saves waiting behind another save for their title leave then. Hiding counts, though the page
 * usually comes back from it: on a phone it can be the last event a page ever gets.
 *
 * A save that leaves this way on a reload is sent after the reload's own request, so the page that comes up can
 * have read the title before the save landed, and shows it as it was until it is read again: a title card and the
 * Lists tab read once more shortly after they come up with the page, and a title card also when the page is shown
 * again. The save is kept, which is the point. Leaving on `beforeunload` as well was tried and did not settle that race (issue 113).
 */
function hookPageExit() {
  if (exitHooked || typeof window === "undefined") return;
  exitHooked = true;
  window.addEventListener("pagehide", sendWaitingSaves);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") sendWaitingSaves();
  });
}

/** Sends every save still waiting behind another one for its title, now. What the page does as it is hidden or goes away. */
export function sendWaitingSaves() {
  lane.flush();
}

/** One save, ready to send. */
export interface TitleSave<R> {
  /** Names the save and everything it carries: two saves with one signature ask the server for the same thing. */
  signature: string;
  /** The title it is for (formatTitleKey): the `group` for bounded.run, so only a title's newest save is waited on again. */
  key: string;
  /** Sends it, in its title's order. Resolves with the answer, or null when no readable answer came. Never rejects. */
  send(): Promise<R | null>;
}

function save<R>(
  path: string,
  ref: TitleId,
  body: unknown,
  read: (answer: unknown) => R | undefined,
  again?: SendAgain<R | null> | "at_once",
): TitleSave<R> {
  const key = formatTitleKey(ref);
  return {
    signature: `${path} ${JSON.stringify(body)}`,
    key,
    send() {
      hookPageExit();
      const request = async () => read(await postSave(path, body)) ?? null;
      return again === "at_once" ? lane.sendAtOnce(key, request) : lane.send(key, request, again);
    },
  };
}

/** Whether two rows are the same write: the same state, stamped at the same moment. */
export function sameRow(a: TitleRecord | null, b: TitleRecord | null): boolean {
  if (a === null || b === null) return a === b;
  return a.status === b.status && a.rating === b.rating && a.review === b.review && a.updatedAt.getTime() === b.updatedAt.getTime();
}

/**
 * A title card's Pass, Skip, or Watchlist that a hidden page sent ahead of an older save still on its way is sent
 * once more when that one has ended (ordered-saves), so the last tap is the last to land. If the second send found
 * the first one's own row, nothing had landed on top of it, and the answer keeps the first's `previous`: Undo then
 * goes back to the row from before the tap, not to the tap's own.
 */
const SORT_AGAIN: SendAgain<DeckActionResult | null> = {
  landed: (first) => first?.ok === true,
  answer: (first, second) =>
    first?.ok && second?.ok && sameRow(second.outcome.previous, first.outcome.current)
      ? { ok: true, outcome: { previous: first.outcome.previous, current: second.outcome.current } }
      : second,
};

/**
 * The same for a tap on a card that showed the title on no list (cardSorts). It carries a write id, so the second send
 * writes only if the first did not: refused by a row the older save then took away, or never answered. If the first
 * landed, core answers with it again, or with where a later write has put the title.
 */
const CLAIMED_AGAIN: SendAgain<DeckActionResult | null> = { landed: () => true, answer: (first, second) => second ?? first };

/** The refusal's fields both result shapes share. */
function readRefusal(a: Record<string, unknown>): { ok: false; error: string; stale?: boolean; current?: TitleRecord | null } | undefined {
  if (a.ok !== false || typeof a.error !== "string") return undefined;
  const current = "current" in a ? readTitleRecordOrNull(a.current) : undefined;
  return { ok: false, error: a.error, ...(a.stale === true ? { stale: true } : {}), ...(current !== undefined ? { current } : {}) };
}

/** A Discover sort's refusal also says when its Undo came first (`undone`), and an Undo's when it may be tried again (`retry`). */
export function readDeckResult(answer: unknown): DeckActionResult | undefined {
  if (typeof answer !== "object" || answer === null) return undefined;
  const a = answer as Record<string, unknown>;
  if (a.ok === true) {
    const outcome = readActionOutcome(a.outcome);
    return outcome ? { ok: true, outcome } : undefined;
  }
  const refusal = readRefusal(a);
  return refusal && { ...refusal, ...(a.retry === true ? { retry: true } : {}), ...(a.undone === true ? { undone: true } : {}) };
}

export function readListsResult(answer: unknown): ActionResult<ActionOutcome> | undefined {
  if (typeof answer !== "object" || answer === null) return undefined;
  const a = answer as Record<string, unknown>;
  if (a.ok === true) {
    const value = readActionOutcome(a.value);
    return value ? { ok: true, value } : undefined;
  }
  // A Lists Undo's refusal also says when it may be tried again (`retry`, issue 212).
  const refusal = readRefusal(a);
  return refusal && { ...refusal, ...(a.retry === true ? { retry: true } : {}) };
}

type DeckSave = TitleSave<DeckActionResult>;
type ListsSave = TitleSave<ActionResult<ActionOutcome>>;

/**
 * Pass, Skip, or Watchlist on a Discover card. `deck` is the deck the card was dealt from, logged with the sort (issue
 * 284). `writeId` is the tap's own id (core's write-id.ts), which its Undo names (deckUndoWrite, issue 338).
 */
export const deckSort = (kind: Exclude<SortKind, "seen">, title: TitleId, writeId: string, deck?: DeckSortContext): DeckSave =>
  save("/api/deck/sort", title, { kind, title, writeId, ...(deck ? { deck } : {}) }, readDeckResult);
/**
 * Undo on Discover of a sort sent with `writeId` (issue 338). It leaves at once, even while the sort is on its way:
 * core undoes the sort whichever of the two reaches it first.
 */
export const deckUndoWrite = (title: TitleId, writeId: string): DeckSave =>
  save("/api/deck/undo", title, { title, writeId }, readDeckResult, "at_once");
/** Undo on Discover of Seen it, which sends the sort's answer. Seen it's Undo is offered only once that answer is in. */
export const deckUndo = (title: TitleId, outcome: UndoInput): DeckSave =>
  save("/api/deck/undo", title, { title, outcome }, readDeckResult);

/** Pass, Skip, and Watchlist on one open title card. */
export interface CardSorts {
  /** `shownOnNoList`: the card shows the title on no list, and no earlier save makes that uncertain. */
  sort(kind: Exclude<SortKind, "seen">, shownOnNoList: boolean): DeckSave;
  /** The card knows the title was on a list since, so a tap from here on is a new one. */
  forget(): void;
}

/**
 * One title card's sorts. A tap on a card that showed the title on no list says so, and core then leaves a title that
 * went on a list elsewhere where it is (issue 97). A tap on a card that showed its list moves it, as ever.
 *
 * The first kind carries a write id. When it gets no answer it may have landed, and the card goes back to showing the
 * title on no list: the same button tapped again sends the same id, so core answers with the tap that landed instead
 * of refusing it as already on the list. An answer, another button, or `forget` ends that.
 */
export function cardSorts(title: TitleId): CardSorts {
  let open: { kind: SortKind; writeId: string } | null = null;
  return {
    sort(kind, shownOnNoList) {
      if (!shownOnNoList) {
        open = null;
        return save("/api/title/sort", title, { kind, title }, readDeckResult, SORT_AGAIN);
      }
      const mine = open?.kind === kind ? open : { kind, writeId: newWriteId() };
      open = mine;
      const claimed = save(
        "/api/title/sort",
        title,
        { kind, title, shownOnNoList: true, writeId: mine.writeId },
        readDeckResult,
        CLAIMED_AGAIN,
      );
      return {
        ...claimed,
        async send() {
          const answer = await claimed.send();
          if (answer !== null && open === mine) open = null;
          return answer;
        },
      };
    },
    forget() {
      open = null;
    },
  };
}
/** Undo on a title card. */
export const cardUndo = (title: TitleId, outcome: UndoInput): DeckSave =>
  save("/api/title/undo", title, { title, outcome }, readDeckResult);
/** Passed to Watchlist on the Lists tab. */
export const listsWatchlist = (title: TitleId): ListsSave => save("/api/lists/watchlist", title, { title }, readListsResult);
/** Remove rating and review. */
export const ratingRemove = (title: TitleId, rating: number, review: string | null): ListsSave =>
  save("/api/lists/rating/remove", title, { title, rating, review }, readListsResult);
/** Undo on the Lists tab. */
export const listsUndo = (title: TitleId, outcome: UndoInput): ListsSave =>
  save("/api/lists/undo", title, { title, outcome }, readListsResult);

/** A rating and a review: what a rating sheet asked to save, or what it showed. */
export interface RatingReview {
  rating: number;
  review: string | null;
}

/** The saves of one open rating sheet. Made when the sheet opens, and dropped when it closes. */
export interface SheetSaves<R> {
  /** The sheet's Save, with what it holds now. */
  save(rating: number, review: string): TitleSave<R>;
}

/** A rating sheet's answer, whichever route gave it. */
type SheetAnswer = { ok: true; outcome: ActionOutcome } | { ok: false; error: string; stale?: boolean; current?: TitleRecord | null };

interface SheetRequest {
  path: string;
  body: unknown;
  read: (answer: unknown) => SheetAnswer | undefined;
}

function readListsAsSheet(answer: unknown): SheetAnswer | undefined {
  const result = readListsResult(answer);
  return result && (result.ok ? { ok: true, outcome: result.value } : result);
}

const editRequest = (title: TitleId, rating: number, review: string, shown: RatingReview, writeId?: string): SheetRequest => ({
  path: "/api/lists/rating",
  body: { title, rating, review, shown, ...(writeId === undefined ? {} : { writeId }) },
  read: readListsAsSheet,
});

/** A review as core stores it: a blank one is none, any other is kept as written (core's validateReview). */
const stored = (review: string | null): string | null => (review === null || review.trim() === "" ? null : review);

/** Whether `row` is the Seen row a save that asked for `asked` leaves. */
export function isRowAsked(row: TitleRecord | null | undefined, asked: RatingReview): boolean {
  return row?.status === "seen" && row.rating === asked.rating && row.review === stored(asked.review);
}

/**
 * What this page's rating sheets asked for each title, for every Save whose answer is not in yet, or never came. A
 * later Save refused because the title is Seen with exactly one of these was beaten by this page's own save, not by
 * a change made somewhere else. Each carries its sheet's write id while no Save sent with it has had an answer: a
 * sheet opened later on the title sends that id too.
 */
const askedHere = new Map<string, (RatingReview & { writeId?: string })[]>();

/**
 * One open rating sheet's saves (issue 41: the sheet gives its Save button back when a save has no answer in time,
 * so a sheet can make a second save while its first is still on its way, or after it landed late).
 *
 * `first` is the Save as the sheet's first one sends it, judged by core against the title as the sheet opened on it:
 * Seen it only while the title is not Seen yet, an edit only while it still has the rating and review shown. Once a
 * save of this sheet has landed, that is no longer the state to judge by: the title is Seen with what that save
 * wrote, and core would refuse the next Save as a change made somewhere else. So from then on the sheet's Save is an
 * edit of the row its own save left. What the save sends is decided when it leaves (its turn in the title's order),
 * not when it is tapped, so a Save tapped while the first is still on its way follows from the first one's answer.
 * A first save that was refused changes nothing: the next is judged against the title as the sheet opened on it.
 *
 * Two cases the page cannot know ahead: an earlier save got no answer at all, or the page was hidden and this save
 * left ahead of it (ordered-saves' flush). Then this save is sent as `first`, with the sheet's own write id (issue 366
 * for Seen it, 368 for Edit rating), the same on each of its Saves, so when the earlier one landed core answers with
 * that save's own answer: `previous` is the row from before it, and `current` its row. A sheet opened again after a Save with no
 * answer sends that Save's write id, for the same reason, unless it is an Edit rating sheet opened on the rating and
 * review that Save asked for: it shows that Save's row, so it saves with an id of its own (issue 368). Once a Save sent
 * with an id has any answer, the id is spent:
 * no later sheet takes it, and this sheet takes a new one for its next first Save. When an id a sheet took from an
 * earlier one is refused, that Save is no longer the title's last write, so this one is sent again with a new id. If that row is what an earlier Save on this page asked for
 * and not this one, this one is sent once more, as an edit of it. When the row has changed since, the save is
 * refused instead, and if the title is Seen with exactly what an earlier Save on this page asked for, this one is
 * sent once more as an edit of that row. A row with any other rating or review is a change made somewhere else, and
 * the refusal stands.
 *
 * The answer's `previous` is the row from before the sheet's first save that landed, so the Undo after a sheet's
 * second Save undoes what the sheet did, as it does after one Save.
 */
function ratingSheet<R>(
  title: TitleId,
  signature: string,
  first: (rating: number, review: string, writeId: string) => SheetRequest,
  give: (answer: SheetAnswer) => R,
  opened?: RatingReview,
): SheetSaves<R> {
  const key = formatTitleKey(title);
  /** This sheet's write id, sent with its Saves as `first`: an unanswered earlier Save's on this page, or a new one. */
  let writeId: string | undefined;

  /** A Save sent with `id` had an answer: what became of it is known, so no sheet sends the id again. */
  function spend(id: string) {
    for (const a of askedHere.get(key) ?? []) if (a.writeId === id) delete a.writeId;
    if (writeId === id) writeId = undefined;
  }
  /** The Seen row this sheet's latest save left, once one has landed. */
  let landed: RatingReview | null = null;
  /** The row from before this sheet's first save that landed. Undefined until one has. */
  let before: TitleRecord | null | undefined;

  const post = async (request: SheetRequest) => request.read(await postSave(request.path, request.body)) ?? null;

  async function send(rating: number, review: string): Promise<SheetAnswer | null> {
    const earlier = askedHere.get(key) ?? [];
    const unanswered = writeId === undefined ? earlier.findLast((a) => a.writeId !== undefined)?.writeId : undefined;
    // An Edit rating sheet that opened on what that Save asked for already shows its row: it saves on its own id.
    const shows = (a: RatingReview) => opened !== undefined && a.rating === opened.rating && stored(a.review) === opened.review;
    const inherited = earlier.some((a) => a.writeId === unanswered && shows(a)) ? undefined : unanswered;
    writeId ??= inherited ?? newWriteId();
    const asked: RatingReview & { writeId?: string } = { rating, review, writeId };
    askedHere.set(key, [...earlier, asked]);
    const sentId = landed ? undefined : writeId;
    let answer = await post(landed ? editRequest(title, rating, review, landed) : first(rating, review, writeId));
    if (sentId !== undefined && answer !== null) {
      spend(sentId);
      if (!answer.ok && sentId === inherited) {
        writeId = asked.writeId = newWriteId();
        answer = await post(first(rating, review, writeId));
        if (answer !== null) spend(writeId);
      }
    }
    if (!landed && answer?.ok) {
      // Core answered with an earlier Save's own answer (its write id): that Save landed, and this one wrote nothing.
      const row = answer.outcome.current;
      if (row && row.rating !== null && !isRowAsked(row, asked) && earlier.some((a) => isRowAsked(row, a))) {
        before = answer.outcome.previous;
        landed = { rating: row.rating, review: row.review };
        answer = await post(editRequest(title, rating, review, landed));
        // With no answer the edit may have landed or not: the next Save goes as `first` again, and core's answer says.
        if (answer === null) landed = null;
      }
    }
    if (!landed && answer && !answer.ok && answer.stale) {
      const row = answer.current;
      if (row && row.rating !== null && earlier.some((a) => isRowAsked(row, a))) {
        answer = await post(editRequest(title, rating, review, { rating: row.rating, review: row.review }));
      }
    }
    // With no answer the save may still land, so what it asked for stays known. A refusal wrote nothing.
    if (answer !== null) {
      const left = (askedHere.get(key) ?? []).filter((a) => a !== asked);
      if (left.length > 0) askedHere.set(key, left);
      else askedHere.delete(key);
    }
    if (!answer?.ok) return answer;
    const row = answer.outcome.current;
    landed = row && row.rating !== null ? { rating: row.rating, review: row.review } : null;
    if (before === undefined) before = answer.outcome.previous;
    return { ok: true, outcome: { previous: before, current: row } };
  }

  return {
    save(rating, review) {
      return {
        signature: `${signature} ${JSON.stringify([rating, review])}`,
        key,
        send() {
          hookPageExit();
          return lane.send(key, async () => {
            const answer = await send(rating, review);
            return answer && give(answer);
          });
        },
      };
    },
  };
}

const asLists = (answer: SheetAnswer): ActionResult<ActionOutcome> => (answer.ok ? { ok: true, value: answer.outcome } : answer);

/**
 * The sheet of Seen it, on a Discover card or a title card. A Discover card passes `deck`, the deck it was dealt
 * from, logged with the sort (issue 284). A title card passes none. A second Save of the sheet is an edit, and logs
 * nothing new.
 */
export const seenSheet = (title: TitleId, deck?: DeckSortContext): SheetSaves<DeckActionResult> =>
  ratingSheet(
    title,
    `seen ${formatTitleKey(title)}`,
    (rating, review, writeId) => ({
      path: "/api/deck/seen",
      body: { title, rating, review: review === "" ? null : review, ...(deck ? { deck } : {}), writeId },
      read: readDeckResult,
    }),
    (answer) => answer,
  );

/** The sheet of Watchlist to Seen, on the Lists tab. */
export const listsSeenSheet = (title: TitleId): SheetSaves<ActionResult<ActionOutcome>> =>
  ratingSheet(
    title,
    `lists seen ${formatTitleKey(title)}`,
    (rating, review, writeId) => ({ path: "/api/lists/seen", body: { title, rating, review, writeId }, read: readListsAsSheet }),
    asLists,
  );

/** The sheet of Edit rating, on the Lists tab or a Seen title's card. `shown` is the rating and review it opened with. */
export const editSheet = (title: TitleId, shown: RatingReview): SheetSaves<ActionResult<ActionOutcome>> =>
  ratingSheet(
    title,
    `edit ${formatTitleKey(title)} ${JSON.stringify(shown)}`,
    (rating, review, writeId) => editRequest(title, rating, review, shown, writeId),
    asLists,
    shown,
  );
