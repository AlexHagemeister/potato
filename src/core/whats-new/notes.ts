// The What's-new notes (issue 231): what people are told after a release.
//
// RELEASE_NOTES is the whole list. Agents draft a note from the merged PRs of
// the release it is about, and Alex approves its text before the PR that adds
// it merges (CLAUDE.md, "What's new"). A note is live for every account it
// applies to from the deploy of that PR.
//
// Server only. No client file may import this module (a type import is fine):
// a note tied to a flag would put its text in the browser bundle for accounts
// that have the flag off. The server sends each account only the notes it
// gets (whats-new.ts).
//
// The rules a note must keep, checked by noteProblems and by notes.test.ts:
//   - `id` is stable and used once, ever. The database remembers closed notes
//     by id, so a reused id would already be closed for those accounts, and a
//     changed id would show a closed note again.
//   - `date` is the moment the note went out, as an ISO time with an explicit
//     offset ("2026-12-02T18:00:00Z"). An account created at or after it never
//     sees the note.
//   - `text` is short and plain. A line break (\\n) starts a new line in the
//     sheet, so a note can be a few short lines or bullets ("• ").
//   - `button`, when present, opens a place inside the app: `path` starts with
//     one "/" and is never a full URL (the rule is isInAppPath, in
//     ../in-app-path.ts).
//   - `flag`, when present, is a name in src/core/flags/registry.ts. The note
//     then goes only to accounts that have the flag on (whats-new.ts has the
//     rule). When the flag is removed from the registry, the same PR deletes
//     this field and sets `date` to the flag's release time if that is later
//     (`bun run flags:prod list` prints it), so the cutoff for new accounts
//     stays where it was. The id stays as it is.

import type { FlagName } from "../flags/registry";
import { isInAppPath } from "../in-app-path";

export interface NoteButton {
  /** The button's words, such as "Set your username". */
  label: string;
  /** Where it goes inside the app, such as "/profile". */
  path: string;
}

export interface ReleaseNote<Flag extends string = FlagName> {
  id: string;
  date: string;
  text: string;
  button?: NoteButton;
  flag?: Flag;
}

/** Every note, in any order. */
export const RELEASE_NOTES: readonly ReleaseNote[] = [
  // Friends (issue 221). Text approved by Alex on 2026-12-02 ("yesh that looks good").
  //
  // The date is the release of the `friends` flag, set when the flag was
  // removed, so an account created after the release never sees the note.
  // The ask for a username (usernames/ask.ts FRIENDS_RELEASED_AT) counts from
  // the same moment, and usernames/ask.test.ts fails if the two differ.
  //
  // The button opens the Friends tab, which asks for a username first when
  // the account has none (issue 236), with the field already open.
  {
    id: "friends",
    date: "2026-12-04T06:30:23.603Z",
    text: [
      "Friends has sprouted!",
      "• Pick a username and add your people",
      "• Send them your link",
      "• Add a photo",
      "• Peek at each other's lists",
      "• See what's on both your Watchlists for couch night",
      "Friends see your Watchlist, your Seen list with your ratings and reviews, and your Passed list.",
    ].join("\n"),
    button: { label: "Set your username", path: "/friends" },
  },
  // Search by pulling down (issue 252). Alex approved this text on 2026-12-03 (PR #295).
  //
  // The date is the release of the `pull-search` flag, set when the flag was removed.
  {
    id: "pull-search",
    date: "2026-12-04T06:30:24.087Z",
    text: "Search went underground. Pull down from the top of any screen and it pops right up. One less tab, a little more elbow room.",
  },
  // For You's new ranker (issue 284). The date is the release of the `for-you-v2` flag, set when the flag was removed.
  {
    id: "for-you-v2",
    date: "2026-12-04T21:45:16.025Z",
    text: "Potato has improved the For You discovery algorithm to better match your taste.",
    button: { label: "Try For You", path: "/?mode=for_you" },
  },
  // Notifications (issue 369). Alex approved this text on 2026-12-22. The date is the release of the `notifications`
  // flag. On a home-screen app that was never asked, the ask for notifications comes up once this note is closed
  // (notifications/ask-show.ts).
  {
    id: "notifications",
    date: "2026-12-23T06:35:48.555Z",
    text: "Potato can now notify you about friend requests, and when a friend adds or rates a title you share. You can turn this off in Profile.",
    flag: "notifications",
  },
];

/** What an id may look like: lowercase letters, digits, and inner dashes, 1 to 60 characters. */
export const NOTE_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;

/** The longest a note's text may be. A note is a sentence or two, not an article. */
export const NOTE_TEXT_MAX = 280;

/** The longest a button's label may be, so it fits one line on a phone. */
export const NOTE_BUTTON_LABEL_MAX = 30;

// An ISO date and time with seconds and an explicit offset (Z or +hh:mm).
const NOTE_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

/** The note's date as a time, or null when it is not a valid ISO time with an offset. */
export function noteDate(date: unknown): Date | null {
  if (typeof date !== "string" || !NOTE_DATE_PATTERN.test(date)) return null;
  const parsed = new Date(date);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** What is wrong with one note, in words for the agent who wrote it. Empty when nothing is. */
export function noteProblems(note: unknown, flagNames: readonly string[]): string[] {
  if (typeof note !== "object" || note === null || Array.isArray(note)) return ["a note must be an object"];
  const n = note as Record<string, unknown>;
  const problems: string[] = [];
  const known = new Set(["id", "date", "text", "button", "flag"]);
  for (const key of Object.keys(n)) if (!known.has(key)) problems.push(`unknown field "${key}"`);
  if (typeof n.id !== "string" || !NOTE_ID_PATTERN.test(n.id)) {
    problems.push("id must be 1 to 60 lowercase letters, digits, and inner dashes");
  }
  if (noteDate(n.date) === null) problems.push('date must be an ISO time with an offset, like "2026-12-02T18:00:00Z"');
  if (typeof n.text !== "string" || n.text.trim().length === 0 || n.text.length > NOTE_TEXT_MAX) {
    problems.push(`text must be 1 to ${NOTE_TEXT_MAX} characters`);
  }
  if (n.button !== undefined) {
    const b = n.button as Record<string, unknown> | null;
    if (typeof b !== "object" || b === null) problems.push("button must be an object with a label and a path");
    else {
      if (typeof b.label !== "string" || b.label.trim().length === 0 || b.label.length > NOTE_BUTTON_LABEL_MAX) {
        problems.push(`button.label must be 1 to ${NOTE_BUTTON_LABEL_MAX} characters`);
      }
      if (!isInAppPath(b.path)) problems.push('button.path must be a path inside the app, like "/profile"');
    }
  }
  if (n.flag !== undefined && (typeof n.flag !== "string" || !flagNames.includes(n.flag))) {
    problems.push("flag must be a name in src/core/flags/registry.ts");
  }
  return problems;
}

/** What is wrong with a whole list: each note's own problems, and any id used twice. */
export function noteListProblems(notes: readonly unknown[], flagNames: readonly string[]): string[] {
  const problems: string[] = [];
  const ids = new Set<unknown>();
  notes.forEach((note, index) => {
    for (const problem of noteProblems(note, flagNames)) problems.push(`note ${index}: ${problem}`);
    const id = typeof note === "object" && note !== null ? (note as { id?: unknown }).id : undefined;
    if (typeof id === "string") {
      if (ids.has(id)) problems.push(`note ${index}: id "${id}" is used twice`);
      ids.add(id);
    }
  });
  return problems;
}
