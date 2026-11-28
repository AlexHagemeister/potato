"use client";

import { useEffect, useSyncExternalStore } from "react";

// While the signed-out screen covers the app (issue 151), the tab bar under it
// must be out of reach too, not only out of sight. A tab page renders that
// screen inside the signed-in shell when the session ends mid-use, because a
// tab tap does not re-run the shell layout, so the tab bar stays mounted under
// the cover. The cover marks itself here, and the tab bar goes inert while any
// cover is mounted: no Tab stop, no screen reader, no tap.
//
// A count, not a flag, so two covers mounted at once (the layout's and a
// page's) can unmount in either order.

let covers = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setCovers(next: number) {
  covers = next;
  for (const listener of listeners) listener();
}

/** Rendered by the signed-out screen. Renders nothing. */
export function SignedOutCoverMark() {
  useEffect(() => {
    setCovers(covers + 1);
    return () => setCovers(covers - 1);
  }, []);
  return null;
}

/** True while the signed-out screen covers the app. */
export function useSignedOutCover(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => covers > 0,
    () => false,
  );
}
