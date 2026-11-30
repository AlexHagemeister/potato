"use client";

import { useSyncExternalStore } from "react";
import { returnedFromFailedSignIn, signInReturnPath, withoutSignInError } from "@/core/auth/return-path";
import { authClient } from "@/lib/auth-client";

const buttonClass =
  "rounded-full bg-white px-6 py-3 text-base font-medium text-black disabled:opacity-60";

/**
 * How long the button stays disabled after the browser has been sent to
 * Google. Long enough to stop a double tap, short enough that someone who
 * stopped the trip is not left with a dead button.
 */
const PENDING_RELEASE_MS = 4000;

const DID_NOT_START = "Sign-in didn't start. Try again.";
const DID_NOT_FINISH = "Sign-in didn't finish. Try again.";

function ErrorText({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="text-sm text-red-400">
      {message}
    </p>
  );
}

// One sign-in state for the page, not one per button: the landing page mounts
// the button twice (a phone row and a wide-window slot, one hidden by CSS),
// and both must agree on whether a sign-in is under way.
interface SignInState {
  /** The button is disabled: a sign-in was started and has not been given up on. */
  pending: boolean;
  /** The line under the button, if any. */
  message: string | null;
}

const INITIAL: SignInState = { pending: false, message: null };
let state = INITIAL;
// True from a tap until the sign-in request has answered. While it is, nothing
// releases the button: a second request would replace the first one's state
// cookie, and the first trip would then fail on its return.
let inFlight = false;
let releaseTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function set(next: Partial<SignInState>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

/** Makes the button tappable again, unless a sign-in request is still on its way. */
function release() {
  if (inFlight) return;
  if (releaseTimer) clearTimeout(releaseTimer);
  releaseTimer = null;
  if (state.pending) set({ pending: false });
}

// A tap leaves for Google with the button disabled. If the browser later
// restores this page from its back/forward cache (Back from Google's consent
// screen), the page comes back as it was left, so the button is released on a
// restore (issue 18 item 3). A normal load starts fresh and needs nothing.
//
// The trip can also end with this page never having left: Stop or a
// swipe-back before Google loads, or Google's sheet closed in the home-screen
// app. No restore happens then. So the button is also released when the page
// is shown again after being hidden, and in any case a few seconds after the
// browser was sent on its way (the timer set in startSignIn).
function onPageShow(event: PageTransitionEvent) {
  if (event.persisted) release();
}
function onVisibilityChange() {
  if (document.visibilityState === "visible") release();
}

/**
 * A cancelled or failed sign-in comes back to this page with the auth
 * library's `error` field in the address (issue 18). Say so once, then take
 * the field out of the address bar, so a reload or a copied link does not say
 * it again.
 */
function readFailedReturn() {
  const { pathname, search, hash } = window.location;
  if (!returnedFromFailedSignIn(search)) return;
  state = { ...state, message: DID_NOT_FINISH };
  const cleaned = withoutSignInError(pathname, search, hash);
  try {
    // Next.js keeps its own entry in history.state, so it is passed back as it is.
    if (cleaned) window.history.replaceState(window.history.state, "", cleaned);
  } catch {
    // The address stays as it is. The line still shows.
  }
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) {
    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", onVisibilityChange);
    // In the browser only, after the page has taken over from the server's
    // HTML: React reads the state again right after subscribing.
    readFailedReturn();
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      window.removeEventListener("pageshow", onPageShow);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
  };
}

async function startSignIn() {
  // One request at a time, whichever copy of the button was tapped.
  if (inFlight || state.pending) return;
  inFlight = true;
  if (releaseTimer) clearTimeout(releaseTimer);
  releaseTimer = null;
  set({ pending: true, message: null });
  let failed = false;
  try {
    // Redirects the browser to Google. Afterwards the callback returns to the
    // page this was tapped on (issue 152), and so does a cancelled or failed
    // sign-in, with `error` added to the address. Only ever a path inside the
    // app: anything else becomes "/".
    const returnPath = signInReturnPath(window.location.pathname, window.location.search);
    const result = await authClient.signIn.social({
      provider: "google",
      callbackURL: returnPath,
      errorCallbackURL: returnPath,
    });
    failed = Boolean(result.error);
  } catch {
    failed = true;
  }
  inFlight = false;
  if (failed) set({ pending: false, message: DID_NOT_START });
  else releaseTimer = setTimeout(release, PENDING_RELEASE_MS);
}

export function SignInButton() {
  const { pending, message } = useSyncExternalStore(
    subscribe,
    () => state,
    () => INITIAL,
  );
  return (
    <>
      <button type="button" className={buttonClass} disabled={pending} onClick={startSignIn}>
        Sign in with Google
      </button>
      <ErrorText message={message} />
    </>
  );
}
