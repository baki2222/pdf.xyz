// @vitest-environment node
/**
 * Static guard for the load-bearing deployment rule: the web app must never
 * eagerly import the worker daemon runtime or a native subprocess module.
 * Those are Node-only (they shell out / pull the queue + S3 signer) and belong
 * exclusively to the out-of-band worker image and the CLI.
 *
 * A web route MAY still reach them behind `await import(...)` — the `/status`
 * route probes the native engine that way, and the adapter lazy-loads the
 * local-dev worker — so only STATIC imports (`import … from` / `export … from` /
 * side-effect `import "…"`) are forbidden. This encodes the boundary that keeps
 * `node:child_process` out of the web bundle and stops the app from ever
 * becoming the daemon; a new eager import from a route trips it.
 */
import type * as TS from "typescript";
import { createRequire } from "node:module";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ts = createRequire(import.meta.url)("typescript") as typeof TS;

const ROOT = process.cwd();
const SRC = path.join(ROOT, "src");

/**
 * THE FORBIDDEN SET IS DISCOVERED, NOT TYPED.
 *
 * History: until 2026-09 this was a hand-typed list of six substrings. Eleven
 * non-test files import `node:child_process`; the list named three of them, so
 * a route statically importing `office-conversion/native` or
 * `html-render/native` passed — and the check was one hop deep, so a file that
 * reached `child_process` THROUGH another module (`local-dev.ts`, via
 * `pdf-security/native`) was invisible even when named.
 *
 * Now: seed with every file whose static imports include `child_process`,
 * plus {@link EXTRA_SEEDS}; close over "is statically imported by"; and require
 * the closure to be exactly the modules {@link ALLOWED} lets be Node-only.
 * `import type` / `export type` edges are NOT followed — they are erased at
 * runtime, and following them would widen the set (CLAUDE.md rule 4).
 */
const CHILD_PROCESS = new Set(["node:child_process", "child_process"]);

/**
 * Node-only modules that do not spawn but must not reach a web bundle either.
 * `pdf/noto-source` resolves the Noto TTFs out of node_modules with `node:fs`
 * for the copy step, the coverage generator and the guards; an eager import
 * from a component would drag the filesystem into the client bundle — the
 * exact regression the pdf-lib dynamic boundary exists to prevent. The browser
 * fetches these faces from `public/`; it never resolves a package.
 */
const EXTRA_SEEDS = ["src/lib/pdf/noto-source.ts"];

/**
 * The modules permitted to be in the Node-only closure — each reached only via
 * lazy `import()`, the CLI, or tests, never eagerly by a route, component or
 * barrel. The closure must EQUAL this set: a member missing from it is an
 * offender, and an entry the closure no longer reaches is stale.
 */
