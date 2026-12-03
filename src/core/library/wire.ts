// Reads a title's row, or an action's outcome, back from JSON (issue 113). The app's saves answer through JSON
// routes, and JSON carries a date as a string. The screens place rows and compare them by their dates, so the reader
// gives back real TitleRecords, with Dates, as core handed them out.
//
// Checked, not cast (the rule of issue 129): every merge deploys while phones still run an older client, so an
// answer that is not the shape this client knows reads as null, and the caller treats it as no answer. Fields the
// reader does not know are left out.
//
// This is for a screen showing what the server answered. It is not the check on a state handed back for Undo
// (validate.ts, parseTitleRecord): that one runs on the server, against the server's clock. Pure, with no database
// import, so it runs in the browser.

import { titleIdError } from "../title-id";
import type { TitleId, TitleStatus } from "../types";
import type { ActionOutcome, ReviewVisibility, TitleRecord } from "./types";

/** Every status, typed so a new one fails the typecheck here. */
const STATUSES: Record<TitleStatus, true> = { watchlist: true, passed: true, seen: true, skipped: true };

function readDate(value: unknown): Date | null {
  if (typeof value !== "string" && !(value instanceof Date)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** The row, with its dates as Dates, or undefined when the value is not a title's row. */
export function readTitleRecord(value: unknown): TitleRecord | undefined {
  if (typeof value !== "object" || value === null || titleIdError(value) !== null) return undefined;
  const r = value as Record<string, unknown>;
  const { mediaType, tmdbId } = value as TitleId;
  if (typeof r.status !== "string" || !Object.hasOwn(STATUSES, r.status)) return undefined;
  if (r.rating !== null && (typeof r.rating !== "number" || !Number.isFinite(r.rating))) return undefined;
  if (r.review !== null && typeof r.review !== "string") return undefined;
  // Any visibility is a row. This client knows "private" and "friends", but a server newer than it may send another, and
  // that must not turn a save that landed into "no answer". It is kept as sent, so an Undo hands back the row as it
  // was, and the server, which knows its own values, checks it (validate.ts).
  if (typeof r.reviewVisibility !== "string") return undefined;
  const skipUntil = r.skipUntil === null ? null : readDate(r.skipUntil);
  const createdAt = readDate(r.createdAt);
  const updatedAt = readDate(r.updatedAt);
  if ((r.skipUntil !== null && skipUntil === null) || !createdAt || !updatedAt) return undefined;
  return {
    mediaType,
    tmdbId,
    status: r.status as TitleStatus,
    rating: r.rating,
    review: r.review,
    reviewVisibility: r.reviewVisibility as ReviewVisibility,
    skipUntil,
    createdAt,
    updatedAt,
  };
}

/** A row or null (no row), or undefined when the value is neither. */
export function readTitleRecordOrNull(value: unknown): TitleRecord | null | undefined {
  return value === null ? null : readTitleRecord(value);
}

/** An action's outcome, or undefined when the value is not one. */
export function readActionOutcome(value: unknown): ActionOutcome | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { previous, current } = value as Record<string, unknown>;
  const before = readTitleRecordOrNull(previous);
  const after = readTitleRecordOrNull(current);
  if (before === undefined || after === undefined) return undefined;
  return { previous: before, current: after };
}
