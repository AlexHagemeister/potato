// The app's TMDB client: the one instance the app uses, wired here so the
// client itself (client.ts) stays free of app wiring and dev scaffolding.

import { AsyncLocalStorage } from "node:async_hooks";
import { PostgresCacheStore } from "../cache/postgres-cache-store";
import { createTmdbClientFromEnv, type DeferWrite, type TmdbClient } from "./client";
import { PostgresTitleFactsStore } from "./postgres-facts-store";
import { DEV_UNKNOWN_PROVIDERS_VAR, devUnknownProviderTitles, withUnknownProviders } from "./dev-unknown-providers";

let appClient: TmdbClient | undefined;

/** The deferrer for the work in progress, set by withDeferredCacheWrites. */
const deferrers = new AsyncLocalStorage<DeferWrite>();

/**
 * Runs `work` with `defer` running the app client's cache writes made during it (issue 291): the deck route hands it
 * Next's after(), so a cold deal answers before its writes land. Everywhere else a write is awaited where it happens.
 * The client is one instance for the whole process, so the deferrer is the request's, not the client's.
 */
export function withDeferredCacheWrites<T>(defer: DeferWrite, work: () => Promise<T>): Promise<T> {
  return deferrers.run(defer, work);
}

const deferWrite: DeferWrite = (write) => {
  const defer = deferrers.getStore();
  return defer ? defer(write) : write();
};

/**
 * The app's TMDB client: environment token, Postgres cache (tmdb_cache), titles' facts in title_facts.
 * Created on first use. In a local dev run only, the dev seam can make chosen
 * titles' availability unknown (dev-unknown-providers.ts).
 */
export function getTmdb(): TmdbClient {
  appClient ??= createAppClient();
  return appClient;
}

function createAppClient(): TmdbClient {
  const cache = new PostgresCacheStore();
  const unknownTitles = devUnknownProviderTitles({
    // Literal member access on purpose: Next.js replaces process.env.NODE_ENV
    // with "production" in `next build` output, so the seam can't be turned on there.
    nodeEnv: process.env.NODE_ENV,
    vercelEnv: process.env.VERCEL_ENV,
    databaseUrl: process.env.DATABASE_URL,
    titles: process.env[DEV_UNKNOWN_PROVIDERS_VAR],
  });
  const facts = new PostgresTitleFactsStore();
  if (!unknownTitles) return createTmdbClientFromEnv(cache, undefined, facts, deferWrite);
  console.warn(`${DEV_UNKNOWN_PROVIDERS_VAR}: streaming availability is unknown for ${[...unknownTitles].join(", ")} (dev only)`);
  const seam = withUnknownProviders(unknownTitles, cache, (input, init) => fetch(input, init));
  return createTmdbClientFromEnv(seam.cache, seam.fetch, facts, deferWrite);
}
