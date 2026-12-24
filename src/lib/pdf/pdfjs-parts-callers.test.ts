// @vitest-environment node
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Every tool gets pdf.js from `loadPdfjs`, whose documents refuse a page that
 * a character map or a decoder did not arrive for (`./pdfjs-parts`). Two ways
 * round it are closed here, over shipped files DISCOVERED by walking the tree:
 *
 *  1. getting pdf.js elsewhere: only `loadPdfjs` may import the
 *     package, and nobody may call the one page read that is not watched;
 *  2. swallowing the refusal: a `catch` around a page read or a page render
 *     that goes on without the page has to let that one error through.
 *
 * What it does not see: a catch in ANOTHER function than the read. Those are
 * held by the e2e, which runs each group of tools with a part blocked
 * (`e2e/missing-parts.spec.ts`).
 */
const ROOT = join(__dirname, "..", "..", "..");
/** The server's own pdf.js reads its parts from disk, not over a network. */
const LEFT_OUT = ["src/lib/workers", "src/tests"];
/**
 * The one door. It imports pdf.js twice: the browser's build, and the legacy
 * one, which runs under Node only.
 */
const LOADER = "src/lib/pdf/pdfjs.ts";

/**
 * Functions that may go on after a missing part: why, and the test that holds
 * what the reader is told instead (a file, and words of its title).
 */
const GOES_ON: Record<string, [why: string, file: string, title: string]> = {
  "src/lib/pdf/viewer.ts#draw": [
    "a page on screen: its sheet says it could not be drawn and has a Try again",
    "e2e/missing-parts.spec.ts",
    "pdf-viewer: the page says so, and Try again draws it",
  ],
  "src/lib/pdf/viewer.ts#rawText": [
    "the search says how many pages it could not read, and asks again",
    "e2e/missing-parts.spec.ts",
    "pdf-viewer: the page says so, and Try again draws it",
  ],
  "src/lib/pdf/viewer.ts#links": [
    "the page is drawn with the same comments, so its sheet says it failed, and its Try again reads the links too",
    "e2e/missing-parts.spec.ts",
    "pdf-viewer: the page says so, and Try again draws it",
  ],
  "src/lib/pdf/editor/page-render.ts#render": [
    "a page on screen: a note over the pages says so and has a Try again",
    "e2e/missing-parts.spec.ts",
    "edit-pdf: an empty page is explained, and Try again draws it",
  ],
  "src/lib/pdf/extract-images-decode.ts#decodePicture": [
    "the picture is listed as one whose decoder did not load",
    "e2e/missing-parts.spec.ts",
    "extract-images: the same page, a second try, no reload",
  ],
};

const walk = (dir: string): string[] =>
  readdirSync(join(ROOT, dir)).flatMap((name) => {
    const path = `${dir}/${name}`;
    if (LEFT_OUT.includes(path)) return [];
    if (statSync(join(ROOT, path)).isDirectory()) return walk(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });

const parse = (source: string, name = "x.tsx") =>
  ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);

function visit(node: ts.Node, see: (node: ts.Node) => void) {
  see(node);
  ts.forEachChild(node, (child) => visit(child, see));
}

const lineOf = (node: ts.Node) =>
  node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1;

/** Imports of the pdf.js library that are there at run time. */
function pdfjsImports(file: ts.SourceFile): number[] {
  const at: number[] = [];
  visit(file, (node) => {
    // The library itself; the worker script is only an address.
    if (!ts.isStringLiteralLike(node)) return;
    if (
      !/^pdfjs-dist(\/(legacy\/)?build\/pdf(\.min)?(\.mjs)?)?$/.test(node.text)
    )
      return;
    const p = node.parent;
    if (ts.isLiteralTypeNode(p)) return;
    if (ts.isImportDeclaration(p) && p.importClause?.isTypeOnly) return;
    if (ts.isExportDeclaration(p) && p.isTypeOnly) return;
    if (
      ts.isImportDeclaration(p) ||
      ts.isExportDeclaration(p) ||
      ts.isCallExpression(p)
    )
      at.push(lineOf(node));
  });
  return at;
}

const isFunction = (node: ts.Node) =>
  ts.isFunctionLike(node) && !ts.isFunctionTypeNode(node);

/** `page.getTextContent(...)` and the other two reads, `page.render({ viewport })`. */
function isPageWork(node: ts.Node): node is ts.CallExpression {
  if (!ts.isCallExpression(node)) return false;
  if (!ts.isPropertyAccessExpression(node.expression)) return false;
  const name = node.expression.name.text;
  if (/^get(TextContent|OperatorList|Annotations)$/.test(name)) return true;
  const arg = node.arguments[0];
  return (
    name === "render" &&
    !!arg &&
    ts.isObjectLiteralExpression(arg) &&
    arg.properties.some((p) => p.name?.getText() === "viewport")
  );
}

