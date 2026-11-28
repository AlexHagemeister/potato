// Tells screens kept on the phone that a write to a title settled, so they can read again (PR 135). Not a server
// module: it lives in the browser, for as long as the page does.
//
// A title screen can sit behind another one (a "You might also like" title opened from it), and a save can settle
// after Back has already brought the earlier screen up and its row has loaded. That row would keep showing the title
// just sorted, so each write that settles counts here, and an open row reads again when the count moves. A title card
// counts every write it makes once it settles, whether saved, refused, or failed: a request that failed with no
// answer may still have reached the server. A reader whose own read then fails keeps what it showed.
//
// A title card also marks a title while its write is on its way (startTitleChange), before the server has it. A
// screen that reads statuses then (Search, on Back from that card) would read the old row, so it shows none for that
// title until the write settles, and reads it again then (issue 187). The mark moves no version: rows that only
// care about settled writes (the "You might also like" row) read nothing more for it.
//
// One gap stays: when a write's answer is lost, it settles here at once, and the server may not have committed it
// yet. A read sent then can come first and show the status from before the write until the screen reads again.

import { formatTitleKey } from "@/core/title-id";
import type { TitleId } from "@/core/types";

let version = 0;
/** The title each settled write was for, by the count it raised the version to, newest last. */
const changedAt: { version: number; key: string }[] = [];
const MAX_CHANGES = 50;
const listeners = new Set<() => void>();
/**
 * Writes on their way, by title key: a count, since two writes for one title can overlap (a card for a title, Back,
 * and the same title's card opened again from Search before the first save has settled).
 */
const underWay = new Map<string, number>();
/** The titles with a write on their way, as one snapshot, replaced whenever it changes (useSyncExternalStore). */
const noPending: ReadonlySet<string> = new Set();
// Starts as the server's own snapshot, so hydration sees the same object and renders nothing again.
let pending: ReadonlySet<string> = noPending;

function notify() {
  for (const listener of listeners) listener();
}

function setUnderWay(key: string, n: number) {
  if (n > 0) underWay.set(key, n);
  else underWay.delete(key);
  pending = underWay.size === 0 ? noPending : new Set(underWay.keys());
}

/**
 * A write to `ref` settled (or a refusal showed its row has changed), from any screen: a title card, the deck, or
 * Lists. A row read before it may still show the title.
 */
export function noteTitleChange(ref: TitleId) {
  version++;
  changedAt.push({ version, key: formatTitleKey(ref) });
  if (changedAt.length > MAX_CHANGES) changedAt.shift();
  notify();
}

/**
 * A write to `ref` is about to be sent. The title counts as pending (getPendingTitles) until the returned `finish` is
 * called, which the caller does once the write has settled in any way: saved, refused, or failed. `finish` also
 * notes the change (noteTitleChange), in the same step, so a screen that hid the title's status reads it again at
 * once, and never shows a status read before the write in between. A failed write is noted too: its request may
 * have reached the server all the same. Calling `finish` again does nothing.
 */
export function startTitleChange(ref: TitleId): () => void {
  const key = formatTitleKey(ref);
  setUnderWay(key, (underWay.get(key) ?? 0) + 1);
  notify();
  let finished = false;
  return () => {
    if (finished) return;
    finished = true;
    setUnderWay(key, (underWay.get(key) ?? 1) - 1);
    noteTitleChange(ref);
  };
}

/** The keys (formatTitleKey) of titles with a write on its way. The same object until the set changes. */
export const getPendingTitles = () => pending;
// The server renders no write on its way.
export const getServerPendingTitles = () => noPending;

export function subscribeTitleChanges(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export const getChangeVersion = () => version;
// The server renders no change: every page starts at 0.
export const getServerChangeVersion = () => 0;

/**
 * The titles changed since `since` (a version read earlier), so a screen still showing what it read then can leave
 * them out until it has read again. Null when the log no longer reaches back that far: treat everything as changed.
 */
export function titlesChangedSince(since: number): ReadonlySet<string> | null {
  if (since >= version) return new Set();
  if (changedAt.length === 0 || changedAt[0]!.version > since + 1) return null;
  return new Set(changedAt.filter((c) => c.version > since).map((c) => c.key));
}
