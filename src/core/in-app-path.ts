// The one rule for "this address is a place inside the app". Used wherever a
// path the app will open comes from somewhere it must not trust blindly: a
// What's-new button (whats-new/notes.ts) and the address sign-in returns to
// (auth/return-path.ts). Plain strings only, so server and browser code can
// both import it.

// One leading slash, then no second slash or backslash right after it (a
// browser reads "//host" and "/\host" as another site), and nowhere a
// backslash, a space, or a control character.
const IN_APP_PATH_PATTERN = /^\/(?![/\\])[^\\\s\u0000-\u001f\u007f]*$/;

// A "." or ".." segment ("/./x", "/a/..", "/..?x"). A browser resolves these
// away, so the path would open somewhere other than where it reads.
const DOT_SEGMENT_PATTERN = /\/\.{1,2}(?:[/?#]|$)/;

/**
 * Whether the path opens a place inside the app and can never leave it. Also
 * refused, though they stay in the app: a "//" anywhere and dot segments
 * ("/.//example.com" resolves to "/example.com"), so a typo fails the test
 * instead of landing on Not Found.
 *
 * `maxLength` is the longest path allowed. The default suits a hand-written
 * path. The sign-in return address passes a larger one (auth/return-path.ts).
 */
export function isInAppPath(path: unknown, maxLength = 200): path is string {
  return (
    typeof path === "string" &&
    path.length <= maxLength &&
    IN_APP_PATH_PATTERN.test(path) &&
    !path.includes("//") &&
    !DOT_SEGMENT_PATTERN.test(path)
  );
}
