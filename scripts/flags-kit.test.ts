import { describe, expect, test } from "bun:test";
import { RELEASE_APPROVAL, TARGETS, formatReport, parseFlagsArgs, staleRegistryRefusal } from "./flags-kit";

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
    expect(error(["--prod", "dev", "list"])).toContain("dev or prod");
    expect(error(["dev", "prod", "list"])).toContain("Unknown command: prod");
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
    for (const kind of ["check-name", "release", "unrelease", "forget"] as const) {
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
    // A mistyped or made-up option is an extra argument, never silently dropped.
    expect(error(["dev", "grant", "test-flag", "a@example.com", "--everyone"])).toContain("<flag> <email>");
    expect(error(["prod", "release", "test-flag", "--alex-aproved"])).toContain("<flag>");
    expect(error(["dev", "list", "--"])).toContain("Usage: list");
  });

  test("a malformed flag name or email is refused", () => {
    expect(error(["dev", "release", "Test_Flag"])).toContain("Bad flag name");
    expect(error(["dev", "release", "-"])).toContain("Bad flag name");
    expect(error(["dev", "check-name", "--force"])).toContain("Bad flag name");
    expect(error(["dev", "forget", "a".repeat(41)])).toContain("Bad flag name");
    // Swapped arguments.
    expect(error(["dev", "grant", "dev-test-pr230@example.com", "test-flag"])).toContain("Bad flag name");
    expect(error(["dev", "grant", "test-flag", "pr230"])).toContain("not an email");
  });

  test("an argument that starts with a dash is still an argument", () => {
    expect(parseFlagsArgs(["dev", "grant", "test-flag", "-dev-test-pr230@example.com"])).toEqual({
      ok: true,
      target: "dev",
      command: { kind: "grant", flag: "test-flag", email: "-dev-test-pr230@example.com" },
    });
  });
});

describe("releasing on production, and taking a release back", () => {
  test("each is refused without the approval option, and says who decides", () => {
    for (const kind of ["release", "unrelease"]) {
      const message = error(["prod", kind, "test-flag"]);
      expect(message).toContain("Only Alex");
      expect(message).toContain(RELEASE_APPROVAL);
    }
    expect(error(["prod", "release", "test-flag"])).toContain("on for every real account");
    expect(error(["prod", "unrelease", "test-flag"])).toContain("hides");
  });

  test("each goes through with it, wherever the option sits", () => {
    for (const kind of ["release", "unrelease"] as const) {
      const expected = { ok: true, target: "prod", command: { kind, flag: "test-flag" } } as const;
      expect(parseFlagsArgs(["prod", kind, "test-flag", RELEASE_APPROVAL])).toEqual(expected);
      expect(parseFlagsArgs([RELEASE_APPROVAL, "prod", kind, "test-flag"])).toEqual(expected);
    }
  });

  test("the option fits no other command, and dev needs none", () => {
    expect(error(["prod", "grant", "test-flag", "a@example.com", RELEASE_APPROVAL])).toContain("release and unrelease only");
    expect(error(["prod", "list", RELEASE_APPROVAL])).toContain("release and unrelease only");
    expect(error(["prod", "forget", "test-flag", RELEASE_APPROVAL])).toContain("release and unrelease only");
    expect(parseFlagsArgs(["dev", "release", "test-flag"]).ok).toBe(true);
    expect(parseFlagsArgs(["dev", "unrelease", "test-flag"]).ok).toBe(true);
  });

  test("the package scripts name their targets", async () => {
    const { scripts } = (await Bun.file(new URL("../package.json", import.meta.url)).json()) as {
      scripts: Record<string, string>;
    };
    expect(scripts.flags).toBe("bun --no-env-file scripts/flags.ts dev");
    expect(scripts["flags:prod"]).toBe("bun --no-env-file scripts/flags.ts prod");
  });
});

describe("forgetting on production", () => {
  const registry = 'export const FEATURE_FLAGS = ["test-flag"] as const;\n';

  test("runs when this checkout's registry file is the one on origin/main", () => {
    expect(staleRegistryRefusal(registry, registry)).toBeNull();
    expect(staleRegistryRefusal(registry, registry.replace(/\n/g, "\r\n") + "\n")).toBeNull();
  });

  test("is refused from a checkout whose flag list differs: one cut before the flag was added", () => {
    const before = "export const FEATURE_FLAGS = [] as const;\n";
    expect(staleRegistryRefusal(before, registry)).toContain("differs from origin/main");
    expect(staleRegistryRefusal(registry, before)).toContain("differs from origin/main");
  });

  test("is refused when origin/main can't be read", () => {
    expect(staleRegistryRefusal(registry, null)).toContain("could not read");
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
      "WARNING: rows exist for names that are not flags in code. They are off for everyone now, but a flag",
      "added under one of these names would start with these grants and releases. Do not reuse a name",
      "listed here. Clear each with forget once main no longer names it:",
      "  gone-flag: 1 grant, 1 release row",
    ]);
  });

  test("never says a permission is released, even with a release row", () => {
    const lines = formatReport([{ flag: "feedback-inbox", inCode: true, releasedAt: new Date("2026-12-01T00:00:00Z"), grantedTo: [] }]);
    expect(lines[0]).toBe("feedback-inbox: early access, 0 accounts");
    expect(lines[1]).toContain("WARNING: a release row exists");
    expect(lines).toHaveLength(2);
  });
});
