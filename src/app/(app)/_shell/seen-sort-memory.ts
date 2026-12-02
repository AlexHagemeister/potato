// The Seen list's last chosen sort, kept on this device, so the Lists tab reopens Seen the way the user left it
// (Alex, 2026-11-28). It lives in localStorage, not the database: a view preference of one phone. The Lists screen
// writes it when the user picks a sort for Seen, and the tab bar reads it to build the Lists tab's link. The address
// stays the one thing the Lists screen reads its sorts from. Core decides what a valid Seen sort is (listSortFor).

// From sort.ts, not "@/core/lists": that index also exports the server reads,
// which would put the database schema in every page's bundle.
import { DEFAULT_LIST_SORTS, listSortFor, listSortsToParams } from "@/core/lists/sort";
import type { ListSort } from "@/core/library";

const KEY = "potatoSeenSort";
const listeners = new Set<() => void>();

/** The remembered sort, or null when there is none, it is the default, or storage can't be read (private mode). */
export function rememberedSeenSort(): ListSort | null {
  try {
    const stored = window.localStorage.getItem(KEY);
    if (stored === null) return null;
    const sort = listSortFor("seen", stored);
    return sort === DEFAULT_LIST_SORTS.seen ? null : sort;
  } catch {
    return null;
  }
}

/** Remembers the Seen list's sort. The default clears the memory. A device that refuses storage just forgets. */
export function rememberSeenSort(sort: ListSort): void {
  try {
    if (sort === DEFAULT_LIST_SORTS.seen) window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, sort);
  } catch {
    // Nothing to do: the sort still applies for this visit through the address.
  }
  for (const listener of listeners) listener();
}

/** For useSyncExternalStore: the tab bar's link follows a sort picked on the Lists screen. */
export function subscribeSeenSort(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Where the Lists tab goes: the Lists screen, with Seen in the remembered sort when there is one. */
export function listsTabHref(seenSort: ListSort | null): string {
  if (!seenSort) return "/lists";
  const query = new URLSearchParams(listSortsToParams({ ...DEFAULT_LIST_SORTS, seen: seenSort })).toString();
  return query ? `/lists?${query}` : "/lists";
}
