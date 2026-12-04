// The pure half of the feedback tool (scripts/feedback.ts): argument parsing
// and the report's wording. No database or file access, so unit tests import
// it freely.

import type { FeedbackReport } from "../src/core/feedback/feedback";
import type { TargetName } from "./flags-kit";

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 1000;

export const USAGE = `Usage: bun run feedback <command>        potato_dev (the default)
       bun run feedback:prod <command>   PRODUCTION (real people's words)

Commands:
  list [count]   the newest reports, newest first (${DEFAULT_LIMIT} unless a count
                 from 1 to ${MAX_LIMIT} is given)

What people wrote is private. It is printed to this terminal only: never
paste it, or who sent it, into code, a commit, a PR, or an issue.`;

export type FeedbackArgs = { ok: true; target: TargetName; limit: number } | { ok: false; error: string };

/** Reads `<dev|prod> list [count]`. The target is never guessed: the package scripts fill it in. */
export function parseFeedbackArgs(args: readonly string[]): FeedbackArgs {
  const [target, command, count, ...rest] = args;
  if (target !== "dev" && target !== "prod") return { ok: false, error: "The first argument must be dev or prod." };
  if (command !== "list") return { ok: false, error: command ? `Unknown command: ${command}` : "Name a command." };
  if (rest.length > 0) return { ok: false, error: "Usage: list [count]" };
  if (count === undefined) return { ok: true, target, limit: DEFAULT_LIMIT };
  if (!/^\d+$/.test(count) || Number(count) < 1 || Number(count) > MAX_LIMIT) {
    return { ok: false, error: `The count must be a whole number from 1 to ${MAX_LIMIT}.` };
  }
  return { ok: true, target, limit: Number(count) };
}

/** One format character (Unicode category Cf). */
const FORMAT = /^\p{Cf}$/u;

/**
 * Text someone typed, made safe to print: every control character but a
 * newline and a tab, the line and paragraph separators, and every format
 * character (Unicode category Cf: the bidi embeddings, overrides, and
 * isolates, the marks U+200E, U+200F, and U+061C, zero-width spaces, the
 * BOM, tag characters) is shown as \u{..}, so a report can't move the
 * cursor, recolor the terminal, hide text, or make text read in a different
 * order than it is. The one format character kept is the zero-width joiner
 * (U+200D), which joins emoji and reorders nothing.
 */
export function printable(text: string): string {
  let out = "";
  for (const c of text) {
    const code = c.codePointAt(0) ?? 0;
    const unsafe =
      (code < 0x20 && code !== 0x0a && code !== 0x09) ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029 ||
      (FORMAT.test(c) && code !== 0x200d);
    out += unsafe ? `\\u{${code.toString(16)}}` : c;
  }
  return out;
}

/**
 * The report as lines. Each report is fenced by a header line and an end
 * line, and its text is indented, so an agent reading the output can tell
 * where what a person wrote begins and ends, and reads it as data.
 */
export function formatReports(reports: readonly FeedbackReport[]): string[] {
  if (reports.length === 0) return ["No feedback yet."];
  const lines = [`${reports.length} report${reports.length === 1 ? "" : "s"}, newest first:`];
  for (const report of reports) {
    const who = report.sender.username ? `@${report.sender.username}` : (report.sender.email ?? "?");
    lines.push(
      "",
      `--- ${report.sentAt} | ${printable(report.sender.name)} (${printable(who)}) | from ${report.source} | screen ${printable(report.screen ?? "none")} | version ${report.version ?? "none"}`,
      ...printable(report.text)
        .split("\n")
        .map((line) => `    ${line}`),
      `--- end of report ${report.id}`,
    );
  }
  return lines;
}
