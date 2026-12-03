// Keeps the database code out of the browser (#250, after #237, #238, and #246).
//
// Next puts a "use client" file into the browser bundle, with every module it
// imports by value, transitively. If that chain reaches the database packages
// (the Neon driver or Drizzle), their code and the whole schema ship to every
// phone. #246 was that: a helper with no directive of its own, imported by a
// client component, value-imported the @/core/lists index, which also exports
// the server reads. A rule that looked only at "use client" files themselves
// would have missed it, so this one walks the import graph.
//
// What it follows: static imports and `export ... from`, except type-only ones
// (TypeScript removes those), and import() with a string literal. It stops at a
// "use server" file, since the client gets only a reference to its actions.
// What it does not see: import() with a computed specifier, require(), and
// server code other than the database packages (the TMDB module, auth). An
// import whose names are used only as types but are not marked `type` counts as
// a value import, so mark it `type`.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Packages that must never reach the browser: the Neon driver and Drizzle. */
const DATABASE_PACKAGE = /^(?:@neondatabase\/|drizzle-orm(?:\/|$))/;

const EXTENSIONS = ["", ".ts", ".tsx", ".js", ".mjs", "/index.ts", "/index.tsx", "/index.js"];

/** Parsed edges per file, keyed by path and modification time, so an editor's long-lived ESLint sees edits. */
const parsed = new Map();

/** The directive at the top of a source file ("use client", "use server"), or null. */
function directiveOf(statements) {
  for (const statement of statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
    const text = statement.expression.text;
    if (text === "use client" || text === "use server") return text;
  }
  return null;
}

/** True when every name in a named import or export list is marked `type`, so TypeScript drops the statement. */
function allTypeOnly(elements) {
  return elements.length > 0 && elements.every((element) => element.isTypeOnly);
}

/**
 * The specifiers a source imports by value, and its directive.
 * @param {string} sourceText
 * @param {string} fileName
 * @returns {{ directive: string | null, specifiers: string[] }}
 */
export function valueImports(sourceText, fileName) {
  const source = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, false);
  const specifiers = [];
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const typeOnly =
        clause !== undefined &&
        (clause.isTypeOnly ||
          (clause.name === undefined &&
            clause.namedBindings !== undefined &&
            ts.isNamedImports(clause.namedBindings) &&
            allTypeOnly(clause.namedBindings.elements)));
      if (!typeOnly) specifiers.push(node.moduleSpecifier.text);
      return;
    }
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.exportClause;
      const typeOnly = node.isTypeOnly || (clause !== undefined && ts.isNamedExports(clause) && allTypeOnly(clause.elements));
      if (!typeOnly) specifiers.push(node.moduleSpecifier.text);
      return;
    }
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0 &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      specifiers.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return { directive: directiveOf(source.statements), specifiers };
}

/** A local file the specifier names, or null for a package or a file that is not code. */
function resolveLocal(specifier, fromFile, root) {
  let base;
  if (specifier.startsWith("@/")) base = path.join(root, "src", specifier.slice(2));
  else if (specifier.startsWith("./") || specifier.startsWith("../")) base = path.resolve(path.dirname(fromFile), specifier);
  else return null;
  for (const extension of EXTENSIONS) {
    const candidate = base + extension;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function edgesOf(file) {
  const mtime = fs.statSync(file).mtimeMs;
  const cached = parsed.get(file);
  if (cached && cached.mtime === mtime) return cached.result;
  const result = valueImports(fs.readFileSync(file, "utf8"), file);
  parsed.set(file, { mtime, result });
  return result;
}

/**
 * The import chain from `specifier` (imported by value from `fromFile`) to a database package,
 * as display names, or null when there is none.
 * @param {string} specifier
 * @param {string} fromFile
 * @param {string} [root]
 * @returns {string[] | null}
 */
export function chainToDatabase(specifier, fromFile, root = REPO_ROOT) {
  const seen = new Set();
  const show = (file) => path.relative(root, file);
  const walk = (spec, from) => {
    if (DATABASE_PACKAGE.test(spec)) return [spec];
    const file = resolveLocal(spec, from, root);
    if (file === null || seen.has(file)) return null;
    seen.add(file);
    const { directive, specifiers } = edgesOf(file);
    if (directive === "use server") return null;
    for (const next of specifiers) {
      const rest = walk(next, file);
      if (rest) return [show(file), ...rest];
    }
    return null;
  };
  return walk(specifier, fromFile);
}

const rule = {
  meta: {
    type: "problem",
    docs: { description: "Keep the database code out of the browser bundle (#250)." },
    schema: [],
    messages: {
      reachesDatabase:
        'This "use client" file imports "{{specifier}}" by value, and that reaches the database code, so it would ship to the browser: {{chain}}. Import it with `import type`, or from a module that does not reach the database (#250).',
    },
  },
  create(context) {
    let isClient = false;
    for (const statement of context.sourceCode.ast.body) {
      if (statement.type !== "ExpressionStatement" || typeof statement.directive !== "string") break;
      if (statement.directive === "use client") isClient = true;
    }
    if (!isClient) return {};
    const fileName = context.filename;
    const check = (node, specifier) => {
      const chain = chainToDatabase(specifier, fileName);
      if (chain) {
        context.report({
          node,
          messageId: "reachesDatabase",
          data: { specifier, chain: [path.relative(REPO_ROOT, fileName), ...chain].join(" -> ") },
        });
      }
    };
    const allType = (specifiers, kind) => specifiers.length > 0 && specifiers.every((s) => s[kind] === "type");
    return {
      ImportDeclaration(node) {
        if (node.importKind === "type" || allType(node.specifiers, "importKind")) return;
        check(node, node.source.value);
      },
      ExportNamedDeclaration(node) {
        if (node.source && node.exportKind !== "type" && !allType(node.specifiers, "exportKind")) check(node, node.source.value);
      },
      ExportAllDeclaration(node) {
        if (node.exportKind !== "type") check(node, node.source.value);
      },
      ImportExpression(node) {
        if (node.source.type === "Literal" && typeof node.source.value === "string") check(node, node.source.value);
      },
    };
  },
};

export const clientServerBoundary = { rules: { "no-database-in-client": rule } };
