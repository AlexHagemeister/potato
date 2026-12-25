"use client";

// The last saved answer for what Profile's rows show, kept for this page load (issue 358). The router keeps a copy of
// each tab for 30 seconds (issue 294) and for Back. Refreshing it after a save would correct this tab's copy, but Next
// can only drop every kept copy at once, and then an offline Back finds none. So a kept copy is corrected here instead:
// it shows the saved answer when that is newer than the render it holds.
//
// "Newer" goes by the server's clock, stamped before a render reads and after a save has written, never by which
// arrived first: a render read before a save can reach the phone after the save's answer.

import { useCallback, useSyncExternalStore } from "react";
import type { FriendSettings } from "@/core/friends/friends";
import type { NotificationSettings } from "@/core/notifications/notifications";

/** What the server read, for whom, and when by its clock. */
export interface Answer<T> {
  userId: string;
  at: number;
  value: T;
}

interface Kept {
  friends: Answer<FriendSettings>;
  notifications: Answer<NotificationSettings>;
}

const kept: Partial<Kept> = {};
const listeners = new Set<() => void>();

/** The saved answer when it is for the same user and at least as new, else the one it is held against. */
export function newest<A extends Answer<unknown>>(answer: A, saved: A | undefined): A {
  return saved !== undefined && saved.userId === answer.userId && saved.at >= answer.at ? saved : answer;
}

/** Keeps a save's answer, unless a later save's is already here. */
export function keepAnswer<K extends keyof Kept>(what: K, answer: Kept[K]): void {
  kept[what] = newest<Kept[K]>(answer, kept[what]);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The value to show for a render: its own, or a newer saved one. */
export function useNewest<K extends keyof Kept>(what: K, rendered: Kept[K]): Kept[K]["value"] {
  const saved = useSyncExternalStore(
    subscribe,
    useCallback(() => kept[what], [what]),
    () => undefined,
  );
  return newest<Kept[K]>(rendered, saved).value;
}
