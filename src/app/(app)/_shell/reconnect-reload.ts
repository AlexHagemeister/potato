"use client";

// A screen left grey by a tab tapped with no connection loads by itself once the connection is back (issue 393).
//
// When Next's request for a screen fails, Next falls back to a full page load. With no connection that load fails
// too, and the router then waits for ever: the grey placeholder stays after the connection returns, and the lit tab
// does nothing. So this notes the screen whose request failed while offline, and when the connection returns while
// the placeholder is still on screen, it loads that screen in full.
//
// It only watches fetch: every request goes out and fails exactly as before, and nothing is held or sent again. A
// full load drops whatever Next still had queued, so a save tapped offline is never sent late (PR 392 held requests,
// and an Accept tapped offline went through on reconnect). Someone online never reaches the reload: a request that
// fails while the browser says it is online is not noted, and Next's own full page load handles it as before.
//
// The note stays until a screen request gets through, so a reload that fails (the connection back for a moment only)
// is tried again at the next reconnect, and one skipped because someone is typing (in search, say) waits for a later
// one.

/** The screen a fetch asks for, when it is the router's request for a screen (not a prefetch or anything else). */
export function navigationTarget(input: RequestInfo | URL, init: RequestInit | undefined, base: string): string | null {
  const headers = new Headers(init?.headers);
  if (headers.get("rsc") !== "1" || headers.has("next-router-prefetch")) return null;
  const url = new URL(String(input), base);
  url.searchParams.delete("_rsc");
  return url.pathname + url.search;
}

/**
 * What to load in full when the connection returns: the screen that failed offline, only while the grey placeholder
 * shows and nobody is in the middle of something a full load would throw away (a dialog open, a field with text).
 */
export function reloadTarget(failedOffline: string | null, skeletonOnScreen: boolean, busy: boolean): string | null {
  return skeletonOnScreen && !busy ? failedOffline : null;
}

/** Whether the grey placeholder (ScreenSkeleton marks it) is on screen. */
function skeletonOnScreen(): boolean {
  return document.querySelector("[data-screen-skeleton]") !== null;
}

/** Whether a dialog is open (the pulled-down search is one) or a field someone can type in holds text. */
function busy(): boolean {
  if (document.querySelector('[aria-modal="true"]') !== null) return true;
  return Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")).some(
    (field) => field.value.trim() !== "" && field.closest("[inert]") === null && !["checkbox", "radio", "hidden", "range"].includes(field.type),
  );
}

/** Starts watching the page's fetch, which the router calls, and the connection. Returns what stops it. */
export function installReconnectReload(): () => void {
  const original = window.fetch;
  let failedOffline: string | null = null;

  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const sent = original.call(window, input, init);
    let target: string | null = null;
    try {
      target = navigationTarget(input, init, location.href);
    } catch {
      // Headers fetch itself refuses: the page gets fetch's own rejection, never a throw from here.
    }
    // A branch of its own, so the page still gets `sent` itself, failure and all.
    if (target !== null) {
      sent.then(
        () => {
          failedOffline = null;
        },
        () => {
          if (!navigator.onLine) failedOffline = target;
        },
      );
    }
    return sent;
  }) as typeof fetch;

  const onOnline = () => {
    const target = reloadTarget(failedOffline, skeletonOnScreen(), busy());
    if (target !== null) location.assign(target);
  };
  window.addEventListener("online", onOnline);

  return () => {
    window.fetch = original;
    window.removeEventListener("online", onOnline);
  };
}
