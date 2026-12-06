import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Audit annotate-pdf#6 (2026-12-06): `annotate.ts` held the Annotate PDF
 * form's engine — `annotatePdf`, `validateAnnotations`, `noteFitIssues`,
 * `findNoteOverflows`, `getAnnotatePageSizes` — for six weeks after the form
 * was replaced by the shared editor (2026-10-24). Nothing in production
 * called any of it, and its docblock ("no PDF /Annot comment objects ... no
 * freehand drawing canvas") was false of the editor the page now opens. Tests
 * kept the engine looking alive: five files exercised it, so every one of its
 * guards was green on code no user could reach.
 *
 * The property: EVERY export of `annotate.ts` has a production importer.
 * Both directions are checked — each export is imported somewhere outside
 * tests, and each name a production file imports from it exists — and the
 * set of importers is DISCOVERED by walking `src/`, not typed, so a new
 * caller or a removed one moves the answer with it.
 */

const ROOT = process.cwd();
const SRC = path.join(ROOT, "src");
const TARGET = path.join(SRC, "lib", "pdf", "annotate.ts");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** A test, a fixture or a test helper — anything that is not shipped code. */
function isTestFile(file: string): boolean {
  const rel = path.relative(SRC, file).split(path.sep).join("/");
  return (
    /\.(test|spec)\.tsx?$/.test(rel) ||
    rel.startsWith("tests/") ||
    rel.endsWith(".d.ts")
  );
}

/** Resolve an import specifier to a file path (no extension), or null. */
function resolveSpecifier(from: string, spec: string): string | null {
  if (spec.startsWith("@/")) return path.join(SRC, spec.slice(2));
  if (spec.startsWith(".")) return path.resolve(path.dirname(from), spec);
  return null;
}

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
}

/** Names `file` imports from annotate.ts (static and named only). */
function namesImportedFromTarget(file: string): string[] {
  const sf = parse(file);
  const names: string[] = [];
  const target = TARGET.replace(/\.ts$/, "");
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt)) continue;
    const spec = (stmt.moduleSpecifier as ts.StringLiteral).text;
    if (resolveSpecifier(file, spec) !== target) continue;
    const bindings = stmt.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      for (const el of bindings.elements) {
        names.push((el.propertyName ?? el.name).text);
      }
    } else {
      // A default or namespace import would hide which names are used;
      // annotate.ts has no default export, so refuse rather than guess.
      names.push("*");
    }
  }
  return names;
}

/** Every name annotate.ts exports, from its AST. */
function exportsOfTarget(): string[] {
  const sf = parse(TARGET);
  const names: string[] = [];
  const exported = (node: ts.Node) =>
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node) ?? []).some(
      (m) => m.kind === ts.SyntaxKind.ExportKeyword,
    );
  for (const stmt of sf.statements) {
    if (ts.isExportDeclaration(stmt)) {
      const clause = stmt.exportClause;
      if (clause && ts.isNamedExports(clause)) {
        for (const el of clause.elements) names.push(el.name.text);
      } else names.push("*");
      continue;
    }
    if (!exported(stmt)) continue;
    if (
      (ts.isFunctionDeclaration(stmt) ||
        ts.isInterfaceDeclaration(stmt) ||
        ts.isTypeAliasDeclaration(stmt) ||
        ts.isClassDeclaration(stmt)) &&
      stmt.name
    ) {
      names.push(stmt.name.text);
    } else if (ts.isVariableStatement(stmt)) {
      for (const d of stmt.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) names.push(d.name.text);
      }
    }
  }
  return names;
}

const production = walk(SRC).filter((f) => !isTestFile(f) && f !== TARGET);
const importers = new Map<string, string[]>();
for (const file of production) {
  const names = namesImportedFromTarget(file);
  if (names.length > 0) {
    importers.set(path.relative(ROOT, file).split(path.sep).join("/"), names);
  }
}
const imported = new Set([...importers.values()].flat());

describe("annotate.ts holds only helpers that shipped code uses (audit annotate-pdf#6)", () => {
  it("HEALTH: the walk sees the whole tree and the known importers", () => {
    // A walk that found a handful of files would report "no importers" for
    // everything; one that found none would make every check below vacuous.
    expect(production.length).toBeGreaterThan(500);
    // Positive controls: modules that import from annotate.ts today. If the
    // resolver stops seeing them, the guard has stopped answering.
    for (const known of [
      "src/lib/pdf/editor-export.ts",
      "src/lib/pdf/edit.ts",
      "src/lib/guides/catalog.ts",
    ]) {
      expect([...importers.keys()], known).toContain(known);
    }
    expect(exportsOfTarget().length).toBeGreaterThan(0);
  });

  it("every export has a production importer", () => {
    const dead = exportsOfTarget().filter((name) => !imported.has(name));
    expect(
      dead,
      "exported from annotate.ts, imported by no shipped file",
    ).toEqual([]);
  });

  it("every name shipped code imports from it exists", () => {
    const exported = new Set(exportsOfTarget());
    const missing = [...imported].filter((name) => !exported.has(name));
    expect(missing).toEqual([]);
  });

  it("the module does not load pdf-lib: it is helpers, not an engine", () => {
    // The deleted engine drew with pdf-lib and loaded documents; the helpers
    // left are pure. A pdf-lib import here would mean an engine came back.
    const sf = parse(TARGET);
    const specs = sf.statements
      .filter(ts.isImportDeclaration)
      .map((s) => (s.moduleSpecifier as ts.StringLiteral).text);
    expect(
      specs.filter((s) => /pdf-lib|\.\/stamp|\.\/pdf-lib/.test(s)),
    ).toEqual([]);
  });
});
