function Nothing() {
  return null;
}

/**
 * For a part of a screen loaded as a file of its own (`next/dynamic`): when
 * the browser fails to fetch that file (a network blip, a deploy that removed
 * it), the part shows nothing instead of throwing. A throw there reaches the
 * nearest error boundary, and for a part of the shell that is the whole app:
 * no deck, no tab bar (VISION invariant 8). Use it on the import:
 *
 *   dynamic(() => import("./part").catch(orNothing()))
 *
 * `onFail` runs once, when the fetch fails, for whatever waits on the part.
 */
export function orNothing(onFail?: () => void) {
  return (error: unknown): { default: typeof Nothing } => {
    console.error("a part of the screen could not load:", error);
    onFail?.();
    return { default: Nothing };
  };
}
