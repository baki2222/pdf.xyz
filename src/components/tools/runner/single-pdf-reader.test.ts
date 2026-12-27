import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import type * as TS from "typescript";
import { describe, expect, it } from "vitest";

const ts = createRequire(import.meta.url)("typescript") as typeof TS;

/**
 * Which single-PDF runners may read their page board with pdfjs.
 *
 * `reader="pdfjs"` lets an owner-only ("permissions") encrypted file through
 * the upload gate — correct for a tool whose pipeline is pdfjs, and a trap for
 * one that then hands the bytes to pdf-lib: the user would configure a job
 * and be refused only at Run. So the rule is a RELATIONSHIP, derived from what
 * each runner does with the bytes, not a list of tool names:
 *
 *   a runner passes reader="pdfjs"  <=>  every function it hands `pdf.bytes`
 *   to opens the document with pdfjs and never with pdf-lib.
 *
 * Both directions matter. The right-to-left half is what found the three
 * tools that had been refusing restricted files for no reason.
 *
 * "Opens with" is read from each function's own body (the call that loads the
 * document), not from the module graph: `text.ts` imports `engine.ts` for an
 * error class, and loading a module is not running a function.
 */

const RUNNER_DIR = __dirname;
const PDF_DIR = join(__dirname, "..", "..", "..", "lib", "pdf");