/** A call of `name`, however it was imported. */
const calls = (node: ts.Node, name: string): boolean =>
  ts.isCallExpression(node) &&
  new RegExp(`(^|\\.)${name}$`).test(node.expression.getText());

/** Is `test` true whenever a part is missing? `a || isPartMissing(err)`. */
function trueWhenMissing(test: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(test))
    return trueWhenMissing(test.expression);
  if (
    ts.isBinaryExpression(test) &&
    test.operatorToken.kind === ts.SyntaxKind.BarBarToken
  )
    return trueWhenMissing(test.left) || trueWhenMissing(test.right);
  return calls(test, "isPartMissing");
}

const throws = (one: ts.Statement | undefined): boolean =>
  !!one &&
  (ts.isThrowStatement(one) ||
    (ts.isBlock(one) && throws(one.statements.at(-1))));

/**
 * The handler lets a missing part through: read statement by statement, the
 * first that decides. To ASK `isPartMissing` is not enough: until 2026-12-24
 * a handler that asked, and then returned without the page, passed.
 */
function letsThrough(handler: ts.Node): boolean {
  const body = ts.isCatchClause(handler)
    ? handler.block
    : ts.isArrowFunction(handler)
      ? handler.body
      : handler;
  // `.catch((err) => Promise.reject(...))` is a throw.
  if (!ts.isBlock(body)) return body.getText().startsWith("Promise.reject(");
  for (const one of body.statements) {
    if (ts.isThrowStatement(one)) return true;
    if (
      ts.isExpressionStatement(one) &&
      calls(one.expression, "rethrowPartMissing")
    )
      return true;
    if (ts.isIfStatement(one)) {
      if (trueWhenMissing(one.expression)) return throws(one.thenStatement);
      // Asked in any other way: what it does then is not read here.
      let asks = false;
      visit(one.expression, (node) => (asks ||= calls(node, "isPartMissing")));
      if (asks) return false;
    }
    if (ts.isReturnStatement(one)) return false;
  }
  return false;
}

/** The named function around `node`, the innermost one. */
function functionOf(node: ts.Node): string {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isFunctionDeclaration(p) && p.name) return p.name.text;
    if (
      ts.isVariableDeclaration(p) &&
      p.initializer &&
      isFunction(p.initializer)
    )
      return p.name.getText();
  }
  return "";
}

/** Lines of the page work in `file` whose error a handler swallows. */
function swallowed(file: ts.SourceFile): {
  works: number;
  at: number[];
  within: string[];
} {
  const at: number[] = [];
  const within: string[] = [];
  let works = 0;
  visit(file, (work) => {
    if (!isPageWork(work)) return;
    works += 1;
    const handlers: ts.Node[] = [];
    let from: ts.Node = work;
    for (let p = work.parent; p; from = p, p = p.parent) {
      if (ts.isTryStatement(p) && p.tryBlock === from && p.catchClause)
        handlers.push(p.catchClause);
      if (
        ts.isPropertyAccessExpression(p) &&
        p.name.text === "catch" &&
        ts.isCallExpression(p.parent)
      )
        handlers.push(p.parent.arguments[0]!);
      // A callback handed to `then` is still inside the chain that catches.
      if (isFunction(p) && !ts.isCallExpression(p.parent)) break;
    }
    if (handlers.some((handler) => !letsThrough(handler))) {
      at.push(lineOf(work));
      within.push(functionOf(work));
    }
  });
  return { works, at, within };
}

const files = walk("src").map((path) => ({
  path,
  file: parse(readFileSync(join(ROOT, path), "utf8"), path),
}));

