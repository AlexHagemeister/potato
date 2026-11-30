// The refresh prompt's rules (issue 231). An app left open, above all the
// home-screen app, keeps running the code it loaded while new versions
// deploy. The app compares the version it is running with the version the
// server now runs, and offers a reload when they differ.
//
// A version is the commit the deployment was built from: Vercel's
// VERCEL_GIT_COMMIT_SHA, which it sets at build time and at run time
// (https://vercel.com/docs/environment-variables/system-environment-variables,
// read 2026-11-30). The running version is the one the server rendered the
// app shell with. The latest is what GET /api/version answers now. Locally
// there is no commit, both are null, and nothing is ever offered.
//
// Pure: no browser or server code here, so every case has a unit test.

/** The commit this server runs, or null when it does not know (local runs). An empty value reads as null. */
export function deployedVersion(env: Readonly<Record<string, string | undefined>>): string | null {
  return env.VERCEL_GIT_COMMIT_SHA || null;
}

/** A version worth comparing: a non-empty string. */
function known(version: unknown): version is string {
  return typeof version === "string" && version.length > 0;
}

/**
 * The version to offer a reload for, or null for no prompt. Offered when the
 * server's version is known and differs from the one this app is running (a
 * rollback counts: different, not newer), unless the person dismissed
 * exactly this offer: that version, while running this one (`dismissed` is
 * a dismissalKey). An unknown version on either side never prompts, so a
 * failed check or a local run shows nothing.
 */
export function versionToOffer(input: { running: unknown; latest: unknown; dismissed: unknown }): string | null {
  const { running, latest, dismissed } = input;
  if (!known(running) || !known(latest)) return null;
  if (latest === running || dismissed === dismissalKey(running, latest)) return null;
  return latest;
}

/**
 * What a dismissal records: the version that was offered and the version the
 * app was running when it was. Both, because a dismissal is about one offer.
 * Recording the offered version alone would also silence a later rollback to
 * it: dismiss B while running A, load C some day, production rolls back to B,
 * and the app running C must be offered B. A commit holds no space, so the
 * pair can't be read two ways.
 */
export function dismissalKey(running: string, offered: string): string {
  return `${running} ${offered}`;
}

/** How often an open, visible app asks for the latest version. */
export const VERSION_CHECK_INTERVAL_MS = 5 * 60 * 1000;

/** The shortest time between two checks, so a burst of foreground events asks once. */
export const VERSION_CHECK_MIN_GAP_MS = 30 * 1000;

/**
 * How long one check may take. A request that has not answered by then is
 * given up, so a check that never settles can't block every later one.
 */
export const VERSION_CHECK_TIMEOUT_MS = 10 * 1000;

/**
 * Whether enough time has passed since the last answered check to ask again.
 * Only an answer counts: a check that failed (the network is often not up yet
 * when a phone app returns to the foreground) leaves the next one due at once.
 */
export function isCheckDue(lastAnsweredAt: number | null, now: number): boolean {
  return lastAnsweredAt === null || now - lastAnsweredAt >= VERSION_CHECK_MIN_GAP_MS;
}

/** The device's record of the dismissed offer (a dismissalKey). */
export const REFRESH_DISMISSED_KEY = "potato:refresh-dismissed";
