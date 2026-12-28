// @vitest-environment node
/**
 * GUARD: nothing the worker runs starts a browser without a limit on its
 * memory, and no tool that prints with one leaves "it needed too much" to the
 * general failure, which is tried again.
 *
 * Two sets, both DISCOVERED from the worker image's entry point
 * (`src/tests/spawn-sites.ts` says how), never typed:
 *
 *  - the LAUNCHERS: modules that take `defaultChromiumLaunch`, or that start
 *    processes and know a browser by its name or its debugging flag. Each must
 *    call `watchMemory`. The one there is (`html-render/native.ts`) gives a
 *    caller that names no limit the default, so a new caller of it has one by
 *    construction; `html-render/memory-limit.test.ts` runs that.
 *  - the PRINTS: calls of a method of the runner, wherever they stand. Each
 *    must be in a `try` whose `catch` asks `instanceof RenderMemoryError`.
 *    A runner wrapped around another passes the error on and is not one, and
 *    neither is the runner's call of its own function of that name.
 *
 * Until 2026-12-28 it was enough that a module which imports the printing one
 * asked. EPUB to PDF asks and imports HTML to PDF's engine for its types and
 * errors, so HTML to PDF and Webpage to PDF could both have stopped asking.
 *
 * That the answer is final and in the tool's own words is run, tool by tool,
 * in `html-render/memory-limit.test.ts`: this guard only sees that a new tool
 * decided something.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import type * as TS from "typescript";
import { afterAll, describe, expect, it } from "vitest";
import {
  discoverWorkerSpawnSites,
  parse,
  rel,
  spawnSitesIn,
} from "@/tests/spawn-sites";
import { createNativeChromiumPdfRunner } from "./html-render/native";
import { resolveNativeHtmlRenderConfig } from "./html-render/native-config";

const ts = createRequire(import.meta.url)("typescript") as typeof TS;

const config = resolveNativeHtmlRenderConfig({});
const BROWSER_NAMES = new Set(config.candidates);
/** What a runner can be asked for, read from one. */
const METHODS = new Set(Object.keys(createNativeChromiumPdfRunner(config)));

function some(node: TS.Node, is: (node: TS.Node) => boolean): boolean {
  return is(node) || ts.forEachChild(node, (child) => some(child, is)) === true;
}
const calls = (source: TS.SourceFile, name: string) =>
  some(
    source,
    (n) =>
      ts.isCallExpression(n) &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === name,
  );

function launches(source: TS.SourceFile): boolean {
  const takesLauncher = some(
    source,
    (n) => ts.isIdentifier(n) && n.text === "defaultChromiumLaunch",
  );
  const knowsBrowser = some(
    source,
    (n) =>
      ts.isStringLiteralLike(n) &&
      (BROWSER_NAMES.has(n.text) || n.text.startsWith("--remote-debugging")),
  );
  return takesLauncher || (knowsBrowser && spawnSitesIn(source).length > 0);
}

const asksForMemory = (node: TS.Node, source: TS.SourceFile) =>
  some(
    node,
    (n) =>
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword &&
      n.right.getText(source) === "RenderMemoryError",
  );

/** Every print in a module: the method, and whether its `catch` asks. */
function printsIn(source: TS.SourceFile) {
  const prints: { method: string; asked: boolean }[] = [];
  const own = new Set<string>();
  some(source, (n) => {
    if (ts.isFunctionDeclaration(n) && n.name) own.add(n.name.text);
    return false;
  });
  const visit = (node: TS.Node, asked: boolean): void => {
    // `renderPackage: (pkg) => inner.renderPackage(pkg)`: a runner itself.
    if (
      (ts.isMethodDeclaration(node) || ts.isPropertyAssignment(node)) &&
      METHODS.has(node.name.getText(source))
    )
      return;
    if (ts.isTryStatement(node)) {
      const here = node.catchClause && asksForMemory(node.catchClause, source);
      visit(node.tryBlock, asked || here === true);
      if (node.catchClause) visit(node.catchClause, asked);
      if (node.finallyBlock) visit(node.finallyBlock, asked);
      return;
    }
    if (ts.isCallExpression(node)) {
      const { expression: callee } = node;
      const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
      if (
        ts.isIdentifier(name) &&
        METHODS.has(name.text) &&
        !(name === callee && own.has(name.text))
      )
        prints.push({ method: name.text, asked });
    }
    ts.forEachChild(node, (child) => visit(child, asked));
  };
  visit(source, false);
  return prints;
}

