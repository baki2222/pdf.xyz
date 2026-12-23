import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { readCached, sourceFiles } from "@/tests/chunk-markers";
import { TOOL_PAGE, rel } from "@/tests/tool-panel-modules";

/**
 * THE PROPERTY: a part that fails to download never takes away what the
 * visitor has open. React throws a rejected `dynamic()` or `lazy()` import at
 * the nearest error boundary, so every such site has to say what happens to
 * its own failure. This finds the sites (every call of `next/dynamic`'s
 * default export or React's `lazy` under src, by the name the file bound it
 * to), so a new one cannot be written without an answer. The answers:
 *
 *  - `lazyPart(…)` from `components/tools/lazy-part.tsx`: a message in the
 *    part's place and a retry (what it does is `lazy-part.test.tsx`);
 *  - a loader that ends in its own `.catch(…)`;
 *  - the two whole-tool dispatchers, whose page draws them inside
 *    `ErrorBoundary`: nothing is open yet, and its retry reloads the page.
 *
 * What a reader gets on the built page is `e2e/lazy-part-failure.spec.ts`.
 */

const WHOLE_TOOL = [
  "src/components/tools/runner/tool-runner.tsx",
  "src/components/tools/worker-panel-loaders.tsx",
];

interface Site {
  where: string;
  answer: "lazyPart" | "catch" | "none";
  /** What the loader imports, and `lazyPart`'s second argument if a string. */
  loads: string;
  how: string | null;
}

/** Every lazy site in `text`, and whether it imports a lazy API at all. */
function sitesIn(
  file: string,
  text: string,
): { sites: Site[]; binds: boolean } {
  const sf = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const lazy = new Set<string>();
  const react = new Set<string>();
  const helper = new Set<string>();
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !stmt.importClause) continue;
    if (stmt.importClause.isTypeOnly) continue;
    const spec = (stmt.moduleSpecifier as ts.StringLiteral).text;
    const { name, namedBindings } = stmt.importClause;
    if (name && spec === "next/dynamic") lazy.add(name.text);
    if (name && spec === "react") react.add(name.text);
    if (namedBindings && ts.isNamespaceImport(namedBindings)) {
      if (spec === "react") react.add(namedBindings.name.text);
    } else if (namedBindings) {
      for (const el of namedBindings.elements) {
        const imported = (el.propertyName ?? el.name).text;
        if (spec === "react" && imported === "lazy") lazy.add(el.name.text);
        if (spec === "next/dynamic" && imported === "default")
          lazy.add(el.name.text);
        if (/(^|\/)lazy-part$/.test(spec) && imported === "lazyPart")
          helper.add(el.name.text);
      }
    }
  }
  const isLazyCall = (n: ts.CallExpression): boolean =>
    (ts.isIdentifier(n.expression) && lazy.has(n.expression.text)) ||
    (ts.isPropertyAccessExpression(n.expression) &&
      n.expression.name.text === "lazy" &&
      ts.isIdentifier(n.expression.expression) &&
      react.has(n.expression.expression.text));

  const answerOf = (loader: ts.Expression | undefined): Site["answer"] => {
    if (!loader) return "none";
    if (
      ts.isCallExpression(loader) &&
      ts.isIdentifier(loader.expression) &&
      helper.has(loader.expression.text)
    )
      return "lazyPart";
    // `() => import(…).then(…).catch(…)`: the LAST link, so that nothing
    // after it can fail unanswered.
    if (
      ts.isArrowFunction(loader) &&
      ts.isCallExpression(loader.body) &&
      ts.isPropertyAccessExpression(loader.body.expression) &&
      loader.body.expression.name.text === "catch" &&
      loader.body.arguments.length === 1
    )
      return "catch";
    return "none";
  };

  const sites: Site[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && isLazyCall(n)) {
      const loader = n.arguments[0];
      const line = sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;
      const how =
        loader && ts.isCallExpression(loader) ? loader.arguments[1] : undefined;
      sites.push({
        where: `${file}:${line}`,
        answer: answerOf(loader),
        loads: /import\(\s*"([^"]+)"/.exec(n.getText())?.[1] ?? "",
        how: how && ts.isIdentifier(how) ? how.text : null,
      });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { sites, binds: lazy.size > 0 };
}

