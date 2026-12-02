// Sends one save to its JSON route (issues 106 and 113). Browser glue with no
// app logic: the routes call core.
//
// keepalive lets a request finish after the page is gone (a reload, a closed
// home-screen app), so a save already sent is never lost with the page.
// Browsers cap keepalive bodies at about 64 KiB, counted across every
// keepalive request on its way, and refuse a request over the cap outright.
// A review can be 10,000 characters, up to about 30 KB as sent, and an Undo
// carries the review twice. So a save whose body would not fit beside the
// ones on their way is sent as a plain request instead: it is sent and
// answered like any other, but does not outlive the page.
//
// Every request also has a hard time limit (SAVE_ABORT_MS). It is not the
// limit the screen waits (SAVE_LIMIT_MS, core's bounded-saves): by then the
// screen has long said the save has no answer yet. It only makes sure a
// request that never settles (the home-screen app suspended mid-flight) ends,
// so the saves waiting behind it for the same title can leave. The timer dies
// with the page, so it never stops a keepalive request the page left behind.

/** How long the screen waits for a save's answer before it gives its controls back. */
export const SAVE_LIMIT_MS = 15_000;
/** How long a save's request may take at all. */
export const SAVE_ABORT_MS = 60_000;
/** The bytes of keepalive bodies allowed on their way at once: under the browsers' 64 KiB, with room for headers. */
export const KEEPALIVE_BUDGET_BYTES = 60_000;

/** Whether a body of `bytes` can be sent with keepalive beside `onTheirWay` bytes of keepalive bodies. */
export function fitsKeepalive(onTheirWay: number, bytes: number, budget = KEEPALIVE_BUDGET_BYTES): boolean {
  return onTheirWay + bytes <= budget;
}

let keepaliveBytes = 0;

/**
 * Posts `body` as JSON and resolves with the parsed answer. Never rejects: `undefined` means no readable answer came
 * (a dropped connection, the hard time limit, a reply that is not JSON), so the save may or may not have landed.
 * The request leaves inside this call, before anything is awaited.
 */
export async function postSave(path: string, body: unknown): Promise<unknown> {
  const text = JSON.stringify(body);
  const bytes = new TextEncoder().encode(text).length;
  const keepalive = fitsKeepalive(keepaliveBytes, bytes);
  if (keepalive) keepaliveBytes += bytes;
  try {
    const res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: text,
      cache: "no-store",
      keepalive,
      signal: AbortSignal.timeout(SAVE_ABORT_MS),
    });
    const answer: unknown = await res.json();
    return answer;
  } catch {
    return undefined;
  } finally {
    if (keepalive) keepaliveBytes -= bytes;
  }
}