const ALLOWED = new Set(
  [
    "src/lib/workers/compression/native.ts",
    // The process that reads a visitor's PDF (2026-12-23): the one module
    // that starts it, the deps the daemon wires it with, and its start-up
    // proof. The child's own file loads its engines when a job needs one.
    "src/lib/workers/isolate/runner.ts",
    "src/lib/workers/isolate/deps.ts",
    "src/lib/workers/isolate/capability.ts",
    "src/lib/workers/isolate/editing-capability.ts",
    // Its tests' cases, their misbehaving child, and the scripts they run
    // and kill.
    "src/tests/isolate/runner-suite.ts",
    "src/tests/isolate/bad.child.ts",
    "src/tests/isolate/full.ts",
    "src/tests/isolate/parent.ts",
    "src/tests/isolate/stops.ts",
    "src/lib/workers/pdf-security/native.ts",
    "src/lib/workers/pdf-structure/native.ts",
    "src/lib/workers/pdf-archive/native.ts",
    "src/lib/workers/html-render/native.ts",
    // EPUB to PDF's deps builder: the HTML renderer's Chromium runner.
    "src/lib/workers/epub/native.ts",
    "src/lib/workers/office-conversion/native.ts",
    "src/lib/workers/ocr-native.ts",
    // Poppler's recorded answers through the worker's own deps, for tests of
    // Extract Tables and PDF to Excel; nothing in it starts a process.
    "src/tests/left-to-right-table-pins.ts",
    // The Office tools on pages in Indian scripts (2026-12-27).
    "src/tests/indic-office.ts",
    // The `pdftotext` subprocess runner and every deps builder that wires it.
    // The web path must keep using the pdfjs extractors in `@/lib/pdf/*`; these
    // are reached only through `daemon/runtime` and the lazy local-dev adapter.
    "src/lib/workers/pdf-text/native.ts",
    "src/lib/workers/pdf-office-export/native.ts",
    "src/lib/workers/table-extract/native.ts",
    // PDF to SVG's mutool runner (2026-12-27).
    "src/lib/workers/pdf-to-svg/native.ts",
    // SVG to PDF's deps builder: the HTML renderer's Chromium runner.
    "src/lib/workers/svg-to-pdf/native.ts",
    // The four AI engines read a PDF's selectable text before prompting a model,
    // so they take the same native extractor rather than the browser-only pdfjs one.
    "src/lib/workers/summarize/native.ts",
    "src/lib/workers/translate/native.ts",
    "src/lib/workers/ai-extract/native.ts",
    "src/lib/workers/chat-with-pdf/native.ts",
    // Translate PDF's reflowed PDF (2026-11-15): the poppler readers the
    // language proof judges a print with (`pdffonts`, `pdftotext`,
    // `pdftoppm`), the proof that builds on them and `translate/native`, and
    // the delivery-size measurement that reads the proof's samples. Reached
    // only by the daemon, the in-image proof script and tests.
    "src/lib/workers/translate/pdf-readers.ts",
    "src/lib/workers/translate/pdf-capability.ts",
    "src/lib/workers/translate/pdf-measure.ts",
    // Translate's reading-order proof (2026-11-16, audit #29 slice 3): it
    // runs `translateDeps(env).extract`, the image's real pdftotext. Reached
    // only by the daemon's proved-capability table, the in-image proof
    // script and tests.
    "src/lib/workers/translate/reading-order-capability.ts",
    // Translate's page-map proof (2026-11-16, audit #29 slice 4): it runs
    // `translateDeps(env)` (the image's pdftotext and Chromium) and
    // `resolveNativePdfTextReader`. Reached only by the daemon's
    // proved-capability table, the in-image proof script and tests.
    "src/lib/workers/translate/page-map-capability.ts",
    // Translate's page-range proof (2026-11-16, audit #29 slice 6): it runs
    // `translateDeps(env)` (the image's pdftotext extractor). Reached only by
    // the daemon's proved-capability table, the in-image proof script
    // (`scripts/worker-translate-page-range-proof.ts`) and tests.
    "src/lib/workers/translate/page-range-capability.ts",
    // Chat with PDF's page-selection proof (2026-11-16, slice 3): it runs the
    // daemon's chat deps (`chat-with-pdf/native`, the `pdftotext` runner).
    // Reached only by the daemon's proved-capability table, the in-image
    // proof script (`scripts/worker-chat-retrieval-proof.ts`) and tests.
    "src/lib/workers/chat-with-pdf/retrieval-capability.ts",
    // Summarize PDF's page-range proof (2026-11-16, slice 5): it runs the
    // daemon's summarize deps (`summarize/native`, the `pdftotext` runner).
    // Reached only by the daemon's proved-capability table, the in-image
    // proof script (`scripts/worker-summarize-pages-proof.ts`) and tests.
    "src/lib/workers/summarize/pages-capability.ts",
    // Excel to PDF's CSV-choice proof (2026-11-17, competitor audit #18): it
    // builds the image's own LibreOffice runner (`office-conversion/native`)
    // around a recording stand-in for soffice. Reached only by the daemon's
    // proved-capability table and tests.
    "src/lib/workers/office-conversion/csv-capability.ts",
    // Excel to PDF's page-setup-for-any-format proof (2026-11-28, audit wave
    // 2 excel-to-pdf#1): the image's own LibreOffice runner around a
    // recording stand-in for soffice, as the CSV proof above. Reached only
    // by the daemon's proved-capability table and tests.
    "src/lib/workers/office-conversion/sheet-setup-capability.ts",
    // PowerPoint to PDF's Show/template-file proof and its notes/hidden-slide
    // options proof (2026-11-29, audit wave 2 powerpoint-to-pdf#2 and #3):
    // the image's own LibreOffice runner around a recording stand-in for
    // soffice, as the proofs above. Reached only by the daemon's
    // proved-capability table and tests.
    "src/lib/workers/office-conversion/slide-inputs-capability.ts",
    "src/lib/workers/office-conversion/slide-export-capability.ts",
    // Word to PDF's PDF type proof (2026-12-23, audit wave 2 word-to-pdf#7):
    // the same recording stand-in for soffice, reached the same way.
    "src/lib/workers/office-conversion/word-export-capability.ts",
    // OCR PDF's owner-password proof (2026-11-17, competitor-audit backlog
    // #11): it builds the image's own OCR runner (`ocr-native`) and qpdf
    // runner (`pdf-security/native`) around recording stand-ins for the two
    // processes. Reached only by the daemon's proved-capability table and
    // tests.
    "src/lib/workers/ocr-owner-capability.ts",
    // Protect PDF's low quality printing proof (2026-12-23, audit
    // protect-pdf#4): one real job on `nativePdfSecurityDeps(env)`, the
    // image's own qpdf. Reached only by the daemon's proved-capability table
    // and tests.
    "src/lib/workers/pdf-security/low-print-capability.ts",
    // The PDF to Office pages' and Extract Tables' PDF-password proof
    // (2026-12-23, audit wave 2 pdf-to-word#8): the image's own qpdf runner
    // (`pdf-security/native`) around a recording stand-in for the process.
    // Reached only by the daemon's proved-capability table and tests.
    "src/lib/workers/open-password-capability.ts",
    // The start-up proof of OCR's clean-up (2026-12-23), wired by the daemon.
    "src/lib/workers/ocr-clean-capability.ts",
    // PDF to PDF/A's carried-fields proof (2026-11-22, audit wave 2
    // pdf-to-pdfa#3): one real job on `nativePdfArchiveDeps(env)`, the
    // image's own Ghostscript. Reached only by the daemon's proved-capability
    // table and tests.
    "src/lib/workers/pdf-archive/docinfo-capability.ts",
    // The proof that Ghostscript's copy keeps its letters (2026-12-27): the
    // isolated deps' Ghostscript and the image's pdftotext. Reached only by
    // the daemon's proved-capability table, the two in-image proof scripts
    // and tests.
    "src/lib/workers/text-layer/letters-capability.ts",
    // PDF to SVG's image proof (2026-12-27), which asks for the same words on
    // the same pages. Reached only by `scripts/worker-svg-proof.ts`,
    // `scripts/worker-prove-tools.ts` and tests.
    "src/lib/workers/pdf-to-svg/proof-letters.ts",
    "src/lib/workers/pdf-to-svg/image-proof.ts",
    // SVG to PDF's printer (2026-12-27): it drives the Chromium runner.
    // Reached only by its deps builder (`svg-to-pdf/native.ts`) and proof.
    "src/lib/workers/svg-to-pdf/render.ts",
    // The check for a picture Ghostscript left out (2026-12-27): it runs
    // poppler. Reached only by the three Ghostscript runners.
    "src/lib/workers/page-pictures/after-ghostscript.ts",
    "src/lib/workers/page-pictures/pictures-capability.ts",
    // The proof that a page in a shadow is read (2026-12-27): the image's own
    // OCRmyPDF and poppler. Reached only by the daemon's proved-capability
    // table, the in-image proof and tests.
    "src/lib/workers/ocr-light/light-capability.ts",
    "src/lib/workers/ocr-light/light-proof.ts",
    "src/lib/workers/local-dev.ts",
    "src/lib/workers/daemon/runtime.ts",
    // 2026-11-15: the daemon's proved-capability table (every proof, incl.
    // the Chromium language proof) and the publisher that composes it, split
    // out of `scripts/worker-daemon.ts` so the HEALTHCHECK can read cached
    // proofs. Imported only by that script and tests, never by the barrel.
    "src/lib/workers/daemon/proved-capabilities.ts",
    "src/lib/workers/daemon/heartbeat-publisher.ts",
    // The same proofs beside the jobs; loaded by the publisher alone.
    "src/lib/workers/daemon/warm-start.ts",
    // Seed via EXTRA_SEEDS; reached only by the copy/coverage scripts and tests.
    "src/lib/pdf/noto-source.ts",
    // Portable-pnpm subprocess resolution: only reached by the release CLI
    // scripts (`scripts/worker-release-*.ts`) and worker `cli.smoke.test.ts`
    // helpers, never by a web route/component/barrel.
    // (A `src/tests/exec-pnpm.ts` entry sat here naming a file that no longer
    // exists — the stale-entry check below found it.)
    "src/lib/workers/exec-pnpm.ts",
    // Subprocess runner for the worker `cli.smoke.test.ts` tier: spawns the real
    // `tsx scripts/worker-*.ts` binary end-to-end. Node-only by design and pulled
    // in exclusively by smoke-test helpers, never by a web route/component/barrel.
    "src/tests/run-worker-cli.ts",
    // Reads the shipped Noto TTFs so a test embeds the same bytes a browser
    // would have downloaded. Test-side only: `setup.ts` is vitest's setupFile
    // and `unicode-fonts.ts` is pulled in by `*.test.ts` files. Neither is
    // reachable from a route, a component or a barrel.
    "src/tests/unicode-fonts.ts",
    // Starts Python for the checks of `ocr-light/even_light.py`: their test
    // and the in-image proof only.
    "src/tests/ocr-light/run-checks.ts",
    // Test-only: the Chromium launcher that stops the whole tree (2026-12-28).
    "src/tests/browser-processes.ts",
    "src/tests/browser-watchdog.ts",
    "src/tests/tracked-browsers.ts",
    "src/tests/setup.ts",
    // Spawns `render-tool-pages.ts` in a fresh process and parses the tool
    // pages' JSON-LD back out of the markup. Imported only by `*.test.ts` copy
    // guards; nothing on a route, a component or a barrel reaches it.
    "src/tests/rendered-tool-pages.ts",
    // Probes PATH for a POPPLER `pdftotext` (spawning `-v`) and hashes RC4
    // keys for the hand-written encrypted fixtures. Pulled in only by the PDF
    // to Office `*.test.ts(x)` files, never by a route, component or barrel.
    "src/tests/pdf-office-fixtures.ts",
    // 2026-11-15: PDF to Word's discovered fixture corpus runs the engine on
    // production's deps (`pdf-office-export/native`), and the formatting
    // cost probe runs it in a fresh process (spawned by
    // `docx-run-style.cap.test.ts`). Test-side only, like the line above.
    "src/tests/docx-word-corpus.ts",
    "src/tests/docx-run-style-measure.ts",
    // Builds the Extract tables proof PDFs from `pdf-office-fixtures`, so it
    // inherits that module's PATH probe. Imported by the table-extract
    // `*.test.ts` files and the proof script, never by a route, component or
    // barrel. (Added at the wave-1 L03 merge: L03 wrote it against a
    // direct-importers check; this closure check sees the transitive edge.)
    "src/tests/table-extract-fixtures.ts",
    // #28 slice 3 (wraps), 2026-11-16: the capture registry for the worker
    // image's poppler builds its PDFs from the two fixture modules above, so
    // it inherits their PATH probe. Imported by
    // `poppler-samples-image.test.ts` and `scripts/capture-flow-image.ts`,
    // never by a route, component or barrel. (Named by this check on the
    // copy part's full run; the capture part's run lumped it with the
    // build-dependent deploy failures.)
    "src/tests/poppler-image-fixtures.ts",
    // Audit #29 slice 6, 2026-11-16: the composed-chain harness for
    // Translate's chosen pages runs the translate processor (and so its
    // Node-only reading-order imports) under the route's cap. Imported only
    // by `translate-page-range.chain.test.ts` and
    // `translate-page-range.property.test.ts`, never by a route, component
    // or barrel.
    "src/tests/translate-page-range-chain.ts",
    // Spawns Windows PowerShell for the two PowerPoint instruments
    // (`scripts/prove-pptx-opens.ts`, `scripts/measure-pptx-fidelity.ts`) and
    // its own `*.test.ts`; nothing on a route, a component or a barrel
    // reaches it. (Added 2026-10-11, when this check named it on first run.)
    "src/tests/powershell-json.ts",
    // Reads the poppler recordings and runs PDF to Word's writer on them, on
    // production's settings (`pdf-text/native-config`). Imported by the pin
    // tests of left-to-right pages and the script that writes the pins, never
    // by a route, component or barrel (2026-12-27).
    "src/tests/flow-recordings.ts",
    "src/tests/left-to-right-pins.ts",
    // The wall-clock guard's corpus: spawns `playwright test --list` to
    // derive the e2e set. Imported by the audit and the debt writer, which
    // only `wall-clock-bounds.test.ts` imports. (Added 2026-11-21, when this
    // check named all three on first run.)
    "src/tests/wall-clock-corpus.ts",
    "src/tests/wall-clock-audit.ts",
    "src/tests/wall-clock-debt-writer.ts",
    // The hostile-input hang runner: spawns `node --import tsx <child>` so a
    // hang can be killed (a synchronous parser blocks vitest's event loop).
    // Imported only by `*.test.ts` files. Its child scripts print through
    // `src/tests/hostile/report.ts`, which spawns nothing, so they stay out
    // of this closure. (Added 2026-11-08; this check named the runner and
    // eleven child scripts until reportResult moved out of it.)
    "src/tests/hostile/bounded.ts",
    // Its one child that calls the daemon's own readers (Chromium's among them),
    // to count their steps. It starts no process, and only a test runs it.
    "src/tests/hostile/parse-cost.child.ts",
  ].map((rel) => path.join(ROOT, rel)),
);

