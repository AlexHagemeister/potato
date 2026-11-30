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
  return isInAppPath(path) ? path : DEFAULT_RETURN_PATH;
}

/** Whether the address is one the auth library sent someone back to after a sign-in that did not finish. */
export function returnedFromFailedSignIn(search: string): boolean {
  return typeof search === "string" && new URLSearchParams(search).has("error");
}
