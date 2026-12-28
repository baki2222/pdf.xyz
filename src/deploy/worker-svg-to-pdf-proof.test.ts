// @vitest-environment node
/**
 * The in-image SVG to PDF proof runs, from the workflow to the call, and the
 * production proof asks the deployed worker too — walked through the chain it
 * runs on, not searched for by words (`worker-epub-proof.test.ts`):
 * `container.yml` → `package.json` → the script → `runDrawingImageProof` and
 * `provesSvgToPdf` on the reader SVG to PDF uses (`nativeSvgToPdfDeps`).
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type * as TS from "typescript";
import { describe, expect, it } from "vitest";

const ts = createRequire(import.meta.url)("typescript") as typeof TS;
const ROOT = process.cwd();
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const SCRIPT = "worker:svg-to-pdf-proof";
const FILE = "scripts/worker-svg-to-pdf-proof.ts";

function walk(node: TS.Node, visit: (n: TS.Node) => void): void {
  visit(node);
  node.forEachChild((child) => walk(child, visit));
}
const parse = (rel: string) =>
  ts.createSourceFile(rel, read(rel), ts.ScriptTarget.Latest, true);

describe("the in-image SVG to PDF proof runs, from the workflow to the call", () => {
  it("container.yml runs it inside the built WORKER image", () => {
    const runLines = read(".github/workflows/container.yml")
      .split("\n")
      .filter((l) => !/^\s*#/.test(l))
      .flatMap((l) => /^\s*run:\s*(.+)$/.exec(l)?.[1]?.trim() ?? []);
    // Health: the parse found a step that is known to be there.
    expect(runLines.some((l) => l.endsWith("pnpm worker:epub-proof"))).toBe(
      true,
    );
    expect(runLines.filter((l) => l.includes("svg-to-pdf-proof"))).toEqual([
      `docker run --rm --network none pdfxyz-worker:ci node --import tsx ${FILE}`,
    ]);
  });

  it("package.json points it at a file that calls both proofs on the tool's own reader", () => {
    const pkg = JSON.parse(read("package.json")) as {
      scripts: Record<string, string>;
    };
    const target = /^tsx (\S+\.ts)$/.exec(pkg.scripts[SCRIPT] ?? "")?.[1];
    expect(target, `${SCRIPT} runs what the workflow runs`).toBe(FILE);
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
    const at = "@/lib/workers/svg-to-pdf";
    expect(from.get("runDrawingImageProof")).toBe(`${at}/image-proof`);
    expect(from.get("provesSvgToPdf")).toBe(`${at}/capability`);
    expect(from.get("nativeSvgToPdfDeps")).toBe(`${at}/native`);
    expect(from.get("isolatedSvgToPdfDeps")).toBe("@/lib/workers/isolate/deps");
    // The start-up question is asked of the deps the daemon runs on.
    expect(calls.get("provesSvgToPdf")).toEqual([
      "isolatedSvgToPdfDeps(process.env)",
    ]);
    expect(calls.get("nativeSvgToPdfDeps")).toEqual([
      "process.env, { onRequest: ({ url }) => requests.push(url), }",
      // The one that is given four seconds.
      '{ ...process.env, PDFXYZ_HTML_RENDER_TIMEOUT_MS: "4000", }',
      // And the one that is given little memory.
      "{ ...process.env, PDFXYZ_SVG_MAX_MEMORY_BYTES: String(TIGHT_MEMORY_BYTES), }",
    ]);
    expect(calls.get("runDrawingImageProof")).toEqual([
      expect.stringMatching(/requests: \(\) => requests, samples: SVG_CORPUS/),
    ]);
    // No Chromium, no conclusion; and both answers decide the exit code.
    const text = file.getFullText();
    expect(text).toMatch(/!deps\.printer\)[\s\S]*?return 2;/);
    expect(text).toMatch(/return ok && capability \? 0 : 1;/);
  });
});

describe("the production proof prints drawings on the deployed worker", () => {
  it("converts one with a ruler, a word, a script and a linked picture", () => {
    const text = read("scripts/worker-prove-tools.ts");
    const specs = text.split('tool: "svg-to-pdf"').slice(1);
    expect(specs).toHaveLength(1);
    expect(specs[0]!.slice(0, 900)).toMatch(
      /PROOF_DRAWING[\s\S]*proofDrawingProblems\(await readDrawnPdf\(bytes\)\)/,
    );
  });
});