/** All non-test `.ts`/`.tsx` files under `src/`. */
function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walk(full));
    } else if (
      /\.tsx?$/.test(entry.name) &&
      !/\.(test|spec)\.tsx?$/.test(entry.name)
    ) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Specifiers of STATIC, RUNTIME imports: `import … from`, `export … from`,
 * side-effect `import "…"`. Parsed with TypeScript, so `import type`,
 * `export type`, and an import whose every binding is `type`-qualified are
 * skipped (erased at runtime), and a dynamic `import()` is never an edge.
 */
function staticImportSpecifiers(file: string, source: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false);
  const specs: string[] = [];
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt)) {
      const clause = stmt.importClause;
      if (clause?.isTypeOnly) continue;
      const named = clause?.namedBindings;
      const allTypes =
        !!clause &&
        !clause.name &&
        !!named &&
        ts.isNamedImports(named) &&
        named.elements.length > 0 &&
        named.elements.every((e) => e.isTypeOnly);
      if (allTypes) continue;
      if (ts.isStringLiteral(stmt.moduleSpecifier))
        specs.push(stmt.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier) {
      if (stmt.isTypeOnly) continue;
      const clause = stmt.exportClause;
      if (
        clause &&
        ts.isNamedExports(clause) &&
        clause.elements.length > 0 &&
        clause.elements.every((e) => e.isTypeOnly)
      )
        continue;
      if (ts.isStringLiteral(stmt.moduleSpecifier))
        specs.push(stmt.moduleSpecifier.text);
    }
  }
  return specs;
}

