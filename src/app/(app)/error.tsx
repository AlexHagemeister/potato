"use client";

import { useEffect, useRef } from "react";
import { markErrorScreen } from "./_shell/reconnect-reload";
import { Screen, ScreenTitle } from "./_shell/screen";

// A tab that failed to load keeps the tab bar and offers a retry.
// retry() fetches the screen's server data again and re-renders it. reset()
// would only re-render, so a failed server read would fail the same way.
// Shown while offline (the screen's code failed to load, issue 406), it marks
// itself so the page loads in full once the connection returns
// (reconnect-reload.ts). Shown online, it is left as it is.
export default function TabError({ retry }: { error: unknown; retry: () => void }) {
  const note = useRef<HTMLParagraphElement>(null);
  useEffect(() => markErrorScreen(note.current, navigator.onLine), []);
  return (
    <Screen>
      <ScreenTitle>Something went wrong</ScreenTitle>
      <p ref={note} className="mb-6 text-muted">
        This screen didn&apos;t load.
      </p>
      <button type="button" onClick={() => retry()} className="rounded-full bg-surface-raised px-6 py-3 font-medium">
        Try again
      </button>
    </Screen>
  );
}
