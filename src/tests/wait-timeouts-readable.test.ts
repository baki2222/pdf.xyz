/**
 * The wait report (time-bound-core.ts, `waitReport`) holds each slow wait to
 * the timeout its call site passes, read from source by `callTimeoutAt`.
 * When it cannot read one it says "unresolved", and a wait it misreads as
 * "default" is held to the wrong number. Until 2026-11-29 it called 68
 * waits unreadable that pass a plain literal, because a placeholder came
 * first (`findByRole("dialog", undefined, { timeout: 15_000 })`), and no
 * test asked whether the timeouts it can see are the ones it reads
 * (follow-ups 1 and 2, .claude/flake-wave2-followups-2026-11-22.md).
 *
 * THE PROPERTY: every timeout a wait passes whose value its own file
 * decides is read, as that value. The value is decided HERE, not by the
 * reader: the JavaScript engine evaluates the timeout expression with the
 * file's numeric `const`s bound, and a number back means the file decides
 * it. A runtime value (`4 * share`, measured mid-test) throws, and is not
 * the reader's to know.
 *
 * THE SET: every wait and matcher call in every source file under src/
 * and e2e/, helpers included (a stack frame can point into e2e/helpers.ts).
 * The options are found by searching EVERY argument, so a reader that stops
 * at the wrong one is caught, which is the shape of the placeholder defect.
 */
import path from "node:path";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { callTimeoutAt, type CallTimeout } from "./time-bound-core";
import { ROOT, rel, walkFiles } from "./wall-clock-corpus";

/** testing-library and vitest waits; `to*` matchers are read as an expect chain. */
const WAIT = /^(waitFor|waitForElementToBeRemoved|find(All)?By[A-Z]\w*)$/;
const WAIT_TEXT = /^(vi\.waitFor|expect\.poll)$/;
const MATCHER = /^to[A-Z]\w*$/;

interface Site {
  at: string;
  line: number;
  column: number;
  matcher: boolean;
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

/**
 * The file's numeric consts, by a regex over the text (not the reader's AST
 * walk): `const NAME = 4_000;`. A name bound to two values is dropped.
 */
function numericConsts(source: string): Map<string, number> {
  const seen = new Map<string, number | null>();
  const re =
    /\bconst\s+([A-Za-z_$][\w$]*)\s*(?::\s*number\s*)?=\s*(\d[\d_]*(?:\.\d+)?)\s*(?:as\s+const\s*)?;/g;
  for (const m of source.matchAll(re)) {
    const v = Number(m[2]!.replace(/_/g, ""));
    const had = seen.get(m[1]!);
    seen.set(m[1]!, had === undefined || had === v ? v : null);
  }
  const out = new Map<string, number>();
  for (const [k, v] of seen) if (v !== null) out.set(k, v);
  return out;
}

/** What the engine makes of `expr` with only the file's numeric consts bound. */
function decide(expr: string, consts: Map<string, number>): number | null {
  try {
    const names = [...consts.keys()];
    const v: unknown = new Function(
      ...names,
      `"use strict"; return (${expr});`,
    )(...names.map((n) => consts.get(n)));
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

/** The same-file `const NAME = { ... }` object, for options passed by name. */
function constObject(
  sf: ts.SourceFile,
  name: string,
): ts.ObjectLiteralExpression | undefined {
  let found: ts.ObjectLiteralExpression | undefined;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.name.text === name &&
      n.initializer &&
      ts.isObjectLiteralExpression(unwrap(n.initializer))
    )
      found = unwrap(n.initializer) as ts.ObjectLiteralExpression;
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

function sitesIn(file: string, source: string): Site[] {
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    /x$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const consts = numericConsts(source);
  const out: Site[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const e = n.expression;
      const name = ts.isIdentifier(e)
        ? e.text
        : ts.isPropertyAccessExpression(e)
          ? e.name.text
          : "";
      const matcher = ts.isPropertyAccessExpression(e) && MATCHER.test(name);
      const positional =
        ts.isPropertyAccessExpression(e) && e.getText(sf) === "vi.waitFor";
      const wait =
        WAIT.test(name) ||
        (ts.isPropertyAccessExpression(e) && WAIT_TEXT.test(e.getText(sf)));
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
          } else if (positional && i === 1) expr = a;
        }
        if (expr) {
          const text = unwrap(expr).getText(sf);
          const where = sf.getLineAndCharacterOfPosition(
            ts.isPropertyAccessExpression(e)
              ? e.name.getStart(sf)
              : n.getStart(sf),
          );
          out.push({
            at: `${file}:${where.line + 1}`,
            line: where.line + 1,
            column: where.character + 1,
            matcher,
            expr: text.replace(/\s+/g, " "),
            want: decide(text, consts),
          });
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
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
      backToExpect: s.matcher,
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

describe("the wait report reads every timeout a file decides", () => {
  it("positive control: planted shapes are decided here, and a blind reader is caught", () => {
    const src = [
      `const WAIT_MS = 3_000;`,
      `const OPTS = { timeout: 2_500 };`,
      `const share = total / 4;`,
      `await screen.findByRole("dialog", undefined, { timeout: 15_000 });`,
      `await screen.findByText("x", {}, { timeout: WAIT_MS } as const);`,
      `await waitFor(cb, { timeout: WAIT_MS * 2 } satisfies Opts);`,
      `await waitFor(cb, OPTS);`,
      `await vi.waitFor(cb, WAIT_MS);`,
      `await expect(row).toBeVisible({ timeout: 4 * share });`,
      `await expect(row).toBeVisible();`,
    ].join("\n");
    const sites = sitesIn("planted-source.ts", src);
    expect(sites.map((s) => [s.line, s.want])).toEqual([
      [4, 15000],
      [5, 3000],
      [6, 6000],
      [7, 2500],
      [8, 3000],
      [9, null],
    ]);
    // A reader that holds everything to the default reports each decided
    // site as misread: this guard can go red.
    expect(
      misread(
        sites,
        () => src,
        () => ({ kind: "default" }),
      ),
    ).toHaveLength(5);
    // The real reader on the same shapes. Main 87680b71's got four of the
    // five wrong: lines 4 and 8 "unresolved", and lines 5 and 6 "default",
    // the silent kind (a wrapper it did not look inside).
    expect(misread(sites, () => src, callTimeoutAt)).toEqual([]);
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
      sites.push(...sitesIn(r, source));
    }
    const decided = sites.filter((s) => s.want !== null);
    // The set's own health. On 87680b71 it held 1,209 sites in the 460 files
    // that mention a timeout: 1,207 decided, in 201 files, and 2 runtime
    // (scan-to-pdf-responsive's `4 * share`). A walker that loses a
    // directory, a callee the matcher loses, or a decider that decides
    // nothing shows here before it can show as a pass.
    expect(decided.length).toBeGreaterThanOrEqual(1000);
    expect(
      new Set(decided.map((s) => s.at.slice(0, s.at.lastIndexOf(":")))).size,
    ).toBeGreaterThanOrEqual(150);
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