function look(files: readonly string[]) {
  const sources = files.map((file) => ({ file, source: parse(file) }));
  const launchers = sources.filter(({ source }) => launches(source));
  const prints = sources.flatMap(({ file, source }) =>
    printsIn(source).map((print) => ({ file, ...print })),
  );
  return {
    launchers: launchers.map(({ file }) => file),
    unwatched: launchers
      .filter(({ source }) => !calls(source, "watchMemory"))
      .map(({ file }) => file),
    printers: [...new Set(prints.map(({ file }) => file))],
    methods: new Set(prints.map(({ method }) => method)),
    undecided: prints.filter(({ asked }) => !asked),
  };
}

const found = look(discoverWorkerSpawnSites().graph);

const FIXTURES = mkdtempSync(path.join(tmpdir(), "pdfxyz-memory-guard-"));
afterAll(() => rmSync(FIXTURES, { recursive: true, force: true }));
function fixture(name: string, body: string): string {
  const file = path.join(FIXTURES, `${name}.ts`);
  writeFileSync(file, body);
  return file;
}

describe("what was found (health)", () => {
  it("the renderer, and the engines that print with it", () => {
    expect(METHODS).toContain("renderPackage");
    expect(found.launchers.map((f) => rel(f))).toContain(
      "src/lib/workers/html-render/native.ts",
    );
    // HTML and webpage, EPUB, Translate, SVG; more may come, and not many.
    expect(
      found.printers.length,
      found.printers.map((f) => rel(f)).join(", "),
    ).toBeGreaterThanOrEqual(4);
    expect(found.printers.length).toBeLessThan(12);
    // Whatever the runner can be asked for, somebody was seen asking.
    expect(found.methods).toEqual(METHODS);
  });
});

describe("GUARD: every browser the worker starts has a memory limit", () => {
  it("each module that starts one watches its memory", () => {
    expect(found.unwatched.map((f) => rel(f))).toEqual([]);
  });

  it("each print says what a browser past the limit means", () => {
    expect(
      found.undecided.map(({ file, method }) => `${rel(file)} ${method}`),
    ).toEqual([]);
  });
});

describe("the detector itself (controls)", () => {
  it("a module that starts a browser of its own, unwatched, is reported", () => {
    const own = fixture(
      "own-browser",
      `import { spawn } from "node:child_process";
       export const a = () => spawn("chromium", ["about:blank"]);`,
    );
    const flag = fixture(
      "own-flag",
      `import * as cp from "node:child_process";
       export const a = (bin: string) => cp.spawn(bin, ["--remote-debugging-pipe"]);`,
    );
    const borrowed = fixture(
      "borrowed-launcher",
      `export const a = (native: any) => native.defaultChromiumLaunch("x", [], {});`,
    );
    const watched = fixture(
      "watched",
      `import { spawn } from "node:child_process";
       export const a = (watchMemory: any) => watchMemory(spawn("chromium", []).pid);`,
    );
    const other = fixture(
      "another-engine",
      `import { spawn } from "node:child_process";
       export const a = () => spawn("soffice", ["--headless"]);`,
    );
    const seen = look([own, flag, borrowed, watched, other]);
    expect(seen.launchers).toEqual([own, flag, borrowed, watched]);
    expect(seen.unwatched).toEqual([own, flag, borrowed]);
  });

  it("a print whose own catch does not ask is reported, whoever else asks", () => {
    const silent = fixture(
      "silent-tool",
      `export const a = (r: any) => r.renderPackage({});`,
    );
    const half = fixture(
      "half-asking-tool",
      `export function a(r: any, RenderMemoryError: any) {
         try { return r.renderHtml(); }
         catch (e) { return e instanceof RenderMemoryError; }
       }
       export function b({ renderUrl }: any) {
         try { return renderUrl("x"); } catch { return a; }
       }`,
    );
    const importer = fixture(
      "importer",
      `import { b } from "./half-asking-tool";
       export const c = (e: unknown, RenderMemoryError: any) => e instanceof RenderMemoryError || b;`,
    );
    const wrapper = fixture(
      "wrapper",
      `export const d = (r: any) => ({ renderSite: (s: any) => r.renderSite(s) });`,
    );
    const runner = fixture(
      "runner",
      `export function make(work: any) {
         async function withBrowser(w: any) { return w(); }
         async function render() { return withBrowser(work); }
         return { withBrowser, render };
       }`,
    );
    const inTurn = fixture(
      "runner-and-tool",
      `function withBrowser() {}
       export const e = (r: any) => (withBrowser(), r.withBrowser());`,
    );
    const seen = look([silent, half, importer, wrapper, runner, inTurn]);
    expect(seen.printers).toEqual([silent, half, inTurn]);
    expect(seen.undecided).toEqual([
      { file: silent, method: "renderPackage", asked: false },
      { file: half, method: "renderUrl", asked: false },
      { file: inTurn, method: "withBrowser", asked: false },
    ]);
  });
});
