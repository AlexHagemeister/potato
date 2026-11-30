"use client";

// The refresh prompt's client state (issue 231): the version this page is
// running, the version the server answered last, and the version whose prompt
// was dismissed. The rules are core's (src/core/version/refresh.ts).
//
// Module scope, so the running version is kept from the first render of the
// shell for as long as the page lives. A later render of the shell (a refresh
// after sign-out, say) is answered by the new deployment and carries the new
// version, but the code in this page is still the old one.

import { useSyncExternalStore } from "react";
import {
  dismissalKey,
  isCheckDue,
  REFRESH_DISMISSED_KEY,
  VERSION_CHECK_TIMEOUT_MS,
  versionToOffer,
} from "@/core/version/refresh";

interface RefreshState {
  /** The version to offer a reload for, or null for no prompt. */
  offer: string | null;
}

const NO_OFFER: RefreshState = { offer: null };

let state: RefreshState = NO_OFFER;
let running: string | null = null;
let latest: string | null = null;
let lastAnsweredAt: number | null = null;
let checking = false;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function readDismissed(): string | null {
  try {
    // Reading the localStorage property itself throws in some locked-down browsers.
    return window.localStorage.getItem(REFRESH_DISMISSED_KEY);
  } catch {
    return null;
  }
}

// Kept here too, so a dismissal holds for this page even where storage is blocked.
let dismissed: string | null = null;

function update() {
  const offer = versionToOffer({ running, latest, dismissed: dismissed ?? readDismissed() });
  if (offer === state.offer) return;
  state = { offer };
  for (const listener of listeners) listener();
}

/** The version the server rendered the shell with. Only the first one counts: it is the code this page runs. */
export function setRunningVersion(version: string | null) {
  if (running === null) running = version;
}

/**
 * Asks the server which version it runs now. Never cached (the route says
 * no-store, and so does this request). A failed or odd answer changes
 * nothing. Skipped when there is nothing to compare with, when a check is
 * already out, or when the last answer came moments ago. Only an answer
 * starts that wait: after a failed check the next one goes out at once, so
 * an app that returns to the foreground before its network does is not kept
 * waiting. A request that has not answered within the timeout is given up.
 */
export async function checkVersion(now: number = Date.now()) {
  if (running === null || checking || !isCheckDue(lastAnsweredAt, now)) return;
  checking = true;
  try {
    const response = await fetch("/api/version", {
      cache: "no-store",
      signal: AbortSignal.timeout(VERSION_CHECK_TIMEOUT_MS),
    });
    if (!response.ok) return;
    const body: unknown = await response.json();
    lastAnsweredAt = now;
    const sha = typeof body === "object" && body !== null ? (body as { sha?: unknown }).sha : null;
    if (typeof sha === "string" && sha.length > 0) {
      latest = sha;
      update();
    }
  } catch {
    // Offline, timed out, or the server is mid-deploy. The next check asks again.
  } finally {
    checking = false;
  }
}

/** Hides the prompt for the version on offer, on this device, until a different version goes out. */
export function dismissRefresh() {
  if (!state.offer || running === null) return;
  dismissed = dismissalKey(running, state.offer);
  try {
    window.localStorage.setItem(REFRESH_DISMISSED_KEY, dismissed);
  } catch {
    // Kept for this page in `dismissed` above.
  }
  update();
}

/** Loads the new version. The session cookie is untouched, so the person stays signed in. */
export function refreshNow() {
  window.location.reload();
}

/** The version on offer now, or null. */
export function currentOffer(): string | null {
  return state.offer;
}

export function useRefreshOffer(): string | null {
  return useSyncExternalStore(subscribe, currentOffer, () => null);
}
