// Runs before `next build` and `next start` in the package scripts (issue 150).
// Exits 1 when a local production-mode run would reach a database other than
// potato_dev. The decision is localProductionGuardRefusal in
// src/db/local-production-guard.ts. Run it with `bun --no-env-file`: Bun's own
// env loading would read .env.development.local and see potato_dev.
//
// Usage: bun --no-env-file scripts/local-production-guard.ts <build|start>
//
// It prints nothing but the refusal, which names at most a database name.

import { localProductionGuardRefusal } from "@/db/local-production-guard";

const command = process.argv[2] ?? "build";

// Copied before anything else runs, so env files can't add Vercel markers.
const processEnv = { ...process.env };

let refusal: string | null = null;
if (!processEnv.VERCEL && !processEnv.VERCEL_ENV) {
  // Load the env files the way `next build` and `next start` do (dev = false),
  // with Next's own loader so the precedence matches exactly. Quiet: its log
  // names the files it read, and the files are none of this script's output.
  // Imported only here, so a Vercel build never loads it: @next/env comes in
  // with next (same version) and is not a direct dependency.
  const { loadEnvConfig } = await import("@next/env");
  const quiet = { info: () => {}, error: () => {} };
  const { combinedEnv } = loadEnvConfig(process.cwd(), false, quiet);
  refusal = localProductionGuardRefusal({ processEnv, resolvedEnv: combinedEnv, command });
}

if (refusal) {
  console.error(refusal);
  process.exit(1);
}
