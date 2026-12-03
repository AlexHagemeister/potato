"use client";

// First-run onboarding's client state (issue 139). Module scope, like the deck's and the install prompt's stores.
// The rules (who sees it, what comes next) are core's: src/core/onboarding/rules.ts. Its only record is on the
// device: it writes nothing to the database.

import { useSyncExternalStore } from "react";
import {
  advance,
  isFinished,
  readDeviceRecord,
  startingProgress,
  writeDone,
  writeProgress,
  type OnboardingEvent,
  type Progress,
} from "@/core/onboarding/rules";

export interface OnboardingState {
  userId: string | null;
  /** Null when onboarding isn't running on this load (not new, finished, or storage that can't keep a mark). */
  progress: Progress | null;
}

const OFF: OnboardingState = { userId: null, progress: null };

let state: OnboardingState = OFF;
const listeners = new Set<() => void>();

function set(next: OnboardingState) {
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function storage(): Storage | null {
  try {
    // Reading the localStorage property itself throws in some locked-down browsers.
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Decides, once per user per page load, whether onboarding runs. `isNew` is the server's answer (core's getIsNewAccount). */
export function startOnboarding(userId: string, isNew: boolean) {
  if (state.userId === userId) return;
  const store = storage();
  const device = store ? readDeviceRecord(store, userId) : { done: null, progress: null };
  const progress = startingProgress({ isNew, device });
  set({ userId, progress });
  if (progress) writeProgress(store!, userId, progress);
}

/** The shell unmounted (signed out). */
export function stopOnboarding() {
  set(OFF);
}

function apply(event: OnboardingEvent) {
  const { userId, progress } = state;
  if (!userId || !progress) return;
  const next = advance(progress, event);
  if (next === progress) return;
  const store = storage();
  if (isFinished(next)) {
    if (store) writeDone(store, userId);
    set({ userId, progress: null });
    return;
  }
  if (store) writeProgress(store, userId, next);
  set({ userId, progress: next });
}

/** A card was sorted (core's isNewSort). `hintOnScreen`: the hint was showing when it was. */
export const noteSort = (hintOnScreen: boolean) => apply({ kind: "tapped", hintOnScreen });
/** The hint's "Got it". */
export const nextHint = () => apply({ kind: "next" });
/** "Hide tips". */
export const hideHints = () => apply({ kind: "hide_hints" });

export function useOnboarding(): OnboardingState {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => OFF,
  );
}
