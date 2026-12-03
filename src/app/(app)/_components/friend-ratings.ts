// Friends' ratings and reviews for the cards on screen (issue 229), as the browser holds them. Imported only by
// more-reviews.tsx, so it ships in that file's chunk, which an account without the `friends` flag never downloads.
//
// How the data reaches a card, and why:
//
//   - After the card, never with it. A card is drawn from what the deck or the title page already has. This read is
//     sent once the card is up and fills a section at the very bottom, so neither the card nor the four buttons
//     wait on it or move when it lands (VISION invariant 4).
//   - Several titles in one request. The deck holds the cards queued behind the one on screen, so one request asks
//     for the card on screen and the next AHEAD cards. The next request goes out when the card on screen, or the one
//     right behind it, has no fresh read: about once every AHEAD cards, not once a card.
//   - Not with the deck page. The deck keeps its queue across tab switches, so friends shipped inside a card would
//     show for as long as the card stays queued, whatever happened to the friendship since.
//
// How old what it shows can be. Core checks the friendships on every read, so a read is right when it is made. Here:
//
//   - A screen that shows cards starts over (startOver) each time it opens: coming back to Discover from the Friends
//     tab, or opening a title, reads again. So someone you unfriended is gone from the next card you open.
//   - A read made ahead of its card is used for FRESH_MS at most, counted from when its request was sent. A card
//     that comes on screen with an older read shows nothing, from its first render, until it has been read again
//     (friendsOn). So when the other person unfriends you while you sort, their rating can still show on a queued
//     card for up to FRESH_MS after that, and on the card already on screen until you leave it: that card keeps
//     what it showed, so its boxes never vanish while you read them.
//   - Coming back to the app (the page visible again) reads the card on screen again if its read is that old.
//
// A failed read shows nothing: the section is a bonus, never in the way, and never an error.
import type { FriendsOnTitlesResponse } from "@/app/api/friends/titles/route";
import { MAX_TITLES_PER_READ, readTitleFriends, type FriendOnTitle } from "@/core/friends/on-title";
import { formatTitleKey } from "@/core/title-id";

/** How many queued cards behind the one on screen a request also asks for. */
export const AHEAD = 7;
/** How long a read made ahead of its card may be used. */
export const FRESH_MS = 60_000;
const TIMEOUT_MS = 15_000;

interface Read {
  at: number;
  friends: readonly FriendOnTitle[];
}

const NONE: readonly FriendOnTitle[] = [];
const reads = new Map<string, Read>();
const asking = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;
/** The card on screen: the `top` of the last `want`. It keeps the read it showed, however old (see friendsOn). */
let onScreen: string | null = null;
/** Bumped by startOver, so an answer to a request sent before it is dropped. */
let epoch = 0;

function changed() {
  version++;
  for (const listener of listeners) listener();
}

export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export const getVersion = () => version;
// The server renders no read.
export const getServerVersion = () => 0;

/**
 * The friends read for a title (by formatTitleKey). Empty when nobody rated it, and while nothing has been read. A
 * read older than FRESH_MS counts as none, so a queued card that comes on screen never shows an old read, not even
 * for the one render before `want` reads it again. The card already on screen is the exception: it keeps what it
 * showed. `now` exists for tests.
 */
export function friendsOn(key: string, now: () => number = Date.now): readonly FriendOnTitle[] {
  const read = reads.get(key);
  if (!read) return NONE;
  return key === onScreen || now() - read.at < FRESH_MS ? read.friends : NONE;
}

/** Forgets every read. A screen calls it when it opens, so nothing read before it opened is ever shown on it. */
export function startOver() {
  epoch++;
  asking.clear();
  onScreen = null;
  if (reads.size === 0) return;
  reads.clear();
  changed();
}

/**
 * The titles to ask for now: none while the card on screen and the one right behind it are settled (read within
 * FRESH_MS, or being asked for). Otherwise every unsettled one among the card on screen and the cards ahead.
 */
export function titlesToAsk(top: string, ahead: readonly string[], settled: (key: string) => boolean): string[] {
  const next = ahead[0];
  if (settled(top) && (next === undefined || settled(next))) return [];
  return [...new Set([top, ...ahead])].filter((key) => !settled(key)).slice(0, MAX_TITLES_PER_READ);
}

async function fetchTitles(keys: readonly string[]): Promise<Map<string, readonly FriendOnTitle[]> | null> {
  try {
    const res = await fetch(`/api/friends/titles?${new URLSearchParams({ titles: keys.join(",") })}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as FriendsOnTitlesResponse;
    const titles = body.ok ? readTitleFriends(body.titles) : undefined;
    if (!titles) return null;
    return new Map(titles.map((t) => [formatTitleKey(t), t.friends]));
  } catch {
    return null;
  }
}

/**
 * Makes sure the card on screen (`top`) has a read, and the cards queued behind it (`ahead`, nearest first, by
 * formatTitleKey) have one before they come up. A read of `top` older than FRESH_MS is read again. A card that
 * was already on screen keeps showing its old read meanwhile, and a queued card that comes up with an old read
 * shows nothing until the new one lands. `load` and `now` exist for tests.
 */
export async function want(
  top: string,
  ahead: readonly string[] = [],
  load: typeof fetchTitles = fetchTitles,
  now: () => number = Date.now,
): Promise<void> {
  const at = now();
  const fresh = (key: string) => {
    const read = reads.get(key);
    return read !== undefined && at - read.at < FRESH_MS;
  };
  // A card newly on screen with an old read loses it. The card that was already on screen keeps it.
  if (reads.has(top) && !fresh(top) && onScreen !== top) {
    reads.delete(top);
    changed();
  }
  onScreen = top;
  // A card still on screen with an old read is asked for again here (back in the foreground), and keeps showing
  // what it has until the new read lands.
  const keys = titlesToAsk(top, ahead.slice(0, AHEAD), (key) => fresh(key) || asking.has(key));
  if (keys.length === 0) return;
  for (const key of keys) asking.add(key);
  const sentIn = epoch;
  const found = await load(keys);
  if (sentIn !== epoch) return;
  for (const key of keys) asking.delete(key);
  if (!found) return;
  // Dated from when the request was sent: the server checked the friendships about then, not when its answer came.
  for (const key of keys) reads.set(key, { at, friends: found.get(key) ?? NONE });
  changed();
}
