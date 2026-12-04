"use client";

import { usePathname } from "next/navigation";
import { useSyncExternalStore, type ReactNode } from "react";
import { signInReturnPath } from "@/core/auth/return-path";
import { inviterFromPath } from "@/core/friends/share";
import { Landing } from "../_landing/landing";

/**
 * The landing page for the URL it shows on. A friend's shared link (/friends/<username>) adds a line saying who
 * invited the visitor, from the username in the address alone (core's inviterFromPath checks it against the
 * username rule and gives the letter the app's avatar shows for it; nothing is looked up). A client component because the shell layout that renders the signed-out
 * screen is not told its URL; the address is read on the server render too, so the line is in the first HTML.
 *
 * On a computer it also gives the landing the address its code opens on a phone: this page's, by the rule sign-in
 * uses to come back to it (core's signInReturnPath: the path and query, without a failed sign-in's error fields). So a
 * shared link opens on the phone as itself, invite line included. Read in the browser only, so the server's HTML and a
 * phone have none.
 */
export function SignedOutLanding({ signIn }: { signIn: ReactNode }) {
  const pathname = usePathname();
  // Read again on every render, so a new address (which renders this again through usePathname) gives a new link.
  const phoneLink = useSyncExternalStore(subscribe, linkForPhone, noLink);
  return <Landing signIn={signIn} inviter={inviterFromPath(pathname ?? "")} phoneLink={phoneLink} />;
}

/** The same test as the `computer:` variant in globals.css: a wide window with a mouse or trackpad. */
const COMPUTER = "(min-width: 48rem) and (hover: hover) and (pointer: fine)";

function linkForPhone(): string | null {
  if (!window.matchMedia(COMPUTER).matches) return null;
  return window.location.origin + signInReturnPath(window.location.pathname, window.location.search);
}

function noLink(): null {
  return null;
}

function subscribe(onChange: () => void): () => void {
  const computer = window.matchMedia(COMPUTER);
  computer.addEventListener("change", onChange);
  window.addEventListener("popstate", onChange);
  return () => {
    computer.removeEventListener("change", onChange);
    window.removeEventListener("popstate", onChange);
  };
}
