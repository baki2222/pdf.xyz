/**
 * Two reports hold a wait to the timeout its call site passes, read from
 * source by `callTimeoutAt` (time-bound-core.ts): `waitReport`, for the
 * testing-library and vitest waits in src/, and e2e/headroom-reporter.ts,
 * for every e2e `expect` step (a matcher, or `expect.poll`, read back down
 * the chain). When the reader cannot read a timeout it says "unresolved";
 * a timeout it misreads as "default" is held to the wrong number, and
 * nothing says so. Until 2026-11-29 it called 68 waits unreadable that
 * pass a plain literal, because a placeholder came first
 * (`findByRole("dialog", undefined, { timeout: 15_000 })`), and no test
 * asked whether the timeouts it can see are the ones it reads (follow-ups
 * 1 and 2, .claude/flake-wave2-followups-2026-11-22.md).
 *
 * THE PROPERTY: every timeout a wait or a timeout-taking matcher passes,
 * whose value its own file decides, is read as that value. "Decided" is
 * settled HERE, not by the reader: the expression must be arithmetic of
 * literals and the file's numeric consts (found by a regex, chained consts
 * included), and the JavaScript engine computes it. A runtime value
 * (`4 * share`, measured mid-test) or an environment value is not decided,
 * and not the reader's to know. A name the file binds twice (a parameter
 * beside a const) is not decided either: the call may see the other one.
 *
 * THE SET: every such call in every source file under src/ and e2e/,
 * helpers included (a stack frame can point into e2e/helpers.ts). The
 * options are found by searching EVERY argument, so a reader that stops
 * at the wrong one is caught: the placeholder defect's shape. Which
 * matchers take a timeout is read from the installed Playwright types,
 * and the reader's own list is pinned to that.
 */
import path from "node:path";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  TIMEOUT_MATCHERS,
  callTimeoutAt,
  type CallTimeout,
} from "./time-bound-core";
import { ROOT, rel, walkFiles } from "./wall-clock-corpus";

/** testing-library's and vitest's waits; `expect.poll` is read at its matcher. */
const WAIT = /^(waitFor|waitForElementToBeRemoved|find(All)?By[A-Z]\w*)$/;

/**
 * Playwright's matchers that take a `timeout` option, read from its own
 * declarations: every method of a `*Assertions` interface or type literal
 * with a parameter whose type (inline, or a named options interface)
 * declares `timeout`.
 */
function playwrightTimeoutMatchers(): { file: string; names: string[] } {
  const req = createRequire(path.join(ROOT, "package.json"));
  const pw = createRequire(req.resolve("@playwright/test")).resolve(
    "playwright",
  );
  const file = path.join(path.dirname(pw), "types", "test.d.ts");
  const sf = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const named = new Map<string, readonly ts.TypeElement[]>();
  const holders: [string, readonly ts.TypeElement[]][] = [];
  sf.forEachChild(function visit(n) {
    if (ts.isInterfaceDeclaration(n)) {
      named.set(n.name.text, n.members);
      holders.push([n.name.text, n.members]);
    } else if (ts.isTypeAliasDeclaration(n) && ts.isTypeLiteralNode(n.type))
      holders.push([n.name.text, n.type.members]);
    n.forEachChild(visit);
  });
  const declaresTimeout = (members: readonly ts.TypeElement[]) =>
    members.some((m) => m.name?.getText(sf) === "timeout");
  const takesTimeout = (t: ts.TypeNode | undefined, depth = 0): boolean => {
    if (!t || depth > 3) return false;
    if (ts.isTypeLiteralNode(t)) return declaresTimeout(t.members);
    if (ts.isTypeReferenceNode(t)) {
      const m = named.get(t.typeName.getText(sf));
      return m !== undefined && declaresTimeout(m);
    }
    if (ts.isUnionTypeNode(t) || ts.isIntersectionTypeNode(t))
      return t.types.some((x) => takesTimeout(x, depth + 1));
    return false;
  };
  const names = new Set<string>();
  for (const [holder, members] of holders) {
    if (!/Assertions$/.test(holder)) continue;
    for (const m of members)
      if (
        ts.isMethodSignature(m) &&
        m.parameters.some((p) => takesTimeout(p.type))
      )
        names.add(m.name.getText(sf));
  }
  return { file, names: [...names].sort() };
}

type Consumer = "src wait" | "e2e expect" | "other";

interface Site {
  at: string;
  line: number;
  column: number;
  backToExpect: boolean;
  consumer: Consumer;
  expr: string;
  /** The value the file decides, or null when it decides none. */
  want: number | null;
}

const unwrap = (x: ts.Expression): ts.Expression => {
  let e = x;
  while (
    ts.isParenthesizedExpression(e) ||
    ts.isAsExpression(e) ||
    ts.isSatisfiesExpression(e) ||
    ts.isNonNullExpression(e)
  )
    e = e.expression;
  return e;
};

