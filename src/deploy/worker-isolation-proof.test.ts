// @vitest-environment node
/**
 * The in-image isolated reading proof runs, walked through the chain it runs
 * on, not searched for by words:
 *
 *   `container.yml` runs `docker run ... pdfxyz-worker:ci pnpm
 *   worker:isolation-proof` -> `package.json` maps that script to a file ->
 *   that file starts a real child, asks `isolatedReadingProblem` (the
 *   heartbeat's `isolatedReading`) and `isolatedEditingProblem` (its
 *   `isolatedEditing`), compares the four tools with `comparable` and the
 *   ones that change a PDF with `comparablePdf`, and its verdicts reach the exit code.
 *
 * Why it matters: on a developer's machine poppler may be missing, and the
 * suites then skip two of the four tools. This step is where the image's own
 * poppler, pdf.js and canvas are run in the child. An AST: comments are not
 * nodes.
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type * as TS from "typescript";
import { describe, expect, it } from "vitest";

const ts = createRequire(import.meta.url)("typescript") as typeof TS;
const read = (rel: string) =>
  readFileSync(path.join(process.cwd(), rel), "utf8");
const SCRIPT = "worker:isolation-proof";

function walk(node: TS.Node, visit: (n: TS.Node) => void): void {
  visit(node);
  node.forEachChild((child) => walk(child, visit));
}

const runLines = read(".github/workflows/container.yml")
  .split("\n")
  .filter((line) => !line.trim().startsWith("#"))
  .flatMap((line) => /^\s*run: (\S.*)$/.exec(line)?.[1]?.trim() ?? []);

function script(): TS.SourceFile {
  const pkg = JSON.parse(read("package.json")) as {
    scripts: Record<string, string>;
  };
  const target = /^tsx (\S+\.ts)$/.exec(pkg.scripts[SCRIPT] ?? "")?.[1];
  if (!target || !existsSync(path.join(process.cwd(), target)))
    throw new Error(`${SCRIPT} must run a .ts file with tsx`);
  return ts.createSourceFile(
    target,
    read(target),
    ts.ScriptTarget.Latest,
    true,
  );
}

describe("the in-image isolated reading proof runs, from the workflow to the call", () => {
  it("health check: the workflow parse found the steps it already has", () => {
    expect(runLines.length).toBeGreaterThan(5);
    expect(
      runLines.some((line) => line.endsWith("pnpm worker:docx-tables-proof")),
    ).toBe(true);
  });

  it("container.yml runs it inside the built WORKER image", () => {
    expect(runLines).toContain(
      `docker run --rm --no-healthcheck pdfxyz-worker:ci pnpm ${SCRIPT}`,
    );
  });

  it("the file runs the real child and its verdicts reach the exit code", () => {
    const file = script();
    const imports = new Map<string, string>();
    const calls: string[] = [];
    const folded: string[] = [];
    walk(file, (n) => {
      if (
        ts.isImportDeclaration(n) &&
        n.importClause?.namedBindings &&
        ts.isNamedImports(n.importClause.namedBindings)
      )
        for (const el of n.importClause.namedBindings.elements)
          imports.set(
            el.name.text,
            (n.moduleSpecifier as TS.StringLiteral).text,
          );
      if (ts.isCallExpression(n)) calls.push(n.getText(file));
      if (
        ts.isBinaryExpression(n) &&
        n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken &&
        n.left.getText(file) === "ok"
      )
        folded.push(n.right.getText(file));
    });
    expect(imports.get("startIsolation")).toBe("@/lib/workers/isolate/runner");
    expect(imports.get("isolatedReadingProblem")).toBe(
      "@/lib/workers/isolate/capability",
    );
    expect(imports.get("comparable")).toBe(
      "@/lib/workers/isolate/same-answers",
    );
    expect(calls).toContain("startIsolation({ keepSpare: true })");
    expect(calls).toContain("isolatedReadingProblem(env)");
    expect(imports.get("isolatedEditingProblem")).toBe(
      "@/lib/workers/isolate/editing-capability",
    );
    expect(calls).toContain("isolatedEditingProblem(env)");
    expect(imports.get("startsPlain")).toBe("@/lib/workers/isolate/runner");
    expect(folded).toEqual([
      "startsPlain()",
      "problem === null",
      "editing === null",
      "same",
      "delivered >= 16",
      "alike",
      "edited >= 24",
      "parses.here >= 20 && parses.apart === 0",
      "counts.every((count) => count === 1)",
      "left.length === 0",
      "waiting.length === all && held.every((mb) => mb > 0)",
      "atRest <= MAX_AT_REST_MB",
    ]);
    expect(file.getFullText()).toContain("return ok ? 0 : 1;");
    // The line above is not reached by a process that runs out of work first;
    // that one exits with what is set before `main` starts.
    const top = file.statements.map((statement) => statement.getText(file));
    const preset = top.indexOf("process.exitCode = 1;");
    expect(preset).toBeGreaterThan(-1);
    expect(preset).toBeLessThan(
      top.findIndex((text) => text.startsWith("main()")),
    );
  });
});
