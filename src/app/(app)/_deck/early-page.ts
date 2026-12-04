// The deck's first page, asked for while the app's JavaScript is still loading.
//
// On a full page load (the app opening from the home screen, or a reload), Discover's HTML carries a small inline
// script that starts GET /api/deck for the first deal at once. Without it the request waits until React has loaded
// and hydrated, which on a phone is most of a second after the HTML arrives. The store takes that answer for its
// first page when it asks for exactly the same URL (takeEarlyDeckPage), and otherwise fetches as before.
//
// The script runs only on a full load: on a client navigation the page's HTML arrives as inert markup (page.tsx),
// and the store takes the answer at most once, only while starting a deck for a user (a kept deck ignores the seed).

import { deckChoiceToParams, type DeckChoice } from "@/core/filters";

/** Where the inline script leaves its request, on window. */
const EARLY_GLOBAL = "__potatoEarlyDeck";

/** What the inline script leaves on window: the URL it asked for and its parsed answer, or null when it failed. */
interface EarlyDeckPage {
  url: string;
  answer: Promise<unknown>;
  /** When the script ran (performance.now()): about when the server's loading card was painted. */
  t?: number;
  /** The loading card has timed its wait from `t` (claimEarlyDeckStart). */
  claimed?: boolean;
}

/** The URL of one deck page: the choice's parameters, then the cursor, or else the first page's shuffle seed. */
export function deckPageUrl(choice: DeckChoice, cursor: string | null, shuffleSeed: string | null): string {
  const params = new URLSearchParams(deckChoiceToParams(choice));
  if (cursor) params.set("cursor", cursor);
  // A first page names its deal, so asking again (a retry, a settings refresh) gets the same cards.
  else if (shuffleSeed) params.set("shuffle", shuffleSeed);
  return `/api/deck${params.size ? `?${params}` : ""}`;
}

/**
 * The inline script for the first page at `url`. The URL is written as a JSON string, and `<` is escaped so no
 * value can close the script element.
 */
export function earlyDeckScript(url: string): string {
  const u = JSON.stringify(url).replaceAll("<", "\\u003c");
  return (
    `window.${EARLY_GLOBAL}={url:${u},t:performance.now(),answer:fetch(${u},{cache:"no-store",credentials:"same-origin"})` +
    `.then(function(r){return r.json()}).catch(function(){return null})}`
  );
}

/**
 * The early answer for `url`, if the inline script asked for exactly that URL and it has not been taken. Taken at
 * most once: whatever the URL, the next call finds nothing. Resolves to the parsed body, or null when the request
 * failed (the caller then fetches as usual).
 */
export function takeEarlyDeckPage(url: string): Promise<unknown> | null {
  if (typeof window === "undefined") return null;
  const holder = window as unknown as Record<string, EarlyDeckPage | undefined>;
  const early = holder[EARLY_GLOBAL];
  if (!early) return null;
  delete holder[EARLY_GLOBAL];
  return early.url === url ? early.answer : null;
}

/**
 * When the full load's first wait began: the time the inline script ran, which is about when the server's loading
 * card was painted. The loading card times its wait from it, so a slow download or hydration does not push its words
 * back (PR 316). Claimed at most once, and only while the script's request has not been taken by the store, so a later
 * wait (a tab tap into Discover, a refill) is timed from its own mount. Null on the server, on a client navigation, or
 * once claimed.
 */
export function claimEarlyDeckStart(): number | null {
  if (typeof window === "undefined") return null;
  const early = (window as unknown as Record<string, EarlyDeckPage | undefined>)[EARLY_GLOBAL];
  if (!early || early.claimed || typeof early.t !== "number") return null;
  early.claimed = true;
  return early.t;
}