const EXTENSIONS = [".ts", ".tsx", "/index.ts", "/index.tsx"];

/** Resolve `@/…` and relative specifiers to a real file, or null (packages). */
function resolveSpecifier(
  importer: string,
  spec: string,
  exists: (file: string) => boolean,
): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join(SRC, spec.slice(2));
  else if (spec.startsWith("."))
    base = path.resolve(path.dirname(importer), spec);
  else return null;
  if (/\.tsx?$/.test(base) && exists(base)) return base;
  for (const ext of EXTENSIONS) if (exists(base + ext)) return base + ext;
  return null;
}

interface Graph {
  seeds: Set<string>;
  closure: Set<string>;
}

/**
 * ONE implementation over a file → source map, so the positive control below
 * runs the same detector the corpus does rather than a second opinion.
 */
function nodeOnlyClosure(sources: Map<string, string>): Graph {
  const exists = (f: string) => sources.has(f);
  const importedBy = new Map<string, Set<string>>();
  const seeds = new Set<string>(EXTRA_SEEDS.map((r) => path.join(ROOT, r)));
  for (const [file, source] of sources) {
    for (const spec of staticImportSpecifiers(file, source)) {
      if (CHILD_PROCESS.has(spec)) {
        seeds.add(file);
        continue;
      }
      const target = resolveSpecifier(file, spec, exists);
      if (!target) continue;
      if (!importedBy.has(target)) importedBy.set(target, new Set());
      importedBy.get(target)!.add(file);
    }
  }
  const closure = new Set<string>();
  const queue = [...seeds].filter(exists);
  while (queue.length) {
    const file = queue.pop()!;
    if (closure.has(file)) continue;
    closure.add(file);
    for (const importer of importedBy.get(file) ?? []) queue.push(importer);
  }
  return { seeds, closure };
}

