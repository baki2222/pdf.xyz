// @vitest-environment node
/**
 * PDF to JPG's and PDF to PNG's Custom DPI stays out of the tool catalogue's
 * import closure — review of audit pdf-to-jpg#4, 2026-12-06.
 *
 * HISTORY: the lane put `RASTER_CUSTOM_DPI` and the Custom wording in
 * `raster-format.ts`, which `lib/tools/catalog.ts` imported for one
 * description; the catalogue is in the /tools page's first load, and a
 * build-against-build comparison measured +46 B gz there (+5 on merge-pdf).
 * The budget tests stayed green, because they hold ceilings, not growth.
 * Custom now lives in `raster-custom-dpi.ts`, and the catalogue imports
 * nothing from the raster modules at all.
 *
 * The closure is walked from the catalogue's own source, following static
 * value imports and `export … from` (an `import type` edge is erased at
 * runtime and is not followed: CLAUDE.md rule 4, widening the set is a
 * defect too). Positive control: the same walk from the guides catalogue,
 * which does import `pdf-to-image.ts`, must reach the Custom module.
 */
import type * as TS from "typescript";
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { withoutComments } from "@/lib/tools/copy-surface";

const ts = createRequire(import.meta.url)("typescript") as typeof TS;
const SRC = path.join(process.cwd(), "src");
const CUSTOM = path.join(SRC, "lib", "pdf", "raster-custom-dpi.ts");

function resolve(from: string, spec: string): string | null {
  const base = spec.startsWith("@/")
    ? path.join(SRC, spec.slice(2))
    : spec.startsWith(".")
      ? path.resolve(path.dirname(from), spec)
      : null;
  if (!base) return null; // a package, not ours
  for (const candidate of [
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, "index.ts"),
    path.join(base, "index.tsx"),
  ])
    if (existsSync(candidate)) return candidate;
  throw new Error(`${from}: cannot resolve "${spec}" — a broken link is fatal`);
}

function valueImports(file: string): string[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const out: string[] = [];
  for (const node of source.statements) {
    if (ts.isImportDeclaration(node)) {
      if (node.importClause?.isTypeOnly) continue;
      out.push((node.moduleSpecifier as TS.StringLiteral).text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      if (node.isTypeOnly) continue;
      out.push((node.moduleSpecifier as TS.StringLiteral).text);
    }
  }
  return out
    .map((spec) => resolve(file, spec))
    .filter((f): f is string => f !== null);
}

function closure(root: string): Set<string> {
  const seen = new Set<string>([root]);
  const queue = [root];
  while (queue.length > 0)
    for (const next of valueImports(queue.shift()!))
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
  return seen;
}

/**
 * The files of a closure whose code names the Custom range. Its definition
 * is searched for, not its file name: at the lane's head it lived in
 * `raster-format.ts`, which a check for "raster-custom-dpi.ts" would have
 * passed.
 */
const namesCustom = (files: Iterable<string>) =>
  [...files]
    .filter((f) =>
      /\bRASTER_CUSTOM_DPI\b/.test(withoutComments(readFileSync(f, "utf8"))),
    )
    .map((f) => path.relative(SRC, f).split(path.sep).join("/"));

describe("Custom DPI is not in the catalogue's first load", () => {
  it("no module the tool catalogue loads names the Custom range", () => {
    const reach = closure(path.join(SRC, "lib", "tools", "catalog.ts"));
    // Health: the walk found the catalogue's own imports (limits, PDF/A).
    expect(reach.size).toBeGreaterThanOrEqual(3);
    expect(namesCustom(reach)).toEqual([]);
  });

  it("positive control: the guides catalogue's closure does reach it", () => {
    const reach = closure(path.join(SRC, "lib", "guides", "catalog.ts"));
    // A walk that sees nothing would pass the first test vacuously.
    expect(reach.size).toBeGreaterThan(50);
    expect(reach.has(CUSTOM)).toBe(true);
    expect(namesCustom(reach)).toContain("lib/pdf/raster-custom-dpi.ts");
  });
});
