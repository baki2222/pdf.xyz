// @vitest-environment node
/**
 * Every place this codebase puts text on a page goes through the one font
 * chooser — DISCOVERED, not listed.
 *
 * A named list cannot see a file it does not name, and this exact set has been
 * mis-carried twice in one day: a hand-written list of eight text-drawing
 * modules was short by `watermark.ts`, and the list before it was short by two.
 * So nothing here is typed. The set is derived by scanning `src/` for the
 * pdf-lib text APIs themselves, and the assertion is that each file that uses
 * one gets its font from `unicode-font.ts` — directly or through `stamp.ts`.
 *
 * WHY IT MATTERS. A module that calls `doc.embedFont(StandardFonts.Helvetica)`
 * on its own is a module that can encode WinAnsi and nothing else. Adding one
 * is how the product would quietly regain a tool that cannot write Chinese, in
 * a release whose notes say Chinese now works.
 *
 * THE SECOND DIRECTION, which is the half a scanner usually skips: the detector
 * is exercised against sources that MUST trip it and sources that must not, so
 * a pattern that stopped matching anything fails here instead of reporting a
 * clean scan of nothing.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import * as pdfLib from "pdf-lib";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const SRC = path.join(ROOT, "src");

/**
 * The pdf-lib calls that put glyphs on a page or measure them for placement.
 *
 * Measurement counts: `widthOfTextAtSize` on the wrong font puts every line
 * break in the wrong place even when the drawing itself is fine, so a module
 * that measures with a standard face and draws with a Unicode one is broken in
 * a way no rendering check would see.
 */
