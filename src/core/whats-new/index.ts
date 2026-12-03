// The app's What's new: the notes in notes.ts, the flags in core/flags, on
// Postgres. Start at whats-new.ts for the rules.
//
// This file reaches the database and holds every note's text. Client code
// imports types from it only.

import { FEATURE_FLAGS, flagOnSince } from "../flags";
import { DEV_WHATS_NEW_NOTES_VAR, devWhatsNewNotes } from "./dev-notes";
import { RELEASE_NOTES } from "./notes";
import { postgresWhatsNewStore } from "./postgres";
import { createWhatsNew } from "./whats-new";

export { createWhatsNew, MAX_NOTE_IDS, type ShownNote, type WhatsNew, type WhatsNewStore } from "./whats-new";
export { type NoteButton, type ReleaseNote } from "./notes";
export { lastNoteClosedAt } from "./postgres";

// The development-only seam (dev-notes.ts): notes for a walk, in place of the real list.
const dev = devWhatsNewNotes(
  {
    // Literal member access on purpose: Next.js replaces process.env.NODE_ENV
    // with "production" in a build. Don't refactor to process.env[key].
    nodeEnv: process.env.NODE_ENV,
    vercelEnv: process.env.VERCEL_ENV,
    databaseUrl: process.env.DATABASE_URL,
    notes: process.env[DEV_WHATS_NEW_NOTES_VAR],
  },
  FEATURE_FLAGS,
);
if (dev.problems.length > 0) {
  console.error(`${DEV_WHATS_NEW_NOTES_VAR} is ignored:\n  ${dev.problems.join("\n  ")}`);
}

const whatsNew = createWhatsNew({
  notes: dev.notes ?? RELEASE_NOTES,
  flagOnSince,
  store: postgresWhatsNewStore,
});

/** The notes to show this account now. See WhatsNew.getUnseenNotes. */
export const getUnseenNotes = whatsNew.getUnseenNotes;

/**
 * The same, for the app shell, which must render whatever happens here: any
 * failure or refusal reads as no notes (logged), so What's new can never keep
 * the deck from opening (VISION invariant 8). The notes show on a later load.
 */
export async function getUnseenNotesForShell(userId: string) {
  try {
    const result = await whatsNew.getUnseenNotes(userId);
    if (result.ok) return result.value;
    console.error("whats-new: could not read the notes:", result.error);
  } catch (error) {
    console.error("whats-new: could not read the notes:", error);
  }
  return [];
}

/** Records that the account closed these notes. See WhatsNew.markNotesSeen. */
export const markNotesSeen = whatsNew.markNotesSeen;
