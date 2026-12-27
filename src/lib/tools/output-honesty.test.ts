// @vitest-environment node
/**
 * Drift guard between what a tool page PROMISES a user will get and what the engine
 * actually writes.
 *
 * `Tool.outputs` is user-facing: the tool page renders it as "Out: PDF" and it is
 * baked into the OpenGraph card. It was written by hand, next to the marketing copy,
 * and never checked against the code that produces the bytes — so it drifted:
 *
 *   - `request-signatures` promised `["PDF"]` and delivered a ZIP.
 *   - `ai-extract` promised `["JSON", "CSV"]` and has never written a single CSV.
 *   - `summarize`, `translate` and `chat-with-pdf` named their contents but not the
 *     ZIP they arrive in, so a user expecting a .txt got an archive.
 *
 * This reads the engine sources as text, the same technique
 * `src/deploy/ocr-languages.test.ts` uses against the Dockerfile: the check has to
 * fail in CI, before a page that misstates the deliverable ships.
 *
 * BUNDLE_TOOLS below is explicit rather than discovered, and for the WORKER engines
 * that is deliberate. Several engines call `zip.file(...)` without producing a ZIP
 * *deliverable* — `docx`, `xlsx` and `pptx` are themselves ZIP containers, so
 * `pdf-office-export` builds one to emit a Word document. Scanning for `zip.file`
 * alone would demand those tools advertise "ZIP", which would be exactly the kind of
 * confident, wrong claim this file exists to prevent.
 *
 * THAT REASONING WAS THEN APPLIED WHERE IT DID NOT HOLD. The in-browser tools were
 * excluded on the same grounds and the grounds were different: `zipFiles(` has exactly
 * one meaning, and `compress-pdf` spent the life of the product promising `["PDF"]`
 * while handing the user `pdfxyz-compressed.zip`. The third test below therefore
 * DERIVES the client-side set by walking slug → registry → runner → imports, and the
 * file now holds both kinds of corpus on purpose: typed where a human judgement about
 * "is this really a deliverable" is load-bearing, walked where it is not.
 *
 * The other direction, at the point of consumption: `client-outputs.test.tsx`
 * (2026-11-15) drives in-browser runners, clicks every `[data-download]` and
 * holds the set of downloaded formats to `Tool.outputs`, both ways.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { getToolBySlug, tools } from "./index";
import { modeUploadsFiles } from "./processing-split";
import { withoutComments } from "./copy-surface";
import { getRunnerKind, supportedToolSlugs } from "@/lib/pdf/registry";
import { REQUEST_PACKAGE_FILES } from "@/lib/jobs/request-signatures";
import { SUMMARY_PACKAGE_FILES } from "@/lib/workers/summarize-package";
import { AI_EXTRACT_PACKAGE_FILES } from "@/lib/workers/ai-extract-package";
import { svgPageFileName } from "@/lib/pdf/svg-file-names";
import { COMBINED_ZIP_FILES } from "@/lib/jobs/extract-tables-options";
import { runnerModuleOf } from "@/tests/tool-panel-modules";
import { slugHostsOf } from "@/tests/runner-slug-hosts";

/**
 * A call that hands the user an archive in the browser: `zipFiles(` itself, or
 * the hook every runner now builds its ZIP through (`use-zip-download.ts`).
 */
