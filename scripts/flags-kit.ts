// The pure half of the flags tool (scripts/flags.ts): the two targets,
// argument parsing, and the report's wording. No database or file access, so
// unit tests import it freely.

import { FLAG_NAME_PATTERN } from "../src/core/flags/registry";
import type { FlagReport } from "../src/core/flags/admin";

/**
 * The two databases the tool can reach, as scripts/migrate.ts names them.
 * Each reads exactly one env file and refuses any database but its own.
 */
export const TARGETS = {
  dev: { envFile: ".env.development.local", database: "potato_dev", label: "local dev" },
  prod: { envFile: ".env.local", database: "neondb", label: "PRODUCTION" },
} as const;
export type TargetName = keyof typeof TARGETS;

/** The option a production release needs. It stands for Alex having said to release this flag. */
export const RELEASE_APPROVAL = "--alex-approved";

export const USAGE = `Usage: bun run flags <command>        potato_dev (the default)
       bun run flags:prod <command>   PRODUCTION (real accounts)

Commands:
  list                    what's in early access: each flag, whether it is
                          released, and the accounts that have it
  grant <flag> <email>    turn the flag on for one account
  revoke <flag> <email>   take that account's grant away
  release <flag>          turn the flag on for every account. Only on Alex's
                          word. On production it needs ${RELEASE_APPROVAL}
  unrelease <flag>        take a release back (grants are untouched)
  forget <flag>           delete every row for a flag removed from code

<flag> is a name in src/core/flags/registry.ts. <email> is the account's exact
sign-in email. It is read from the command line and written nowhere: never
put a real account's email in code, a commit, a PR, or an issue.`;

export type FlagsCommand =
  | { kind: "list" }
  | { kind: "grant" | "revoke"; flag: string; email: string }
  | { kind: "release" | "unrelease" | "forget"; flag: string };

export type ParseResult =
  | { ok: true; target: TargetName; command: FlagsCommand }
  | { ok: false; error: string };

const bad = (error: string): ParseResult => ({ ok: false, error });

/**
 * Reads `<dev|prod> <command> [arguments]`. The target comes first and is
 * never guessed: the package scripts fill it in (`flags` gives dev,
 * `flags:prod` gives prod), so reaching production takes a different command,
 * not a missing argument.
 */
export function parseFlagsArgs(args: readonly string[]): ParseResult {
  const options = args.filter((a) => a.startsWith("-"));
  const [target, kind, ...rest] = args.filter((a) => !a.startsWith("-"));
  if (target !== "dev" && target !== "prod") return bad("The first argument must be dev or prod.");

  const unknown = options.filter((o) => o !== RELEASE_APPROVAL);
  if (unknown.length > 0) return bad(`Unknown option: ${unknown.join(", ")}`);
  const approved = options.includes(RELEASE_APPROVAL);
  if (approved && kind !== "release") return bad(`${RELEASE_APPROVAL} goes with release only.`);

  const wants = (count: number, shape: string): string | null =>
    rest.length === count ? null : `Usage: ${kind} ${shape}`.trimEnd();
  const flagProblem = (flag: string): string | null =>
    FLAG_NAME_PATTERN.test(flag)
      ? null
      : `Bad flag name "${flag}": lowercase letters, digits, and inner dashes, at most 40 characters.`;

  switch (kind) {
    case undefined:
      return bad("Give a command.");
    case "list": {
      const problem = wants(0, "");
      return problem ? bad(problem) : { ok: true, target, command: { kind } };
    }
    case "grant":
    case "revoke": {
      const problem = wants(2, "<flag> <email>");
      if (problem) return bad(problem);
      const [flag, email] = rest;
      const nameProblem = flagProblem(flag);
      if (nameProblem) return bad(nameProblem);
      // A light shape check, to catch swapped arguments. The real check is that an account has this email.
      if (!/^[^\s@]+@[^\s@]+$/.test(email)) return bad(`"${email}" is not an email address.`);
      return { ok: true, target, command: { kind, flag, email } };
    }
    case "release":
    case "unrelease":
    case "forget": {
      const problem = wants(1, "<flag>");
      if (problem) return bad(problem);
      const [flag] = rest;
      const nameProblem = flagProblem(flag);
      if (nameProblem) return bad(nameProblem);
      if (kind === "release" && target === "prod" && !approved) {
        return bad(
          `Releasing on production turns "${flag}" on for every real account. Only Alex decides that ` +
            `(CLAUDE.md, "Feature flags"). If he has said to release this flag, run it again with ${RELEASE_APPROVAL}.`,
        );
      }
      return { ok: true, target, command: { kind, flag } };
    }
    default:
      return bad(`Unknown command: ${kind}`);
  }
}

/** The early-access report as terminal lines. */
export function formatReport(report: readonly FlagReport[]): string[] {
  const lines: string[] = [];
  const inCode = report.filter((r) => r.inCode);
  if (inCode.length === 0) lines.push("No flags in code: nothing is in early access.");
  for (const r of inCode) {
    const people = r.grantedTo.length === 1 ? "1 account" : `${r.grantedTo.length} accounts`;
    lines.push(
      r.releasedAt
        ? `${r.flag}: RELEASED to everyone on ${r.releasedAt.toISOString()} (grants: ${people})`
        : `${r.flag}: early access, ${people}`,
    );
    for (const email of r.grantedTo) lines.push(`  ${email}`);
  }
  const leftover = report.filter((r) => !r.inCode);
  if (leftover.length > 0) {
    lines.push("", "Rows for names that are not flags in code (off for everyone; clear them with forget):");
    for (const r of leftover) {
      const people = r.grantedTo.length === 1 ? "1 grant" : `${r.grantedTo.length} grants`;
      lines.push(`  ${r.flag}: ${people}${r.releasedAt ? ", 1 release row" : ""}`);
    }
  }
  return lines;
}
