"use client";

// A screen left grey or on the error screen by a tab tapped with no connection loads by itself once the connection is
// back (issues 393 and 406).
//
// When Next's request for a screen fails, Next falls back to a full page load. With no connection that load fails
// too, and the router then waits for ever: the grey placeholder stays after the connection returns, and the lit tab
// does nothing. So this notes the screen whose request failed while offline, and when the connection returns while
// the placeholder is still on screen, it loads that screen in full.
//
// When the screen's data gets through but its code does not (the connection lost in between), the screen's code
// fails to load and the error screen shows. Next keeps that failure: the error screen stays after the connection
// returns, and the lit tab does nothing. So the error screen marks itself when it shows while offline (error.tsx), and
// when the connection returns while it is still on screen, this loads the page in full.
//
// It only watches fetch: every request goes out and fails exactly as before, and nothing is held or sent again. A
// full load drops whatever Next still had queued, so a save tapped offline is never sent late (PR 392 held requests,
// and an Accept tapped offline went through on reconnect). Someone online never reaches the reload: a request that
// fails while the browser says it is online is not noted, an error screen that shows while online is not marked, and
// both behave as before.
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

/** What a reload on reconnect would rescue: the grey placeholder, or an error screen that showed while offline. */
export type StuckScreen = "skeleton" | "offline-error" | null;

/**
 * What to load in full when the connection returns, while nobody is in the middle of something a full load would
 * throw away (a dialog open, a field with text): the screen that failed offline while the grey placeholder shows, or
 * the page as it is (`here`) while an error screen that showed offline is still up.
 */
export function reloadTarget(failedOffline: string | null, stuck: StuckScreen, busy: boolean, here: string): string | null {
  if (busy) return null;
  if (stuck === "skeleton") return failedOffline;
  if (stuck === "offline-error") return here;
  return null;
}

/** Marks the error screen that showed while offline. The attribute leaves with the screen. */
const OFFLINE_ERROR_ATTRIBUTE = "data-screen-error-offline";

/** Called by the error screen as it shows: marks it only when the browser is offline, so an online error stays as is. */
export function markErrorScreen(element: Pick<Element, "setAttribute"> | null, online: boolean): void {
  if (!online) element?.setAttribute(OFFLINE_ERROR_ATTRIBUTE, "");
}

/** Which screen a reload on reconnect would rescue, if one is on screen (ScreenSkeleton and error.tsx mark them). */
function stuckScreen(): StuckScreen {
  if (document.querySelector("[data-screen-skeleton]") !== null) return "skeleton";
  if (document.querySelector(`[${OFFLINE_ERROR_ATTRIBUTE}]`) !== null) return "offline-error";
  return null;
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
    const target = reloadTarget(failedOffline, stuckScreen(), busy(), location.pathname + location.search);
    if (target !== null) location.assign(target);
  };
  window.addEventListener("online", onOnline);

  return () => {
    window.fetch = original;
    window.removeEventListener("online", onOnline);
  };
}
