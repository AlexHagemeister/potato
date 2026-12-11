// Every flagged route file answers every method through requestFlags.route (issue 262). A method exported any
// other way would answer a flag-off caller 405, or 204 with an Allow header on OPTIONS, where a path that never existed
// answers 404 (or, on Vercel, 204 with no Allow header on OPTIONS),
// and so tell them that the route exists.

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const APP = join(import.meta.dir, "..");

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return routeFiles(path);
    return /^route\.(ts|tsx|js)$/.test(entry.name) ? [path] : [];
  });
}

/** A route file is flagged when it asks requestFlags anything, or maps core's feature_off. */
const flagged = routeFiles(APP).filter((path) => /requestFlags|feature_off/.test(readFileSync(path, "utf8")));

const METHOD = "(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)";

describe("flagged route files", () => {
  test("there are some (the scan finds them)", () => {
    expect(flagged.length).toBeGreaterThan(0);
  });

  test.each(flagged.map((path) => [relative(APP, path), path]))("%s exports its methods through requestFlags.route", (_, path) => {
    const source = readFileSync(path, "utf8");
    expect(source).toMatch(/export const \{ GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS \} = requestFlags\.route\(/);
    expect(source).not.toMatch(new RegExp(`export (async )?function ${METHOD}\\b`));
    expect(source).not.toMatch(new RegExp(`export const ${METHOD}\\b`));
    expect(source).not.toMatch(new RegExp(`export \\{[^}]*\\b${METHOD}\\b[^}]*\\}(?! =)`));
  });
});
