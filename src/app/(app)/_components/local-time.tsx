"use client";

import { useSyncExternalStore } from "react";

const never = () => () => {};

/**
 * A moment shown in the reader's own time zone, which only the browser knows. The server renders the UTC date, so
 * there is something to read before the script runs, and the browser swaps in the local date and time.
 */
export function LocalTime({ iso }: { iso: string }) {
  const text = useSyncExternalStore(
    never,
    () => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }),
    () => `${iso.slice(0, 10)} UTC`,
  );
  return <time dateTime={iso}>{text}</time>;
}
