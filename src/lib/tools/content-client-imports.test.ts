// @vitest-environment node
/**
 * Tool and guide copy never reaches a "use client" module.
 *
 * The content modules (`src/lib/tools/content/*`) and the guides
 * (`src/lib/guides/*`) are rendered on the server. A server module that
 * imports a VALUE from a "use client" module gets a client reference instead
 * of it, so a string label interpolated into copy prints the source of a
 * function that throws "Attempted to call ... from the server". Scan to PDF
 * shipped that in its steps, FAQ and JSON-LD (review of lane w1,
 * 2026-11-29): its content imported two labels from `runner/scan-camera.tsx`.
 * In node, where vitest reads these modules, the labels are plain strings, so
 * no copy guard could see it. This walks the static import graph instead; the
 * served page itself is read by `src/deploy/ssr-content.test.ts`.
 *
 * The roots are DISCOVERED (every non-test module in the two folders) and the
 * walk follows every static value import, transitively. `import type` and
 * type-only specifiers are erased at runtime and not followed (CLAUDE.md
 * rule 4: following them would widen the set).
 */
import type * as TS from "typescript";
import { createRequire } from "node:module";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ts = createRequire(import.meta.url)("typescript") as typeof TS;

const ROOT = process.cwd();
const SRC = path.join(ROOT, "src");
const ROOT_DIRS = [
  path.join(SRC, "lib", "tools", "content"),
  path.join(SRC, "lib", "guides"),
];

const isSource = (f: string) =>
  /\.tsx?$/.test(f) && !/\.(test|spec)\.tsx?$/.test(f) && !f.endsWith(".d.ts");

function resolve(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join(SRC, spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(from), spec);
  else return null; // a package
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, "index.ts"),
    path.join(base, "index.tsx"),
  ])
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  throw new Error(`unresolved import ${spec} from ${from}`);
}

/** The modules `source` loads at runtime (static value imports and re-exports). */
function valueImports(file: string, source: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false);
  const out: string[] = [];
  for (const node of sf.statements) {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      if (clause?.isTypeOnly) continue;
      const named = clause?.namedBindings;
      if (
        clause &&
        !clause.name &&
        named &&
        ts.isNamedImports(named) &&
        named.elements.length > 0 &&
        named.elements.every((e) => e.isTypeOnly)
      )
        continue;
      out.push((node.moduleSpecifier as TS.StringLiteral).text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      if (node.isTypeOnly) continue;
      out.push((node.moduleSpecifier as TS.StringLiteral).text);
    }
  }
  return out;
}

const isClientModule = (source: string) =>
  /^\s*(?:\/\/[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*["']use client["']/.test(source);

/** Each root's path to the first "use client" module it reaches. */
function clientReach(roots: string[]) {
  const seen = new Set<string>();
  const offenders: string[] = [];
  const queue = roots.map((r) => ({ file: r, via: [r] }));
  while (queue.length) {
    const { file, via } = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    if (isClientModule(source)) {
      offenders.push(via.map((f) => path.relative(ROOT, f)).join(" -> "));
      continue;
    }
    for (const spec of valueImports(file, source)) {
      const next = resolve(file, spec);
      if (next) queue.push({ file: next, via: [...via, next] });
    }
  }
  return { seen, offenders };
}

const roots = ROOT_DIRS.flatMap((dir) =>
  readdirSync(dir)
    .map((name) => path.join(dir, name))
    .filter(isSource),
);

describe("tool and guide copy reaches no client module", () => {
  it("health: the roots and the graph are the whole copy surface", () => {
    // 66 content files and the guides on 2026-11-29; a walk that collapsed
    // (a resolver bug) or a folder that moved would read green on nothing.
    expect(roots.length).toBeGreaterThanOrEqual(60);
    const { seen } = clientReach(roots);
    expect(seen.size).toBeGreaterThan(roots.length + 20);
    expect(seen.size).toBeLessThan(2000);
  });

  it("positive control: the walk sees a client module and skips a type import", () => {
    expect(isClientModule('"use client";\nexport const A = "a";')).toBe(true);
    expect(isClientModule('// note\n"use client";\n')).toBe(true);
    expect(isClientModule('export const A = "use client";')).toBe(false);
    expect(
      valueImports(
        "x.ts",
        [
          'import type { A } from "./a";',
          'import { type B } from "./b";',
          'import { C } from "./c";',
          'export { D } from "./d";',
          'export type { E } from "./e";',
        ].join("\n"),
      ),
    ).toEqual(["./c", "./d"]);
    // The real runner module the 2026-11-29 defect imported is a client
    // module, so a content file importing it would be named.
    const camera = path.join(
      SRC,
      "components",
      "tools",
      "runner",
      "scan-camera.tsx",
    );
    expect(clientReach([camera]).offenders).toHaveLength(1);
  });

  it("no content or guide module imports a value from a client module", () => {
    expect(clientReach(roots).offenders).toEqual([]);
  });
});
