// @vitest-environment node
/**
 * The in-image PDF to SVG proof runs, from the workflow to the call, and the
 * production proof asks the deployed worker too — walked through the chain it
 * runs on, not searched for by words (`worker-epub-proof.test.ts`):
 * `container.yml` → `package.json` → the script → `runSvgImageProof` and
 * `provesPdfToSvg` on the reader PDF to SVG uses (`pdfToSvgDeps`).
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type * as TS from "typescript";
import { describe, expect, it } from "vitest";

const ts = createRequire(import.meta.url)("typescript") as typeof TS;
const ROOT = process.cwd();
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const SCRIPT = "worker:svg-proof";

function walk(node: TS.Node, visit: (n: TS.Node) => void): void {
  visit(node);
  node.forEachChild((child) => walk(child, visit));
}
const parse = (rel: string) =>
  ts.createSourceFile(rel, read(rel), ts.ScriptTarget.Latest, true);

describe("the in-image PDF to SVG proof runs, from the workflow to the call", () => {
  it("container.yml runs it inside the built WORKER image", () => {
    const runLines = read(".github/workflows/container.yml")
      .split("\n")
      .filter((l) => !/^\s*#/.test(l))
      .flatMap((l) => /^\s*run:\s*(.+)$/.exec(l)?.[1]?.trim() ?? []);
    // Health: the parse found a step that is known to be there.
    expect(runLines.some((l) => l.endsWith("pnpm worker:epub-proof"))).toBe(
      true,
    );
    expect(runLines.filter((l) => l.endsWith(`pnpm ${SCRIPT}`))).toEqual([
      `docker run --rm pdfxyz-worker:ci pnpm ${SCRIPT}`,
    ]);
  });

  it("package.json points it at a file that calls both proofs on the tool's own reader", () => {
    const pkg = JSON.parse(read("package.json")) as {
      scripts: Record<string, string>;
    };
    const target = /^tsx (\S+\.ts)$/.exec(pkg.scripts[SCRIPT] ?? "")?.[1];
    expect(target, `${SCRIPT} must run a .ts file with tsx`).toBeDefined();
    expect(existsSync(path.join(ROOT, target!))).toBe(true);
    const file = parse(target!);

    const from = new Map<string, string>();
    const calls = new Map<string, string[]>();
    walk(file, (n) => {
      if (
        ts.isImportDeclaration(n) &&
        n.importClause?.namedBindings &&
        ts.isNamedImports(n.importClause.namedBindings)
      )
        for (const el of n.importClause.namedBindings.elements)
          from.set(el.name.text, (n.moduleSpecifier as TS.StringLiteral).text);
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression))
        calls.set(n.expression.text, [
          ...(calls.get(n.expression.text) ?? []),
          n.arguments
            .map((a) => a.getText(file))
            .join(", ")
            .replace(/\s+/g, " "),
        ]);
    });
    const at = "@/lib/workers/pdf-to-svg";
    expect(from.get("runSvgImageProof")).toBe(`${at}/image-proof`);
    expect(from.get("provesPdfToSvg")).toBe(`${at}/capability`);
    expect(from.get("pdfToSvgDeps")).toBe(`${at}/native`);
    expect(from.get("isolatedPdfToSvgDeps")).toBe("@/lib/workers/isolate/deps");
    expect(calls.get("provesPdfToSvg")).toEqual(["deps"]);
    expect(calls.get("pdfToSvgDeps")).toEqual([
      "process.env",
      // The control, which leaves the letters as Ghostscript wrote them.
      "process.env, { readLetters: async () => null, }",
      // And the one that looks for no lost picture.
      'process.env, { poppler: () => Promise.reject(new Error("not asked")), }',
    ]);
    // The letters are asked of the deps the daemon runs on.
    expect(calls.get("runSvgImageProof")).toEqual([
      expect.stringMatching(
        /^deps, \{ daemon: isolatedPdfToSvgDeps\(process\.env\), withoutLetters: pdfToSvgDeps\(process\.env, \{ readLetters: async \(\) => null, \}\), withoutPictures: pdfToSvgDeps\(.*\), \}$/,
      ),
    ]);
    // No mutool, no conclusion; and both answers decide the exit code.
    const text = file.getFullText();
    expect(text).toMatch(/version\.error\)[\s\S]*?return 2;/);
    expect(text).toMatch(/return ok && capability \? 0 : 1;/);
  });
});

describe("the production proof makes SVGs on the deployed worker", () => {
  it("converts pages of the proof PDF in both settings and reads them", () => {
    const file = parse("scripts/worker-prove-tools.ts");
    const mine: string[] = [];
    let all = 0;
    walk(file, (n) => {
      if (
        ts.isVariableDeclaration(n) &&
        n.name.getText(file) === "SPECS" &&
        n.initializer &&
        ts.isArrayLiteralExpression(n.initializer)
      )
        for (const el of n.initializer.elements) {
          all += 1;
          const text = el.getText(file);
          if (text.includes('tool: "pdf-to-svg"')) mine.push(text);
        }
    });
    expect(all).toBeGreaterThan(15);
    expect(mine).toHaveLength(2);
    expect(mine[0]).toMatch(/svgProofPdf\(\)[\s\S]*svgProofProblem\(bytes/);
    expect(mine[1]).toMatch(/svgProofPdf\(3\)[\s\S]*svgZipProblem\(bytes/);
  });
});
