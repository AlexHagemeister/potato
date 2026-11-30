// Development-only test seam (issue 231): What's-new notes that replace the real list for a walk.
// The real list (notes.ts) holds only approved notes and starts empty, so a
// walk of the What's-new screen needs notes of its own. They come from a
// variable set on the dev server's command line, as JSON in the shape of
// notes.ts:
//
//   POTATO_DEV_WHATS_NEW_NOTES='[{"id":"dev-a","date":"2099-01-01T00:00:00Z","text":"A test note."}]' bun run dev
//
// A date in the future shows the note to every test user, whenever it was
// created. A note may name a flag from the registry, to walk both sides.
//
// It must never work in a production build, on Vercel, or against any
// database but potato_dev: the same three checks as the dev login and the
// TMDB seam (tmdb/dev-unknown-providers.ts).

import { DEV_DATABASE_NAME, databaseNameFromUrl } from "../auth/dev-user";
import { noteListProblems, type ReleaseNote } from "./notes";

/** The opt-in variable: a JSON list of notes. */
export const DEV_WHATS_NEW_NOTES_VAR = "POTATO_DEV_WHATS_NEW_NOTES";

export interface DevWhatsNewEnv {
  /**
   * The caller must pass the literal `process.env.NODE_ENV`, which Next.js
   * replaces with "production" when it builds, so a production build can't
   * turn the seam on by setting NODE_ENV at runtime.
   */
  nodeEnv: string | undefined;
  /** process.env.VERCEL_ENV. Vercel sets it on every deployment, preview included. */
  vercelEnv: string | undefined;
  /** process.env.DATABASE_URL. */
  databaseUrl: string | undefined;
  /** process.env[DEV_WHATS_NEW_NOTES_VAR]. */
  notes: string | undefined;
}

/**
 * The notes that replace the real list, or null when the seam is off. Off unless NODE_ENV is
 * 'development', VERCEL_ENV is unset, DATABASE_URL names potato_dev, and the
 * variable holds a JSON list of notes that all keep the rules in notes.ts.
 * One bad note turns the whole seam off, and `problems` says why, so a typo
 * in a walk is not mistaken for a note that didn't show.
 */
export function devWhatsNewNotes<Flag extends string>(
  env: DevWhatsNewEnv,
  flagNames: readonly Flag[],
): { notes: ReleaseNote<Flag>[] | null; problems: string[] } {
  const off = { notes: null, problems: [] };
  if (env.nodeEnv !== "development" || env.vercelEnv) return off;
  if (databaseNameFromUrl(env.databaseUrl) !== DEV_DATABASE_NAME) return off;
  if (!env.notes || env.notes.trim() === "") return off;
  let parsed: unknown;
  try {
    parsed = JSON.parse(env.notes);
  } catch {
    return { notes: null, problems: ["not valid JSON"] };
  }
  if (!Array.isArray(parsed)) return { notes: null, problems: ["must be a JSON list of notes"] };
  const problems = noteListProblems(parsed, flagNames);
  if (problems.length > 0) return { notes: null, problems };
  return { notes: parsed as ReleaseNote<Flag>[], problems: [] };
}
