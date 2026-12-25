// The app's TMDB client: the one instance the app uses, wired here so the
// client itself (client.ts) stays free of app wiring and dev scaffolding.

import { AsyncLocalStorage } from "node:async_hooks";
import { PostgresCacheStore } from "../cache/postgres-cache-store";
import { createTmdbClientFromEnv, type DeferWrite, type RefreshKind, type TmdbClient } from "./client";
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

/** The refresh deferrer for the work in progress, set by withDeferredRefresh. */
const refreshDeferrers = new AsyncLocalStorage<{ defer: DeferWrite; kinds: readonly RefreshKind[] }>();

/**
 * Runs `work` with lookupTitles answering from expired copies and `defer` running their refresh (issue 359): the
 * reads of the user's own lists, a friend's lists, and Watch together (issue 361) hand it Next's after(), so a list
 * opened after a week away shows at once. Only that refresh is deferred. A title with no copy is still fetched and
 * written before lookupTitles answers, since the lists read it back in the same request (attachProviderIds).
 *
 * `kinds` says which expired copies may answer. The Lists tab adds "providers", so its "on my services" filter answers
 * from where titles streamed up to three days ago (issue 206, LISTS_PROVIDERS_MAX_AGE_MS). Nothing else does.
 *
 * The refreshes run one after another, because after() starts its callbacks all at once and the three lists are three
 * lookups (six under the services filter): together they stay within one lookup's fan-out (TMDB_FANOUT_CONCURRENCY).
 */
export function withDeferredRefresh<T>(
  defer: DeferWrite,
  work: () => Promise<T>,
  kinds: readonly RefreshKind[] = ["details"],
): Promise<T> {
  let last = Promise.resolve();
  return refreshDeferrers.run({ defer: (refresh) => defer(() => (last = last.then(refresh))), kinds }, work);
}

/** The app client's deferRefresh option. Exported for the tests. */
export const currentRefreshDeferrer = (kind: RefreshKind): DeferWrite | undefined => {
  const scope = refreshDeferrers.getStore();
  return scope?.kinds.includes(kind) ? scope.defer : undefined;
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
  if (!unknownTitles) return createTmdbClientFromEnv(cache, undefined, facts, deferWrite, currentRefreshDeferrer);
  console.warn(`${DEV_UNKNOWN_PROVIDERS_VAR}: streaming availability is unknown for ${[...unknownTitles].join(", ")} (dev only)`);
  const seam = withUnknownProviders(unknownTitles, cache, (input, init) => fetch(input, init));
  return createTmdbClientFromEnv(seam.cache, seam.fetch, facts, deferWrite, currentRefreshDeferrer);
}
