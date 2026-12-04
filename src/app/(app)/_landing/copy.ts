// The landing page's words, in one place so the page, the link preview image
// (src/app/opengraph-image.tsx), and the tests read the same text. The
// headline and the Friends words are the ones Alex approved for the landing
// redesign, and the phone line and the note are his words as he wrote them:
// change any of them only on his word. Plain and short: no sign-up pitch.

export const TAGLINE = "Build your watchlist, rate and review.";

export type ChoiceKind = "pass" | "skip" | "watchlist" | "seen";

/** The four card buttons, in the deck's order, with a few words on each. */
export const CHOICES: readonly { kind: ChoiceKind; label: string; words: string }[] = [
  { kind: "pass", label: "Pass", words: "Not for you." },
  { kind: "skip", label: "Skip", words: "Not sure yet. It comes back later." },
  { kind: "watchlist", label: "Watchlist", words: "You want to watch it." },
  { kind: "seen", label: "Seen it", words: "Rate it, and review it if you like." },
];

/** One button's line under the deck: its name, then its few words ("Watchlist: you want to watch it."). */
export function choiceLine(c: { label: string; words: string }): string {
  return `${c.label}: ${c.words.charAt(0).toLowerCase()}${c.words.slice(1)}`;
}

/**
 * The line at the top for someone who opened a friend's shared link (/friends/<username>) while signed out. Only the
 * username from the address, never anything looked up about the account behind it.
 */
export function inviteLine(username: string): string {
  return `@${username} invited you to Potato`;
}

export const FRIENDS_HEADING = "Friends";

/** The page's one highlight, under the deck (VISION "Friends"). */
export const FRIENDS = "See the titles on both your Watchlists and snoop on their ratings and reviews.";

/** Beside the code a computer shows for opening the page on a phone (phone-code.tsx). Alex's words, 2026-12-04. */
export const PHONE_LINE = "Potato is made for your phone. Scan to open it there.";

/** A short note from Alex under the headline (landing.tsx), his words exactly as he wrote them (2026-12-04). */
export const NOTE =
  "Hi. Welcome to Potato. I built this for myself because other apps didn't do it for me. But, I started sharing with friends and it's now becoming a thing. So I've opened it up for public beta for free. Enjoy.";

/**
 * The titles the landing's deck deals: invented, with invented scores, so nothing on the page comes from TMDB or
 * IMDb. Each has a drawn poster in posters.tsx under the same `art` key. The score sits where a real card shows the
 * IMDb rating, with a plain star and no IMDb name, because no one gave it.
 */
export const DEALT_TITLES = [
  { art: "saltlight", title: "Saltlight", meta: "2024 · Series", rating: "8.4" },
  { art: "long-field", title: "The Long Field", meta: "2019 · Movie", rating: "7.1" },
  { art: "night-ferry", title: "Night Ferry", meta: "2022 · Movie", rating: "7.8" },
] as const;

export type PosterArt = (typeof DEALT_TITLES)[number]["art"];

/**
 * The drawn Friends moment under FRIENDS: two made-up friends, the deck's
 * first title on everyone's Watchlist, and one friend's rating and review, in
 * the shape the Friends tab shows them. Invented people and invented words:
 * nothing here is anyone's account. Each friend's letter circle takes the
 * colors written here (the page's ink and gold), not the app's per-username
 * rule, so _landing stays static (no core import).
 */
export const FRIENDS_EXAMPLE = {
  friends: [
    { name: "Jules", color: "#3a2c12", ink: "#f5c451" },
    { name: "Mo", color: "#f5c451", ink: "#0e0d0b" },
  ],
  together: "On your Watchlist and theirs",
  rating: 9,
  review: "Watched the whole thing in one weekend.",
} as const;
