import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
 *
 * AN IMPORTER IS NOT A CALLER (review 2026-12-06, CLAUDE.md rule 4). The
 * first version of this guard stopped at the import, and so certified
 * `isValidHexColor` and `PageSize`, imported only by `edit.ts` — whose
 * coordinate-op engine (`editPdf`, `validateEditOps`,
 * `getEditPageSizes`) had no production importer either (that engine was
 * deleted on 2026-12-12). "Every export
 * has a production importer" was true and proved nothing. So the import
 * is now followed ONE hop: inside each importing file, the name must be
 * used by a top-level declaration that is itself live — imported by
 * another shipped file, a Next entry point's default export, a statement
 * that runs at load, or used by a live declaration of the same file. One
 * hop is what this guard proves, and all it claims: it is not a full call
 * graph, and a chain of two dead modules would still pass.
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

/** `spec` from `from`, resolved to a real production file, or null. */
function resolveFile(from: string, spec: string): string | null {
  const base = resolveSpecifier(from, spec);
  if (!base) return null;
  for (const ext of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) {
    const full = base + ext;
    if (productionSet.has(full)) return full;
  }
  return null;
}
const productionSet = new Set([...production, TARGET]);

/**
 * For every shipped file, the names other shipped files import from it
 * ("*" for a namespace, default-plus-dynamic `import()`, or `export *`).
 */
