// @vitest-environment node
/**
 * The in-image proof for pages in uneven light runs: `container.yml` step →
 * `package.json` script → a file that calls `runLightProof` on the registry
 * and the real native deps, with the Python checks and the start-up proof.
 *
 * It is the only run of the step that must happen: `even-light.test.ts` skips
 * where Python has no Pillow. An AST, not `toContain`: comments are not nodes.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type * as TS from "typescript";
import { describe, expect, it } from "vitest";

const ts = createRequire(import.meta.url)("typescript") as typeof TS;
const read = (rel: string) =>
  readFileSync(path.join(process.cwd(), rel), "utf8");
const SCRIPT = "worker:ocr-light-proof";

const runLines = read(".github/workflows/container.yml")
  .split("\n")
  .filter((line) => !/^\s*#/.test(line))
  .flatMap((line) => /^\s*run:\s*(\S.*)$/.exec(line)?.[1] ?? []);

/** The names a file calls, and how often. */
function calls(rel: string): Map<string, number> {
  const seen = new Map<string, number>();
  const visit = (node: TS.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const name = node.expression.text;
      seen.set(name, (seen.get(name) ?? 0) + 1);
    }
    node.forEachChild(visit);
  };
  visit(ts.createSourceFile(rel, read(rel), ts.ScriptTarget.Latest, true));
  return seen;
}

describe("the in-image uneven-light proof runs, from the workflow to the call", () => {
  it("health check: the workflow has the steps it already had", () => {
    expect(runLines.length).toBeGreaterThan(5);
    expect(
      runLines.some((line) => line.endsWith("pnpm worker:ocr-clean-proof")),
    ).toBe(true);
  });

  it("container.yml runs it inside the built WORKER image", () => {
    expect(runLines.filter((line) => line.endsWith(`pnpm ${SCRIPT}`))).toEqual([
      `docker run --rm pdfxyz-worker:ci pnpm ${SCRIPT}`,
    ]);
  });

  it("package.json points it at a file that calls the proof on the real parts", () => {
    const pkg = JSON.parse(read("package.json")) as {
      scripts: Record<string, string>;
    };
    const file = /^tsx (\S+\.ts)$/.exec(pkg.scripts[SCRIPT] ?? "")?.[1];
    expect(file).toBeDefined();
    const seen = calls(file!);
    expect(seen.get("runLightProof")).toBe(1);
    for (const name of [
      "createProcessorRegistry",
      "nativeOcrDeps",
      "isolatedOcrSeams",
      "unevenLightProblem",
      "samePageDrawn",
      "runLightChecks",
    ])
      expect(seen.get(name) ?? 0, name).toBeGreaterThan(0);
  });
});
