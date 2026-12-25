// What's new (issue 231): which notes an account is shown after a release,
// and the record that it closed them.
//
// The rules, all here in core so the app and the future AI connection get the
// same answers (CLAUDE.md architecture rule 3, VISION invariant 7):
//
//   - An account is shown a note once. Closing records it on the server, per
//     account per note, so it stays closed on every device.
//   - A note went out, for an account, at the note's `date`. An account
//     created at or after that moment never sees it: it is not news to someone
//     who arrived afterwards.
//   - A note tied to a flag goes only to an account that has the flag on, and
//     for that account it went out at the later of the note's `date` and the
//     moment the flag reached the account (its grant, or the release:
//     flags/since.ts). So an early-access account sees the note when it is
//     granted, and not again at release, because its close is on record. An
//     account that existed before the release sees it at release, even if it
//     was created after the note's `date`. An account created after the
//     release never sees it.
//   - Every unseen note comes back in one list, newest first, for one screen.
//   - Closing records only notes this account is being shown right now. An id
//     it is not shown (unknown, already closed, or behind a flag that is off
//     for it) is ignored without a word, so the answer never says whether
//     such a note exists.
//
// The text of a note the account does not get never leaves this module.
//
// createWhatsNew binds the rules to a list of notes, a flag read, and a
// store. The app binds the real ones in index.ts. Tests bind test-only notes
// and flags, and the same store on a throwaway database
// (src/db/test-database.ts).

import { fail, ok, validateUserId, type Result } from "../result";
import { noteDate, noteListProblems, type NoteButton, type ReleaseNote } from "./notes";

/** A note as the screen gets it: no date, and no flag name. */
export interface ShownNote {
  id: string;
  text: string;
  button: NoteButton | null;
}

/** What the store holds for one account. */
export interface WhatsNewAccount {
  /** When the account was created. */
  createdAt: Date;
  /** The ids of the notes it has closed. */
  seen: readonly string[];
}

export interface WhatsNewStore {
  /** The account's creation time and closed notes, or null when no user has this id. */
  read(userId: string): Promise<WhatsNewAccount | null>;
  /**
   * Records the notes as closed by this user. A note already on record is
   * left as it was, so closing twice is harmless. `unknown_user`: no user has
   * this id, and nothing was written.
   */
  markSeen(userId: string, noteIds: readonly string[]): Promise<"saved" | "unknown_user">;
}

export interface WhatsNew {
  /** The notes to show this account now, newest first. Empty when there are none. Errors: `invalid_user`, `unknown_user`. */
  getUnseenNotes(userId: unknown): Promise<Result<ShownNote[]>>;
  /**
   * Records that the account closed these notes and returns the ids that were
   * recorded: those among `noteIds` the account is being shown now. Errors:
   * `invalid_user`, `unknown_user`, `invalid_note_ids` (not a list of at most
   * MAX_NOTE_IDS strings).
   */
  markNotesSeen(userId: unknown, noteIds: unknown): Promise<Result<string[]>>;
}

/** The most ids one close may name. Far more than one screen ever shows. */
export const MAX_NOTE_IDS = 100;

export function createWhatsNew<Flag extends string>(deps: {
  notes: readonly ReleaseNote<Flag>[];
  /** When the flag reached this account, or null when it is off for it (flags/since.ts). */
  flagOnSince: (userId: string, flag: Flag) => Promise<Date | null>;
  store: WhatsNewStore;
}): WhatsNew {
  const { flagOnSince, store } = deps;
  // A note that breaks the rules in notes.ts is left out, never shown half
  // right. notes.test.ts fails on one in the real list long before this.
  const flagNames = [...new Set(deps.notes.flatMap((n) => (typeof n.flag === "string" ? [n.flag] : [])))];
  const notes = deps.notes
    .filter((note, index, all) => noteListProblems([note], flagNames).length === 0 && all.findIndex((n) => n.id === note.id) === index)
    .map((note) => ({ note, date: noteDate(note.date)! }))
    .sort((a, b) => b.date.getTime() - a.date.getTime());

  /** The notes this account is shown now. Null when no user has this id. */
  async function shownTo(userId: string): Promise<ShownNote[] | null> {
    // No notes, no database read: the shell asks on every load.
    if (notes.length === 0) return [];
    const account = await store.read(userId);
    if (!account) return null;
    const seen = new Set(account.seen);
    const created = account.createdAt.getTime();
    // One flag read per flag, and only for flags of notes not yet closed.
    const reached = new Map<Flag, Promise<Date | null>>();
    const shown: ShownNote[] = [];
    for (const { note, date } of notes) {
      if (seen.has(note.id)) continue;
      let wentOut = date.getTime();
      if (note.flag !== undefined) {
        if (!reached.has(note.flag)) reached.set(note.flag, flagOnSince(userId, note.flag));
        const since = await reached.get(note.flag)!;
        if (since === null) continue;
        wentOut = Math.max(wentOut, since.getTime());
      }
      if (created >= wentOut) continue;
      shown.push({ id: note.id, text: note.text, button: note.button ? { label: note.button.label, path: note.button.path } : null });
    }
    return shown;
  }

  async function getUnseenNotes(userId: unknown): Promise<Result<ShownNote[]>> {
    const u = validateUserId(userId);
    if (!u.ok) return u;
    const shown = await shownTo(u.value);
    return shown === null ? fail({ code: "unknown_user" }) : ok(shown);
  }

  async function markNotesSeen(userId: unknown, noteIds: unknown): Promise<Result<string[]>> {
    const u = validateUserId(userId);
    if (!u.ok) return u;
    if (!Array.isArray(noteIds) || noteIds.length > MAX_NOTE_IDS || !noteIds.every((id) => typeof id === "string")) {
      return fail({ code: "invalid_note_ids" });
    }
    const named = new Set<string>(noteIds);
    const shown = await shownTo(u.value);
    if (shown === null) return fail({ code: "unknown_user" });
    const closing = shown.map((note) => note.id).filter((id) => named.has(id));
    if (closing.length === 0) return ok([]);
    const outcome = await store.markSeen(u.value, closing);
    return outcome === "unknown_user" ? fail({ code: "unknown_user" }) : ok(closing);
  }

  return { getUnseenNotes, markNotesSeen };
}
