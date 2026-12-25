"use client";

import { useSyncExternalStore } from "react";
import { signInBrowser } from "@/core/install/guide";
import { isStandalone } from "../_install/store";

/**
 * The line over the sign-in button for a page opened inside another app, where Google refuses to sign anyone in
 * (issue 142). Core decides who gets it (signInBrowser). The button stays and works, since the guess can be wrong.
 * Read in the browser only: the server's HTML has no line, so everyone else's page is the same before and after.
 */
export function OpenInBrowser() {
  const browser = useSyncExternalStore(subscribe, browserToOpen, () => null);
  if (!browser) return null;
  return (
    <p data-slot="open-in-browser" className="text-sm font-medium">
      Open this page in {browser} to sign in
    </p>
  );
}

function browserToOpen() {
  return signInBrowser({
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints,
    standalone: isStandalone(),
  });
}

/** Nothing it reads changes while the page is open. */
function subscribe() {
  return () => {};
}
