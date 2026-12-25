import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import { clientServerBoundary } from "./lint/client-server-boundary.mjs";

const FRAMEWORK_MESSAGE =
  "src/core and src/db must not import framework or UI code (CLAUDE.md architecture rule 3).";

// Package specifiers only: never a relative path (./, ../), an absolute one, or the @/ alias.
const PACKAGE_ONLY = "^(?![./]|@/)";
// Any path segment named react or next, or starting with react- or next-.
const FRAMEWORK_SPECIFIER = `${PACKAGE_ONLY}(?:[^/]+/)*(?:react|next)(?:-[^/]*)?(?:/|$)`;
// @vercel/blob is the exception: a storage SDK, not framework code, used by the one Blob module (src/core/blob, issue 223).
const FRAMEWORK_SCOPE = "^@(?:next/|vercel/(?!blob(?:/|$)))";
const SERVER_CLIENT_ONLY = "^(?:server-only|client-only)(?:/|$)";
// One regex for import() selectors, with each slash written \u002F.
const DYNAMIC_IMPORT_BAN = [FRAMEWORK_SPECIFIER, FRAMEWORK_SCOPE, SERVER_CLIENT_ONLY]
  .join("|")
  .replaceAll("/", "\\u002F");

// The tests' in-process Postgres (src/db/test-database.ts) is for test files only (issue 249). ESLint keeps only the
// last setting of a rule for a file, so every import/no-restricted-paths block below lists this zone.
const TEST_DATABASE_ZONE = {
  target: "./**/!(*.test).{ts,tsx}",
  from: "./src/db/test-database.ts",
  message: "src/db/test-database.ts is for test files only.",
};

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Agent worktrees live under .claude/ and carry their own copies and builds.
    ".claude/**",
  ]),
  // Browser code must never reach the database packages, directly or through
  // what it imports (#250). The rule walks the import graph from each
  // "use client" file; see lint/client-server-boundary.mjs.
  {
    files: ["src/**/*.{ts,tsx}"],
    plugins: { potato: clientServerBoundary },
    rules: { "potato/no-database-in-client": "error" },
  },
  {
    files: ["**/*.{ts,tsx}"],
    rules: { "import/no-restricted-paths": ["error", { zones: [TEST_DATABASE_ZONE] }] },
  },
  // The core layer holds all app logic and stays framework-free, so the UI,
  // the API, and the future MCP can all call it (CLAUDE.md architecture rule 3).
  // src/db gets the same framework bans, since core imports it.
  // Keep these blocks last so nothing after them overrides the rules.
  {
    files: ["src/core/**", "src/db/**"],
    rules: {
      // Framework and UI packages, static imports. FRAMEWORK_SPECIFIER bans any
      // package specifier with a path segment named react or next, or starting
      // with react- or next-: react-dom, react-dom/client, next/server,
      // @tanstack/react-query, and subpath entry points of other packages such
      // as better-auth/react and better-auth/next-js (issue 160). It skips
      // relative paths and the @/ alias, so a local ./next-card is not banned.
      // FRAMEWORK_SCOPE bans every @next/* and @vercel/* package but @vercel/blob.
      "no-restricted-imports": [
        "error",
        {
          paths: ["server-only", "client-only"].map((name) => ({
            name,
            message: FRAMEWORK_MESSAGE,
          })),
          patterns: [FRAMEWORK_SPECIFIER, FRAMEWORK_SCOPE].map((regex) => ({
            regex,
            message: FRAMEWORK_MESSAGE,
          })),
        },
      ],
      "no-restricted-syntax": [
        "error",
        // The same bans for dynamic import(), which no-restricted-imports does not
        // see. A selector regex can't hold a slash, so each is written \u002F.
        // Case-insensitive, as no-restricted-imports matches by default.
        {
          selector: `ImportExpression[source.value=/${DYNAMIC_IMPORT_BAN}/i]`,
          message: FRAMEWORK_MESSAGE,
        },
        // Only literal specifiers, so the rules above can check every dynamic import.
        {
          selector: "ImportExpression:not([source.type='Literal'])",
          message: "Dynamic import() in src/core and src/db must use a string literal specifier.",
        },
      ],
    },
  },
  {
    files: ["src/core/**"],
    rules: {
      // Local code: core may import only itself, the database layer, and packages.
      // Resolved paths, so aliases (@/app/...), relative paths, next.config, and import() are covered.
      "import/no-restricted-paths": [
        "error",
        {
          zones: [
            TEST_DATABASE_ZONE,
            {
              target: "./src/core",
              from: "./",
              except: ["./src/core", "./src/db", "./node_modules"],
              message: "src/core may import only from src/core, src/db, and packages.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/db/**"],
    rules: {
      // Core imports the database layer, so the database layer gets the same
      // allowlist: itself, core (dev-guard.ts reads the dev database name from
      // src/core/auth/dev-user.ts), and packages. Without it, src/db could
      // import app code and be a back door around the core boundary.
      "import/no-restricted-paths": [
        "error",
        {
          zones: [
            TEST_DATABASE_ZONE,
            {
              target: "./src/db",
              from: "./",
              except: ["./src/db", "./src/core", "./node_modules"],
              message: "src/db may import only from src/db, src/core, and packages.",
            },
          ],
        },
      ],
    },
  },
]);

export default eslintConfig;