const TEXT_API = [
  /\.drawText\s*\(/,
  // The same call for a font of several faces (text-wrap.ts, 2026-12-28).
  /\bdrawTextIn\s*\(/,
  /\bStandardFonts\b/,
  /\.embedFont\s*\(/,
  // Making a standard face by name is making a font: a module that only does
  // this and hands the font on must be held to the rule (review of
  // 19d72968, 2026-11-08). No non-test module calls it today.
  /\.embedStandardFont\s*\(/,
  /\.widthOfTextAtSize\s*\(/,
  /\.heightAtSize\s*\(/,
];

/** Imports that mean "this module asked the chooser for its font". */
const ROUTED = [
  /from\s+["'][^"']*\/unicode-font["']/,
  /from\s+["'][^"']*\/stamp["']/,
  /from\s+["']\.\/unicode-font["']/,
  /from\s+["']\.\/stamp["']/,
];

/**
 * The chooser and its parts. Not an exemption list for call sites — these are
 * the modules the rule is ABOUT, and `unicode-font.ts` is the only one allowed
 * to name a standard face.
 */
const CHOOSER = new Set(
  ["src/lib/pdf/unicode-font.ts", "src/lib/pdf/stamp.ts"].map((rel) =>
    path.join(ROOT, rel),
  ),
);

/**
 * MEASURES A FACE IT NEVER DRAWS WITH. PDF to PowerPoint's paragraphs
 * (2026-12-23) ask how wide words are in Arial and Times New Roman, because
 * PowerPoint will set them in those; Helvetica and Times have the same widths,
 * and the chooser's Unicode faces do not. No glyph reaches a PDF, and a letter
 * the standard faces lack leaves its lines unjoined, not lost. The property,
 * not the name, is the permission: the test below holds each of these to
 * drawing, embedding and writing nothing. PDF to Word's table columns
 * (2026-12-23) measure for the same reason: Word sets the cells in Arial,
 * Times New Roman or Courier New, and a character those lack takes the width
 * the PDF gave it.
 */
const MEASURES_ONLY = new Set(
  [
    "src/lib/workers/pdf-office-export/deck-paragraphs.ts",
    "src/lib/workers/pdf-office-export/docx-table-columns.ts",
  ].map((rel) => path.join(ROOT, rel)),
);
const PUTS_TEXT_IN_A_PDF =
  /\.drawText\s*\(|\.embed\w*Font\s*\(|\bPDFDocument\b|\.save\s*\(/;

/** All non-test `.ts`/`.tsx` under `src/`. */
function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (
      /\.tsx?$/.test(entry.name) &&
      !/\.(test|spec)\.tsx?$/.test(entry.name)
    ) {
      out.push(full);
    }
  }
  return out;
}

/** The `.test.ts(x)` files under `dir` — the modules `walk` leaves out. */
function walkTests(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkTests(full));
    else if (/\.(test|spec)\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

function usesTextApi(source: string): boolean {
  return TEXT_API.some((re) => re.test(source));
}

function isRouted(source: string): boolean {
  return ROUTED.some((re) => re.test(source));
}

const files = walk(SRC);
const drawing = files.filter((file) =>
  usesTextApi(stripComments(readFileSync(file, "utf8"))),
);

/**
 * The ways a module can come by a pdf-lib font of its own. A module that does
 * none of them can only draw with a font a CALLER handed it.
 */
const FONT_SOURCE = [
  /\.embedFont\s*\(/,
  /\.embedStandardFont\s*\(/,
  /\bStandardFonts\b/,
];

function makesFont(source: string): boolean {
  return FONT_SOURCE.some((re) => re.test(source));
}

const SPECIFIER = /(?:from|import)\s*\(?\s*["']([^"']+)["']/g;

/** `file`'s import specifiers resolved to a path without extension. */
/**
 * A whole `import type … from "…"` or `export type … from "…"` statement.
 * Erased at runtime, so the module it names hands nothing over: following it
 * would widen the importer set (CLAUDE.md rule 4). `import { type A, b }` is a
 * value import and stays.
 */
const TYPE_ONLY_EDGE =
  /\b(?:import|export)\s+type\s+[^;]*?\bfrom\s*["'][^"']+["']\s*;?/g;

/** The value-import targets `source` (the text of `file`) names. */
function specifierTargets(file: string, source: string): string[] {
  return [...source.replace(TYPE_ONLY_EDGE, "").matchAll(SPECIFIER)].flatMap(
    (m) => {
      const spec = m[1]!;
      if (spec.startsWith("@/")) return [path.join(SRC, spec.slice(2))];
      if (spec.startsWith(".")) return [path.resolve(path.dirname(file), spec)];
      return [];
    },
  );
}

const targetCache = new Map<string, string[]>();
function importTargets(file: string): string[] {
  const hit = targetCache.get(file);
  if (hit) return hit;
  const targets = specifierTargets(
    file,
    stripComments(readFileSync(file, "utf8")),
  );
  targetCache.set(file, targets);
  return targets;
}

const stem = (file: string) => file.replace(/\.tsx?$/, "");

/** The non-test modules under src/ that import `file`. */
function importersOf(file: string): string[] {
  const target = stem(file);
  return files.filter((other) =>
    importTargets(other).some(
      (t) => t === target || t === path.join(target, "index"),
    ),
  );
}

/**
 * A DELEGATE draws or measures with fonts it is given: it makes no font of its
 * own, and a module that DOES go through the chooser imports it. Added
 * 2026-11-08 for `markdown-runs.ts` (Markdown to PDF's inline bold, italic
 * and code), which lays out runs in the fonts `markdown-to-pdf.ts` embeds
 * through `embedDrawingFont`. Its fonts can come from nowhere else: every
 * module that makes a font is itself in `drawing` and held to the rule.
 *
 * Tightened after review (2026-11-08): one routed importer used to be
 * enough. Now EVERY importer that makes a font must be routed (or be the
 * chooser), and at least one importer must be routed. Not "every importer
 * routed": `tool-facts.ts` imports `PDF_LINK_SCHEMES` from markdown-runs and
 * makes no font, so it can hand over none; the property is where the fonts
 * come from, not who imports the module.
 */
function delegateVerdict(
  source: string,
  importers: readonly { routed: boolean; source: string }[],
): boolean {
  if (makesFont(source)) return false;
  if (!importers.some((i) => i.routed)) return false;
  return importers.every((i) => i.routed || !makesFont(i.source));
}

function isDelegate(file: string): boolean {
  return delegateVerdict(
    stripComments(readFileSync(file, "utf8")),
    importersOf(file).map((importer) => {
      const source = stripComments(readFileSync(importer, "utf8"));
      return { routed: CHOOSER.has(importer) || isRouted(source), source };
    }),
  );
}

describe("text-drawing call sites", () => {
  it("the scan found a plausible number of them", () => {
    // Bounded in BOTH directions. Too few means the patterns stopped matching
    // and every assertion below passes over an empty set; too many means the
    // scan widened into something it was not asking about, and a guard that
    // fails for the wrong reason gets deleted. Nine modules draw text today.
    expect(files.length).toBeGreaterThan(50);
    expect(
      drawing.length,
      "the text-API scan matched almost nothing — the patterns are stale and this guard is checking an empty set",
    ).toBeGreaterThanOrEqual(8);
    // 30 until 2026-11-01, when the OCR deskew proof's fixture
    // (`src/lib/workers/ocr-deskew-proof.ts`, its sentinel line through
    // embedDrawingFont) became the 30th real member — a member the set
    // should hold, not a widened scan. Raised by a margin, not to infinity.
    // 36 until 2026-11-08, when wave 3's composed tree reached exactly 36.
    // Both lanes of #288's client branch added test fixtures that draw text
    // into the PDFs they make: src/tests/fixtures/restricted-pdf/
    // make-grant-base.ts and src/tests/signed-pdf.ts. All 36 members were
    // printed and diffed against main (34): those two are the only new ones,
    // real members, not a widened scan.
    // 42 until 2026-11-09, when PR #304's tree (main at #303 plus
    // translate-pdf#3) reached exactly 42. All 42 members were printed and
    // checked against main at 89486c09. The only files new since then are
    // src/components/tools/runner/editor/handwriting-faces.ts (#303: it
    // embeds a handwriting face through pdf-lib to measure a typed name as
    // the export will) and src/lib/probes/translate-ocr-proof.ts (#304: the
    // capability probe draws its scan's words through embedDrawingFont).
    // Both are real members, not a widened scan.
    // 48 until 2026-11-16, when the merge of Summarize page ranges (slice 5)
    // with main at #340 reached exactly 48. All 48 members were printed: the
    // two new ones are src/lib/workers/summarize/pages-capability.ts (the
    // chosen-pages proof draws its four probe pages through pdf-lib) and
    // src/lib/workers/translate/reading-order-capability.ts (#340's proof),
    // each branch 47 alone. Real members, not a widened scan.
    // 52 until 2026-11-21, when slice S4 of Create Forms' Find fields
    // reached exactly 52. All 52 members were printed and checked against
    // main at ac88cac3 (51): the only new one is
    // src/tests/form-detect-boxes-fixtures.ts, the S4 corpus, which draws
    // its labels into the PDFs it makes through embedDrawingFont. A real
    // member, not a widened scan.
    // 56 until 2026-12-06, when audit catalogue-missing-tools#11's
    // synthetic bank statement (src/tests/fixtures/bank-statement.ts, drawn
    // through embedDrawingFont) made exactly 56. All 56 members were printed
    // and checked against main at 7ebb795b (55): it is the only new one. A
    // real member, not a widened scan. First written as < 60, which left
    // room for three more unreviewed members; tightened in review to the
    // measurement.
    // 56 until 2026-12-06, when audit page-numbers#7 (lane w5b) reached
    // exactly 56. The non-test files the branch added were grepped for the
    // TEXT_API patterns against main at 7ebb795b (55): the only new member
    // is src/lib/pdf/page-numbers-preview.ts, which measures the label with
    // the face embedStampFont picks (imported from ./stamp, so routed), as
    // the run does. A real member, not a widened scan.
    // Still 56 after 2026-12-12's merge of the two above (#424 with main
    // at #427). Each lane was 56 alone on 55; main had meanwhile dropped
    // src/lib/pdf/annotate.ts (d2a5c0a9, its engine deleted). So
    // 55 + page-numbers-preview.ts + bank-statement.ts - annotate.ts = 56,
    // all 56 members printed. I first wrote 57 by adding the lanes up; a
    // bound-minus-one control (< 57) stayed green and showed it wrong.
    // 55 since 2026-12-12 (#430): src/lib/pdf/edit.ts left the set when
    // its dead engine was deleted; the editor's export (editor-export.ts)
    // was already a member. Measured on the merge with main at #424.
    // 56 since 2026-12-23: src/lib/pdf/form-field-text.ts, which draws a form
    // answer in the downloaded faces `embedDrawingFont` hands it.
    // 57 the same day: src/tests/deep-kept-pdf.ts, audit compress-pdf#8's
    // fixture, one of each thing the deep compression step may lose, drawn
    // through embedDrawingFont. A real member, not a widened scan.
    // 57 since 2026-12-23, two new members from two branches:
    // src/tests/open-password-chain.ts draws the words of the locked page the
    // password tests convert, through embedDrawingFont, and deck-paragraphs.ts
    // (MEASURES_ONLY above) sizes a paragraph's box. Real members, not a
    // widened scan. Measured on the merge of the two.
    // 58 on the merge with src/lib/workers/isolate/capability.ts, which
    // draws the start-up proof's page through embedDrawingFont. It is the
    // only file the branch adds that matches a TEXT_API pattern.
    // MERGED: 60 with all of the above together.
    // 61 since 2026-12-23 (audit webpage-to-pdf#6): src/lib/pdf/
    // left-out-page.ts, the last page of a joined PDF that names the web
    // addresses missing from it, through embedDrawingFont. Its first run
    // measured 61 against this bound at 61 (60 members on the base). A real
    // member, not a widened scan.
    // 62 with src/lib/workers/ocr-clean-proof.ts (2026-12-23), which draws
    // the page its specks go on through embedDrawingFont.
    // 63 with PDF to Word's docx-table-columns.ts (2026-12-23), which only
    // measures (MEASURES_ONLY).
    // 65 since 2026-12-26 with its docx-placement-probe.ts, which draws the
    // start-up proof's page of paragraphs through embedDrawingFont, and
    // src/tests/word-placement-fixtures.ts, the pages its tests measure. Real
    // members, not a widened scan.
    // 67 on 2026-12-26 with Edit PDF's retyped paragraphs (edit-pdf#4):
    // src/lib/pdf/editor/paragraph-export.ts writes the new lines in the face
    // `embedDrawingFont` gives it, and src/tests/paragraph-pages.ts draws the
    // small pages its tests read. Real members, not a widened scan.
    // 69 since 2026-12-26 with Bank Statement to Excel's two: its start-up
    // proof's page (src/lib/workers/table-extract/statement-proof.ts) and
    // the statements its tests read (src/tests/fixtures/statement-layouts.ts),
    // both through embedDrawingFont. Real members, not a widened scan.
    // 70 since the same day with PDF to Word's reading-order-probe.ts, whose
    // start-up pages are drawn the same way.
    // 71 since 2026-12-27 with its drawn-tables-probe.ts, the same way.
    // 74 the same day with PDF to SVG's proof pages (pdf-to-svg/proof.ts,
    // image-proof.ts and, in print colours, proof-print.ts), all through
    // embedDrawingFont.
    // 75 the same day with its proof-column.ts, whose letters stand in a column.
    // 76 the same day with src/tests/right-to-left-page.ts, the Arabic and
    // Hebrew pages the text tools' tests read, which measures through
    // embedDrawingFont. A real member, not a widened scan.
    // 77 since 2026-12-28 with src/lib/pdf/auto-text.ts, which measures a
    // field's own words in the font it is given and sets their size (forms-2).
    // 78 the same day with src/lib/pdf/name-runs.ts, which draws and
    // measures the file names of Merge PDF's contents page and header line,
    // in the faces `embedDrawingFont` gives it. A real member, as above.
    // 79 the same day with src/lib/pdf/run-faces.ts, which draws a line in
    // several faces, each from embedDrawingFont. A real member, not a widened
    // scan.
    expect(drawing.length).toBeLessThan(80);
  });

  it("finds the modules that are known to draw text", () => {
    // A positive control on the SET, not on the predicate: if the scanner ever
    // stops seeing one of these, it has stopped answering the question it
    // claims to, and a clean report would be the loudest possible lie.
    //
    // Note what is NOT here. `stamp.ts` was on every hand-carried version of
    // this list and no longer touches a pdf-lib text API at all — it delegates
    // to the chooser, so it is correctly no longer a call site. The set is
    // seven tool modules plus `unicode-font.ts`, which is the only module in
    // the repo allowed to name a face.
    const relative = drawing.map((f) =>
      path.relative(ROOT, f).split(path.sep).join("/"),
    );
    // annotate.ts left this list on 2026-12-06: its engine, the only part
    // that drew text, was deleted (audit annotate-pdf#6). edit.ts left it
    // on 2026-12-12 the same way: its coordinate engine was deleted, and the
    // editor draws text in editor-export.ts.
    for (const expected of [
      "src/lib/pdf/editor-export.ts",
      "src/lib/pdf/header-footer.ts",
      "src/lib/pdf/markdown-to-pdf.ts",
      "src/lib/pdf/page-numbers.ts",
      "src/lib/pdf/signature.ts",
      "src/lib/pdf/text-to-pdf.ts",
      "src/lib/pdf/unicode-font.ts",
      "src/lib/pdf/watermark.ts",
    ]) {
      expect(relative, `${expected} is no longer discovered`).toContain(
        expected,
      );
    }
  });

  it("every one of them gets its font from the chooser", () => {
    const unrouted = drawing
      .filter((file) => !CHOOSER.has(file))
      .filter((file) => !isRouted(stripComments(readFileSync(file, "utf8"))))
      .filter((file) => !isDelegate(file))
      .filter((file) => !MEASURES_ONLY.has(file))
      .map((file) => path.relative(ROOT, file));
    expect(
      unrouted,
      "these modules draw or measure text without going through `embedDrawingFont`/`embedStampFont`, so they can encode WinAnsi and nothing else — no Chinese, Japanese, Korean, Bengali, Cyrillic, Greek or Devanagari",
    ).toEqual([]);
  });

  it("only the chooser names a built-in standard face", () => {
    // One definition of "which standard font", so a second copy cannot start
    // drifting. This is the check that catches a new module doing the obvious
    // thing.
    const offenders = files
      .filter((file) => !CHOOSER.has(file) && !MEASURES_ONLY.has(file))
      .filter((file) =>
        /\bStandardFonts\b/.test(stripComments(readFileSync(file, "utf8"))),
      )
      .map((file) => path.relative(ROOT, file));
    expect(offenders).toEqual([]);
  });

  it("a module excused for only measuring puts no text in a PDF", () => {
    for (const file of MEASURES_ONLY) {
      expect(drawing, "excused, and not a call site: remove it").toContain(
        file,
      );
      expect(stripComments(readFileSync(file, "utf8"))).not.toMatch(
        PUTS_TEXT_IN_A_PDF,
      );
    }
    // The pattern fires on each way of doing so.
    for (const source of [
      "page.drawText(s)",
      "await doc.embedFont(f)",
      "await doc.embedStandardFont(f)",
      "PDFDocument.create()",
      "await doc.save()",
    ])
      expect(source).toMatch(PUTS_TEXT_IN_A_PDF);
  });

  it("the detector actually detects — and does not fire on everything", () => {
    // `[] ⊆ X` is vacuously true, so the predicate is failed on purpose.
    expect(usesTextApi("page.drawText('hi', { x: 0 })")).toBe(true);
    expect(usesTextApi("await doc.embedFont(StandardFonts.Helvetica)")).toBe(
      true,
    );
    expect(usesTextApi("font.widthOfTextAtSize(s, 12)")).toBe(true);
    expect(usesTextApi("font.heightAtSize(12)")).toBe(true);
    // A module that only reads text out of a PDF is not a drawing site — this
    // is why `pdf/text.ts` (pdfjs extraction) is not in the set.
    expect(usesTextApi("const items = await page.getTextContent()")).toBe(
      false,
    );
    expect(usesTextApi("export const label = 'draw text later'")).toBe(false);

    expect(isRouted('import { embedStampFont } from "./stamp";')).toBe(true);
    expect(isRouted('import { embedDrawingFont } from "./unicode-font";')).toBe(
      true,
    );
    expect(isRouted('import { PDFDocument } from "pdf-lib";')).toBe(false);
  });

  it("a delegate is a module that makes no font and is imported by a routed one", () => {
    // Positive control: the one delegate today, and the routed module it is
    // reached from.
    const runs = path.join(SRC, "lib/pdf/markdown-runs.ts");
    expect(drawing).toContain(runs);
    expect(importersOf(runs)).toContain(
      path.join(SRC, "lib/pdf/markdown-to-pdf.ts"),
    );
    expect(isDelegate(runs)).toBe(true);
    // Every way of making a font disqualifies, so a module cannot become a
    // delegate by embedding a face under another spelling.
    expect(makesFont("await doc.embedFont(bytes)")).toBe(true);
    expect(makesFont("await doc.embedStandardFont(name)")).toBe(true);
    expect(makesFont("StandardFonts.Courier")).toBe(true);
    expect(makesFont("page.drawText(s, { font })")).toBe(false);
    // Negative control: a drawing module that makes its own font is never a
    // delegate, whoever imports it — and that set is not empty.
    const makers = drawing.filter((f) =>
      makesFont(stripComments(readFileSync(f, "utf8"))),
    );
    expect(makers.length).toBeGreaterThan(0);
    expect(makers.filter(isDelegate)).toEqual([]);
    // Health: the import walk sees edges at all.
    expect(
      importersOf(path.join(SRC, "lib/pdf/unicode-font.ts")).length,
    ).toBeGreaterThan(3);
  });

  it("a font made with embedStandardFont is a text-API call, so its maker is held to the rule", () => {
    // Review of 19d72968: `.embedStandardFont(` was a FONT_SOURCE and not a
    // TEXT_API, so a module that only called it and handed the font to a
    // delegate was seen by neither check.
    expect(
      usesTextApi("const f = await doc.embedStandardFont('Helvetica')"),
    ).toBe(true);
    // Every way of making a font is also a way of being in `drawing`.
    for (const re of FONT_SOURCE)
      expect(
        TEXT_API.some((t) => t.source === re.source),
        re.source,
      ).toBe(true);
  });

  it("the import walk follows value edges and skips type-only ones", () => {
    // `import type` is erased at runtime: an edge it adds is a module that
    // cannot hand anything over (CLAUDE.md rule 4, widening the set).
    const from = path.join(SRC, "lib/pdf/x.ts");
    const at = (rel: string) => path.join(SRC, "lib/pdf", rel);
    expect(
      specifierTargets(from, 'import type { PDFFont } from "./a";'),
    ).toEqual([]);
    expect(
      specifierTargets(from, 'export type { RunFonts } from "./a";'),
    ).toEqual([]);
    expect(
      specifierTargets(from, 'import { type RunFonts, drawRuns } from "./b";'),
    ).toEqual([at("b")]);
    expect(specifierTargets(from, 'export { drawRuns } from "./c";')).toEqual([
      at("c"),
    ]);
    expect(specifierTargets(from, 'const m = await import("./d");')).toEqual([
      at("d"),
    ]);
    expect(specifierTargets(from, 'import "@/lib/pdf/e";')).toEqual([at("e")]);
  });

  it("a delegate needs every importer that makes a font to be routed, not just one routed importer", () => {
    const routed = {
      routed: true,
      source: 'import { embedDrawingFont } from "./unicode-font";',
    };
    const constantsOnly = {
      routed: false,
      source: 'import { PDF_LINK_SCHEMES } from "./markdown-runs";',
    };
    const unroutedMaker = {
      routed: false,
      source:
        "const f = await doc.embedStandardFont('Helvetica'); drawRuns(page, f);",
    };
    const drawsOnly = "page.drawText(s, { font })";
    expect(delegateVerdict(drawsOnly, [routed])).toBe(true);
    // An importer that makes no font can hand over only a font it was given.
    expect(delegateVerdict(drawsOnly, [routed, constantsOnly])).toBe(true);
    // One routed importer does not excuse an unrouted one that makes a font.
    expect(delegateVerdict(drawsOnly, [routed, unroutedMaker])).toBe(false);
    // No routed importer at all: nothing vouches for the fonts.
    expect(delegateVerdict(drawsOnly, [constantsOnly])).toBe(false);
    expect(delegateVerdict(drawsOnly, [])).toBe(false);
    // A module that makes its own font is never a delegate.
    expect(delegateVerdict("doc.embedFont(bytes)", [routed])).toBe(false);
    // The real delegate's importers include a non-routed one today
    // (tool-facts.ts reads PDF_LINK_SCHEMES), so 'every importer routed'
    // would be the wrong property; the right one still passes it.
    const runs = path.join(SRC, "lib/pdf/markdown-runs.ts");
    expect(importersOf(runs)).toContain(
      path.join(SRC, "lib/tools/tool-facts.ts"),
    );
    expect(isDelegate(runs)).toBe(true);
  });
});

describe("the AcroForm family, which draws text WITHOUT calling drawText", () => {
  /**
   * pdf-lib generates a form field's appearance stream itself — inside
   * `setText`, `flatten()` and, implicitly, `save()` — using the form's own
   * Helvetica. None of those spellings appears in the scan above, which is
   * precisely why they were missed by every hand-carried list: they are text
   * drawing that never mentions text drawing.
   *
   * Most are NOT fixed by the Unicode chooser. They refuse, which is correct,
   * and `assertFormFieldTextDrawable` makes the refusal say so in words instead
   * of leaking `WinAnsi cannot encode "গ" (0x0997)` out of `save()`. This test
   * is the tie that stops a new AcroForm call site from shipping without it.
   * Fill Forms (`forms.ts`, audit fill-forms#6, 2026-11-22) now draws a
   * changed non-WinAnsi value with the chooser's face, and asserts what still
   * reaches the form's Helvetica; `forms-unicode.test.ts` renders the result.
   */
  /**
   * WHICH spellings make pdf-lib draw field text is DERIVED from pdf-lib, not
   * typed. The hand-typed pair this replaced (`.setText(`, `.flatten()`) lost a
   * member the day `flatten.ts` stopped calling `form.flatten()` and started
   * drawing through `field.defaultUpdateAppearances(font)` and
   * `form.markFieldAsDirty(...)`: the file fell out of the writer set, and a
   * neutered `assertFormFieldTextDrawable` stayed green (7/7). A list of names
   * cannot see a spelling it does not name.
   *
   * The derivation is a call graph over pdf-lib's own prototypes:
   *  - SEEDS, found by the shape of their body, not their name: the method that
   *    builds an appearance stream WITH A FONT, and the method that queues a
   *    field for regeneration at `save()` (`dirtyFields.add`).
   *  - CLASSES: the document, the form, the field base, and every field type
   *    that has a method calling a font seed. A checkbox or radio draws an
   *    on/off glyph, never field text, so its `check()` is not a writer — that
   *    exclusion is what keeps the set from widening into `[].check()`.
   *  - CLOSURE: any method of those classes whose body calls a member joins.
   */
  const FORM_LIB = pdfLib as unknown as Record<string, unknown>;
  const DRAWS_WITH_FONT = /\.createAppearanceStream\([^;]*\bfont\b/;
  const QUEUES_REDRAW = /\.dirtyFields\.add\(/;

  interface LibMethod {
    owner: string;
    name: string;
    body: string;
  }

  function calls(source: string, name: string): boolean {
    return new RegExp(`\\.${name}\\s*\\(`).test(source);
  }

  function ownMethods(owner: string, ctor: unknown): LibMethod[] {
    const proto = (ctor as { prototype: object }).prototype;
    return Object.getOwnPropertyNames(proto).flatMap((name) => {
      if (name === "constructor") return [];
      const value = Object.getOwnPropertyDescriptor(proto, name)?.value;
      return typeof value === "function"
        ? [{ owner, name, body: String(value) }]
        : [];
    });
  }

  const formClasses = Object.entries(FORM_LIB).filter(
    ([, value]) =>
      typeof value === "function" &&
      (value === pdfLib.PDFDocument ||
        value === pdfLib.PDFForm ||
        value === pdfLib.PDFField ||
        (value as { prototype: unknown }).prototype instanceof pdfLib.PDFField),
  );
  const formMethods = formClasses.flatMap(([owner, ctor]) =>
    ownMethods(owner, ctor),
  );
  const seeds = formMethods.filter(
    (m) => DRAWS_WITH_FONT.test(m.body) || QUEUES_REDRAW.test(m.body),
  );
  const fontSeeds = seeds.filter((m) => DRAWS_WITH_FONT.test(m.body));
  const GENERIC = new Set(["PDFDocument", "PDFForm", "PDFField"]);
  const textClasses = new Set(
    formClasses
      .map(([owner]) => owner)
      .filter(
        (owner) =>
          GENERIC.has(owner) ||
          formMethods.some(
            (m) =>
              m.owner === owner &&
              fontSeeds.some((seed) => calls(m.body, seed.name)),
          ),
      ),
  );
  const candidates = formMethods.filter((m) => textClasses.has(m.owner));

  const REGENERATING = new Set(seeds.map((m) => m.name));
  for (let grew = true; grew;) {
    grew = false;
    for (const m of candidates) {
      if (REGENERATING.has(m.name)) continue;
      if ([...REGENERATING].some((name) => calls(m.body, name))) {
        REGENERATING.add(m.name);
        grew = true;
      }
    }
  }

  /** Does this (comment-stripped) source make pdf-lib draw field text? */
  function writes(source: string): boolean {
    return [...REGENERATING].some((name) => calls(source, name));
  }

  /**
   * The ways into the form API. `getForm()` is how a document hands one out;
   * the rest are the writer spellings distinctive enough to scan the whole tree
   * for (a bare `.select(` or `.save(` would sweep in every DOM input). Each of
   * them must be a member of the DERIVED set — checked below — so this list
   * cannot name something that does not regenerate.
   */
  const FORM_ENTRY_METHODS = [
    "setText",
    "flatten",
    "defaultUpdateAppearances",
    "updateFieldAppearances",
    "markFieldAsDirty",
  ];

  /**
   * `auto-text.ts` (2026-12-28, finding forms-2) is the one place that makes
   * pdf-lib draw a field in a font, for every tool: it is given the field and
   * the font, and holds no words of its own to check. So the check is asked
   * of whoever CALLS it, by the names it exports, read from the module.
   */
  const FIELD_DRAWING = path.join(SRC, "lib/pdf/auto-text.ts");
  const drawsFields = (source: string) =>
    [
      ...readFileSync(FIELD_DRAWING, "utf8").matchAll(
        /export function (draw\w+|fit\w+)\(/g,
      ),
    ].some((m) => new RegExp(`\\b${m[1]}\\s*\\(`).test(source));
  const asserts = (file: string) =>
    /assertFormFieldTextDrawable/.test(
      stripComments(readFileSync(file, "utf8")),
    );
  /**
   * A module that asserts nothing itself is covered only when shipped code
   * uses it and every module that can run it asserts (or is covered so).
   * Importers of its types alone are no callers.
   */
  function covered(file: string, seen: readonly string[] = []): boolean {
    if (asserts(file)) return true;
    if (seen.includes(file)) return false;
    // Only the drawing module and what calls it can lean on their callers.
    const source = stripComments(readFileSync(file, "utf8"));
    if (file !== FIELD_DRAWING && !drawsFields(source)) return false;
    const callers = importersOf(file).filter((importer) => {
      if (isTestSupport(importer)) return false;
      const text = stripComments(readFileSync(importer, "utf8"));
      return file === FIELD_DRAWING
        ? drawsFields(text)
        : touchesForms(text) || drawsFields(text);
    });
    return (
      callers.length > 0 &&
      callers.every((caller) => covered(caller, [...seen, file]))
    );
  }

  function touchesForms(source: string): boolean {
    return (
      drawsFields(source) ||
      /getForm\s*\(\s*\)/.test(source) ||
      FORM_ENTRY_METHODS.some((name) => calls(source, name))
    );
  }

  const formFiles = files.filter((file) =>
    touchesForms(stripComments(readFileSync(file, "utf8"))),
  );

  it("derives pdf-lib's appearance-regenerating API — and nothing wider", () => {
    // Health: the shape predicates still see pdf-lib. If a pdf-lib upgrade
    // renames either seed's internals, this goes red HERE rather than the set
    // quietly collapsing to nothing and every writer passing.
    expect(formClasses.length).toBeGreaterThanOrEqual(8);
    expect(seeds.map((m) => m.name).sort()).toEqual([
      "markFieldAsDirty",
      "updateWidgetAppearanceWithFont",
    ]);
    expect(textClasses).toContain("PDFTextField");
    expect(textClasses).toContain("PDFDropdown");
    expect(textClasses).toContain("PDFOptionList");
    expect(textClasses).not.toContain("PDFCheckBox");
    expect(textClasses).not.toContain("PDFRadioGroup");

    // Bounded both ways: 24 today.
    expect(REGENERATING.size).toBeGreaterThanOrEqual(12);
    expect(REGENERATING.size).toBeLessThan(45);

    // Positive control: every spelling any hand-carried version of this guard
    // named, plus the ones `flatten.ts` draws through, plus `save()` itself.
    for (const name of [
      "setText",
      "flatten",
      "save",
      "defaultUpdateAppearances",
      "updateFieldAppearances",
      "markFieldAsDirty",
      "addToPage",
    ]) {
      expect(REGENERATING, `${name} is not derived`).toContain(name);
    }
    // Negative control: reading a form draws nothing, and an on/off field's
    // state change draws no text.
    for (const name of [
      "getForm",
      "getFields",
      "getText",
      "needsAppearancesUpdate",
      "check",
      "uncheck",
      "markFieldAsClean",
    ]) {
      expect(REGENERATING, `${name} should not be a writer`).not.toContain(
        name,
      );
    }
    // The entry spellings are a subset of the derived set, never a free list.
    for (const name of FORM_ENTRY_METHODS) {
      expect(REGENERATING).toContain(name);
    }
  });

  it("finds the AcroForm writers", () => {
    expect(
      formFiles.length,
      "the AcroForm scan matched nothing — its patterns are stale",
    ).toBeGreaterThanOrEqual(3);
    expect(formFiles.length).toBeLessThan(20);
    const relative = formFiles.map((f) =>
      path.relative(ROOT, f).split(path.sep).join("/"),
    );
    for (const expected of [
      "src/lib/pdf/forms.ts",
      "src/lib/pdf/create-forms.ts",
      "src/lib/pdf/flatten.ts",
    ]) {
      expect(relative).toContain(expected);
    }
  });

  it("the writer predicate classifies the modules as they are written TODAY", () => {
    // A positive control on the real subject, not on a snippet: flatten.ts
    // draws through `defaultUpdateAppearances` and `markFieldAsDirty`, and the
    // predicate must say so — this is exactly the file that fell out.
    const flatten = stripComments(
      readFileSync(path.join(SRC, "lib/pdf/flatten.ts"), "utf8"),
    );
    expect(writes(flatten)).toBe(true);

    expect(writes("form.markFieldAsDirty(field.ref)")).toBe(true);
    expect(writes("field.defaultUpdateAppearances(font)")).toBe(true);
    expect(writes("form.updateFieldAppearances()")).toBe(true);
    expect(writes("form.flatten({ updateFieldAppearances: true })")).toBe(true);
    expect(writes("const out = await doc.save()")).toBe(true);
    expect(writes("const fields = form.getFields()")).toBe(false);
    expect(writes("const value = field.getText()")).toBe(false);
  });

  /**
   * `src/tests/` holds test SUPPORT — fixture builders a test imports. A module
   * there that writes a form (`unflattenable-form-pdf.ts` builds the orphan-
   * widget form Fill forms is tested on) draws text no user ever supplied, so
   * "the user gets `WinAnsi cannot encode`" is not a claim about it. Added
   * 2026-09-27 where this guard (L11) met that fixture (L12, merged beside it):
   * the walk is every non-test file, and the fixture landed in the writer set.
   *
   * The exclusion is a FACT checked below, not an exemption: no shipped module
   * imports anything under `src/tests/`, found by resolving every import in
   * the tree — so nothing a user runs can reach a module it skips.
   */
  const TEST_SUPPORT = path.join(SRC, "tests") + path.sep;
  function isTestSupport(file: string) {
    return file.startsWith(TEST_SUPPORT);
  }

  /** Every module path `source` imports, resolved (aliases and relatives). */
  function importTargets(file: string, source: string): string[] {
    const specs = [
      ...source.matchAll(/\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g),
    ].map((m) => m[1]!);
    return specs.flatMap((spec) => {
      if (spec.startsWith("@/")) return [path.join(SRC, spec.slice(2))];
      if (spec.startsWith(".")) return [path.resolve(path.dirname(file), spec)];
      return [];
    });
  }

  it("test-support modules are unreachable from shipped code (the exclusion's premise)", () => {
    const shipped = files.filter((file) => !isTestSupport(file));
    const reaching = shipped.flatMap((file) =>
      importTargets(file, stripComments(readFileSync(file, "utf8")))
        .filter(
          (target) => isTestSupport(target + path.sep) || isTestSupport(target),
        )
        .map(
          (target) =>
            `${path.relative(ROOT, file)} -> ${path.relative(ROOT, target)}`,
        ),
    );
    expect(reaching, "a shipped module imports test support").toEqual([]);
    // POSITIVE CONTROL: the same resolver sees the tests that DO import it,
    // so an empty list above is not a resolver that sees nothing.
    const testFiles = walkTests(SRC);
    const seen = testFiles.flatMap((file) =>
      importTargets(file, stripComments(readFileSync(file, "utf8"))).filter(
        (target) => isTestSupport(target),
      ),
    );
    expect(seen.length).toBeGreaterThanOrEqual(5);
    expect(
      seen.some((target) => target.endsWith("unflattenable-form-pdf")),
    ).toBe(true);
    // And the exclusion is exercised: it skips a real module today, so it
    // is not a rule about nothing.
    expect(formFiles.some(isTestSupport)).toBe(true);
  });

  it("every AcroForm writer refuses in words rather than leaking a library error", () => {
    const writers = formFiles.filter(
      (file) =>
        !isTestSupport(file) &&
        (writes(stripComments(readFileSync(file, "utf8"))) ||
          drawsFields(stripComments(readFileSync(file, "utf8")))),
    );
    // `[] ⊆ X` is vacuously true: at least the three known writers are in it.
    expect(writers.length).toBeGreaterThanOrEqual(3);
    const silent = writers
      .filter((file) => !covered(file))
      .map((file) => path.relative(ROOT, file));
    // The two that lean on their callers today, by the walk and not by name:
    // both are writers, neither asserts, and both are covered.
    const leaning = writers.filter((file) => !asserts(file));
    expect(leaning.map((file) => path.basename(file)).sort()).toEqual([
      "auto-text.ts",
      "field-properties-apply.ts",
    ]);
    expect(
      silent,
      'these modules make pdf-lib draw text into an AcroForm field with its built-in Helvetica. Without `assertFormFieldTextDrawable` the user gets `WinAnsi cannot encode "গ" (0x0997)` out of save(), with nothing naming the field or the limit',
    ).toEqual([]);
  });
});
