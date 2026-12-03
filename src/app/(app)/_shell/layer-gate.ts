"use client";

// The shell's extra layer (extra-layer.tsx): whether this page load has one,
// and whether it is still to come or up. Module scope, like the install
// prompt's and What's new's stores, so the layer and onboarding (which waits
// for it) share it. Every account downloads this file, so it says nothing
// about what the layer is: only an account that gets one downloads that.

import { useSyncExternalStore } from "react";

export interface LayerGate {
  userId: string | null;
  /** What the server gave the layer on this page load. Null: no layer on this load. */
  first: unknown;
  /** The layer has been closed, or has nothing more to show. */
  done: boolean;
}

const NONE: LayerGate = { userId: null, first: null, done: false };

let state: LayerGate = NONE;
const listeners = new Set<() => void>();

function set(next: LayerGate) {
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
 * Takes the server's answer, once per user per page load. A later render of
 * the shell (a refresh after a save) never brings a layer up in the middle of
 * something: what arrives later shows on the next load.
 */
export function startLayer(userId: string, first: unknown) {
  if (state.userId === userId) return;
  set({ userId, first: first ?? null, done: false });
}

/** The shell unmounted (signed out). */
export function stopLayer() {
  set(NONE);
}

/** The layer is closed for the rest of this page load. */
export function finishLayer() {
  if (state.userId === null || state.done) return;
  set({ ...state, done: true });
}

export function useLayerGate(): LayerGate {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => NONE,
  );
}

/** Whether a layer is still to come or up, so anything that takes turns with it waits. */
export function layerPending(gate: LayerGate): boolean {
  return gate.first !== null && !gate.done;
}
