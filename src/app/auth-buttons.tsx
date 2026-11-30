"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { returnedFromFailedSignIn, signInReturnPath } from "@/core/auth/return-path";
import { authClient } from "@/lib/auth-client";

const buttonClass =
  "rounded-full bg-white px-6 py-3 text-base font-medium text-black disabled:opacity-60";

/**
 * How long the button stays disabled after the browser has been sent to
 * Google. Long enough to stop a double tap, short enough that someone who
 * stopped the trip is not left with a dead button.
 */
const PENDING_RELEASE_MS = 4000;

function ErrorText({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="text-sm text-red-400">
      {message}
    </p>
  );
}

// The address never changes under this button without a page load, so there
// is nothing to subscribe to.
const subscribeToNothing = () => () => {};

export function SignInButton() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tapped, setTapped] = useState(false);
  const releaseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A cancelled or failed sign-in comes back to this page with the auth
  // library's `error` field in the address (issue 18). Read in the browser
  // only: the server renders the page without it.
  const cameBackFailed = useSyncExternalStore(
    subscribeToNothing,
    () => returnedFromFailedSignIn(window.location.search),
    () => false,
  );
  // A tap leaves for Google with `pending` still true. If the browser later
  // restores this page from its back/forward cache (Back from Google's
  // consent screen), the page comes back as it was left, button disabled, so
  // re-enable it on a restore (issue 18 item 3). A normal load starts fresh
  // and needs nothing.
  //
  // The trip can also end with this page never having left: Stop or a
  // swipe-back before Google loads, or Google's sheet closed in the
  // home-screen app. No restore happens then. So the button also comes back
  // when the page is shown again after being hidden, and in any case a few
  // seconds after the browser was sent on its way (the timer set on a tap).
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setPending(false);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") setPending(false);
    };
    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("pageshow", onPageShow);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (releaseTimer.current) clearTimeout(releaseTimer.current);
    };
  }, []);
  return (
    <>
      <button
        type="button"
        className={buttonClass}
        disabled={pending}
        onClick={async () => {
          setPending(true);
          setError(null);
          setTapped(true);
          if (releaseTimer.current) clearTimeout(releaseTimer.current);
          try {
            // Redirects the browser to Google. Afterwards the callback returns
            // to the page this was tapped on (issue 152), and so does a
            // cancelled or failed sign-in, with `error` added to the address.
            // Only ever a path inside the app: anything else becomes "/".
            const returnPath = signInReturnPath(window.location.pathname, window.location.search);
            const result = await authClient.signIn.social({
              provider: "google",
              callbackURL: returnPath,
              errorCallbackURL: returnPath,
            });
            if (result.error) {
              setError("Sign-in didn't start. Try again.");
              setPending(false);
            } else {
              releaseTimer.current = setTimeout(() => setPending(false), PENDING_RELEASE_MS);
            }
          } catch {
            setError("Sign-in didn't start. Try again.");
            setPending(false);
          }
        }}
      >
        Sign in with Google
      </button>
      <ErrorText message={error ?? (cameBackFailed && !tapped ? "Sign-in didn't finish. Try again." : null)} />
    </>
  );
}