const rel = (file: string) =>
  path.relative(ROOT, file).split(path.sep).join("/");

describe("web-eager modules do not statically import Node-only worker internals", () => {
  const files = walk(SRC);
  const sources = new Map(files.map((f) => [f, readFileSync(f, "utf8")]));
  const { seeds, closure } = nodeOnlyClosure(sources);

  it("scans a meaningful number of source files", () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it("discovers a plausible Node-only set (health check)", () => {
    // Eleven non-test files import child_process today; a collapse of the
    // walk or the resolver would shrink this and pass everything below.
    expect(seeds.size).toBeGreaterThanOrEqual(10);
    const members = [...closure].map(rel);
    for (const member of [
      "src/lib/workers/office-conversion/native.ts",
      "src/lib/workers/html-render/native.ts",
      // Reaches child_process only THROUGH pdf-security/pdf-structure native.
      "src/lib/workers/local-dev.ts",
      "src/lib/pdf/noto-source.ts",
    ])
      expect(members, member).toContain(member);
  });

  it("the Node-only closure is exactly the allowlist", () => {
    const offenders = [...closure].filter((f) => !ALLOWED.has(f)).map(rel);
    expect(offenders).toEqual([]);
    const stale = [...ALLOWED]
      .filter((f) => !closure.has(f))
      .map(rel)
      .sort();
    expect(stale).toEqual([]);
  });

  it("POSITIVE CONTROL: an eager route import is caught; a lazy one and a type-only one are not", () => {
    const route = path.join(SRC, "app/api/__probe__/route.ts");
    const inClosure = (source: string) =>
      nodeOnlyClosure(new Map([...sources, [route, source]])).closure.has(
        route,
      );
    expect(
      inClosure(
        'import { nativeOfficeConversionDeps } from "@/lib/workers/office-conversion/native";\nexport const x = nativeOfficeConversionDeps;',
      ),
    ).toBe(true);
    // Transitively: local-dev never names child_process itself.
    expect(inClosure('export { x } from "@/lib/workers/local-dev";')).toBe(
      true,
    );
    expect(
      inClosure(
        'export async function GET() { await import("@/lib/workers/office-conversion/native"); }',
      ),
    ).toBe(false);
    expect(
      inClosure(
        'import type { ChromiumSeams } from "@/lib/workers/html-render/native";\nexport type T = ChromiumSeams;',
      ),
    ).toBe(false);
    // Budget, not assertion (2026-10-30): up to 2.6 s on CI's slower 4-vCPU
    // runners in the full unit run (26 logs, 10-24..10-30), against vitest's
    // 5-second default. The work is the same; the runner is not.
    // `src/tests/timeout-headroom.ts` names the next test past half its budget
    // on every CI run.
  }, 30_000);

  it("the eager @/lib/workers barrel pulls in nothing Node-only", () => {
    const barrel = path.join(SRC, "lib/workers/index.ts");
    expect(closure.has(barrel)).toBe(false);
    const specs = staticImportSpecifiers(barrel, sources.get(barrel)!);
    expect(specs.some((s) => s.startsWith("node:"))).toBe(false);
  });

  it("the /status readiness surface stays out of the closure and probes lazily", () => {
    // The status route + page read presence-only readiness; they must reach it
    // through the node-free `daemon` barrel (args/daemon/readiness), never the
    // Node-only `daemon/runtime` wiring.
    const routeFile = path.join(SRC, "app/api/worker/status/route.ts");
    expect(closure.has(routeFile)).toBe(false);
    // …and it still probes the native engine, but lazily.
    expect(sources.get(routeFile)).toMatch(
      /await import\(\s*["'][^"']*compression\/native/,
    );
  });
});
