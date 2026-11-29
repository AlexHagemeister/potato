// Which rows' statuses Search reads (search-screen.tsx), kept apart so the rule has a unit test.

/**
 * The keys of the rows to read, in the rows' order. `recheck`: rows kept for Back, all read once. `changed`: titles
 * whose write settled since the rows were read (titlesChangedSince); null when the log can't say, which the screen
 * handles by searching again, so nothing is read here. `again`: titles asked to be read once more a few seconds after
 * a write settled (titlesToReadAgainSince, issue 197); null when that log can't say, so every row is read once more.
 */
export function rowsToRead(
  keys: readonly string[],
  read: { recheck: boolean; changed: ReadonlySet<string> | null; again: ReadonlySet<string> | null },
): string[] {
  const { recheck, changed, again } = read;
  if (!recheck && !changed) return [];
  return keys.filter((k) => recheck || changed!.has(k) || again === null || again.has(k));
}
