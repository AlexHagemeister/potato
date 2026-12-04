// The landing page's words, in one place so the page, the link preview image
// (src/app/opengraph-image.tsx), and the tests read the same text. Taken from VISION.md's own sentences where
// they fit ("What Potato is", "The deck", "Friends"). Plain and short: no
// pricing, no sign-up pitch.

export const TAGLINE = "Decide what to watch, one card at a time.";

export const LEAD = "Potato shows you a movie or series as a card. Make a quick call, and the next card appears.";

export type ChoiceKind = "pass" | "skip" | "watchlist" | "seen";

/** The four card buttons, in the deck's order, with a few words on each. */
export const CHOICES: readonly { kind: ChoiceKind; label: string; words: string }[] = [
  { kind: "pass", label: "Pass", words: "Not for you." },
  { kind: "skip", label: "Skip", words: "Not sure yet. It comes back later." },
  { kind: "watchlist", label: "Watchlist", words: "You want to watch it." },
  { kind: "seen", label: "Seen it", words: "Rate it, and review it if you like." },
];

export const CHOICES_HEADING = "One tap per card";

/**
 * The line at the top for someone who opened a friend's shared link (/friends/<username>) while signed out. Only the
 * username from the address, never anything looked up about the account behind it.
 */
export function inviteLine(username: string): string {
  return `@${username} invited you to Potato`;
}

export const FRIENDS_HEADING = "Better with friends";

/** The page's one highlight, under the example card (VISION "Friends"). */
export const FRIENDS =
  "Add friends by username. See what they've rated and reviewed, and the titles on both your Watchlists, ready for a night in.";

/**
 * The drawn Friends moment under FRIENDS: two made-up friends, the example
 * card's title on everyone's Watchlist, and one friend's rating and review, in
 * the shape the Friends tab shows them. Invented people and invented words:
 * nothing here is anyone's account. Each friend's letter circle takes the
 * color written here, not the app's per-username rule, so _landing stays
 * static (no core import).
 */
export const FRIENDS_EXAMPLE = {
  friends: [
    { name: "Jules", color: "#6b6bd6" },
    { name: "Mo", color: "#2f9e8f" },
  ],
  together: "On your Watchlist and theirs",
  rating: 9,
  review: "Watched the whole thing in one weekend.",
} as const;

/**
 * The example card. Made up on purpose: a drawn poster, an invented title,
 * and an invented score, so nothing on it comes from TMDB or IMDb. The score
 * sits where a real card shows the IMDb rating, but with a plain star and no
 * IMDb name or badge, because no one gave it.
 */
export const EXAMPLE_CARD = {
  badge: "Example",
  title: "Saltlight",
  meta: "2024 · Series",
  genres: ["Sci-fi", "Drama"],
  length: "2 seasons",
  rating: "8.4",
  synopsis: "Real cards also show where to stream it and the trailer.",
} as const;
