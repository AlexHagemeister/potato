"use client";

// The last saved answer for what Profile's rows show, kept for this page load (issue 358). The router keeps a copy of
// each tab for 30 seconds (issue 294) and for Back. Refreshing it after a save would correct this tab's copy, but Next
// can only drop every kept copy at once, and then an offline Back finds none. So a kept copy is corrected here instead:
// it shows the saved answer unless its render is newer.
//
// No clock decides what is newer: two server instances' clocks can differ. This phone counts its answered saves, in a
// cookie, so every request says how many came before it, and a render carries that count. A render is newer than a save
// only if it was asked for after the save's answer was here, and then it holds that save or something later.
//
// Saves go out one at a time, in the order they were made, also when the screen was left and opened again meanwhile. So
// a later answer always holds the earlier save too, and never an older value of the other fields it carries.

import { useCallback, useSyncExternalStore } from "react";
import type { FriendSettings } from "@/core/friends/friends";
import type { NotificationSettings } from "@/core/notifications/notifications";
import type { ActionResult } from "./actions";
import { SAVE_COUNT_COOKIE, saveCount } from "./save-count";

interface Facts {
  friends: FriendSettings;
  notifications: NotificationSettings;
}
type Fact = keyof Facts;

/** What a save answered, and whose account it was for. */
export interface Answer<T> {
  userId: string;
  value: T;
}

/** What a page read, and how many saves this phone had an answer to when it asked (save-count.ts). */
export interface Rendered<T> extends Answer<T> {
  saves: number;
}

/** A saved answer, with its own number in the count. */
type Saved = { [K in Fact]?: Rendered<Facts[K]> };

const saved: Saved = {};
const listeners = new Set<() => void>();
let lastSave: Promise<unknown> = Promise.resolve();
let counted = 0;

/** Counts one more answered save. The cookie is shared, so the count goes on from another open tab's. */
function countSave(): number {
  const cookie = document.cookie.split("; ").find((c) => c.startsWith(`${SAVE_COUNT_COOKIE}=`));
  counted = Math.max(counted, saveCount(cookie?.slice(SAVE_COUNT_COOKIE.length + 1))) + 1;
  document.cookie = `${SAVE_COUNT_COOKIE}=${counted}; path=/; samesite=lax`;
  return counted;
}

/** Sends a save once the ones before it have answered, and keeps its answer. Rejects when the request itself fails. */
export function saveInOrder<K extends Fact>(what: K, send: () => Promise<ActionResult<Answer<Facts[K]>>>): Promise<ActionResult<Answer<Facts[K]>>> {
  const mine = lastSave.then(async () => {
    const result = await send();
    if (result.ok) {
      (saved as Record<Fact, unknown>)[what] = { ...result.value, saves: countSave() };
      for (const listener of listeners) listener();
    }
    return result;
  });
  lastSave = mine.catch(() => {});
  return mine;
}

/** The value to show for a render: the saved one, unless it is another user's or the render is newer. */
export function newest<K extends Fact>(what: K, rendered: Rendered<Facts[K]>): Facts[K] {
  const answer = saved[what];
  return answer !== undefined && answer.userId === rendered.userId && answer.saves > rendered.saves ? answer.value : rendered.value;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** newest, followed as saves are answered. */
export function useNewest<K extends Fact>(what: K, rendered: Rendered<Facts[K]>): Facts[K] {
  return useSyncExternalStore(
    subscribe,
    useCallback(() => newest(what, rendered), [what, rendered]),
    () => rendered.value,
  );
}
