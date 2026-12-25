// The rule for a Pass, Skip, or Watchlist tapped again after a try that may have landed, for Discover and the title
// card alike: the same button is the same tap, and sends the same write id (core's write-id.ts), so core answers with
// the write that landed instead of writing a second one. No I/O, so browser code can import this file by its own path.

import { newWriteId } from "./write-id";

/**
 * Whether a save's answer leaves open that it landed: none came (null), or the server's own fault stopped it (`retry`:
 * a thrown error, which can follow a commit). Any other refusal is core's, and wrote nothing.
 */
export function mayHaveLanded(answer: { ok: boolean; retry?: boolean } | null): boolean {
  return answer === null || (!answer.ok && answer.retry === true);
}

/** One tap on a sort button, kept by the screen while mayHaveLanded says so of its last answer. */
export interface SortTap<K extends string = string> {
  kind: K;
  writeId: string;
  /** Sent at least once, so the server may hold its id. */
  sent: boolean;
}

/** The tap to send for `kind`: `kept`, the last one that may have landed, when it is the same button, else a new one. */
export function sortTap<K extends string>(kept: SortTap<K> | null | undefined, kind: K): SortTap<K> {
  return kept?.kind === kind ? kept : { kind, writeId: newWriteId(), sent: false };
}

/**
 * Sends a tap by its write id. When an id sent before is refused, its write is no longer the title's last one, or
 * never landed, so the tap is judged as the new tap it is: sent once more, with a new id. Never after an answer that
 * leaves open that it landed, and not when `stop` says so.
 */
export async function sendSortTap<A extends { ok: boolean; retry?: boolean }>(
  tap: SortTap,
  send: (writeId: string) => Promise<A | null>,
  stop: () => boolean = () => false,
): Promise<A | null> {
  const again = tap.sent;
  tap.sent = true;
  const answer = await send(tap.writeId);
  if (!again || answer === null || answer.ok || mayHaveLanded(answer) || stop()) return answer;
  tap.writeId = newWriteId();
  return send(tap.writeId);
}
