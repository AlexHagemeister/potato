"use client";

// The What's-new screen's client state (issue 231). Module scope, like the
// install prompt's and onboarding's stores, so the shell's sheet and
// onboarding (which waits for it) share it.
//
// Which notes an account gets is the server's answer (core/whats-new), handed
// to the shell as a prop. This file only holds whether the screen is still
// waiting or up, and tells the server when it closes. It imports no note
// text: only the type.

import { useSyncExternalStore } from "react";
import type { ShownNote } from "@/core/whats-new";

export interface WhatsNewState {
  userId: string | null;
  /** The notes still to show on this page load. Empty once closed, or when there were none. */
  notes: readonly ShownNote[];
}

const NONE: WhatsNewState = { userId: null, notes: [] };

let state: WhatsNewState = NONE;
const listeners = new Set<() => void>();

function set(next: WhatsNewState) {
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Takes the server's notes, once per user per page load. A later render of
 * the shell (a refresh after a save) never brings the screen back or opens it
 * in the middle of something: notes that arrive later show on the next load.
 */
export function startWhatsNew(userId: string, notes: readonly ShownNote[]) {
  if (state.userId === userId) return;
  set({ userId, notes });
}

/** The shell unmounted (signed out). */
export function stopWhatsNew() {
  set(NONE);
}

/**
 * Closes the screen at once and tells the server which notes were on it, so
 * they stay closed on every device. The screen never waits for the save and
 * never reopens if it fails: the notes then show again on the next load.
 */
export function closeWhatsNew() {
  const ids = state.notes.map((note) => note.id);
  if (ids.length === 0) return;
  set({ userId: state.userId, notes: [] });
  // keepalive: the save still goes out when the close was a tap on a note's
  // button and the page is already on its way somewhere else.
  void fetch("/api/whats-new/seen", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
    keepalive: true,
  }).catch(() => {});
}

export function useWhatsNew(): WhatsNewState {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => NONE,
  );
}
