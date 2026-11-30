"use client";

import { useEffect } from "react";
import { VERSION_CHECK_INTERVAL_MS } from "@/core/version/refresh";
import { checkVersion, dismissRefresh, refreshNow, setRunningVersion, useRefreshOffer } from "./store";

/**
 * "New version, tap to refresh" (issue 231), for an app left open while a new version deploys. `version` is the
 * commit the server rendered this shell with (null on a local run, where nothing is ever offered).
 *
 * It asks the server for its version when the app comes back to the foreground, and every few minutes while it
 * stays in front. Nothing asks on purpose at load, since the page just came from the server. But `pageshow` fires
 * after every load, and `focus` when the window gets it, so when the shell has hydrated by then one check can go out
 * beside the deck's first requests. It is one small request and it changes nothing when the versions match.
 *
 * Where it sits: a row of its own at the top of the shell, above the screen. It covers nothing: not the card, the
 * four buttons, the tab bar, or the deck's top row where Undo shows. While it is up the screen is one row (48 px)
 * shorter, so the lowest thing that fitted may need a scroll: at 390 by 844 a deck card's IMDb row loses its last
 * 10 px under the four buttons until the prompt is tapped or dismissed. It sits below every sheet. One tap on the row reloads, and one tap on the cross dismisses it for that version.
 */
export function RefreshPrompt({ version }: { version: string | null }) {
  const offer = useRefreshOffer();

  useEffect(() => {
    setRunningVersion(version);
  }, [version]);

  useEffect(() => {
    const check = () => {
      if (document.visibilityState === "visible") void checkVersion();
    };
    document.addEventListener("visibilitychange", check);
    // A page shown again (from the back-forward cache, and also after any load), and a window that gets focus.
    window.addEventListener("pageshow", check);
    window.addEventListener("focus", check);
    const timer = window.setInterval(check, VERSION_CHECK_INTERVAL_MS);
    return () => {
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("pageshow", check);
      window.removeEventListener("focus", check);
      window.clearInterval(timer);
    };
  }, []);

  if (!offer) return null;
  return (
    // The row starts below the top safe area. The negative margin gives the safe area's height back, so the screen
    // below (which pads for the safe area itself) moves down by the row's own height and no more.
    <div
      data-slot="refresh-prompt"
      className="relative z-10 -mb-[env(safe-area-inset-top)] shrink-0 pt-[calc(env(safe-area-inset-top)+0.25rem)] pr-[var(--screen-pad-right)] pl-[var(--screen-pad-left)]"
    >
      <div role="status" className="flex h-11 items-center rounded-full bg-surface-raised pl-4 ring-1 ring-hairline">
        <button type="button" onClick={refreshNow} className="h-11 min-w-0 flex-1 truncate text-left text-sm">
          New version, <span className="font-semibold text-accent">tap to refresh</span>
        </button>
        <button
          type="button"
          onClick={dismissRefresh}
          aria-label="Dismiss"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-muted"
        >
          <svg aria-hidden width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>
    </div>
  );
}
