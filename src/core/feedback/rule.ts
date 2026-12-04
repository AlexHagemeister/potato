// The pure rules of feedback (issue 255): what a report may be, where it came
// from, and how many one account may send in a day. No database and no
// framework, so the Profile form imports it to count characters the same way
// the server does.

/** The most characters a report may have, counted as code points (Postgres char_length counts the same way). */
export const MAX_FEEDBACK_LENGTH = 2000;

/** The form shows how many characters are left once this few remain. */
export const FEEDBACK_COUNTER_FROM = 200;

/**
 * The most reports one account may send in a day (counted from the first of
 * them). Far more than a person writes. It is there so a stuck button or a
 * loop can't fill the table.
 */
export const FEEDBACK_PER_DAY = 20;

/** Where a report was written: Profile's feedback row, or the weekly prompt (issue 317). The database allows the same two. */
export type FeedbackSource = "profile" | "prompt";

/**
 * The source as it is stored. Anything but "prompt" is "profile": that was the only way in before the prompt, an
 * older app's sends carry no source, and a report is never refused for where it says it was written.
 */
export function feedbackSource(source: unknown): FeedbackSource {
  return source === "prompt" ? "prompt" : "profile";
}

/** The longest screen path kept. A longer one is not a path the app has, and is dropped. */
export const MAX_SCREEN_LENGTH = 200;

/** Why a report was refused. */
export type FeedbackProblem =
  /** Not a string (a caller's bug, or a hand-made request). */
  | "not_text"
  /** Nothing but whitespace and invisible characters (zero-width spaces, joiners, direction marks). */
  | "empty"
  /** More than MAX_FEEDBACK_LENGTH characters once trimmed. */
  | "too_long"
  /** Holds a NUL character, which Postgres text can't store. */
  | "bad_character";

/** How many characters the text has, as the limit counts them: code points, so an emoji is one, as in Postgres. */
export function feedbackLength(text: string): number {
  return Array.from(text).length;
}

/**
 * The text with each lone surrogate (half of an emoji's pair, left by a bad
 * paste or a cut) replaced by U+FFFD, the replacement character. Postgres
 * refuses a string holding one, so without this a send would fail every
 * time it was tried again. The count is unchanged: either way it is one.
 */
export function wellFormed(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text[i] + text[i + 1];
        i++;
      } else {
        out += String.fromCharCode(0xfffd);
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out += String.fromCharCode(0xfffd);
    } else {
      out += text[i];
    }
  }
  return out;
}

/** Something a reader can see: not whitespace, a format character, or another character that draws nothing. */
const VISIBLE = /[^\s\p{Cf}\p{Default_Ignorable_Code_Point}]/u;

/** The text as it is stored (trimmed, lone surrogates replaced), or why it is refused. */
export function checkFeedbackText(text: unknown): { ok: true; text: string } | { ok: false; reason: FeedbackProblem } {
  if (typeof text !== "string") return { ok: false, reason: "not_text" };
  const trimmed = wellFormed(text).trim();
  if (!VISIBLE.test(trimmed)) return { ok: false, reason: "empty" };
  if (feedbackLength(trimmed) > MAX_FEEDBACK_LENGTH) return { ok: false, reason: "too_long" };
  if (trimmed.includes("\u0000")) return { ok: false, reason: "bad_character" };
  return { ok: true, text: trimmed };
}

/**
 * The screen a report came from, as it is stored: the path alone, or null.
 * A query string or a fragment is dropped, since it could carry something
 * personal (a search typed into the box) and the path is enough to find the
 * screen. Anything that is not an in-app path (not a string, not starting
 * with one slash, too long, or holding control characters) is null: a report
 * is never refused for where it says it came from.
 */
export function screenPath(screen: unknown): string | null {
  if (typeof screen !== "string") return null;
  const path = screen.split(/[?#]/, 1)[0];
  if (!path.startsWith("/") || path.startsWith("//")) return null;
  if (path.length > MAX_SCREEN_LENGTH) return null;
  if (/[\u0000-\u001f\u007f]/.test(path)) return null;
  return path;
}