const PDFJS_OPEN = /\b(loadPdfjs|awaitPdfjsDocument|readPagesWithPdfjs)\s*\(/;
const PDF_LIB_OPEN = /\b(loadPdf|loadPdfLib|load|PDFDocument\.load)\s*\(/;

/**
 * A second look with pdf-lib that a refusal does not stop: the letters a file
 * names beside its shapes (`namedLettersReader`, 2026-12-26). A file that
 * pdf-lib refuses is read as pdf.js reads it, which named-letters.test.ts holds
 * on a restricted one, so the visitor is never refused at Run. The library
 * itself is loaded for it, which opens nothing.
 *
 * For the functions named here and no other, and not if they throw: one more
 * that swallows a refusal is a new question (review of 2026-12-26; until then
 * any body with such a line was let through). Asked for the second on
 * 2026-12-27, `ownFactsReader`: the weight a file states for a Type 3 font.
 * Refused, its words keep what their shapes say, which own-unit-styles.test.ts
 * holds on a restricted file.
 */
const LOOK = /\bloadPdf\(\w+\)\.catch\(\(\) => null\)/;
const LOOKERS = [
  "named-letters.ts#namedLettersReader",
  "own-unit-styles.ts#ownFactsReader",
];
const withoutLook = (body: string, at: string) =>
  LOOKERS.some((looker) => at.endsWith(looker)) &&
  LOOK.test(body) &&
  !/\bthrow\b/.test(body)
    ? body.replace(LOOK, "").replace(/\bloadPdfLib\(\)/, "")
    : body;

const SEARCH_DIRS = [PDF_DIR, RUNNER_DIR];

/** Every non-test source file in SEARCH_DIRS, read once per run. */
let sources: { file: string; text: string }[] | null = null;
const searchSources = (): { file: string; text: string }[] =>
  (sources ??= SEARCH_DIRS.flatMap((dir) =>
    readdirSync(dir)
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      .map((file) => ({
        file: join(dir, file),
        text: readFileSync(join(dir, file), "utf8"),
      })),
  ));

interface Definition {
  file: string;
  body: string;
}

/**
 * Memoized per name (and calling file): the recursive walk asks for the same
 * callees many times, and re-reading and re-scanning two directories on every
 * lookup took ~8 s and timed out on a slower filesystem.
 */
const bodies = new Map<string, Definition | null>();

/** Where each exported function is defined first, found in one pass. */
let exportsAt: Map<string, { file: string; text: string; at: number }> | null =
  null;
function exportedAt(name: string) {
  if (!exportsAt) {
    exportsAt = new Map();
    for (const { file, text } of searchSources())
      for (const m of text.matchAll(/export (?:async )?function (\w+)\s*[(<]/g))
        if (!exportsAt.has(m[1]!))
          exportsAt.set(m[1]!, { file, text, at: m.index });
  }
  return exportsAt.get(name);
}

/** The body from `start` up to the next top-level declaration. */
function bodyFrom(text: string, start: number): string {
  const rest = text.slice(start + 1);
  const end = rest.search(
    /\n(export |function |async function |const |\/\*\*)/,
  );
  return end < 0 ? rest : rest.slice(0, end);
}

/**
 * The definition a call to `name` runs: a function of that name in the
 * CALLING file (`from`) when there is one — exported or not — and otherwise
 * `export (async) function name(` anywhere in src/lib/pdf or the runners.
 *
 * Module-private functions since the integration of wave1/l01-page-leak: the
 * text extractors open the document in ONE private helper both of them call
 * (`readPageTextItems`), and a search for exported definitions answered
 * "opens no document" for both — a blind classifier, not a clean one. A
 * private function is looked for only in the file that calls it, as the
 * language resolves it; searched everywhere, one module's private helper
 * answered for another module's call of the same name.
 */
function functionBody(name: string, from?: string): Definition | null {
  const key = `${from ?? ""}#${name}`;
  if (bodies.has(key)) return bodies.get(key)!;
  let found: Definition | null = null;
  const local = new RegExp(
    `\\n(?:export )?(?:async )?function ${name}\\s*[(<]`,
  );
  const own = from
    ? searchSources().find((source) => source.file === from)
    : undefined;
  const at = own ? own.text.search(local) : -1;
  if (own && at >= 0) {
    found = { file: own.file, body: bodyFrom(own.text, at + 1) };
  } else {
    const source = exportedAt(name);
    if (source)
      found = { file: source.file, body: bodyFrom(source.text, source.at) };
  }
  bodies.set(key, found);
  return found;
}

type Opener = "pdfjs" | "pdf-lib";

/**
 * Functions that run ONLY once a load has already failed — every call to them
 * in the searched sources sits in a `catch` clause. DERIVED, never listed.
 *
 * Since the integration of wave1/l01-page-leak, pdf-lib's refusal of an
 * encrypted file is classified by asking pdf.js whether it opens without a
 * password (`pdfLoadError` → `classifyPdfAccess`, which now awaits through
 * `awaitPdfjsDocument`). That pdf.js open decides which refusal to SHOW; it
 * reads nothing for the tool, and a pdf-lib tool is not a pdfjs reader because
 * it can explain why pdf-lib refused. Without this, every pdf-lib engine
 * classified as `["pdf-lib", "pdfjs"]`.
 */
let refusalOnly: Set<string> | null = null;
function refusalOnlyFunctions(): Set<string> {
  if (refusalOnly) return refusalOnly;
  const inCatch = new Map<string, boolean>();
  for (const { file, text } of searchSources()) {
    const sf = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      false,
      file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    // `caught`: inside a `catch`, with no function begun since.
    const visit = (node: TS.Node, caught: boolean): void => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const name = node.expression.text;
        inCatch.set(name, (inCatch.get(name) ?? true) && caught);
      }
      const within =
        ts.isCatchClause(node) || (caught && !ts.isFunctionLike(node));
      ts.forEachChild(node, (child) => visit(child, within));
    };
    visit(sf, false);
  }
  refusalOnly = new Set(
    [...inCatch].filter(([, only]) => only).map(([name]) => name),
  );
  return refusalOnly;
}

/**
 * Which libraries `name` opens a document with — directly, or through the
 * functions it calls (a thumbnail hook reaches pdfjs via its renderer).
 */
function openersOf(
  name: string,
  seen = new Set<string>(),
  from?: string,
): Set<Opener> {
  const found = new Set<Opener>();
  const definition = functionBody(name, from);
  if (definition === null) return found;
  const key = `${definition.file}#${name}`;
  if (seen.has(key)) return found;
  seen.add(key);
  const body = withoutLook(definition.body, key);
  if (PDFJS_OPEN.test(body)) found.add("pdfjs");
  if (PDF_LIB_OPEN.test(body)) found.add("pdf-lib");
  for (const [, callee] of body.matchAll(/\b([A-Za-z_]\w*)\s*\(/g)) {
    // A refusal's explanation is not a read (see refusalOnlyFunctions).
    if (callee === name || refusalOnlyFunctions().has(callee!)) continue;
    for (const o of openersOf(callee!, seen, definition.file)) found.add(o);
  }
  return found;
}

function openerOf(name: string): Opener[] {
  if (functionBody(name) === null) {
    throw new Error(`no definition found for ${name}()`);
  }
  const found = openersOf(name);
  // An unexplained answer is fatal, not a default.
  if (found.size === 0) throw new Error(`${name}() opens no document`);
  return [...found].sort();
}

interface Runner {
  file: string;
  reader: "pdfjs" | "pdf-lib";
  consumers: string[];
  /** Consumers that arrived through a seam's default (see seamDefault). */
  seams: string[];
  /** The component the runner file exports, for the mount check. */
  component: string | null;
}

/**
 * A runner may take its engine as a parameter so a test can hand in a fake
 * (`extract = extractPdfText` in pdf-to-text-runner.tsx, added 2026-11-06 for
 * the result-line test of audit #50). What runs on the page is the DEFAULT,
 * and only if the page passes nothing, so a consumer reached through a seam
 * is judged by its default here, and the mount test below holds the page to
 * passing no props. Left unfollowed, the seam's name had no definition and
 * the walk stopped ("no definition found for extract()").
 *
 * The same holds for a deps OBJECT a test swaps and puts back
 * (`redactRunnerDeps = { redact: redactPdf }` in redact-runner.tsx, added
 * 2026-11-07 because a `vi.mock` of the engine left the shared module cache
 * bound to the stub): `name: default` is followed like `name = default`.
 */
function seamDefault(source: string, name: string): string | null {
  const m = new RegExp(
    `[{,]\\s*${name}\\s*[=:]\\s*([A-Za-z_]\\w*)\\s*[,}]`,
  ).exec(source);
  return m ? m[1]! : null;
}

const TOOL_RUNNER = join(RUNNER_DIR, "tool-runner.tsx");

function singlePdfRunners(): Runner[] {
  return readdirSync(RUNNER_DIR)
    .filter((f) => f.endsWith(".tsx") && !f.includes(".test."))
    .map((file) => ({
      file,
      source: readFileSync(join(RUNNER_DIR, file), "utf8"),
    }))
    .filter(({ source }) => /<SinglePdfRunner\b/.test(source))
    .map(({ file, source }) => {
      const called = [
        ...new Set(
          [...source.matchAll(/\b(\w+)\(\s*pdf\.bytes\b/g)].map((m) => m[1]!),
        ),
      ];
      const seams = called.filter(
        (name) =>
          functionBody(name, join(RUNNER_DIR, file)) === null &&
          seamDefault(source, name) !== null,
      );
      return {
        file,
        reader: /<SinglePdfRunner\b[^>]*\breader="pdfjs"/.test(source)
          ? ("pdfjs" as const)
          : ("pdf-lib" as const),
        consumers: [
          ...new Set(
            called.map((name) =>
              seams.includes(name) ? seamDefault(source, name)! : name,
            ),
          ),
        ],
        seams,
        component: /export function (\w+)\s*\(/.exec(source)?.[1] ?? null,
      };
    });
}

describe("single-PDF runners read with the library they run on", () => {
  it("POSITIVE CONTROLS: the classifier tells the two libraries apart", () => {
    expect(openerOf("extractPages")).toEqual(["pdf-lib"]);
    expect(openerOf("rasterizePdf")).toEqual(["pdfjs"]);
    expect(openerOf("extractPdfText")).toEqual(["pdfjs"]);
    expect(openerOf("usePdfThumbnails")).toEqual(["pdfjs"]);
    expect(() => openerOf("noSuchFunction")).toThrow(/no definition/);
  });

  it("POSITIVE CONTROLS: a look that a refusal does not stop, and one that it does", () => {
    const look = "const lib = await loadPdfLib(); loadPdf(b).catch(() => null)";
    const opens = (body: string, at = `/lib/pdf/${LOOKERS[0]}`) =>
      PDF_LIB_OPEN.test(withoutLook(body, at));
    expect(opens(look)).toBe(false);
    expect(opens(`${look}; loadPdf(b)`)).toBe(true);
    expect(opens("loadPdf(b)")).toBe(true);
    expect(opens(`${look}; if (!doc) throw new Error()`)).toBe(true);
    expect(opens(look, "/lib/pdf/other.ts#namedLettersReader")).toBe(true);
    // The places it is written, so that nothing else asks for the same.
    expect(
      searchSources()
        .filter(({ text }) => LOOK.test(text))
        .map(({ file }) => file.split(/[\\/]/).pop()),
    ).toEqual(["named-letters.ts", "own-unit-styles.ts"]);
  });

  // The refusal path is derived, in both directions: pdf-lib's refusal
  // classifier runs only in a catch; the loader it explains does not.
  it("POSITIVE CONTROLS: the refusal path and the seams are found", () => {
    expect(refusalOnlyFunctions().has("pdfLoadError")).toBe(true);
    expect(refusalOnlyFunctions().has("loadPdf")).toBe(false);
    // A seam resolves to its default only in a parameter list.
    expect(
      seamDefault(
        "function R({ extract = extractPdfText }: P = {})",
        "extract",
      ),
    ).toBe("extractPdfText");
    expect(seamDefault("const extract = pickEngine();", "extract")).toBeNull();
    // …and in a deps object, past its type annotation.
    expect(
      seamDefault(
        "const d: { redact: typeof redactPdf } = {\n  redact: redactPdf,\n};",
        "redact",
      ),
    ).toBe("redactPdf");
  }, 30_000);

  const runners = singlePdfRunners();

  it("a seam is judged by its default, and the page mounts that runner with no props", () => {
    const seamed = runners.filter((r) => r.seams.length > 0);
    // Health: the one seam this was written for is found (a corpus that
    // quietly loses it would pass the mount check vacuously).
    expect(seamed.map((r) => r.file)).toContain("pdf-to-text-runner.tsx");
    const mount = readFileSync(TOOL_RUNNER, "utf8");
    for (const r of seamed) {
      for (const seam of r.seams)
        expect(r.consumers, r.file).not.toContain(seam);
      expect(r.component, `${r.file} exports no component`).toBeTruthy();
      // The default runs only if the page passes nothing for the seam.
      expect(mount, `${r.component} is mounted`).toContain(
        `<${r.component} />`,
      );
      expect(mount).not.toMatch(new RegExp(`<${r.component}\\s+\\w`));
    }
  });

  it("health check: the walk found the runners, and the runners' byte consumers", () => {
    expect(runners.length).toBeGreaterThan(15);
    // Most runners hand the bytes to at least one engine function by name.
    expect(
      runners.filter((r) => r.consumers.length > 0).length,
    ).toBeGreaterThan(10);
  });

  /**
   * Consumers that read the bytes with neither library, each with the folder
   * that holds the reader. openerOf() rightly refuses them ("opens no
   * document"), so what they may not reach is read from the folder instead.
   */
  const OWN_READERS: Record<string, string> = {
    // Verify PDF Signatures (2026-12-23): a library's parse would hide the
    // very bytes a signature covers.
    checkFile: join(process.cwd(), "src/lib/pdf/signature-check"),
  };

  it("a consumer with its own reader reaches neither library", () => {
    for (const [name, dir] of Object.entries(OWN_READERS)) {
      expect(runners.some((r) => r.consumers.includes(name))).toBe(true);
      const sources = readdirSync(dir)
        .filter((f) => f.endsWith(".ts") && !f.includes(".test."))
        .map((f) => readFileSync(join(dir, f), "utf8"));
      expect(sources.length).toBeGreaterThan(3);
      for (const source of sources)
        expect(source).not.toMatch(
          /(from|import\(?)\s*"[^"]*(pdf-?lib|pdf-?js)/i,
        );
    }
  });

  for (const runner of runners) {
    it(`${runner.file}`, () => {
      const openers = runner.consumers
        .filter((name) => !(name in OWN_READERS))
        .flatMap(openerOf);
      if (runner.reader === "pdfjs") {
        // Nothing downstream may reach pdf-lib, and there must BE a downstream.
        expect(runner.consumers.length).toBeGreaterThan(0);
        expect(openers).not.toContain("pdf-lib");
      } else if (openers.length > 0) {
        expect(
          openers,
          `${runner.file} only runs pdfjs — it should read with reader="pdfjs"`,
        ).toContain("pdf-lib");
      }
    });
  }

  it("the three pdfjs-only tools are the ones found (a count, so a new one is noticed)", () => {
    expect(
      runners
        .filter((r) => r.reader === "pdfjs")
        .map((r) => r.file)
        .sort(),
    ).toEqual([
      // 2026-12-23: PDF to EPUB and PDF to HTML, the sixth and seventh.
      "pdf-to-epub-runner.tsx",
      "pdf-to-html-runner.tsx",
      "pdf-to-image-runner.tsx",
      "pdf-to-markdown-runner.tsx",
      "pdf-to-text-runner.tsx",
      // 2026-12-23: PDF to TIFF, the fifth.
      "pdf-to-tiff-runner.tsx",
      // 2026-12-23: Verify PDF Signatures, the sixth: its checker reads the
      // file's own bytes and never reaches pdf-lib.
      "verify-signatures-runner.tsx",
      // 2026-11-10: PDF Viewer, the fourth (its open, `acquireViewerPdf`,
      // reaches `openViewerPdf` and pdf.js alone).
      "viewer-runner.tsx",
    ]);
  });
});
