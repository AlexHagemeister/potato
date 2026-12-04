"use client";

import { useSyncExternalStore } from "react";
import type { WaitingRequestsResponse } from "@/app/api/friends/waiting/route";

// How many friend requests wait for this account's answer, for the dot on the Friends tab. One number for the whole
// app, in the browser only. Core decides what counts (countWaitingRequests); this keeps the last answer and says when
// to ask again.
//
// Two ways in:
//   - refreshWaiting(): asks /api/friends/waiting. The tab does, once it is up and whenever the app comes back to the
//     foreground (a request may have arrived while it was away).
//   - setWaiting(n): a screen that has just read the Friends overview (the Friends tab, or a person's page after an
//     accept or decline) hands over its count of incoming requests, which is the same number, with no extra request.
//
// A local set wins over a fetch that was already on its way: a slow answer read before an accept must not put the
// dot back after it.

let count = 0;
/** Bumped by every set, so a fetch started before it is dropped when it lands. */
let generation = 0;
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function publish(next: number) {
  if (next === count) return;
  count = next;
  for (const listener of listeners) listener();
}

/** A screen's fresh count of incoming requests (FriendsOverview.incoming.length). */
export function setWaiting(next: number) {
  generation += 1;
  publish(Math.max(0, Math.trunc(next)));
}

/** Asks the server again. One request at a time; a failed one leaves the dot as it was. */
export function refreshWaiting(): Promise<void> {
  if (inFlight) return inFlight;
  const started = generation;
  inFlight = fetch("/api/friends/waiting", { cache: "no-store" })
    .then(async (response) => {
      if (!response.ok) return;
      const body = (await response.json()) as WaitingRequestsResponse;
      if (body.ok && started === generation) publish(body.count);
    })
    .catch(() => {})
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The number of requests waiting. 0 on the server and until the first answer, so no dot shows before it is known. */
export function useWaiting(): number {
  return useSyncExternalStore(
    subscribe,
    () => count,
    () => 0,
  );
}
