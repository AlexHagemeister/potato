import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LOCAL_PRODUCTION_OVERRIDE,
  localProductionGuardRefusal,
  type LocalProductionGuardEnv,
} from "./local-production-guard";

// Fake URLs only. Nothing here connects to anything.
const DEV_URL = "postgresql://u:secret-pw@host.example/potato_dev?sslmode=require";
const PROD_URL = "postgresql://u:secret-pw@host.example/neondb?sslmode=require";

/** A local production-mode run pointed at production: the case that refuses. */
const wrong: LocalProductionGuardEnv = {
  processEnv: {},
  resolvedEnv: { DATABASE_URL: PROD_URL, DATABASE_URL_UNPOOLED: PROD_URL },
  command: "build",
};

describe("localProductionGuardRefusal", () => {
  test("refuses a local run whose database is production", () => {
    expect(localProductionGuardRefusal(wrong)).toBeString();
  });

  test("refuses when either database variable is not potato_dev", () => {
    const pooled = localProductionGuardRefusal({
      ...wrong,
      resolvedEnv: { DATABASE_URL: PROD_URL, DATABASE_URL_UNPOOLED: DEV_URL },
    });
    expect(pooled).toContain("DATABASE_URL names");
    const unpooled = localProductionGuardRefusal({
      ...wrong,
      resolvedEnv: { DATABASE_URL: DEV_URL, DATABASE_URL_UNPOOLED: PROD_URL },
    });
    expect(unpooled).toContain("DATABASE_URL_UNPOOLED names");
    const onlyUnpooled = localProductionGuardRefusal({ ...wrong, resolvedEnv: { DATABASE_URL_UNPOOLED: PROD_URL } });
    expect(onlyUnpooled).toContain("DATABASE_URL_UNPOOLED names");
  });

  test("allows a local run against potato_dev", () => {
    expect(
      localProductionGuardRefusal({ ...wrong, resolvedEnv: { DATABASE_URL: DEV_URL, DATABASE_URL_UNPOOLED: DEV_URL } }),
    ).toBeNull();
    expect(localProductionGuardRefusal({ ...wrong, resolvedEnv: { DATABASE_URL: DEV_URL } })).toBeNull();
  });

  test("allows a run with no database URL at all (CI)", () => {
    for (const resolvedEnv of [{}, { DATABASE_URL: "" }, { DATABASE_URL: "", DATABASE_URL_UNPOOLED: "" }]) {
      expect(localProductionGuardRefusal({ ...wrong, resolvedEnv })).toBeNull();
    }
  });

  test("never fires on Vercel: either marker in the real process environment passes", () => {
    for (const processEnv of [
      { VERCEL: "1" },
      { VERCEL_ENV: "production" },
      { VERCEL_ENV: "preview" },
      { VERCEL_ENV: "development" },
      { VERCEL: "1", VERCEL_ENV: "production" },
    ]) {
      for (const url of [PROD_URL, DEV_URL, "not a url", ""]) {
        expect(
          localProductionGuardRefusal({ ...wrong, processEnv, resolvedEnv: { DATABASE_URL: url } }),
        ).toBeNull();
      }
    }
  });

  test("a Vercel marker that comes only from an env file does not switch it off", () => {
    const resolvedEnv = { ...wrong.resolvedEnv, VERCEL: "1", VERCEL_ENV: "development" };
    expect(localProductionGuardRefusal({ ...wrong, resolvedEnv })).toBeString();
  });

  test("an empty Vercel marker does not count", () => {
    expect(localProductionGuardRefusal({ ...wrong, processEnv: { VERCEL: "", VERCEL_ENV: "" } })).toBeString();
  });

  test("the override passes only as exactly 1, and only from the process environment", () => {
    expect(localProductionGuardRefusal({ ...wrong, processEnv: { [LOCAL_PRODUCTION_OVERRIDE]: "1" } })).toBeNull();
    for (const value of ["0", "", "true", "yes", " 1", "1 "]) {
      expect(
        localProductionGuardRefusal({ ...wrong, processEnv: { [LOCAL_PRODUCTION_OVERRIDE]: value } }),
      ).toBeString();
    }
    const fromFile = { ...wrong.resolvedEnv, [LOCAL_PRODUCTION_OVERRIDE]: "1" };
    expect(localProductionGuardRefusal({ ...wrong, resolvedEnv: fromFile })).toBeString();
  });

  test("does not depend on NODE_ENV", () => {
    for (const NODE_ENV of ["production", "development", "test", undefined]) {
      expect(localProductionGuardRefusal({ ...wrong, processEnv: { NODE_ENV } })).toBeString();
    }
  });

  test("only the exact name potato_dev passes", () => {
    for (const name of ["potato_dev2", "potato", "POTATO_DEV", "potato_dev/x", "neondb"]) {
      const url = `postgresql://u:p@host.example/${name}`;
      expect(localProductionGuardRefusal({ ...wrong, resolvedEnv: { DATABASE_URL: url } })).toBeString();
    }
  });

  test("a URL it can't read a database name from is refused", () => {
    for (const url of ["not a url", "postgresql://u:p@host.example/"]) {
      expect(localProductionGuardRefusal({ ...wrong, resolvedEnv: { DATABASE_URL: url } })).toContain('"(none)"');
    }
  });

  test("the message names the command, the database, the variable, and both ways out", () => {
    const message = localProductionGuardRefusal({ ...wrong, command: "start" })!;
    expect(message).toContain("next start");
    expect(message).toContain('"neondb"');
    expect(message).toContain('"potato_dev"');
    expect(message).toContain("DATABASE_URL names");
    expect(message).toContain("copy .env.development.local to .env.production.local");
    expect(message).toContain(`${LOCAL_PRODUCTION_OVERRIDE}=1`);
  });

  test("the message never carries the URL, its host, or its password", () => {
    const urls = [
      PROD_URL,
      "postgresql:u:secret-pw@host.example/neondb",
      "postgresql:secret-pw",
      "postgresql://u:p@other.example/secret-pw%40host.example",
      "u:secret-pw@host.example/neondb",
    ];
    for (const url of urls) {
      const message = localProductionGuardRefusal({ ...wrong, resolvedEnv: { DATABASE_URL: url } })!;
      expect(message).toBeString();
      expect(message).not.toContain("secret-pw");
      expect(message).not.toContain("host.example");
      expect(message).not.toContain("postgresql:");
      expect(message).not.toContain("@");
    }
  });
});

