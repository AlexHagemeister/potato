// Sharing your username in a message (issue 226): the link that opens your
// page in Potato, and the words that go with it. Plain strings only, so the
// Friends screen in the browser and any later caller (the AI connection) build
// the same message.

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
