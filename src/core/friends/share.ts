// Sharing your username in a message (issue 226): the link that opens your
// page in Potato, and the words that go with it. Plain strings only, so the
// Friends screen in the browser and any later caller (the AI connection) build
// the same message.
import { defaultAvatar } from "../photos/rule";
import { validateUsername } from "../usernames/rule";

/** The path of the page a username's link opens: that person, or their lists for a friend. */
export function personPath(username: string): string {
  return `/friends/${encodeURIComponent(username)}`;
}

/**
 * The message the Share button hands to the phone's share sheet, link
 * included. It is the app speaking in the sender's name, so its exact words
 * are Alex's: he approved this text on 2026-12-03 (issue 226). The lowercase,
 * "frand", and the middle dots (U+00B7) are on purpose. A unit test pins it.
 */
export function shareMessage(username: string, link: string): string {
  return `po·ta·to (v.): to watch tv with the ambition of a vegetable. be my potato frand: @${username} \u{1F954} ${link}`;
}

/**
 * The username a shared link names, read from the address alone: for the landing page a signed-out visitor sees on
 * that link, which says who invited them. Only `/friends/<username>` (a trailing slash allowed), lowercased as the
 * page reads it, and only a name that passes the username rule. Anything else (another path, a second segment, an
 * encoded character, markup, a name too long) is null, and the landing says nothing extra.
 *
 * It looks nothing up. Whether anyone holds the name is not said to a signed-out visitor, and nothing of an account
 * (its name or its photo) is shown to them: only what is already in the address they opened.
 *
 * `letter` is the letter the app's default avatar shows for that username (defaultAvatar's rule, which skips leading
 * underscores), so the landing's letter circle matches the inviter's face in the app.
 */
export function inviterFromPath(pathname: string): { username: string; letter: string } | null {
  const match = /^\/friends\/([^/]+)\/?$/.exec(pathname);
  if (!match) return null;
  const valid = validateUsername(match[1].toLowerCase());
  if (!valid.ok) return null;
  return { username: valid.value, letter: defaultAvatar(valid.value, valid.value).letter };
}
