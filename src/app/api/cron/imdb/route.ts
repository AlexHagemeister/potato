// Daily IMDb ratings load, invoked by Vercel Cron (vercel.json). It also
// purges long-expired tmdb_cache rows (issue 14) and deletes left-over photo
// blobs (issue 223) and keeps title_facts filled and under TMDB's six-month cap (issue 284)
// and listed titles' cached details from running out (issue 206), riding on this job
// because it already runs nightly. Thin: the auth check and the job (load, then
// purge) live in src/core.

import { isPreviewDeployment } from "@/core/auth/auth";
import { PostgresCacheStore } from "@/core/cache";
import { isAuthorizedCronRequest } from "@/core/cron-auth";
import { createPostgresRatingsLoadTarget, loadImdbRatings } from "@/core/imdb";
import { runDailyJob } from "@/core/imdb/daily-job";
import { warmAppListedDetails } from "@/core/lists/warm-details";
import { sweepLeftoverPhotos } from "@/core/photos";
import { maintainAppTitleFacts } from "@/core/title-facts";

export const runtime = "nodejs";
// Run on every invocation; never serve a cached response to the cron.
export const dynamic = "force-dynamic";
// Seconds. The Vercel Hobby maximum (with fluid compute). The database work
// of a full load measured about 14 s at worst on potato_dev. The end-to-end
// time on Vercel is not measured yet: the first production run's durationMs
// is the check (PR 19, judgment call 9).
export const maxDuration = 300;

export async function GET(request: Request) {
  // Never on a preview, right secret or not: previews share the production database (issue 320).
  if (isPreviewDeployment() || !isAuthorizedCronRequest(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return new Response("Unauthorized", { status: 401 });
  }
  const { status, body } = await runDailyJob({
    loadRatings: () => loadImdbRatings({ target: createPostgresRatingsLoadTarget() }),
    cacheStore: new PostgresCacheStore(),
    sweepPhotos: sweepLeftoverPhotos,
    maintainFacts: async (stopStartingAfterMs) => ({ ...(await maintainAppTitleFacts(stopStartingAfterMs)) }),
    warmDetails: async (stopStartingAfterMs) => ({ ...(await warmAppListedDetails(stopStartingAfterMs)) }),
    budgetMs: maxDuration * 1000,
  });
  return Response.json(body, { status });
}
