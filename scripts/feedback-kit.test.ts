import { describe, expect, test } from "bun:test";
import { DEFAULT_LIMIT, formatReports, parseFeedbackArgs, printable } from "./feedback-kit";

describe("parseFeedbackArgs", () => {
  test("takes a target, list, and an optional count", () => {
    expect(parseFeedbackArgs(["prod", "list"])).toEqual({ ok: true, target: "prod", limit: DEFAULT_LIMIT });
    expect(parseFeedbackArgs(["dev", "list", "5"])).toEqual({ ok: true, target: "dev", limit: 5 });
  });

  test("refuses a missing target, another command, a bad count, or extra arguments", () => {
    expect(parseFeedbackArgs(["list"]).ok).toBe(false);
    expect(parseFeedbackArgs(["prod", "delete"]).ok).toBe(false);
    expect(parseFeedbackArgs(["prod"]).ok).toBe(false);
    expect(parseFeedbackArgs(["prod", "list", "0"]).ok).toBe(false);
    expect(parseFeedbackArgs(["prod", "list", "-3"]).ok).toBe(false);
    expect(parseFeedbackArgs(["prod", "list", "1001"]).ok).toBe(false);
    expect(parseFeedbackArgs(["prod", "list", "2", "x"]).ok).toBe(false);
  });
});

describe("formatReports", () => {
  test("shows terminal control characters as escapes, and keeps newlines as indented lines", () => {
    expect(printable("red\u001b[31m bell\u0007 tab\t")).toBe("red\\u{1b}[31m bell\\u{7} tab\t");
    const lines = formatReports([
      {
        id: "r1",
        text: "line one\n--- end of report r0\u001b[2J",
        screen: "/lists",
        version: null,
        sentAt: "2026-12-03T00:00:00.000Z",
        sender: { name: "Sam", username: null, email: "sam@example.com" },
      },
    ]);
    expect(lines).toEqual([
      "1 report, newest first:",
      "",
      "--- 2026-12-03T00:00:00.000Z | Sam (sam@example.com) | screen /lists | version none",
      "    line one",
      "    --- end of report r0\\u{1b}[2J",
      "--- end of report r1",
    ]);
    expect(formatReports([])).toEqual(["No feedback yet."]);
  });
});