/** How many bindings of each name the file declares, of any kind. */
function bindingCounts(sf: ts.SourceFile): Map<string, number> {
  const out = new Map<string, number>();
  const add = (n: ts.Node | undefined) => {
    if (n && ts.isIdentifier(n)) out.set(n.text, (out.get(n.text) ?? 0) + 1);
  };
  sf.forEachChild(function visit(n) {
    if (
      ts.isVariableDeclaration(n) ||
      ts.isParameter(n) ||
      ts.isBindingElement(n) ||
      ts.isFunctionDeclaration(n) ||
      ts.isClassDeclaration(n) ||
      ts.isImportSpecifier(n) ||
      ts.isNamespaceImport(n) ||
      ts.isImportClause(n)
    )
      add(n.name);
    n.forEachChild(visit);
  });
  return out;
}

/**
 * The arithmetic of literals and `consts`, computed by the engine: null for
 * anything else (a call, a property, a name not bound, a non-finite result).
 */
function decide(expr: string, consts: Map<string, number>): number | null {
  const names = [...consts.keys()];
  const shape = names
    .sort((a, b) => b.length - a.length)
    .reduce(
      (s, n) =>
        s.replace(
          new RegExp(`(?<![\\w$])${n.replace(/\$/g, "\\$")}(?![\\w$])`, "g"),
          "0",
        ),
      expr,
    );
  if (!/^[\d_.\s+\-*/()]+$/.test(shape)) return null;
  try {
    const v: unknown = new Function(
      ...names,
      `"use strict"; return (${expr});`,
    )(...names.map((n) => consts.get(n)));
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * The file's numeric consts, by a regex over its text (not the reader's
 * AST walk): `const NAME = <arithmetic>;`, chained ones bound in rounds. A
 * name declared twice, or bound anywhere else (a parameter), is dropped.
 */
function numericConsts(source: string, sf: ts.SourceFile): Map<string, number> {
  const re =
    /\bconst\s+([A-Za-z_$][\w$]*)\s*(?::\s*number\s*)?=\s*([^;\n]+?)\s*(?:as\s+const\s*)?;/g;
  const candidates = new Map<string, string | null>();
  for (const m of source.matchAll(re))
    candidates.set(m[1]!, candidates.has(m[1]!) ? null : m[2]!);
  const counts = bindingCounts(sf);
  const out = new Map<string, number>();
  for (let round = 0, grew = true; grew && round < 8; round++) {
    grew = false;
    for (const [name, expr] of candidates) {
      if (expr === null || out.has(name) || counts.get(name) !== 1) continue;
      const v = decide(expr, out);
      if (v !== null) {
        out.set(name, v);
        grew = true;
      }
    }
  }
  return out;
}

/** The same-file `const NAME = { ... }` object, for options passed by name. */
function constObject(
  sf: ts.SourceFile,
  name: string,
): ts.ObjectLiteralExpression | undefined {
  let found: ts.ObjectLiteralExpression | undefined;
  sf.forEachChild(function visit(n) {
    if (found) return;
    if (
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.name.text === name &&
      n.initializer &&
      ts.isObjectLiteralExpression(unwrap(n.initializer))
    )
      found = unwrap(n.initializer) as ts.ObjectLiteralExpression;
    n.forEachChild(visit);
  });
  return found;
}

function sitesIn(
  file: string,
  source: string,
  matchers: ReadonlySet<string>,
): Site[] {
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    /x$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const consts = numericConsts(source, sf);
  const out: Site[] = [];
  const nameOf = (e: ts.Expression) =>
    ts.isIdentifier(e)
      ? e.text
      : ts.isPropertyAccessExpression(e)
        ? e.name.text
        : "";
  sf.forEachChild(function visit(n) {
    if (ts.isCallExpression(n)) {
      const e = n.expression;
      const name = nameOf(e);
      const callee = e.getText(sf);
      const matcher = ts.isPropertyAccessExpression(e) && matchers.has(name);
      const poll = callee === "expect.poll";
      const viWait = callee === "vi.waitFor";
      const wait = (WAIT.test(name) && !viWait) || viWait || poll;
      if (wait || matcher) {
        let expr: ts.Expression | undefined;
        for (const [i, raw] of n.arguments.entries()) {
          if (expr) break;
          const a = unwrap(raw);
          if (ts.isArrowFunction(a) || ts.isFunctionExpression(a)) continue;
          const obj = ts.isObjectLiteralExpression(a)
            ? a
            : i > 0 && ts.isIdentifier(a)
              ? constObject(sf, a.text)
              : undefined;
          if (obj) {
            for (const p of obj.properties)
              if (p.name?.getText(sf) === "timeout")
                expr = ts.isShorthandPropertyAssignment(p)
                  ? p.name
                  : ts.isPropertyAssignment(p)
                    ? p.initializer
                    : undefined;
          } else if (viWait && i === 1) expr = a;
        }
        if (expr) {
          // Where the report asks: the method name of `a.b(`; for
          // `expect.poll(...)`, the matcher it ends in, read back down the
          // chain, as the e2e reporter's step location is.
          let at: ts.Node = ts.isPropertyAccessExpression(e) ? e.name : n;
          let backToExpect = matcher;
          if (poll) {
            let up: ts.Node = n;
            while (
              (ts.isPropertyAccessExpression(up.parent) &&
                up.parent.expression === up) ||
              (ts.isCallExpression(up.parent) && up.parent.expression === up)
            ) {
              up = up.parent;
              if (
                ts.isCallExpression(up) &&
                ts.isPropertyAccessExpression(up.expression) &&
                /^to[A-Z]/.test(up.expression.name.text)
              ) {
                at = up.expression.name;
                backToExpect = true;
                break;
              }
            }
          }
          const where = sf.getLineAndCharacterOfPosition(at.getStart(sf));
          const text = unwrap(expr).getText(sf);
          const inE2e = file.startsWith("e2e/");
          out.push({
            at: `${file}:${where.line + 1}`,
            line: where.line + 1,
            column: where.character + 1,
            backToExpect,
            consumer:
              (matcher || poll) && inE2e
                ? "e2e expect"
                : !matcher && !poll && file.startsWith("src/")
                  ? "src wait"
                  : "other",
            expr: text.replace(/\s+/g, " "),
            want: decide(text, consts),
          });
        }
      }
    }
    n.forEachChild(visit);
  });
  return out;
}

type Reader = (
  source: string,
  line: number,
  column: number,
  opts: { backToExpect?: boolean },
) => CallTimeout;

/** Every decided site the reader gets wrong, as `at expr: want, got`. */
function misread(
  sites: Site[],
  sourceOf: (s: Site) => string,
  read: Reader,
): string[] {
  const out: string[] = [];
  for (const s of sites) {
    if (s.want === null) continue;
    const got = read(sourceOf(s), s.line, s.column, {
      backToExpect: s.backToExpect,
    });
    if (got.kind !== "explicit" || got.ms !== s.want)
      out.push(
        `${s.at} \`${s.expr}\`: the file decides ${s.want} ms, the report read ${
          got.kind === "explicit" ? `${got.ms} ms` : got.kind
        }`,
      );
  }
  return out;
}

describe("the wait reports read every timeout a file decides", () => {
  it("the reader's timeout matchers are the ones Playwright's types declare", () => {
    const { file, names } = playwrightTimeoutMatchers();
    // Health: the derivation found the declarations at all, and sorts a
    // known member of each kind correctly.
    expect(file).toMatch(/playwright[\\/]types[\\/]test\.d\.ts$/);
    expect(names.length).toBeGreaterThanOrEqual(25);
    expect(names).toEqual(expect.arrayContaining(["toBeVisible", "toPass"]));
    expect(names).not.toContain("toEqual");
    expect(names).not.toContain("toMatchObject");
    expect([...TIMEOUT_MATCHERS].sort()).toEqual(names);
  });

  it("positive control: planted shapes are decided here, the reader reads them, and a blind reader is caught", () => {
    const src = [
      /* 1 */ `const WAIT_MS = 3_000;`,
      /* 2 */ `const HALF = WAIT_MS / 2;`,
      /* 3 */ `const OPTS = { timeout: 2_500 };`,
      /* 4 */ `const share = total / 4;`,
      /* 5 */ `const T = 1_000;`,
      /* 6 */ `const ENV = Number(process.env.WAIT ?? 4000);`,
      /* 7 */ `await screen.findByRole("dialog", undefined, { timeout: 15_000 });`,
      /* 8 */ `await screen.findByText("x", {}, { timeout: WAIT_MS } as const);`,
      /* 9 */ `await waitFor(cb, { timeout: WAIT_MS * 2 } satisfies Opts);`,
      /* 10 */ `await waitFor(cb, OPTS);`,
      /* 11 */ `await vi.waitFor(cb, WAIT_MS);`,
      /* 12 */ `await waitFor(cb, { timeout: HALF });`,
      /* 13 */ `await expect.poll(() => n(), { timeout: 7_000 })`,
      /* 14 */ `  .not.toBe(0);`,
      /* 15 */ `await expect(row).toBeVisible({ timeout: 4 * share });`,
      /* 16 */ `function helper(T) { return waitFor(cb, { timeout: T * 2 }); }`,
      /* 17 */ `await waitFor(cb, { timeout: ENV });`,
      /* 18 */ `await waitFor(cb, WAIT_MS);`,
      /* 19 */ `expect(job).toMatchObject({ timeout: 120_000 });`,
      /* 20 */ `await screen.findByText("y", 2_000);`,
      /* 21 */ `it("z", async () => {}, 30_000);`,
    ].join("\n");
    const sites = sitesIn("planted-source.ts", src, TIMEOUT_MATCHERS);
    expect(sites.map((s) => [s.line, s.want])).toEqual([
      [7, 15000],
      [8, 3000],
      [9, 6000],
      [10, 2500],
      [11, 3000],
      [12, 1500],
      // Read at the matcher, two lines down, as the reporter's step is.
      [14, 7000],
      [15, null],
      [16, null],
      [17, null],
    ]);
    // A reader that holds everything to the default is caught on each of
    // the seven decided sites: this guard can go red.
    expect(
      misread(
        sites,
        () => src,
        () => ({ kind: "default" }),
      ),
    ).toHaveLength(7);
    expect(misread(sites, () => src, callTimeoutAt)).toEqual([]);
    // What the reader says where the file decides nothing, or where the
    // call takes no timeout at all (review of #416): a shadowed name is
    // unresolved, never the other binding's number; a bare number to
    // testing-library's waits is ignored by the library, as a const (18)
    // or a literal (20); an object passed to a value matcher is an
    // expected value. A test's own positional timeout is still read (21).
    expect(callTimeoutAt(src, 16, 30)).toEqual({
      kind: "unresolved",
      text: "timeout: T * 2",
    });
    expect(callTimeoutAt(src, 18, 7)).toEqual({ kind: "default" });
    expect(callTimeoutAt(src, 19, 13, { backToExpect: true })).toEqual({
      kind: "default",
    });
    expect(callTimeoutAt(src, 20, 14)).toEqual({ kind: "default" });
    expect(callTimeoutAt(src, 21, 1)).toEqual({ kind: "explicit", ms: 30000 });
  });

  it("every decided timeout in src/ and e2e/ is read, as the value the file decides", () => {
    const files = [
      ...walkFiles(path.join(ROOT, "src")),
      ...walkFiles(path.join(ROOT, "e2e")),
    ].filter((f) => /\.(c|m)?[jt]sx?$/.test(f) && !f.endsWith(".d.ts"));
    const sources = new Map<string, string>();
    const sites: Site[] = [];
    for (const f of files) {
      const source = readFileSync(f, "utf8");
      if (!source.includes("timeout")) continue;
      const r = rel(f);
      sources.set(r, source);
      sites.push(...sitesIn(r, source, TIMEOUT_MATCHERS));
    }
    const decided = sites.filter((s) => s.want !== null);
    const per = (c: Consumer) => {
      const of = decided.filter((s) => s.consumer === c);
      return {
        sites: of.length,
        files: new Set(of.map((s) => s.at.slice(0, s.at.lastIndexOf(":"))))
          .size,
      };
    };
    // The set's own health, per report that reads it. A walker that loses a
    // directory, a callee the finder loses, or a decider that decides
    // nothing shows here before it can show as a pass.
    const src = per("src wait");
    const e2e = per("e2e expect");
    expect(src.sites, "src waits").toBeGreaterThanOrEqual(SRC_WAIT_FLOOR.sites);
    expect(src.files, "src wait files").toBeGreaterThanOrEqual(
      SRC_WAIT_FLOOR.files,
    );
    expect(e2e.sites, "e2e expects").toBeGreaterThanOrEqual(
      E2E_EXPECT_FLOOR.sites,
    );
    expect(e2e.files, "e2e expect files").toBeGreaterThanOrEqual(
      E2E_EXPECT_FLOOR.files,
    );
    // Main 87680b71's reader: 68 of them, each read as unresolved.
    expect(
      misread(
        decided,
        (s) => sources.get(s.at.slice(0, s.at.lastIndexOf(":")))!,
        callTimeoutAt,
      ),
    ).toEqual([]);
    // 1.7 s alone and 4.4 s inside `vitest run src/tests/` (2026-11-29,
    // Windows): one of four suite runs went past vitest's 5 s default.
  }, 60_000);
});

/**
 * Floors for each report's share of the set, about 88% of what main
 * 87680b71 holds: 962 decided src waits in 116 files (what `waitReport`
 * reads), and 237 decided e2e expect sites in 81 files (what the headroom
 * reporter reads). Five more are Playwright `locator.waitFor` calls, which
 * neither report reads; two are runtime (`4 * share`). Losing all of e2e,
 * or every `find*` wait, trips one of them.
 */
const SRC_WAIT_FLOOR = { sites: 850, files: 100 };
const E2E_EXPECT_FLOOR = { sites: 200, files: 70 };
