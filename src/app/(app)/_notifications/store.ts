"use client";

// Where the ask for notifications (notifications-ask.tsx) is on this page load. Module scope, like the shell's other
// layers, so the weekly ask for feedback, which comes after it, can see it.

import { useSyncExternalStore } from "react";

/** idle: nothing to ask, or not yet looked. due: to come. up: on screen. over: it was shown on this load. */
export type AskState = "idle" | "due" | "up" | "over";

let state: AskState = "idle";
const listeners = new Set<() => void>();

export function setAsk(next: AskState) {
  if (state === next) return;
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useNotificationsAsk(): AskState {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => "idle",
  );
}
