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

/** The path of a title's full card: the link a Watch together message carries (issue 285). */
export function titlePath(ref: { mediaType: "movie" | "tv"; tmdbId: number }): string {
  return `/title/${ref.mediaType}/${ref.tmdbId}`;
}

/**
 * The message a Watch together row's button hands to the share sheet (issue 285): a title on your Watchlist and the
 * friend's, and the link to its card. It is the app speaking in the sender's name, so its exact words are Alex's to
 * approve: this is a draft built on his "yo this movie is both on our lists, lets watch together!" (the PR lists the
 * options). `title` is null when TMDB doesn't know the title: the message then leans on the link alone.
 */
export function togetherMessage(title: string | null, link: string): string {
  const what = title ? `${title} is` : "this one is";
  return `yo ${what} on both our lists, lets watch together! \u{1F954} ${link}`;
}