const importedFrom = new Map<string, Set<string>>();
for (const file of production) {
  const sf = parse(file);
  const add = (spec: string, names: string[]) => {
    const to = resolveFile(file, spec);
    if (!to || to === file) return;
    const set = importedFrom.get(to) ?? new Set<string>();
    for (const n of names) set.add(n);
    importedFrom.set(to, set);
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) {
      const spec = (node.moduleSpecifier as ts.StringLiteral).text;
      const clause = node.importClause;
      const names: string[] = [];
      if (clause?.name) names.push("default");
      const b = clause?.namedBindings;
      if (b && ts.isNamedImports(b))
        for (const el of b.elements)
          names.push((el.propertyName ?? el.name).text);
      else if (b) names.push("*");
      add(spec, names);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const c = node.exportClause;
      add(
        node.moduleSpecifier.text,
        c && ts.isNamedExports(c)
          ? c.elements.map((el) => (el.propertyName ?? el.name).text)
          : ["*"],
      );
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      add(node.arguments[0].text, ["*"]);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

/** The names a top-level statement declares (empty: it runs at load). */
function declaredBy(stmt: ts.Statement): string[] {
  if (
    (ts.isFunctionDeclaration(stmt) ||
      ts.isClassDeclaration(stmt) ||
      ts.isInterfaceDeclaration(stmt) ||
      ts.isTypeAliasDeclaration(stmt) ||
      ts.isEnumDeclaration(stmt)) &&
    stmt.name
  )
    return [stmt.name.text];
  if (ts.isVariableStatement(stmt))
    return stmt.declarationList.declarations.flatMap((d) =>
      ts.isIdentifier(d.name) ? [d.name.text] : [],
    );
  if (ts.isExportDeclaration(stmt) && !stmt.moduleSpecifier) {
    const c = stmt.exportClause;
    return c && ts.isNamedExports(c)
      ? c.elements.map((el) => el.name.text)
      : [];
  }
  return [];
}

function mentions(node: ts.Node, name: string): boolean {
  let hit = false;
  const visit = (n: ts.Node) => {
    if (hit) return;
    if (ts.isIdentifier(n) && n.text === name) hit = true;
    else ts.forEachChild(n, visit);
  };
  visit(node);
  return hit;
}

/**
 * Whether `name` (imported into `file`) is used by a live top-level
 * declaration of `file` — the one hop described at the top.
 */
function usedLive(file: string, name: string): boolean {
  const sf = parse(file);
  const outside = importedFrom.get(file) ?? new Set<string>();
  const statements = sf.statements.filter((s) => !ts.isImportDeclaration(s));
  const isDefault = (s: ts.Statement) =>
    ts.isExportAssignment(s) ||
    (ts.canHaveModifiers(s) &&
      (ts.getModifiers(s) ?? []).some(
        (m) => m.kind === ts.SyntaxKind.DefaultKeyword,
      ));
  const entry = /[\/]src[\/]app[\/]/.test(file);
  const live = new Set<ts.Statement>(
    statements.filter((s) => {
      const names = declaredBy(s);
      if (names.length === 0 && !isDefault(s)) return true; // runs at load
      if (isDefault(s))
        return entry || outside.has("default") || outside.has("*");
      return outside.has("*") || names.some((n) => outside.has(n));
    }),
  );
  // Same-file fixed point: a declaration a live one uses is live.
  for (let grew = true; grew;) {
    grew = false;
    for (const s of statements) {
      if (live.has(s)) continue;
      if (declaredBy(s).some((n) => [...live].some((l) => mentions(l, n)))) {
        live.add(s);
        grew = true;
      }
    }
  }
  return [...live].some((s) => mentions(s, name));
}

describe("annotate.ts holds only helpers that shipped code uses (audit annotate-pdf#6)", () => {
  it("HEALTH: the walk sees the whole tree and the known importers", () => {
    // A walk that found a handful of files would report "no importers" for
    // everything; one that found none would make every check below vacuous.
    expect(production.length).toBeGreaterThan(500);
    // Positive controls: modules that import from annotate.ts today. If the
    // resolver stops seeing them, the guard has stopped answering.
    for (const known of [
      "src/lib/pdf/editor-export.ts",
      // edit.ts left this list on 2026-12-12: its engine, the importer, was
      // deleted, and what remains of it imports nothing from annotate.ts.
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

  it("every export is USED by live code in some importer, not only imported (one hop)", () => {
    const byName = new Map<string, string[]>();
    for (const [rel, names] of importers)
      for (const n of names) byName.set(n, [...(byName.get(n) ?? []), rel]);
    const importedOnly = exportsOfTarget().filter(
      (name) =>
        !(byName.get(name) ?? []).some((rel) =>
          usedLive(path.join(ROOT, rel), name),
        ),
    );
    expect(
      importedOnly,
      "imported from annotate.ts only by code nothing shipped imports",
    ).toEqual([]);
  });

  it("POSITIVE CONTROL: the one-hop check sees an uncalled engine as dead, and the editor's export as live", () => {
    // Until 2026-12-12 the dead subject was edit.ts's coordinate engine, the
    // case this guard was written for. That engine is deleted, so the
    // control now runs the same SHAPE, written outside src/ (the walk's set
    // stays the shipped tree): one export a shipped file imports, and an
    // uncalled function beside it that alone uses a drawing helper.
    const dir = mkdtempSync(path.join(tmpdir(), "live-exports-"));
    const engine = path.join(dir, "engine.ts");
    writeFileSync(
      engine,
      [
        'import { drawRasterImage } from "./pdf-lib";',
        "export const MAX_EDIT_IMAGE_BYTES = 10;",
        "export async function editPdf(page: unknown, image: unknown) {",
        "  return drawRasterImage(page as never, image as never, {} as never);",
        "}",
      ].join("\n"),
    );
    const exporter = path.join(SRC, "lib", "pdf", "editor-export.ts");
    // Health: the index of what shipped files import is the whole tree.
    expect(importedFrom.size).toBeGreaterThan(300);
    expect(importedFrom.has(engine)).toBe(false);
    importedFrom.set(engine, new Set(["MAX_EDIT_IMAGE_BYTES"]));
    try {
      expect(usedLive(engine, "MAX_EDIT_IMAGE_BYTES")).toBe(true);
      expect(usedLive(engine, "drawRasterImage")).toBe(false);
      // The same function, once a shipped file imports it, is live.
      importedFrom.set(engine, new Set(["MAX_EDIT_IMAGE_BYTES", "editPdf"]));
      expect(usedLive(engine, "drawRasterImage")).toBe(true);
    } finally {
      importedFrom.delete(engine);
    }
    expect(usedLive(exporter, "parseHexColor")).toBe(true);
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
