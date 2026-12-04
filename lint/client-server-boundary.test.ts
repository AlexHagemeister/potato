import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chainToDatabase, valueImports } from "./client-server-boundary.mjs";

describe("valueImports", () => {
  test("keeps value imports and drops type-only ones", () => {
    const { specifiers } = valueImports(
      [
        'import { a } from "value-named";',
        'import b from "value-default";',
        'import "side-effect";',
        'import * as c from "namespace";',
        'import d, { type E } from "default-and-type";',
        'import type { F } from "type-clause";',
        'import { type G, type H } from "all-type-names";',
        'import { type I, j } from "mixed-names";',
        'export { k } from "re-export";',
        'export * from "re-export-all";',
        'export type { L } from "type-re-export";',
        'export { type M } from "all-type-re-export";',
        'const n = () => import("dynamic");',
        "const o = (p: string) => import(p);",
      ].join("\n"),
      "x.ts",
    );
    expect(specifiers).toEqual([
      "value-named",
      "value-default",
      "side-effect",
      "namespace",
      "default-and-type",
      "mixed-names",
      "re-export",
      "re-export-all",
      "dynamic",
    ]);
  });

  test("reads the directive from the top of the file only", () => {
    expect(valueImports('"use client";\nimport "a";', "x.tsx").directive).toBe("use client");
    expect(valueImports("'use server';", "x.ts").directive).toBe("use server");
    expect(valueImports('import "a";\n"use client";', "x.ts").directive).toBeNull();
  });
});

describe("chainToDatabase", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "boundary-"));
  const write = (file: string, text: string) => {
    const full = path.join(root, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
  };
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  write("src/db/client.ts", 'import { neon } from "@neondatabase/serverless";\nexport const db = neon;');
  write("src/db/constants.ts", 'export const MEDIA_TYPES = ["movie", "tv"] as const;');
  write("src/core/lists/sort.ts", 'import { MEDIA_TYPES } from "@/db/constants";\nexport const s = MEDIA_TYPES;');
  write("src/core/lists/reads.ts", 'import { sql } from "drizzle-orm";\nexport const r = sql;');
  write("src/core/lists/index.ts", 'export * from "./sort";\nexport { r } from "./reads";');
  write("src/core/lists/types-only.ts", 'import type { r } from "./reads";\nexport type R = typeof r;');
  write("src/app/helper.ts", 'import { s } from "@/core/lists";\nexport const h = s;');
  write("src/app/actions.ts", '"use server";\nimport { db } from "@/db/client";\nexport async function act() { return db; }');
  const from = path.join(root, "src/app/screen.tsx");

  test("finds a database package through a helper and a barrel, as in #246", () => {
    expect(chainToDatabase("./helper", from, root)).toEqual([
      "src/app/helper.ts",
      "src/core/lists/index.ts",
      "src/core/lists/reads.ts",
      "drizzle-orm",
    ]);
  });

  test("finds the database client directly", () => {
    expect(chainToDatabase("@/db/client", from, root)).toEqual(["src/db/client.ts", "@neondatabase/serverless"]);
    expect(chainToDatabase("drizzle-orm/neon-http", from, root)).toEqual(["drizzle-orm/neon-http"]);
  });

  test("finds the photo storage's server packages, and lets the Blob SDK's browser entry through", () => {
    expect(chainToDatabase("@vercel/blob", from, root)).toEqual(["@vercel/blob"]);
    expect(chainToDatabase("sharp", from, root)).toEqual(["sharp"]);
    expect(chainToDatabase("@vercel/blob/client", from, root)).toBeNull();
  });

  test("passes modules that stay clear of the database", () => {
    expect(chainToDatabase("@/core/lists/sort", from, root)).toBeNull();
    expect(chainToDatabase("@/core/lists/types-only", from, root)).toBeNull();
    expect(chainToDatabase("react", from, root)).toBeNull();
  });

  test('stops at a "use server" file', () => {
    expect(chainToDatabase("./actions", from, root)).toBeNull();
  });

  test("resolves the repo's own alias to its database client", () => {
    const screen = path.resolve(import.meta.dir, "../src/app/page.tsx");
    expect(chainToDatabase("@/db/client", screen)).toEqual(["src/db/client.ts", "@neondatabase/serverless"]);
  });
});
