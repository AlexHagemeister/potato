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
//   leaves when the first has ended (core's ordered-saves). When the page goes
//   away, a save still waiting leaves at once instead, and core's own checks
//   decide what stands.
// - The screen waits a limited time for an answer (`bounded`, core's
//   bounded-saves, issue 41), then gives its controls back and says so. The
//   save carries on, and its answer is still handled when it comes.
//
// Answers cross JSON, so they are read back with checks, and with their dates
// as Dates (core's library/wire). An answer this client cannot read counts as
// no answer.

import type { ActionOutcome, TitleRecord, UndoInput } from "@/core/library";
import { readActionOutcome, readTitleRecordOrNull } from "@/core/library/wire";
import { boundedSaves } from "@/core/bounded-saves";
import { orderedSaves } from "@/core/ordered-saves";
import { formatTitleKey } from "@/core/title-id";
import type { TitleId } from "@/core/types";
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
 * these two events). Saves waiting behind another save for their title leave then.
 *
 * A save that leaves this way on a reload is sent after the reload's own request, so the page that comes up can
 * have read the title before the save landed, and shows it as it was until it is read again. The save is kept,
 * which is the point. Leaving on `beforeunload` as well was tried and did not settle that race (issue 113).
 */
function hookPageExit() {
  if (exitHooked || typeof window === "undefined") return;
  exitHooked = true;
  window.addEventListener("pagehide", () => lane.flush());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") lane.flush();
  });
}

/** One save, ready to send. */
export interface TitleSave<R> {
  /** Names the save and everything it carries: two saves with one signature ask the server for the same thing. */
  signature: string;
  /** Sends it, in its title's order. Resolves with the answer, or null when no readable answer came. Never rejects. */
  send(): Promise<R | null>;
}

function save<R>(path: string, ref: TitleId, body: unknown, read: (answer: unknown) => R | undefined): TitleSave<R> {
  return {
    signature: `${path} ${JSON.stringify(body)}`,
    send() {
      hookPageExit();
      return lane.send(formatTitleKey(ref), () => postSave(path, body)).then((answer) => read(answer) ?? null);
    },
  };
}

/** The refusal's fields both result shapes share. */
function readRefusal(a: Record<string, unknown>): { ok: false; error: string; stale?: boolean; current?: TitleRecord | null } | undefined {
  if (a.ok !== false || typeof a.error !== "string") return undefined;
  const current = "current" in a ? readTitleRecordOrNull(a.current) : undefined;
  return { ok: false, error: a.error, ...(a.stale === true ? { stale: true } : {}), ...(current !== undefined ? { current } : {}) };
}

export function readDeckResult(answer: unknown): DeckActionResult | undefined {
  if (typeof answer !== "object" || answer === null) return undefined;
  const a = answer as Record<string, unknown>;
  if (a.ok === true) {
    const outcome = readActionOutcome(a.outcome);
    return outcome ? { ok: true, outcome } : undefined;
  }
  const refusal = readRefusal(a);
  return refusal && { ...refusal, ...(a.retry === true ? { retry: true } : {}) };
}

export function readListsResult(answer: unknown): ActionResult<ActionOutcome> | undefined {
  if (typeof answer !== "object" || answer === null) return undefined;
  const a = answer as Record<string, unknown>;
  if (a.ok === true) {
    const value = readActionOutcome(a.value);
    return value ? { ok: true, value } : undefined;
  }
  return readRefusal(a);
}

type DeckSave = TitleSave<DeckActionResult>;
type ListsSave = TitleSave<ActionResult<ActionOutcome>>;

/** Pass, Skip, or Watchlist on a Discover card. */
export const deckSort = (kind: Exclude<SortKind, "seen">, title: TitleId): DeckSave =>
  save("/api/deck/sort", title, { kind, title }, readDeckResult);
/** Seen it on a Discover card or a title card. */
export const deckSeen = (title: TitleId, rating: number, review: string | null): DeckSave =>
  save("/api/deck/seen", title, { title, rating, review }, readDeckResult);
/** Undo on Discover. */
export const deckUndo = (title: TitleId, outcome: UndoInput): DeckSave =>
  save("/api/deck/undo", title, { title, outcome }, readDeckResult);
/** Pass, Skip, or Watchlist on a title card. */
export const cardSort = (kind: Exclude<SortKind, "seen">, title: TitleId): DeckSave =>
  save("/api/title/sort", title, { kind, title }, readDeckResult);
/** Undo on a title card. */
export const cardUndo = (title: TitleId, outcome: UndoInput): DeckSave =>
  save("/api/title/undo", title, { title, outcome }, readDeckResult);
/** Watchlist to Seen on the Lists tab. */
export const listsSeen = (title: TitleId, rating: number, review: string): ListsSave =>
  save("/api/lists/seen", title, { title, rating, review }, readListsResult);
/** Passed to Watchlist on the Lists tab. */
export const listsWatchlist = (title: TitleId): ListsSave => save("/api/lists/watchlist", title, { title }, readListsResult);
/** Edit rating, on the Lists tab or a Seen title's card. */
export const ratingEdit = (title: TitleId, rating: number, review: string, shown: { rating: number; review: string | null }): ListsSave =>
  save("/api/lists/rating", title, { title, rating, review, shown }, readListsResult);
/** Remove rating and review. */
export const ratingRemove = (title: TitleId, rating: number, review: string | null): ListsSave =>
  save("/api/lists/rating/remove", title, { title, rating, review }, readListsResult);
/** Undo on the Lists tab. */
export const listsUndo = (title: TitleId, outcome: UndoInput): ListsSave =>
  save("/api/lists/undo", title, { title, outcome }, readListsResult);