// The runner script, end to end against a temporary directory of fake env
// files. It loads them with Next's own loader, so this checks the file
// precedence `next build` and `next start` use.
describe("scripts/local-production-guard.ts", () => {
  const script = join(import.meta.dir, "..", "..", "scripts", "local-production-guard.ts");

  function run(files: Record<string, string>, extraEnv: Record<string, string> = {}) {
    const dir = mkdtempSync(join(tmpdir(), "local-production-guard-"));
    try {
      for (const [name, contents] of Object.entries(files)) writeFileSync(join(dir, name), contents);
      // A clean environment: only PATH and HOME from this one, so neither the
      // test runner's env nor a real env file can reach the child.
      const env: Record<string, string> = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...extraEnv };
      const result = Bun.spawnSync(["bun", "--no-env-file", script, "build"], { cwd: dir, env });
      return { code: result.exitCode, stderr: result.stderr.toString(), stdout: result.stdout.toString() };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  test("refuses when .env.local names production, and prints no secret", () => {
    const result = run({ ".env.local": `DATABASE_URL=${PROD_URL}\n` });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('"neondb"');
    expect(result.stderr + result.stdout).not.toContain("secret-pw");
    expect(result.stderr + result.stdout).not.toContain("host.example");
  });

  test("ignores .env.development.local, as next build does", () => {
    const result = run({
      ".env.local": `DATABASE_URL=${PROD_URL}\n`,
      ".env.development.local": `DATABASE_URL=${DEV_URL}\n`,
    });
    expect(result.code).toBe(1);
  });

  test("passes when .env.production.local points at potato_dev", () => {
    const result = run({
      ".env.local": `DATABASE_URL=${PROD_URL}\nDATABASE_URL_UNPOOLED=${PROD_URL}\n`,
      ".env.production.local": `DATABASE_URL=${DEV_URL}\nDATABASE_URL_UNPOOLED=${DEV_URL}\n`,
    });
    expect(result.code).toBe(0);
    expect(result.stdout + result.stderr).toBe("");
  });

  test("passes with no env files (CI)", () => {
    expect(run({}).code).toBe(0);
  });

  test("passes on Vercel, and a VERCEL from an env file does not count", () => {
    expect(run({ ".env.local": `DATABASE_URL=${PROD_URL}\n` }, { VERCEL: "1" }).code).toBe(0);
    expect(run({ ".env.local": `DATABASE_URL=${PROD_URL}\nVERCEL=1\nVERCEL_ENV=development\n` }).code).toBe(1);
  });

  test("the process environment wins over the files, as in Next", () => {
    expect(run({ ".env.local": `DATABASE_URL=${PROD_URL}\n` }, { DATABASE_URL: DEV_URL }).code).toBe(0);
    expect(run({ ".env.local": `DATABASE_URL=${DEV_URL}\n` }, { DATABASE_URL: PROD_URL }).code).toBe(1);
  });

  test("the override lets it through", () => {
    const result = run({ ".env.local": `DATABASE_URL=${PROD_URL}\n` }, { [LOCAL_PRODUCTION_OVERRIDE]: "1" });
    expect(result.code).toBe(0);
  });
});
