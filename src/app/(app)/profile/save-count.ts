// How many of Profile's saves this phone had an answer to when it asked for a page (issue 358). The browser counts them
// in a cookie, and a page that shows those facts hands the count back with what it read, so the browser can tell a page
// asked for before a save from one asked for after it (saved-answers.ts). It decides nothing else.

export const SAVE_COUNT_COOKIE = "potato.saves";

/** The count in the cookie. None yet, or not a count: 0. */
export function saveCount(cookie: string | undefined): number {
  const count = Number(cookie);
  return Number.isSafeInteger(count) && count > 0 ? count : 0;
}
