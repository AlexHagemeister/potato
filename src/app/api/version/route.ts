import { deployedVersion } from "@/core/version/refresh";

// Reports which commit this deployment runs, so a deploy can be proven live,
// and so an app left open can tell that a new version went out (the refresh
// prompt, issue 231).
//
// Dynamic so the values come from the running deployment, not a build-time
// snapshot, and never stored by the browser or a cache in between: a cached
// answer would keep saying the old version, and the prompt would never show.
export const dynamic = "force-dynamic";

// An empty value (a blank line in a local .env file) reads as null, like a missing one.
export function GET() {
  return Response.json(
    {
      sha: deployedVersion(process.env),
      env: process.env.VERCEL_ENV || null,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
