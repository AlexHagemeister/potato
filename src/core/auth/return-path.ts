// Where sign-in returns to (issue 152): the page the visitor was on.
//
// The address comes from the browser's address bar, so anyone can shape it
// with a crafted link. It is only ever used when it is a path inside this app
// (isInAppPath). Anything else returns to "/".
//
// Plain strings in, a plain string out, so the browser's sign-in button can
// use it and a unit test can feed it hostile input.

import { isInAppPath } from "../in-app-path";

/** Where sign-in returns to when the page's own address can't be used. */
export const DEFAULT_RETURN_PATH = "/";

/**
 * The longest return address. The query is percent-encoded, so one character
 * of a non-Latin search becomes up to nine: the longest search the app takes
 * (200 characters, core/search) comes to about 1,800. The address travels in
 * the sign-in request's body, the auth library's state row (a text column),
 * and one Location header, never in a cookie, and 2,000 is far under what any
 * of those hold.
 */
export const RETURN_PATH_MAX_LENGTH = 2000;

// What the auth library adds to the address when it sends someone back after
// a sign-in that did not finish. Never carried into the next attempt.
const ERROR_PARAMS = ["error", "error_description"];

// Refused in the path part, though a browser keeps them inside the app: an
// encoded "/" or "\" (the auth library refuses these in a return address, and
// a refusal there would leave the button dead on that page), an encoded "."
// (a browser reads "%2e%2e" as ".."), and the control characters U+0080 to
// U+009F (the library refuses those too).
const UNSAFE_IN_PATH_PATTERN = /%2[ef]|%5c|[\u0080-\u009f]/i;

/**
 * The address sign-in returns to, from the address the visitor is on:
 * `pathname` and `search` as `window.location` gives them.
 *
 * The query is kept (Lists and Search read theirs), without the auth
 * library's error fields. The hash is not part of it. The result is that
 * address when it is a path inside the app, and "/" for anything else.
 */
export function signInReturnPath(pathname: string, search: string): string {
  if (typeof pathname !== "string" || typeof search !== "string") return DEFAULT_RETURN_PATH;
  // Before anything is put together: a "?" or "#" in the path part would move
  // where the query starts.
  if (/[?#]/.test(pathname) || UNSAFE_IN_PATH_PATTERN.test(pathname)) return DEFAULT_RETURN_PATH;
  // Rebuilt, not copied: every value comes out percent-encoded, so nothing in
  // the query can read as a slash, a backslash, a space, or a hash.
  const params = new URLSearchParams(search);
  for (const name of ERROR_PARAMS) params.delete(name);
  const query = params.toString();
  const path = query ? `${pathname}?${query}` : pathname;
  return isInAppPath(path, RETURN_PATH_MAX_LENGTH) ? path : DEFAULT_RETURN_PATH;
}

/**
 * The same address without the auth library's error fields, for the address
 * bar once the failure has been shown (issue 18): a reload or a copied link
 * then no longer says a sign-in failed. `hash` is kept as it is. Null when
 * there is nothing to remove.
 */
export function withoutSignInError(pathname: string, search: string, hash: string): string | null {
  const params = new URLSearchParams(search);
  if (!ERROR_PARAMS.some((name) => params.has(name))) return null;
  for (const name of ERROR_PARAMS) params.delete(name);
  const query = params.toString();
  return `${pathname}${query ? `?${query}` : ""}${hash}`;
}

/** Whether the address is one the auth library sent someone back to after a sign-in that did not finish. */
export function returnedFromFailedSignIn(search: string): boolean {
  return typeof search === "string" && new URLSearchParams(search).has("error");
}