const ARCHIVE_CALL = /\b(?:zipFiles|useZipDownload)\s*\(/;

/** Tools whose downloadable artifact is a ZIP bundle, and the engine that writes it. */
const BUNDLE_TOOLS: readonly { slug: string; engine: string }[] = [
  { slug: "summarize-pdf", engine: "src/lib/workers/summarize/engine.ts" },
  { slug: "translate-pdf", engine: "src/lib/workers/translate/engine.ts" },
  { slug: "chat-with-pdf", engine: "src/lib/workers/chat-with-pdf/engine.ts" },
  { slug: "ai-extract", engine: "src/lib/workers/ai-extract/engine.ts" },
  {
    slug: "request-signatures",
    engine: "src/lib/workers/request-signatures/engine.ts",
  },
  { slug: "extract-tables", engine: "src/lib/workers/table-extract/engine.ts" },
  { slug: "pdf-to-svg", engine: "src/lib/workers/pdf-to-svg/engine.ts" },
];

/**
 * The file extensions an engine writes into its bundle, upper-cased to match the
 * catalogue's format tokens. Only top-level entries count: `xl/worksheets/sheet1.xml`
 * is OOXML plumbing inside a nested workbook, not something a user receives as XML.
 */
function bundledFormats(engineFile: string): Set<string> {
  const source = readFileSync(path.join(process.cwd(), engineFile), "utf8");
  const formats = new Set<string>();
  const add = (name: string) => {
    if (name.includes("/")) return;
    const ext = name.split(".").pop();
    if (ext && ext !== name) formats.add(ext.toUpperCase());
  };
  // Every `zip.file(` call is accounted for: a literal name, or a member of a
  // name record the engine shares with its tool page. An argument this can
  // not read is FATAL rather than skipped — a skipped entry is a format this
  // guard silently never sees, which is how a literal-only scan would have
  // read request-signatures' package as writing nothing at all.
  for (const match of source.matchAll(/zip\.file\(\s*([^,)]+)/g)) {
    const arg = match[1]!.trim();
    const literal = /^[`"']([^`"']+)[`"']$/.exec(arg);
    if (literal) {
      add(literal[1]!);
      continue;
    }
    // A name the engine shares with its tool page as a function of the page.
    if (arg.startsWith("svgPageFileName(")) {
      add(svgPageFileName("page", 1, 2));
      continue;
    }
    const member = /^([A-Z][A-Z0-9_]*)\.(\w+)$/.exec(arg);
    const record = member ? ZIP_NAME_RECORDS[member[1]!] : undefined;
    const name = member && record ? record[member[2]!] : undefined;
    if (name === undefined) {
      throw new Error(
        `${engineFile}: cannot read the zip entry name \`${arg}\` — add its record to ZIP_NAME_RECORDS`,
      );
    }
    add(name);
  }
  return formats;
}

/** Name records an engine may pass to `zip.file`, resolved to their values. */
const ZIP_NAME_RECORDS: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  REQUEST_PACKAGE_FILES,
  SUMMARY_PACKAGE_FILES,
  AI_EXTRACT_PACKAGE_FILES,
  COMBINED_ZIP_FILES,
};

describe("a tool's advertised outputs match what its engine writes", () => {
  it.each(BUNDLE_TOOLS)(
    "$slug advertises the ZIP it actually delivers",
    ({ slug }) => {
      const tool = getToolBySlug(slug);
      expect(tool, `${slug} is missing from the catalogue`).toBeDefined();
      // The artifact a user downloads is an archive. Naming only its contents reads as
      // a promise of a bare .txt or .pdf, which is what request-signatures did.
      expect(tool!.outputs).toContain("ZIP");
    },
  );

  it.each(BUNDLE_TOOLS)(
    "$slug promises no format it never writes",
    ({ slug, engine }) => {
      const tool = getToolBySlug(slug)!;
      const written = bundledFormats(engine);
      const phantom = tool.outputs.filter(
        (format) => format !== "ZIP" && !written.has(format),
      );
      // `ai-extract` sat here for the life of the product advertising CSV export while
      // its engine wrote extraction.json and extraction.md and nothing else.
      expect(
        phantom,
        `${slug} advertises ${phantom.join(", ")}, but ${engine} writes only ${[...written].join(", ")}`,
      ).toEqual([]);
    },
  );

  /**
   * Every tool a user can download an archive from declares ZIP.
   *
   * ── WHAT THIS REPLACED, AND WHY IT WAS WORSE THAN NO CHECK ─────────────────
   *
   * The test that stood here checked that every catalogue tool ALREADY
   * DECLARING ZIP appeared in BUNDLE_TOOLS. Read the filter: it selected on
   * `t.outputs.includes("ZIP")`, so it could only ever see tools whose
   * declaration was already right. Under-declaration — the one direction that
   * misleads a reader — was structurally invisible to it. That is CLAUDE.md
   * rule 2 exactly: the exit condition named the MECHANISM ("does the
   * catalogue already say ZIP") instead of the PROPERTY ("can a user download
   * an archive").
   *
   * Beside it sat a comment excluding the in-browser tools, and the comment
   * was the part that made the hole feel managed:
   *
   *   "In-browser tools are excluded, not overlooked. split-pdf,
   *    extract-images, pdf-to-jpg and pdf-to-png all deliver a ZIP too ...
   *    (All four already declare ZIP correctly; the drift was only ever in the
   *    worker tools, whose output lived a repo away from its description.)"
   *
   * There were FIVE. `compress-pdf` declared `["PDF"]` and handed the user
   * `pdfxyz-compressed.zip` the moment they dropped two files
   * (compress-runner.tsx: `if (files.length >= 2)` → compress-batch.tsx:
   * `zipFiles(named)` → `downloadBlob(blob, "pdfxyz-compressed.zip")`). That is
   * `request-signatures`' defect — the one this whole file was written for —
   * one tool over, shipping, while the file that exists to catch it said in
   * writing that the drift was only ever somewhere else.
   *
   * ── THE DERIVATION ─────────────────────────────────────────────────────────
   *
   * The set is no longer typed. It is walked along the chain the app itself
   * depends on to render a runner at all:
   *
   *   slug → RUNNERS (src/lib/pdf/registry.ts)
   *        → RunnerKind → the JSX arm in tool-runner.tsx
   *        → that component's module → its local value-imports, one level
   *        → does anything there CALL `zipFiles(`?
   *
   * Rename a runner, re-point a slug, or add a tool and the walk follows,
   * because every hop is a thing the page needs in order to work. One level of
   * import because `compress-pdf`'s zip lives in a sibling module, not in the
   * component the switch names — which is precisely why eyeballing the runner
   * files would have missed it too.
   *
   * `import type` edges are NOT followed: they are erased at runtime and would
   * add reachability the product does not have. And the call, not the import,
   * is what counts — `zipFiles(` with the paren.
   */
  it("every tool whose runner can build an archive declares ZIP", () => {
    const RUNNER_DIR = "src/components/tools/runner";
    const read = (rel: string) =>
      readFileSync(path.join(process.cwd(), rel), "utf8");

    // kind → component name, from the switch the page actually mounts.
    const dispatch = read(`${RUNNER_DIR}/tool-runner.tsx`);
    const kindToComponent = new Map<string, string>();
    for (const m of dispatch.matchAll(
      /case\s+"([a-z-]+)":[\s\S]{0,200}?<([A-Z][A-Za-z]*)/g,
    )) {
      const kind = m[1];
      const component = m[2];
      if (kind && component && !kindToComponent.has(kind))
        kindToComponent.set(kind, component);
    }

    // component name → module path, through that file's own bindings: a
    // static value import, or the `next/dynamic` loader every runner has been
    // since 2026-10-09 (an import-statement table went blind to the loaders,
    // and "no runner modules resolved" below caught it).
    const componentToFile = new Map<string, string>(
      [...new Set(kindToComponent.values())].map((component) => [
        component,
        runnerModuleOf(component),
      ]),
    );

    const callsZip = (rel: string, depth: number): boolean => {
      let source: string;
      try {
        source = read(rel);
      } catch {
        return false;
      }
      // A ZIP is built by calling `zipFiles(` or — since 2026-09-27, when the
      // four hand-written download paths became `useZipDownload()` so a failed
      // build is shown to the user — by calling that hook. The refactor moved
      // the call out of every runner, and this walk's positive control
      // (compress-pdf, split-pdf) went red on it: the subject moved, so the
      // predicate follows it. Still a CALL, never an import (ARCHIVE_CALL).
      if (ARCHIVE_CALL.test(withoutComments(source))) return true;
      if (depth === 0) return false;
      // The relative modules this one reaches: its static VALUE imports, and
      // (since 2026-11-08, batch plan P0b) its `import("./…")` loaders — a
      // `next/dynamic` boundary is still the runner rendering that module.
      // Compress PDF's batch moved behind one, and its ZIP into the shared
      // batch view a level further down; the positive control below went red
      // on both, as designed. Specifiers resolve against the importing file,
      // as `.tsx` or `.ts`.
      const specifiers: string[] = [];
      for (const m of source.matchAll(
        /import\s+(?:type\s+)?\{[^}]*\}\s+from\s+"(\.\.?\/[^"]+)"/g,
      )) {
        if (!/import\s+type/.test(m[0]) && m[1]) specifiers.push(m[1]);
      }
      for (const m of withoutComments(source).matchAll(
        /\bimport\(\s*"(\.\.?\/[^"]+)"\s*\)/g,
      )) {
        if (m[1]) specifiers.push(m[1]);
      }
      for (const spec of specifiers) {
        const base = path.posix.join(path.posix.dirname(rel), spec);
        if (
          callsZip(`${base}.tsx`, depth - 1) ||
          callsZip(`${base}.ts`, depth - 1)
        )
          return true;
      }
      return false;
    };

    // `useZipDownload(` counts as a call because the hook is the ZIP: since the
    // silent-failure fix every runner archive goes through it, and a walk that
    // looked only for `zipFiles(` lost compress-pdf AND split-pdf the moment it
    // landed (the positive controls below are what said so). That equivalence
    // is checked here, not asserted: if the hook stops calling `zipFiles(`,
    // counting its callers as archive tools is no longer licensed.
    expect(
      /\bzipFiles\s*\(/.test(
        withoutComments(read(`${RUNNER_DIR}/use-zip-download.ts`)),
      ),
      "useZipDownload no longer calls zipFiles(",
    ).toBe(true);

    // Health check FIRST: a walk that resolved nothing would make the
    // assertion below vacuously true, which is the strongest possible pass.
    expect(kindToComponent.size, "no runner kinds parsed").toBeGreaterThan(20);
    expect(componentToFile.size, "no runner modules resolved").toBeGreaterThan(
      20,
    );

    const archiveSlugs = new Set<string>();
    let resolved = 0;
    for (const slug of supportedToolSlugs) {
      const kind = getRunnerKind(slug);
      const component = kind ? kindToComponent.get(kind) : undefined;
      const file = component ? componentToFile.get(component) : undefined;
      if (!file) continue;
      resolved += 1;
      // Three levels: a settings batch tool's runner → its batch (a loader)
      // → the settings batch runner → the batch view that builds the
      // archive (batch plan P1, 2026-11-08). Two reached Compress PDF's
      // batch view, and the five tools behind the settings batch passed
      // this test without declaring ZIP — unread, not right: rotate-pdf's
      // positive control below went red at two.
      // A tool a shared runner hands to a host of its own is read from
      // that host (audit platform#1, 2026-11-22): Booklet's page loads
      // none of Multiple Pages per Sheet's batch, though both are "n-up".
      const own = slugHostsOf(file).get(slug) ?? file;
      if (callsZip(own, 3)) archiveSlugs.add(slug);
    }
    expect(
      resolved,
      "the slug→component walk resolved nothing",
    ).toBeGreaterThan(20);

    // Positive control THROUGH the walk, not beside it: these two are the
    // reason the walk follows imports and reads the registry at all.
    expect([...archiveSlugs].sort()).toContain("compress-pdf"); // two levels, via a loader
    expect([...archiveSlugs].sort()).toContain("rotate-pdf"); // three levels, via a loader and the settings batch
    expect([...archiveSlugs].sort()).toContain("split-pdf"); // in the component
    expect([...archiveSlugs].sort()).toContain("pdf-to-png"); // through the hook

    const underDeclared = [...archiveSlugs]
      .filter((slug) => !getToolBySlug(slug)?.outputs.includes("ZIP"))
      .sort();
    expect(
      underDeclared,
      "these tools hand the user a .zip and do not say so — the tool page " +
        "renders `Out: {outputs}` and the share card bakes it in: " +
        underDeclared.join(", "),
    ).toEqual([]);
  });

  it("covers every WORKER-backed catalogue tool that claims to deliver a ZIP", () => {
    // Unchanged in intent: keeps BUNDLE_TOOLS from going stale in the other
    // direction, so a new worker bundle tool cannot be added to the catalogue
    // and get neither of the two checks above it. Its filter is the
    // already-declares-ZIP one, which is fine HERE — over-declaration by a
    // worker tool is what it is for. Under-declaration is the test above.
    const claimed = tools
      .filter(
        (t) => modeUploadsFiles(t.processing) && t.outputs.includes("ZIP"),
      )
      .map((t) => t.slug)
      .filter((slug) => getRunnerKind(slug) === undefined);
    const covered = new Set(BUNDLE_TOOLS.map((t) => t.slug));
    expect(claimed.filter((slug) => !covered.has(slug))).toEqual([]);
  });
});
