"use client";

import { useNavigationHeld } from "./held-navigation";
import { Screen, ScreenTitle } from "./screen";

/** A tab that is not built yet. */
export function PlaceholderScreen({ title, note }: { title: string; note: string }) {
  return (
    <Screen>
      <ScreenTitle>{title}</ScreenTitle>
      <p className="text-muted">{note}</p>
    </Screen>
  );
}

/**
 * What a tab shows while its page streams in. Quiet on purpose: no spinner. With no connection it says so, and the
 * page still comes by itself once the connection is back (held-navigation.ts).
 */
export function ScreenSkeleton() {
  const held = useNavigationHeld();
  if (held) {
    return (
      <Screen>
        <div role="status">
          <ScreenTitle>No connection</ScreenTitle>
          <p className="text-muted">This screen will load once you&apos;re back online.</p>
        </div>
      </Screen>
    );
  }
  return (
    <Screen>
      <div className="mb-4 h-10 w-40 rounded-lg bg-surface" />
      <div className="space-y-3">
        <div className="h-14 rounded-xl bg-surface" />
        <div className="h-14 rounded-xl bg-surface" />
        <div className="h-14 rounded-xl bg-surface" />
      </div>
    </Screen>
  );
}
