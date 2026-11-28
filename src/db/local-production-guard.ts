// The local production guard (issue 150). `next build` and `next start` load
// `.env.production.local` and `.env.local`, never `.env.development.local`,
// and `.env.local` points at the production database. So on a laptop,
// `bun run build` then `bun run start` would serve localhost against real
// users' rows. The dev guard (dev-guard.ts) can't catch this: it keys on
// NODE_ENV "development", and these commands run in production mode.
//
// The guard runs from the `build` and `start` package scripts
// (scripts/local-production-guard.ts), before Next starts, never from the
// database client. That placement is the safety: a check that misjudges a
// Vercel deployment at request time takes the app down, while one that
// misjudges a Vercel build only fails that deploy and the last one keeps
// serving. Vercel never runs `next start`.
//
// It passes when the real process environment carries a Vercel marker
// (VERCEL or VERCEL_ENV), when no database URL resolves (CI), when every
// URL names potato_dev, or when the override is set. Pure: no database or
// environment access.
//
// Known holes, left open on purpose: a local shell that exports VERCEL or
// VERCEL_ENV (as `vercel build` and `vercel dev` do) is not guarded, and
// running `next build` or `next start` directly skips the package scripts.

import { DEV_DATABASE_NAME, databaseNameFromUrl } from "@/core/auth/dev-user";
import { printableDatabaseName } from "./dev-guard";

/** Set to exactly "1" to let a local production-mode run use any database. */
export const LOCAL_PRODUCTION_OVERRIDE = "POTATO_ALLOW_LOCAL_PRODUCTION_DATABASE";

/** The database variables the app reads (src/db/client.ts). */
export const DATABASE_VARIABLES = ["DATABASE_URL", "DATABASE_URL_UNPOOLED"] as const;

export interface LocalProductionGuardEnv {
  /**
   * The real process environment, read before any env file is loaded. Only
   * its Vercel markers and the override count. An env file that sets VERCEL
   * (as `vercel env pull` can) must not switch the guard off.
   */
  processEnv: Readonly<Record<string, string | undefined>>;
  /**
   * The environment as `next build` and `next start` resolve it: the process
   * environment over `.env.production.local`, `.env.local`,
   * `.env.production`, and `.env`.
   */
  resolvedEnv: Readonly<Record<string, string | undefined>>;
  /** "build" or "start", for the message. */
  command: string;
}

/**
 * Null when the command may run, otherwise the reason to refuse it. The
 * message never holds a URL or any part of it but a plainly shaped database
 * name, since the URL holds the password.
 */
export function localProductionGuardRefusal(env: LocalProductionGuardEnv): string | null {
  if (env.processEnv.VERCEL || env.processEnv.VERCEL_ENV) return null;
  if (env.processEnv[LOCAL_PRODUCTION_OVERRIDE] === "1") return null;
  for (const variable of DATABASE_VARIABLES) {
    const url = env.resolvedEnv[variable];
    if (!url) continue;
    const name = databaseNameFromUrl(url);
    if (name === DEV_DATABASE_NAME) continue;
    return (
      `Refusing to run a local \`next ${env.command}\`: in production mode ${variable} names the database ` +
      `"${printableDatabaseName(url, name)}", not "${DEV_DATABASE_NAME}". Next loads .env.local here, ` +
      "not .env.development.local, and .env.local points at production, where real users' lists live. " +
      `To build or serve against ${DEV_DATABASE_NAME}, copy .env.development.local to .env.production.local ` +
      "in this checkout (it is gitignored), and delete it when done. To use this database on purpose, " +
      `rerun with ${LOCAL_PRODUCTION_OVERRIDE}=1.`
    );
  }
  return null;
}
