// Asking a friend to watch a title together (issue 285): the link to the title's card and the words that go with it.
// Plain strings only, so the Friends screen in the browser and any later caller (the AI connection) build the same
// message. A file of its own, not share.ts: a module's strings ship in every chunk that imports it, so this message
// stays out of the chunks that only share a username (a friend's page, a shared link).

/** The path of a title's full card: the link a Watch together message carries. */
export function titlePath(ref: { mediaType: "movie" | "tv"; tmdbId: number }): string {
  return `/title/${ref.mediaType}/${ref.tmdbId}`;
}

/**
 * The message a Watch together row's button hands to the share sheet: a title on your Watchlist and the friend's,
 * and the link to its card. It is the app speaking in the sender's name, so its exact words are Alex's to approve:
 * this is a draft built on his "yo this movie is both on our lists, lets watch together!" (the PR lists the options).
 * `title` is null when TMDB doesn't know the title: the message then leans on the link alone.
 */
export function togetherMessage(title: string | null, link: string): string {
  const what = title ? `${title} is` : "this one is";
  return `yo ${what} on both our lists, lets watch together! \u{1F954} ${link}`;
}
