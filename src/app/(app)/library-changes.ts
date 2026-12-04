// Tells screens kept on the phone that a write to a title settled, so they can read again (PR 135). Not a server
// module: it lives in the browser, for as long as the page does.
//
// A title screen can sit behind another one (a "You might also like" title opened from it), and a save can settle
// after Back has already brought the earlier screen up and its row has loaded. That row would keep showing the title
// just sorted, so each write that settles counts here, and an open row reads again when the count moves. Every write
// counts once it settles, whether saved, refused, or failed: a request that failed with no answer may still have
// reached the server. A reader whose own read then fails keeps what it showed.
//
// Every write to a title (a title card's, the deck's, and Lists') also marks the title while it is on its way
// (startTitleChange), before the server has it. A screen that reads statuses then (Search, on Back from a card, or
// after a tab switch) would read the old row, so it shows none for that title until the write settles, and reads it
// again then (issues 187 and 191). The mark moves no version: rows that only care about settled writes (the "You
// might also like" row) read nothing more for it. A mark lasts at most MARK_MS: a request that never settles (the
// app suspended mid-request) would otherwise hide the title's status until a reload (issue 192). Once it runs out
// the title counts as settled, and settles again if the answer comes after all.
//
// A write whose answer was lost settles here at once, and the server may not have committed it yet, so a read sent
// then can come first and show the status from before the write (issue 197). So each settled write also asks, once,
// READ_AGAIN_MS later, for its title to be read again (titlesToReadAgainSince). That ask moves no version and is not
// a change: a screen reads the title again but keeps showing the status it has meanwhile.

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
 * A write to `ref` settled (or a refusal showed its row has changed). A row read before it may still show the title.
 * The screens that write (a title card, the deck, Lists) note it through startTitleChange's `finish`.
 */
export function noteTitleChange(ref: TitleId) {
  lastSettledAt = Date.now();
  version++;
  changedAt.push({ version, key: formatTitleKey(ref) });
  if (changedAt.length > MAX_CHANGES) changedAt.shift();
  notify();
}

/**
 * The longest a write counts as on its way (issue 192). Long enough for any save that is answered at all; the deck's
 * page fetch gives up after the same time (PAGE_TIMEOUT_MS in _deck/store.ts).
 */
export const MARK_MS = 30_000;
/** How long after a write settles its title is read once more (issue 197): time for a write whose answer was lost to commit. */
export const READ_AGAIN_MS = 4_000;

/**
 * A write to `ref` is about to be sent. The title counts as pending (getPendingTitles) until the returned `finish` is
 * called, which the caller does once the write has settled in any way: saved, refused, or failed. `finish` also
 * notes the change (noteTitleChange), in the same step, so a screen that hid the title's status reads it again at
 * once, and never shows a status read before the write in between. A failed write is noted too: its request may
 * have reached the server all the same. Calling `finish` again does nothing.
 *
 * If `finish` has not been called MARK_MS after the start, the mark ends anyway and the change is noted then, as if
 * the write had settled (issue 192). A `finish` after that notes the change once more, since the write may have
 * landed meanwhile, and leaves other writes' marks alone. Each time the change is noted, the title is also asked to
 * be read again READ_AGAIN_MS later (issue 197).
 */
export function startTitleChange(ref: TitleId): () => void {
  const key = formatTitleKey(ref);
  setUnderWay(key, (underWay.get(key) ?? 0) + 1);
  notify();
  let marked = true;
  let finished = false;
  const settle = () => {
    if (marked) {
      marked = false;
      setUnderWay(key, (underWay.get(key) ?? 1) - 1);
    }
    noteTitleChange(ref);
    setTimeout(() => askToReadAgain(key), READ_AGAIN_MS);
  };
  const expiry = setTimeout(settle, MARK_MS);
  return () => {
    if (finished) return;
    finished = true;
    clearTimeout(expiry);
    settle();
  };
}

let readAgainVersion = 0;
/** Each ask to read a title again, by the count it raised readAgainVersion to, newest last. */
const readAgainAt: { version: number; key: string }[] = [];

function askToReadAgain(key: string) {
  readAgainVersion++;
  readAgainAt.push({ version: readAgainVersion, key });
  if (readAgainAt.length > MAX_CHANGES) readAgainAt.shift();
  notify();
}

/** Moves each time a settled write asks for its title to be read again (READ_AGAIN_MS after it settled). */
export const getReadAgainVersion = () => readAgainVersion;
// The server renders no ask: every page starts at 0.
export const getServerReadAgainVersion = () => 0;

/**
 * The titles asked to be read again since `since` (a getReadAgainVersion read earlier), so a screen reads their status
 * once more, in case its last read came before the server committed a write whose answer was lost. Unlike
 * titlesChangedSince, these are not changes: the status a screen shows for them stays up until the read lands. Null
 * when the log no longer reaches back that far: read every title.
 */
export function titlesToReadAgainSince(since: number): ReadonlySet<string> | null {
  if (since >= readAgainVersion) return new Set();
  if (readAgainAt.length === 0 || readAgainAt[0]!.version > since + 1) return null;
  return new Set(readAgainAt.filter((c) => c.version > since).map((c) => c.key));
}

let lastSettledAt = -Infinity;
/**
 * How long ago the last title write settled: 0 while one is on its way, Infinity if none has. A Lists screen rendered
 * fresh from the server uses it to tell whether its server read can be older than a write (issue 294).
 */
export function msSinceTitleWrite(): number {
  return underWay.size > 0 ? 0 : Date.now() - lastSettledAt;
}

/**
 * Resolves once no title write is on its way (every mark finished, or run out after MARK_MS). Lists waits for it
 * before it reads rows its kept copy couldn't show (issue 294): a sort made on Discover just before the tab was tapped
 * must be in the rows it reads.
 */
export function whenTitleWritesSettled(): Promise<void> {
  if (underWay.size === 0) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = subscribeTitleChanges(() => {
      if (underWay.size > 0) return;
      stop();
      resolve();
    });
  });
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
