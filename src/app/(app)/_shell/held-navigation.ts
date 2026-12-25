"use client";

import { useSyncExternalStore } from "react";

// A screen opened with no connection waits for it, instead of failing.
//
// When Next's request for a screen fails, Next falls back to a full page load. With no connection that load fails
// too, and the router then waits for a page change that never comes: the placeholders stayed after the connection was
// back, and the lit tab did nothing. So a failed request for a screen is held here and sent again until it gets
// through. The router sees a slow answer, the screens it keeps for Back stay, and Back works meanwhile.
//
// Next's own experimental.useOffline does this too, but also holds and replays every server action, so a save made
// with no connection would neither say it failed nor stop. This holds only the requests for a screen.

/** How long a held request waits before it is sent again, when no `online` event comes first (Wi-Fi with no internet). */
const RETRY_MS = 2000;

let holding = 0;
const listeners = new Set<() => void>();

function setHolding(next: number) {
  holding = next;
  for (const listener of listeners) listener();
}

/** Whether a fetch is the router's request for a screen: not a prefetch, a server action, or the app's own. */
function isNavigation(init?: RequestInit): boolean {
  const headers = new Headers(init?.headers);
  return headers.has("rsc") && !headers.has("next-router-prefetch") && !headers.has("next-router-segment-prefetch");
}

function connectionOrTimeout(): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener("online", done);
      resolve();
    };
    const timer = setTimeout(done, RETRY_MS);
    window.addEventListener("online", done);
  });
}

/** `send`, except that a request for a screen that gets no answer is held and sent again until one comes. */
export function holdNavigations(send: typeof fetch, wait: () => Promise<void> = connectionOrTimeout) {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (!isNavigation(init)) return send(input, init);
    let held = false;
    try {
      for (;;) {
        try {
          return await send(input, init);
        } catch (error) {
          if (init?.signal?.aborted) throw error;
        }
        if (!held) setHolding(holding + 1);
        held = true;
        await wait();
      }
    } finally {
      if (held) setHolding(holding - 1);
    }
  };
}

/** Puts the hold on the page's fetch, which the router calls. Returns what takes it off. */
export function installHold(): () => void {
  const original = window.fetch;
  window.fetch = holdNavigations(original.bind(window)) as typeof fetch;
  return () => {
    window.fetch = original;
  };
}

/** True while a screen is waiting for the connection. */
export function useNavigationHeld(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => holding > 0,
    () => false,
  );
}