describe("every pdf.js caller goes through the part check", () => {
  it("sees an import, a read and a swallowed error (controls)", () => {
    const imports = (source: string) => pdfjsImports(parse(source)).length;
    expect(imports(`import * as p from "pdfjs-dist";`)).toBe(1);
    expect(imports(`await import("pdfjs-dist/legacy/build/pdf.mjs");`)).toBe(1);
    expect(imports(`await import("pdfjs-dist/build/pdf.min.mjs");`)).toBe(1);
    expect(imports(`import type { X } from "pdfjs-dist";`)).toBe(0);
    expect(imports(`type P = typeof import("pdfjs-dist");`)).toBe(0);

    const bad = (source: string) => swallowed(parse(source)).at.length;
    const read = "await page.getTextContent()";
    expect(bad(`async () => { try { ${read} } catch { return null } }`)).toBe(
      1,
    );
    expect(
      bad(
        `doc.getPage(1).then((page) => page.getTextContent()).catch(() => null)`,
      ),
    ).toBe(1);
    expect(
      bad(
        `async () => { try { await page.render({ canvas, viewport }).promise } catch {} }`,
      ),
    ).toBe(1);
    expect(
      bad(
        `async () => { try { await page.getOperatorList() } catch (e) { if (x) throw e } }`,
      ),
    ).toBe(1);
    expect(
      bad(
        `async () => { try { ${read} } catch (e) { guard.rethrowPartMissing(e); return null } }`,
      ),
    ).toBe(0);
    expect(
      bad(`async () => { try { ${read} } catch (e) { throw translate(e) } }`),
    ).toBe(0);
    expect(bad(`async () => { ${read} }`)).toBe(0);
    const caught = (handler: string) =>
      bad(`async () => { try { ${read} } catch (e) { ${handler} } }`);
    // It asks, and goes on without the page (review finding, 2026-12-24).
    expect(
      caught(
        `if ((await import("./part-missing")).isPartMissing(e)) return out;`,
      ),
    ).toBe(1);
    expect(
      caught(`if (isPartMissing(e)) { note(); return null } throw e;`),
    ).toBe(1);
    expect(caught(`return isPartMissing(e) ? "unread" : null;`)).toBe(1);
    expect(
      caught(`if (stopped && isPartMissing(e)) throw e; return null;`),
    ).toBe(1);
    expect(caught(`return null; rethrowPartMissing(e);`)).toBe(1);
    expect(caught(`if (x) rethrowPartMissing(e);`)).toBe(1);
    expect(
      caught(`if (!skip || guard.isPartMissing(e)) throw e; skip();`),
    ).toBe(0);
    expect(
      caught(`if (isPartMissing(e)) { note(); throw e } return null;`),
    ).toBe(0);
    expect(
      caught(
        `(await import("./part-missing")).rethrowPartMissing(e); return null;`,
      ),
    ).toBe(0);
    expect(
      bad(`async () => { try { await page.getAnnotations() } catch {} }`),
    ).toBe(1);
  });

  it("only loadPdfjs imports pdf.js, and it puts the check on the browser's build", () => {
    expect(files.length).toBeGreaterThan(600);
    expect(
      files.flatMap(({ path, file }) => pdfjsImports(file).map(() => path)),
    ).toEqual([LOADER, LOADER]);
    const door = readFileSync(join(ROOT, LOADER), "utf8");
    expect(door).toContain("const pdfjs = withPartCheck(main);");
    expect(door).toContain("const shared = withSharedWorker(pdfjs);");
    // Asked for together, or the check costs a round trip of its own.
    expect(door).toMatch(
      /await Promise\.all\(\[\s*import\("pdfjs-dist"\),\s*import\("\.\/pdfjs-parts"\),\s*\]\)/,
    );
  });

  // The worker's programs are bundled into one file each: a module of ours
  // that imports it at its top ran it there, and no worker started.
  it("nothing imports pdf.js at the top of a file", () => {
    const top = (file: ts.SourceFile) =>
      file.statements.filter(
        (one) =>
          ts.isImportDeclaration(one) &&
          !one.importClause?.isTypeOnly &&
          ts.isStringLiteral(one.moduleSpecifier) &&
          one.moduleSpecifier.text.startsWith("pdfjs-dist"),
      ).length;
    expect(top(parse(`import * as p from "pdfjs-dist";`))).toBe(1);
    expect(top(parse(`import type { X } from "pdfjs-dist";`))).toBe(0);
    expect(files.filter(({ file }) => top(file) > 0)).toEqual([]);
  });

  // Each builds the page's fonts, or its comments', and so can wait for a map.
  it("nobody uses a read that the check does not watch", () => {
    const unwatched =
      /^(streamTextContent|getFieldObjects|getAnnotationsByType)$/;
    const users = files.filter(({ file }) => {
      let found = false;
      visit(file, (node) => {
        if (
          ts.isPropertyAccessExpression(node) &&
          unwatched.test(node.name.text)
        )
          found = true;
      });
      return found;
    });
    expect(users.map(({ path }) => path)).toEqual([]);
  });

  it("no caller swallows a missing part", () => {
    const read = files
      .map(({ path, file }) => ({ path, ...swallowed(file) }))
      .filter(({ works }) => works > 0);
    // Health: the readers and the renderers were found.
    expect(read.length).toBeGreaterThanOrEqual(10);
    // Both ways: an entry for a function that swallows nothing is out of date.
    const names = read.flatMap(({ path, within }) =>
      within.map((name) => `${path}#${name}`),
    );
    expect([...new Set(names)].sort()).toEqual(Object.keys(GOES_ON).sort());
    for (const [, file, title] of Object.values(GOES_ON))
      expect(readFileSync(join(ROOT, file), "utf8")).toContain(title);
  });

  it("walks the tree it is in", () => {
    expect(relative(ROOT, __dirname).replace(/\\/g, "/")).toBe("src/lib/pdf");
  });
});
