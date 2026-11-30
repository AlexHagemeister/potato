import { describe, expect, test } from "bun:test";
import { RELEASE_APPROVAL, TARGETS, formatReport, parseFlagsArgs } from "./flags-kit";

const error = (args: string[]): string => {
  const parsed = parseFlagsArgs(args);
  if (parsed.ok) throw new Error(`expected a refusal for: ${args.join(" ")}`);
  return parsed.error;
};

describe("flags targets", () => {
  test("dev is potato_dev from the dev env file, prod is neondb from .env.local", () => {
    expect(TARGETS.dev).toEqual({ envFile: ".env.development.local", database: "potato_dev", label: "local dev" });
    expect(TARGETS.prod).toEqual({ envFile: ".env.local", database: "neondb", label: "PRODUCTION" });
  });

  test("the target is never guessed", () => {
    expect(error([])).toContain("dev or prod");
    expect(error(["list"])).toContain("dev or prod");
    expect(error(["production", "list"])).toContain("dev or prod");
    expect(error(["--prod", "dev"])).toContain("Unknown option");
  });
});

describe("flags commands", () => {
  test("list, grant, revoke, release, unrelease, forget", () => {
    expect(parseFlagsArgs(["dev", "list"])).toEqual({ ok: true, target: "dev", command: { kind: "list" } });
    expect(parseFlagsArgs(["prod", "list"])).toEqual({ ok: true, target: "prod", command: { kind: "list" } });
    expect(parseFlagsArgs(["dev", "grant", "test-flag", "dev-test-pr230@example.com"])).toEqual({
      ok: true,
      target: "dev",
      command: { kind: "grant", flag: "test-flag", email: "dev-test-pr230@example.com" },
    });
    expect(parseFlagsArgs(["prod", "revoke", "test-flag", "dev-test-pr230@example.com"])).toEqual({
      ok: true,
      target: "prod",
      command: { kind: "revoke", flag: "test-flag", email: "dev-test-pr230@example.com" },
    });
    for (const kind of ["release", "unrelease", "forget"] as const) {
      expect(parseFlagsArgs(["dev", kind, "test-flag"])).toEqual({
        ok: true,
        target: "dev",
        command: { kind, flag: "test-flag" },
      });
    }
  });

  test("a missing, extra, or unknown argument is refused", () => {
    expect(error(["dev"])).toBe("Give a command.");
    expect(error(["dev", "enable", "test-flag"])).toContain("Unknown command");
    expect(error(["dev", "list", "test-flag"])).toContain("Usage: list");
    expect(error(["dev", "grant", "test-flag"])).toContain("<flag> <email>");
    expect(error(["dev", "grant", "test-flag", "a@example.com", "b@example.com"])).toContain("<flag> <email>");
    expect(error(["dev", "release"])).toContain("<flag>");
    expect(error(["dev", "release", "test-flag", "extra"])).toContain("<flag>");
    expect(error(["dev", "grant", "test-flag", "a@example.com", "--everyone"])).toContain("Unknown option");
  });

  test("a malformed flag name or email is refused", () => {
    expect(error(["dev", "release", "Test_Flag"])).toContain("Bad flag name");
    expect(error(["dev", "release", "-"])).toContain("Unknown option");
    expect(error(["dev", "forget", "a".repeat(41)])).toContain("Bad flag name");
    // Swapped arguments.
    expect(error(["dev", "grant", "dev-test-pr230@example.com", "test-flag"])).toContain("Bad flag name");
    expect(error(["dev", "grant", "test-flag", "pr230"])).toContain("not an email");
  });
});

describe("releasing on production", () => {
  test("is refused without the approval option, and says who decides", () => {
    const message = error(["prod", "release", "test-flag"]);
    expect(message).toContain("Only Alex");
    expect(message).toContain(RELEASE_APPROVAL);
  });

  test("goes through with it", () => {
    expect(parseFlagsArgs(["prod", "release", "test-flag", RELEASE_APPROVAL])).toEqual({
      ok: true,
      target: "prod",
      command: { kind: "release", flag: "test-flag" },
    });
  });

  test("the option fits no other command, and dev needs none", () => {
    expect(error(["prod", "grant", "test-flag", "a@example.com", RELEASE_APPROVAL])).toContain("release only");
    expect(error(["prod", "list", RELEASE_APPROVAL])).toContain("release only");
    expect(parseFlagsArgs(["dev", "release", "test-flag"]).ok).toBe(true);
  });

  test("the package scripts name their targets", async () => {
    const { scripts } = (await Bun.file(new URL("../package.json", import.meta.url)).json()) as {
      scripts: Record<string, string>;
    };
    expect(scripts.flags).toBe("bun --no-env-file scripts/flags.ts dev");
    expect(scripts["flags:prod"]).toBe("bun --no-env-file scripts/flags.ts prod");
  });
});

describe("the early-access report", () => {
  test("says so when code has no flags", () => {
    expect(formatReport([])).toEqual(["No flags in code: nothing is in early access."]);
  });

  test("lists each flag, whether it is released, and who has it", () => {
    const lines = formatReport([
      { flag: "test-flag", inCode: true, releasedAt: null, grantedTo: ["dev-test-a@example.com", "dev-test-b@example.com"] },
      { flag: "quiet-flag", inCode: true, releasedAt: null, grantedTo: [] },
      { flag: "out-flag", inCode: true, releasedAt: new Date("2026-11-29T12:00:00Z"), grantedTo: ["dev-test-a@example.com"] },
      { flag: "gone-flag", inCode: false, releasedAt: new Date("2026-11-01T00:00:00Z"), grantedTo: ["dev-test-a@example.com"] },
    ]);
    expect(lines).toEqual([
      "test-flag: early access, 2 accounts",
      "  dev-test-a@example.com",
      "  dev-test-b@example.com",
      "quiet-flag: early access, 0 accounts",
      "out-flag: RELEASED to everyone on 2026-11-29T12:00:00.000Z (grants: 1 account)",
      "  dev-test-a@example.com",
      "",
      "Rows for names that are not flags in code (off for everyone; clear them with forget):",
      "  gone-flag: 1 grant, 1 release row",
    ]);
  });
});
