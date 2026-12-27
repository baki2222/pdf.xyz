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
 *  - the PRINTERS: modules that call a method of the runner. Each, or a module
 *    that imports it, must ask `instanceof RenderMemoryError`.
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
  valueImports,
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

const prints = (source: TS.SourceFile) =>
  some(
    source,
    (n) =>
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      METHODS.has(n.expression.name.text),
  );
const asksForMemory = (source: TS.SourceFile) =>
  some(
    source,
    (n) =>
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword &&
      n.right.getText(source) === "RenderMemoryError",
  );

function look(files: readonly string[]) {
  const sources = files.map((file) => ({ file, source: parse(file) }));
  const launchers = sources.filter(({ source }) => launches(source));
  const printers = sources.filter(({ source }) => prints(source));
  const asking = sources.filter(({ source }) => asksForMemory(source));
  return {
    launchers: launchers.map(({ file }) => file),
    unwatched: launchers
      .filter(({ source }) => !calls(source, "watchMemory"))
      .map(({ file }) => file),
    printers: printers.map(({ file }) => file),
    undecided: printers
      .filter(
        ({ file }) =>
          !asking.some(
            (other) =>
              other.file === file || valueImports(other.file).includes(file),
          ),
      )
      .map(({ file }) => file),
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
    // HTML and webpage, EPUB, Translate; more may come, and not many.
    expect(
      found.printers.length,
      found.printers.map((f) => rel(f)).join(", "),
    ).toBeGreaterThanOrEqual(3);
    expect(found.printers.length).toBeLessThan(12);
  });
});

describe("GUARD: every browser the worker starts has a memory limit", () => {
  it("each module that starts one watches its memory", () => {
    expect(found.unwatched.map((f) => rel(f))).toEqual([]);
  });

  it("each module that prints says what a browser past the limit means", () => {
    expect(found.undecided.map((f) => rel(f))).toEqual([]);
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

  it("a new tool that prints and does not ask is reported; asked by itself or by its importer, it is not", () => {
    const silent = fixture(
      "silent-tool",
      `export const a = (r: any) => r.renderPackage({});`,
    );
    const itself = fixture(
      "asking-tool",
      `export const a = (r: any, e: unknown, RenderMemoryError: any) =>
         e instanceof RenderMemoryError ? r.renderHtml() : 0;`,
    );
    const inner = fixture(
      "inner",
      `export const b = (r: any) => r.renderUrl("x");`,
    );
    const outer = fixture(
      "outer",
      `import { b } from "./inner";
       export const c = (e: unknown, RenderMemoryError: any) => e instanceof RenderMemoryError || b;`,
    );
    const seen = look([silent, itself, inner, outer]);
    expect(seen.printers).toEqual([silent, itself, inner]);
    expect(seen.undecided).toEqual([silent]);
  });
});