const files = sourceFiles().map((f) => ({
  file: rel(f),
  ...sitesIn(rel(f), readCached(f)),
}));
const sites = files.flatMap((f) => f.sites);

describe("every lazily loaded component answers for its own failed download", () => {
  it("finds the sites: a floor on their number, and no import without one", () => {
    // 100 on 2026-12-23: 46 whole tools (runners and worker panels), 52
    // parts, and 2 that answer with a `.catch` of their own.
    expect(sites.length).toBeGreaterThanOrEqual(90);
    expect(
      files.filter((f) => f.binds && f.sites.length === 0).map((f) => f.file),
      "imports a lazy API and calls it in a way this guard cannot read",
    ).toEqual([]);
    for (const answer of ["lazyPart", "catch"] as const)
      expect(sites.some((s) => s.answer === answer)).toBe(true);
  });

  it("no site lets a failed download through", () => {
    const open = sites.filter(
      (s) =>
        s.answer === "none" &&
        !WHOLE_TOOL.some((file) => s.where.startsWith(`${file}:`)),
    );
    expect(
      open.map((s) => s.where),
      "wrap the loader: dynamic(lazyPart(() => import(…)), …) from @/components/tools/lazy-part",
    ).toEqual([]);
  });

  it("a dialog fails as a dialog, which can be closed", () => {
    const dialogs = sites.filter((s) => /-dialog$/.test(s.loads));
    expect(dialogs.length).toBeGreaterThanOrEqual(2);
    expect(
      dialogs.filter((s) => s.how !== "NOTE_DIALOG").map((s) => s.where),
    ).toEqual([]);
  });

  it("the two whole-tool dispatchers are drawn inside the error boundary", () => {
    for (const file of WHOLE_TOOL)
      expect(
        sites.filter((s) => s.where.startsWith(`${file}:`)).length,
        `${file} loads nothing lazily any more: take it off the list`,
      ).toBeGreaterThan(10);
    const sf = ts.createSourceFile(
      TOOL_PAGE,
      readFileSync(TOOL_PAGE, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    const drawn: { tag: string; held: boolean }[] = [];
    const visit = (n: ts.Node, held: boolean): void => {
      if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) {
        const tag = (ts.isJsxElement(n) ? n.openingElement : n).tagName;
        const name = tag.getText();
        if (/^(ToolRunner|panel\.Panel)$/.test(name))
          drawn.push({ tag: name, held });
        held ||= name === "ErrorBoundary";
      }
      ts.forEachChild(n, (c) => visit(c, held));
    };
    visit(sf, false);
    expect(new Set(drawn.map((d) => d.tag))).toEqual(
      new Set(["ToolRunner", "panel.Panel"]),
    );
    expect(drawn.filter((d) => !d.held)).toEqual([]);
  });

  it("control: it sees each way to write one, and what does not count", () => {
    const answers = (text: string) =>
      sitesIn("x.tsx", text).sites.map((s) => s.answer);
    const dyn = `import d from "next/dynamic";\n`;
    const part = `import { lazyPart as p } from "./lazy-part";\n`;
    expect(answers(`${dyn}const A = d(() => import("./a"));`)).toEqual([
      "none",
    ]);
    expect(
      answers(`import { lazy as l } from "react"; l(() => import("./a"));`),
    ).toEqual(["none"]);
    expect(
      answers(`import * as R from "react"; R.lazy(() => import("./a"));`),
    ).toEqual(["none"]);
    // A `.catch` before a `.then` leaves the `.then` unanswered.
    expect(
      answers(`${dyn}d(() => import("./a").catch(no).then((m) => m.A));`),
    ).toEqual(["none"]);
    // The name alone is not the helper.
    expect(
      answers(`${dyn}const p = (x) => x; d(p(() => import("./a")));`),
    ).toEqual(["none"]);
    expect(answers(`${dyn}${part}d(p(() => import("./a")), {});`)).toEqual([
      "lazyPart",
    ]);
    expect(
      answers(`${dyn}d(() => import("./a").then((m) => m.A).catch(no));`),
    ).toEqual(["catch"]);
  });
});
