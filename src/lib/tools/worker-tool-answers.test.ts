// @vitest-environment node
// @native-canvas
/**
 * The secure-worker tool pages, held to what their engines write.
 *
 * WHAT SHIPPED (audited at 67e8d0f, on production):
 *
 *  - PDF to Word said "Editable DOCX from any PDF" and "while preserving layout
 *    and text flow", and its guide said so five times — over an engine that
 *    writes one unstyled paragraph per line of selectable text and refuses a
 *    PDF with none.
 *  - PDF to Excel said "Convert tables … with rows and columns intact" over an
 *    engine that detects no tables: it splits each line at tabs, runs of
 *    spaces and COMMAS, so "1,250" lands in two cells.
 *  - Request Signatures said "Collect legally-binding e-signatures" and "Send a
 *    document to others, track status" — on its own card, on Sign PDF's related
 *    card and in the Sign guide — over an engine that prepares a package, with
 *    no e-signature provider wired, that sends nothing and tracks nothing.
 *  - PDF to Word, Excel, PowerPoint, PDF/A, Repair, Request Signatures and
 *    PowerPoint to PDF answered only the two templated worker questions;
 *    Translate's page named none of its languages in the HTML Google indexes.
 *
 * Every new answer on those pages is checked here against the ENGINE, run —
 * DOCX paragraphs, XLSX cells and sheet names, PPTX slides and a real
 * signature-request ZIP decoded; the repair floor fed a truncated file and
 * rubble; Ghostscript's argv read for the PDF/A part; the Office extension
 * check and the URL check asked directly — and the page is read as SERVED
 * (`renderToolPages`), not as `toolFaq` returns it.
 *
 * The two shipped overclaims get a ban each, with the shipped sentences as the
 * corpus in both directions. Neither ban has an automatic exit: the property
 * that would lift the sending ban is "pdf.xyz delivers a request to a signer",
 * and no configuration flag is that property.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import { beforeAll, describe, expect, it } from "vitest";
import { PDFDocument, PDFTextField } from "pdf-lib";
import { tools, getToolBySlug } from "@/lib/tools";
import { capabilityForMode } from "@/lib/jobs/capabilities";
import {
  STATEMENT_OTHER_SHEET_NAME,
  STATEMENT_SHEET_NAME,
} from "@/lib/jobs/extract-tables-options";
import {
  XLSX_CELL_BREAK_PHRASE,
  XLSX_NUMBER_EXAMPLES,
  XLSX_SHEET_NAME,
  XLSX_TEXT_EXAMPLE,
} from "@/lib/jobs/pdf-office-export";
import { PDF_A_STANDARD, buildPdfAResultMeta } from "@/lib/jobs/pdfa-results";
import { MAX_TOOL_NOTES } from "@/lib/jobs/tool-notes";
import {
  MAX_REQUEST_SIGNERS,
  REQUEST_PACKAGE_FILES,
  signatureBlockFields,
  type SignatureRequestOptions,
} from "@/lib/jobs/request-signatures";
import { LANGUAGE_NAMES, TRANSLATE_LANGUAGES } from "@/lib/jobs/translate-pdf";
import {
  TRANSLATE_COLUMN_ORDER,
  TRANSLATE_PAGE_HEADINGS,
} from "@/lib/jobs/translate-reading-copy";
import { isSafePublicHttpUrl } from "@/lib/jobs/validation";
import type { ExtractedPdfText } from "@/lib/pdf/text";
import { applyFormValues } from "@/lib/pdf/forms";
import {
  PDF_OFFICE_EXPORT_TOOLS,
  runPdfOfficeExport,
  type PdfFlowExtractor,
  type PdfOfficeExportTool,
} from "@/lib/workers/pdf-office-export/engine";
import { readDocxParagraphs } from "@/lib/workers/pdf-office-export/docx-text";
import { readDocxStructure } from "@/lib/workers/pdf-office-export/docx-structure";
import { scanPdfPages } from "@/lib/workers/pdf-office-export/page-scan";
import { linesPdf, scannedPdf } from "@/tests/pptx-fidelity-fixtures";
import { noPictures } from "@/tests/page-scan-stubs";
import { flowStandIn } from "@/tests/poppler-flow-standin";
import { readDocxBody } from "@/lib/workers/pdf-office-export/docx-read";
import { createPdfOfficeExportProcessor } from "@/lib/workers/processor/pdf-office-export";
import { OFFICE_EXPORT_ERROR_CODES } from "@/lib/jobs/office-export-results";
import { cellsByRef, readXlsxSheet } from "@/lib/workers/ooxml/sheet-read";
import { MAX_SIGNIFICANT_DIGITS } from "@/lib/workers/ooxml/sheet-cells";
import {
  SHEET_DATE_EXAMPLES,
  SHEET_DATE_RULE,
  SHEET_LAKH_EXAMPLE,
  SHEET_NEGATIVE_EXAMPLES,
  SHEET_NOTE_MARK_EXAMPLE,
} from "@/lib/jobs/sheet-number-examples";
import { STATEMENT_CAPITALS } from "@/lib/guides/statement-cells";
import { flowText, type PdfFlowText } from "@/lib/workers/pdf-text/flow";
import { parseBboxFlow, parseBboxLayout } from "@/lib/workers/pdf-text/parse";
import { PdfTextExecError } from "@/lib/workers/pdf-text/errors";
import {
  buildTablesZip,
  detectTablesOnPage,
  runTableExtract,
} from "@/lib/workers/table-extract/engine";
import {
  REPORT_TABLES_BBOX,
  TABLE_BBOX,
  TWO_COLUMN_BBOX,
} from "@/tests/poppler-samples";
import { REPORT_TABLES } from "@/tests/table-extract-fixtures";
import {
  LEFT_COLUMN,
  RIGHT_COLUMN,
  quarterlyTablePdf,
  TABLE_ROWS,
} from "@/tests/pdf-office-fixtures";
import { runSignatureRequest } from "@/lib/workers/request-signatures/engine";
import { signatureRequestDeps } from "@/lib/workers/request-signatures/native";
import { ghostscriptPdfAArgs } from "@/lib/workers/pdf-archive/native";
import { runRepair } from "@/lib/workers/pdf-structure/engine";
import {
  nativePdfStructureDeps,
  type QpdfStructureExec,
  type QpdfStructureExecResult,
  type QpdfStructureFs,
} from "@/lib/workers/pdf-structure/native";
import { createPdfStructureProcessor } from "@/lib/workers/processor/pdf-structure";
import {
  nativePdfSecurityDeps,
  type QpdfExec,
  type QpdfFs,
} from "@/lib/workers/pdf-security/native";
import {
  UNREADABLE_MESSAGE,
  WRONG_PASSWORD_MESSAGE,
} from "@/lib/workers/pdf-security/engine";
import { createPdfSecurityProcessor } from "@/lib/workers/processor/pdf-security";
import { PRINT_TO_PDF_OPTIONS } from "@/lib/workers/html-render/native";
import {
  HTML_RENDER_TOOLS,
  WEBPAGE_TO_PDF_TOOL,
} from "@/lib/workers/html-render/tools";
import {
  OFFICE_TO_PDF_TOOLS,
  supportsOfficeInput,
} from "@/lib/workers/office-conversion/engine";
import { guides } from "@/lib/guides/catalog";
import type { Guide } from "@/lib/guides/types";
import {
  OFFICE_TO_PDF_SLUGS,
  PDF_TO_WORD_KEEPS,
  PDF_TO_WORD_TEXT_TABLE,
  PRIVATE_ADDRESS_EXAMPLES,
  REPAIR_TAKES,
  TRANSLATE_LANGUAGES_ANSWER,
} from "./tool-facts";
import { withoutComments } from "./copy-surface";
import { FORMAT_TOPIC, pageDescription, pageIntro } from "./page-copy";
import { panelDispatchArms, panelFile } from "@/tests/worker-panel-dispatch";
import {
  renderToolPages,
  type RenderedToolPage,
} from "@/tests/rendered-tool-pages";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

let pages: Map<string, RenderedToolPage>;
beforeAll(() => {
  pages = renderToolPages();
}, 180_000);

function page(slug: string): RenderedToolPage {
  const p = pages.get(slug);
  if (!p) throw new Error(`${slug} was not rendered`);
  return p;
}

/** The served answer to the question matching `question` on `slug`'s page. */
function answer(slug: string, question: RegExp): string {
  const entry = page(slug).faq.find((e) => question.test(e.question));
  if (!entry) {
    throw new Error(
      `${slug}: the served page asks nothing matching ${question}`,
    );
  }
  return entry.answer;
}

function guideStrings(guide: Guide): string[] {
  return [
    guide.title,
    guide.description,
    ...guide.intro,
    ...guide.steps,
    ...guide.sections.flatMap((s) => [s.heading, ...s.body]),
    ...guide.faq.flatMap((f) => [f.question, f.answer]),
  ];
}

/* ------------------------------------------------------------------ *
 *  PDF → Word / Excel / PowerPoint: run the engine, decode the file
 * ------------------------------------------------------------------ */

function extracted(pagesText: readonly string[]): ExtractedPdfText {
  const text = pagesText.join("\n");
  return {
    pageCount: pagesText.length,
    pages: pagesText.map((t, i) => ({
      pageNumber: i + 1,
      text: t,
      characterCount: t.length,
    })),
    text,
    characterCount: text.length,
    hasText: text.trim().length > 0,
  };
}

/**
 * The same pages as PDF to Word's reading-order input: each non-blank line a
 * one-cell paragraph. For tests about the package, not about paragraphs —
 * those read REAL poppler output through {@link flowOf}.
 */
function linesAsFlow(pagesText: readonly string[]): PdfFlowText {
  return {
    pageCount: pagesText.length,
    pages: pagesText.map((t, i) => ({
      pageNumber: i + 1,
      paragraphs: t
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => [l]),
    })),
  };
}

/** A flow extractor serving poppler's own `-bbox-layout` output, parsed. */
function flowOf(xhtml: string): PdfFlowExtractor {
  return async () => flowText(parseBboxFlow(xhtml));
}

/**
 * Run an export with both extractors wired, as production wires them: Excel
 * and PowerPoint read `extract`, Word reads `extractFlow` (since the wave-1
 * L03 merge; without it Word answers `unsupported`) and, since 2026-10-17,
 * the page reader for its pictures.
 */
async function exportRun(
  tool: PdfOfficeExportTool,
  pagesText: readonly string[],
  extractFlow: PdfFlowExtractor = async () => linesAsFlow(pagesText),
  { picture = false }: { picture?: boolean } = {},
): Promise<Uint8Array> {
  // PowerPoint reads the PAGES since 2026-10-10, not an extraction, so its
  // run is a real PDF of these lines through the real page reader; a stub
  // extraction alone answers `unsupported`, and a guard fed one would be
  // reading a deck no user receives. Word with a picture does the same:
  // a real PDF, its text read in poppler's frame (stood in for), its
  // picture by the real reader. Word WITHOUT one reads the stub flow, and
  // a stub reader that finds no picture, over bytes that are not a PDF.
  const realPdf =
    tool === "pdf-to-powerpoint" || (tool === "pdf-to-word" && picture);
  const input = realPdf
    ? (
        await linesPdf(
          pagesText.map((t) =>
            t
              .split("\n")
              .map((l) => l.trim())
              .filter(Boolean),
          ),
          { picture },
        )
      ).pdf
    : new Uint8Array([1]);
  const word = tool === "pdf-to-word";
  const run = await runPdfOfficeExport(tool, input, {
    extract: async () => extracted(pagesText),
    extractFlow: word && picture ? flowStandIn : extractFlow,
    scanPages: word && !picture ? noPictures : scanPdfPages,
  });
  if (!run.ok) throw new Error(`${tool}: ${run.message}`);
  return run.output;
}

async function exportFile(
  tool: PdfOfficeExportTool,
  pagesText: readonly string[],
  extractFlow?: PdfFlowExtractor,
  options?: { picture?: boolean },
): Promise<JSZip> {
  return JSZip.loadAsync(
    await exportRun(tool, pagesText, extractFlow, options),
  );
}

const part = async (zip: JSZip, name: string) => {
  const file = zip.file(name);
  if (!file) throw new Error(`no ${name} in the package`);
  return file.async("string");
};

/**
 * What a DOCX would need to carry more than plain paragraphs of text: the body
 * markup for images, tables, character formatting and paragraph layout, and the
 * parts that would hold images, styles and a theme.
 */
const RICH_MARKUP = ["<w:drawing", "<w:tbl", "<w:rPr", "<w:pPr"] as const;
const RICH_PART = /media\/|styles\.xml|theme/;

/** Every piece of {@link RICH_MARKUP} in the body, and every rich part's name. */
async function richContentIn(zip: JSZip): Promise<string[]> {
  const doc = await part(zip, "word/document.xml");
  return [
    ...RICH_MARKUP.filter((tag) => doc.includes(tag)),
    ...Object.keys(zip.files).filter((name) => RICH_PART.test(name)),
  ];
}

describe("PDF to Word: the DOCX is the page's sentence", () => {
  /*
   * HISTORY: this was "each line becomes a paragraph", true of the engine
   * until the wave-1 L03 merge (2026-09-28), which made Word read poppler's
   * reading order. Each clause of the new sentence is paired below with the
   * engine run that makes it true, on poppler's REAL output for a real PDF
   * (`poppler-samples.ts`), read back out of the DOCX a user downloads.
   */
  /*
   * INVERTED 2026-10-17. This was "… — and nothing but text", and it
   * required every export to carry none of `<w:drawing` or `word/media/`:
   * true of the engine that shipped the owner's tutorial without its 37
   * pictures, and so a test that agreed with the defect. Now each clause of
   * the sentence is run: the text clauses on poppler's real output as
   * before (those pages have no picture, so nothing rich appears), and the
   * picture clause on a real PDF with a picture, whose .docx must carry
   * exactly the picture's markup and part — still no table, run or
   * paragraph formatting, styles or theme, which the sentence says stay
   * behind.
   */
  it("reading order, wrapped lines joined, one column at a time, a table as a Word table, each picture between its paragraphs — and nothing else rich", async () => {
    const twoColumns = await exportRun(
      "pdf-to-word",
      [""],
      flowOf(TWO_COLUMN_BBOX),
    );
    expect(PDF_TO_WORD_KEEPS).toContain(
      "lines that wrap in the PDF are joined",
    );
    expect(PDF_TO_WORD_KEEPS).toContain("read one column at a time");
    // The left column's three printed lines are ONE paragraph, and all of it
    // comes before any of the right column.
    expect(await readDocxParagraphs(twoColumns)).toEqual([
      "Quarterly Report",
      LEFT_COLUMN.join(" "),
      RIGHT_COLUMN.join(" "),
    ]);

    // CHANGED 2026-11-15: the table is exported from the PDF poppler's
    // sample was captured from (`quarterlyTablePdf`), through the REAL page
    // reader, so each word's formatting is read as a job reads it. Until then
    // it ran on a stub reader, and `<w:rPr>` was FORBIDDEN here with the rest
    // of the rich markup ("the text arrives in Word's default style").
    const tableRun = await runPdfOfficeExport(
      "pdf-to-word",
      await quarterlyTablePdf(),
      { extractFlow: flowOf(TABLE_BBOX), scanPages: scanPdfPages },
    );
    if (!tableRun.ok) throw new Error(tableRun.message);
    const table = tableRun.output;
    // INVERTED 2026-11-15 (#28 slice 2, tables). HISTORY: the sentence said
    // "its cells separated by tabs" and this read the flat paragraphs as
    // `TABLE_ROWS.map((row) => row.join("\t"))`, with `<w:tbl` forbidden
    // below. The table is now a Word table: read structurally, its rows are
    // the same cells.
    // CHANGED again 2026-11-15 (review round 2): "each value in its own
    // column" was false under a spanning heading, whose values share a
    // cell; and a Word table needs a column of figures, as this one has.
    // CHANGED 2026-11-28 (audit wave 2 pdf-to-word#2): the clause read
    // "a table whose cells each fit on one line, with a column of figures
    // such as amounts or dates, comes through as a Word table, each value
    // in the column it sits under". A table of short entries with no
    // figures is a Word table too, held below on a real export.
    expect(PDF_TO_WORD_KEEPS).toContain(
      `a table whose cells each fit on one line comes through as a Word table, each value in the column it sits under, when it has a column of figures such as amounts or dates, or ${PDF_TO_WORD_TEXT_TABLE}.`,
    );
    {
      const { wordsOnlyTablePdf } = await import("@/tests/pdf-office-fixtures");
      const { flowStandIn } = await import("@/tests/poppler-flow-standin");
      const words = await runPdfOfficeExport(
        "pdf-to-word",
        await wordsOnlyTablePdf(false),
        { extractFlow: flowStandIn, scanPages: scanPdfPages },
      );
      if (!words.ok) throw new Error(words.message);
      const wordTables = (await readDocxStructure(words.output)).blocks.filter(
        (b) => b.kind === "tbl",
      );
      // Four rows of names, cities and roles, no figures: one Word table.
      expect(wordTables).toHaveLength(1);
      expect(wordTables[0]!.kind === "tbl" && wordTables[0]!.rows).toHaveLength(
        4,
      );
    }
    const tables = (await readDocxStructure(table)).blocks.filter(
      (b) => b.kind === "tbl",
    );
    expect(tables).toHaveLength(1);
    expect(
      tables[0]!.kind === "tbl" &&
        tables[0]!.rows.map((r) =>
          r.cells.map((c) =>
            c.blocks
              .map((b) =>
                b.kind === "p" ? b.runs.map((x) => x.text).join("") : "",
              )
              .join(""),
          ),
        ),
    ).toEqual(TABLE_ROWS.map((row) => [...row]));

    // Layout and styles: none of their markup, none of the parts that would
    // carry them. Character formatting is REQUIRED on the table's words
    // (each keeps its size, at least), and the table's own markup since
    // 2026-11-15; both still absent from the two-column export, whose stub
    // reader reads no runs and which has no table.
    expect(await richContentIn(await JSZip.loadAsync(twoColumns))).toEqual([]);
    expect(await richContentIn(await JSZip.loadAsync(table))).toEqual([
      "<w:tbl",
      "<w:rPr",
      // Since 2026-12-23: a cell's own spacing and side, in the cell.
      "<w:pPr",
    ]);
    // In the cells, and on the empty paragraph after the last table: no
    // paragraph with words outside a table names a layout of its own.
    const outside = (
      await part(await JSZip.loadAsync(table), "word/document.xml")
    ).replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, "");
    expect(outside).not.toMatch(/<w:pPr>(?:(?!<\/w:p>)[\s\S])*<w:t[ >]/);
    expect(PDF_TO_WORD_KEEPS).toContain(
      "Each word keeps its bold, italics, size and color where they can be matched",
    );

    // The picture clause: a page whose picture sits below its lines.
    expect(PDF_TO_WORD_KEEPS).toContain(
      "comes through on a line of its own between the paragraphs above and below it, at the size the page shows it",
    );
    const lines = ["Quarterly report", "The chart below shows the quarter."];
    const withPicture = await exportRun(
      "pdf-to-word",
      [lines.join("\n")],
      undefined,
      {
        picture: true,
      },
    );
    // The media folder and its one picture: JSZip lists the folder too. And
    // since 2026-11-15 its words' formatting (`<w:rPr>`), read by the real
    // page reader; still no table, paragraph properties, styles or theme.
    expect(await richContentIn(await JSZip.loadAsync(withPicture))).toEqual([
      "<w:drawing",
      "<w:rPr",
      "word/media/",
      "word/media/image1.png",
    ]);
    const body = await readDocxBody(withPicture);
    // linesPdf draws the picture at (400, 300), 240 × 150 pt, under both
    // lines: it follows them, at its size (the 720 × 540 page is landscape,
    // so the Word page is A4 upright, whose text area of 451 × 698 needs no
    // fitting).
    expect(body.paragraphs.map((p) => p.text)).toEqual([...lines, ""]);
    expect(body.pictures).toHaveLength(1);
    expect(body.pictures[0]!.paragraph).toBe(2);
    expect([body.pictures[0]!.width, body.pictures[0]!.height]).toEqual([
      240, 150,
    ]);
    expect(answer("pdf-to-word", /keep/i)).toContain(PDF_TO_WORD_KEEPS);
  });

  /*
   * Since 2026-12-23 a table wider than the Word page has its letters made
   * smaller (`docx-table-columns.ts`), so "each word keeps its … size" is
   * true only with that exception beside it. Two guide paragraphs said it
   * without. The paragraphs are discovered: every string of every guide.
   */
  it("every guide paragraph that says words keep their size in Word names the table whose letters come out smaller", () => {
    const strings = (value: unknown): string[] =>
      typeof value === "string"
        ? [value]
        : value !== null && typeof value === "object"
          ? Object.values(value).flatMap(strings)
          : [];
    const claims = guides
      .flatMap((guide) => strings(guide))
      .filter((text) =>
        /\beach word(?:'s| keeps its| keeping its) bold, italics, size/i.test(
          text,
        ),
      );
    expect(claims.length).toBeGreaterThanOrEqual(4);
    for (const text of claims)
      expect(text).toContain(
        "The letters of a table too wide for the Word page can come out smaller.",
      );
  });

  it("the tables answer claims the right side only for figures in a column of their own: a cell two columns share is not right-aligned", () => {
    const text = answer("pdf-to-word", /tables/i);
    expect(text).toContain(
      "Figures in a column of their own that share a right edge in the PDF are right-aligned in Word, ",
    );
    // Both edges line up, and nothing tells which was meant ("figures of one
    // width, flush at both edges" in docx-table-columns.test.ts).
    expect(text).toContain(
      "where they are all of one length, so that their left edges line up too, they can stay left-aligned.",
    );
    expect(text).not.toContain("Figures that share a right edge");
  });

  /*
   * HISTORY: the first control built a string literal holding `<w:rPr` and
   * asserted the literal contained `<w:rPr`. It never went through the
   * detector, so it passed whatever the detector or the engine did — a control
   * that cannot fail. This one hands the SAME function a real DOCX package —
   * the engine's own output, re-zipped with one of each rich thing added — and
   * requires it to report every one.
   */
  it("positive control: the detector reports each rich thing in a real DOCX", async () => {
    const zip = await exportFile("pdf-to-word", ["Quarterly report"]);
    const doc = await part(zip, "word/document.xml");
    const rich =
      `<w:p><w:pPr><w:jc w:val="center"/></w:pPr>` +
      `<w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r>` +
      `<w:r><w:drawing/></w:r></w:p>` +
      `<w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>`;
    // The section closes the body. It was an empty `<w:sectPr/>` until
    // 2026-10-17, when the Word page began taking the PDF's first page size.
    expect(doc, "the engine's body moved").toContain("<w:sectPr>");
    zip.file(
      "word/document.xml",
      doc.replace("<w:sectPr>", `${rich}<w:sectPr>`),
    );
    zip.file("word/media/image1.png", new Uint8Array([0x89, 0x50]));
    zip.file("word/styles.xml", "<w:styles/>");
    zip.file("word/theme/theme1.xml", "<a:theme/>");
    // Through bytes and back, so the detector reads a package, not an object.
    const reread = await JSZip.loadAsync(
      await zip.generateAsync({ type: "uint8array" }),
    );
    const found = await richContentIn(reread);
    for (const tag of RICH_MARKUP) expect(found, tag).toContain(tag);
    for (const name of [
      "word/media/image1.png",
      "word/styles.xml",
      "word/theme/theme1.xml",
    ]) {
      expect(found, name).toContain(name);
    }
  });
});

describe("PDF to Excel: the sheet is the page's sentence", () => {
  /*
   * HISTORY: until the wave-1 L03 merge (2026-09-28) the engine split each
   * line on a regex (`\t| {2,}|,`) this file checked the phrase against, and
   * wrote every cell as text; the page said "1,250" lands in two cells and
   * "nothing is converted to a number". L03 placed cells by position and typed
   * amounts. The regex is gone, so the phrase is now held to the ENGINE: each
   * candidate break is run, and the phrase must name exactly the ones that
   * split. The two tests that pinned the old answers are inverted below.
   */
  const BREAKS = [
    { word: "tabs", line: "a\tb" },
    { word: "two or more spaces", line: "a  b" },
    { word: "comma", line: "a,b" },
    { word: "single space", line: "a b" },
  ];

  async function sheetOf(lines: readonly string[]) {
    return readXlsxSheet(await exportRun("pdf-to-excel", [lines.join("\n")]));
  }
  async function cells(line: string): Promise<string[]> {
    return (await sheetOf([line])).rows.flatMap((r) =>
      r.cells.map((c) => c.value),
    );
  }

  it("the phrase names exactly the breaks the engine makes", async () => {
    let splitting = 0;
    for (const { word, line } of BREAKS) {
      const splits = (await cells(line)).length > 1;
      if (splits) {
        splitting += 1;
        expect(await cells(line), line).toEqual(["a", "b"]);
      }
      expect(XLSX_CELL_BREAK_PHRASE.includes(word), word).toBe(splits);
    }
    // Health: some break splits and some does not, so neither direction of
    // the equality above is vacuous.
    expect(splitting).toBeGreaterThan(0);
    expect(splitting).toBeLessThan(BREAKS.length);
    expect(answer("pdf-to-excel", /lay out/i)).toContain(
      XLSX_CELL_BREAK_PHRASE,
    );
  });

  it("INVERTED: a comma no longer splits a cell, and the named amounts are numbers", async () => {
    // Was: `cells("1,250")` equals ["1", "250"], and the page said so.
    const served = answer("pdf-to-excel", /lay out/i);
    expect(served).toContain("A comma never splits a cell");
    for (const example of XLSX_NUMBER_EXAMPLES) {
      const sheet = await sheetOf([`Total    ${example}`]);
      const value = sheet.rows[0]!.cells[1];
      expect(value?.type, example).toBe("number");
      expect(served, example).toContain(example);
    }
    // …and the text the page says stays text does.
    for (const stays of [XLSX_TEXT_EXAMPLE, "=SUM(B1)"]) {
      const sheet = await sheetOf([`Date    ${stays}`]);
      expect(sheet.rows[0]!.cells[1]?.type, stays).toBe("text");
      expect(sheet.rows[0]!.cells[1]?.value, stays).toBe(stays);
    }
    expect(served).toContain(XLSX_TEXT_EXAMPLE);
  });

  it("what the page says stays text stays text, and the digit limit is the writer's", async () => {
    // The authored "Will SUM work on my numbers?" answer names the shapes
    // that stay text; each is run, and the digit limit has a control on
    // both sides of it.
    const served = answer("pdf-to-excel", /SUM/);
    // INVERTED 2026-11-08 (audit pdf-to-excel#4): "(1,250.00)" was in this
    // list and the page said "negatives in brackets … stay text". A bracketed
    // AMOUNT is now negative (the test below); a bare (3) still stays text.
    const STAYS_TEXT = [
      XLSX_TEXT_EXAMPLE,
      "1.250,00",
      SHEET_NOTE_MARK_EXAMPLE,
      "00123",
      "1".repeat(MAX_SIGNIFICANT_DIGITS + 1),
    ];
    for (const value of STAYS_TEXT) {
      const sheet = await sheetOf([`Ref    ${value}`]);
      expect(sheet.rows[0]!.cells[1], value).toMatchObject({
        type: "text",
        value,
      });
    }
    const longest = "1".repeat(MAX_SIGNIFICANT_DIGITS);
    expect((await sheetOf([`Ref    ${longest}`])).rows[0]!.cells[1]?.type).toBe(
      "number",
    );
    for (const said of [
      XLSX_TEXT_EXAMPLE,
      "1.250,00",
      SHEET_NOTE_MARK_EXAMPLE,
      "leading zeros",
      `${MAX_SIGNIFICANT_DIGITS} significant digits`,
      ...XLSX_NUMBER_EXAMPLES,
    ])
      expect(served, said).toContain(said);
  });

  it("lakh amounts, accounting negatives and unambiguous dates the page names are numbers and dates (audit pdf-to-excel#4)", async () => {
    const served = answer("pdf-to-excel", /SUM/);
    const cell = async (value: string) =>
      (await sheetOf([`Ref    ${value}`])).rows[0]!.cells[1]!;
    expect(await cell(SHEET_LAKH_EXAMPLE)).toMatchObject({
      type: "number",
      value: "125000.00",
    });
    for (const negative of SHEET_NEGATIVE_EXAMPLES)
      expect(await cell(negative), negative).toMatchObject({
        type: "number",
        value: "-1250.00",
      });
    for (const date of SHEET_DATE_EXAMPLES) {
      const read = await cell(date);
      expect(read.type, date).toBe("number");
      expect(read.format, date).toMatch(/yyyy/);
    }
    for (const said of [
      SHEET_LAKH_EXAMPLE,
      ...SHEET_NEGATIVE_EXAMPLES,
      ...SHEET_DATE_EXAMPLES,
    ])
      expect(served, said).toContain(said);
  });

  it("an empty cell stays in its column, as the page says", async () => {
    const sheet = await sheetOf([
      "Item      Qty      Price",
      "Pear               4.00",
    ]);
    const pear = sheet.rows[1]!.cells.map((c) => [c.ref, c.value]);
    expect(pear).toEqual([
      ["A2", "Pear"],
      ["C2", "4.00"],
    ]);
    expect(answer("pdf-to-excel", /lay out/i)).toContain(
      "an empty cell stays empty",
    );
  });

  it("one sheet, with the name the page gives it", async () => {
    const zip = await exportFile("pdf-to-excel", ["x,1\ny,2"]);
    const workbook = await part(zip, "xl/workbook.xml");
    const names = [...workbook.matchAll(/<sheet name="([^"]+)"/g)].map(
      (m) => m[1],
    );
    expect(names).toEqual([XLSX_SHEET_NAME]);
    expect(answer("pdf-to-excel", /lay out/i)).toContain(
      `“${XLSX_SHEET_NAME}”`,
    );
    // INVERTED: this also required every cell to be text ("inlineStr"),
    // pinning a sheet whose SUM over an invoice returned 0. What is text and
    // what is a number is now asserted, value by value, above.
  });
});

describe("Extract Tables: tables.xlsx is the page's numbers answer", () => {
  it("each value the page calls a number is one in the workbook, and each it calls text stays text", async () => {
    const served = answer("extract-tables", /numbers/i);
    // INVERTED 2026-11-08 (audit pdf-to-excel#4): "(1,250.00)" and the ISO
    // date were TEXT here, and the page said a date or a bracketed negative
    // stays text. Both are now numbers; a bare (3) and 05/01/2026 stay text.
    const NUMBERS = [
      ...XLSX_NUMBER_EXAMPLES,
      "-4",
      SHEET_LAKH_EXAMPLE,
      ...SHEET_NEGATIVE_EXAMPLES,
      ...SHEET_DATE_EXAMPLES,
    ];
    const TEXT = [
      "00123",
      "1.250,00",
      XLSX_TEXT_EXAMPLE,
      SHEET_NOTE_MARK_EXAMPLE,
      "1".repeat(MAX_SIGNIFICANT_DIGITS + 1),
    ];
    const values = [...NUMBERS, ...TEXT];
    const zip = await JSZip.loadAsync(
      await buildTablesZip([
        { pageNumber: 1, rows: [["Value"], ...values.map((v) => [v])] },
      ]),
    );
    const sheet = await readXlsxSheet(
      await zip.file("tables.xlsx")!.async("uint8array"),
    );
    const typeOf = new Map(
      sheet.rows.slice(1).map((r, i) => [values[i]!, r.cells[0]?.type]),
    );
    expect(typeOf.size).toBe(values.length);
    for (const v of NUMBERS) {
      expect(typeOf.get(v), v).toBe("number");
      expect(served, v).toContain(v);
    }
    for (const v of TEXT) expect(typeOf.get(v), v).toBe("text");
    for (const said of [
      "00123",
      "1.250,00",
      `${MAX_SIGNIFICANT_DIGITS} significant digits`,
      XLSX_TEXT_EXAMPLE,
      SHEET_NOTE_MARK_EXAMPLE,
    ])
      expect(served, said).toContain(said);
  });
});

describe("which dates become real dates is said one way on every page and guide", () => {
  /**
   * A sentence that says a printed date becomes a date in the workbook. Six
   * of them said "a date that cannot be read two ways becomes a real date"
   * until 2026-12-23, while 05-Jan-2026 stayed text. Any such sentence must
   * now BE the shared rule, which bank-statement-guide.test.ts holds to the
   * workbook.
   */
  const SAYS_REAL_DATE = [
    /\b(?:becomes?|is|are|(?:is|are) stored as|turns? into|as) (?:a )?real dates?\b/i,
    /\bdates? that (?:cannot|can't|can not) be read two ways\b/i,
    // Without the word "real": "is stored as a date", "becomes a date Excel
    // can sort", "converted to Excel dates" (review, 2026-12-23).
    /\b(?:becomes?|(?:is|are) (?:stored|saved|read|written) as|(?:is|are) (?:converted|turned) (?:in)?to|turns? into) (?:an? )?(?:(?:real|true|proper) )?(?:Excel )?dates?\b/i,
  ];
  const SHIPPED = [
    "and a date that cannot be read two ways, such as 2026-01-05 or 12 March 2024, becomes a real date.",
    "A date that cannot be read two ways, such as 2026-01-05 or 12 March 2024, is stored as a real date.",
    "Yes, in tables.xlsx, when a cell holds exactly one number such as 1,250.00, and a date such as 2026-01-05 is a real date.",
    "A date becomes a real date only when it is written like 2026-01-05, or as the day, the month's English name written as Jan or January, and a four-digit year, like 05 Jan 2026 or 5 January 2026.",
    "A month in capitals counts too: 05 JAN 2026 becomes a date, and Excel shows it as 05 Jan 2026.",
  ];
  const says = (text: string) => SAYS_REAL_DATE.some((p) => p.test(text));
  /**
   * The text with the shared rule taken out says nothing more about it. The
   * capitals sentence is taken out only where the bank-statement guide says
   * it: bank-statement-guide.test.ts holds that one to the workbook.
   */
  const ownWording = (text: string, held: readonly string[] = []) =>
    says(
      [SHEET_DATE_RULE, ...held].reduce((t, s) => t.replaceAll(s, ""), text),
    );
  const heldBy = (at: string) =>
    at === "guide how-to-convert-a-bank-statement-pdf-to-excel"
      ? [STATEMENT_CAPITALS]
      : [];

  it("CORPUS: every shipped sentence is caught, and every pattern catches one", () => {
    for (const s of SHIPPED) expect(ownWording(s), s).toBe(true);
    for (const p of SAYS_REAL_DATE)
      expect(
        SHIPPED.some((s) => p.test(s)),
        String(p),
      ).toBe(true);
    expect(says(SHEET_DATE_RULE)).toBe(true);
    expect(ownWording(`${SHEET_DATE_RULE}.`)).toBe(false);
  });

  it("no page or guide words it for itself, and the pages that say it say the rule", () => {
    const texts = [
      ...[...pages].map(([slug, p]) => ({ at: `tool ${slug}`, text: p.text })),
      ...guides.map((g) => ({
        at: `guide ${g.slug}`,
        text: guideStrings(g).join(" "),
      })),
    ];
    // Health: the whole catalogue is read, not a page or two.
    expect(texts.length).toBeGreaterThanOrEqual(80);
    expect(
      texts.filter((t) => ownWording(t.text, heldBy(t.at))).map((t) => t.at),
    ).toEqual([]);
    // The one exemption is in use: without it that guide is caught.
    expect(texts.filter((t) => ownWording(t.text)).map((t) => t.at)).toEqual([
      "guide how-to-convert-a-bank-statement-pdf-to-excel",
    ]);
    expect(
      texts.filter((t) => t.text.includes(SHEET_DATE_RULE)).map((t) => t.at),
    ).toEqual(
      expect.arrayContaining([
        "tool pdf-to-excel",
        "tool extract-tables",
        "guide how-to-convert-pdf-to-excel",
        "guide how-to-extract-tables-from-a-pdf",
        "guide how-to-convert-a-bank-statement-pdf-to-excel",
      ]),
    );
  });
});

describe("PDF to PowerPoint: the deck is the page's sentence", () => {
  /**
   * INVERTED 2026-10-10. This pinned the text-only deck: exactly ONE `p:sp`
   * on a slide, one paragraph per line, and `not.toContain("<p:pic")` — the
   * assertion that held the defect the owner reported (no pictures) in place,
   * beside a served answer saying "Images, drawings and the page's layout are
   * not carried over". The deck now keeps the page; the answer must say so
   * and must no longer say they stay behind.
   *
   * CHANGED 2026-12-23 (audit wave 2 pdf-to-powerpoint#5): the answer said
   * every line is a text box, true until a paragraph's lines were joined into
   * one box that wraps. "A" and "B" are not a paragraph, and stay two boxes.
   */
  it("one slide per page; lines that are no paragraph each a text box, each picture a picture; a page with nothing on it is an empty slide", async () => {
    const zip = await exportFile(
      "pdf-to-powerpoint",
      ["A\nB", "", "C"],
      undefined,
      { picture: true },
    );
    const slides = Object.keys(zip.files).filter((n) =>
      /^ppt\/slides\/slide\d+\.xml$/.test(n),
    );
    expect(slides).toHaveLength(3);
    const first = await part(zip, "ppt/slides/slide1.xml");
    // Two lines, two boxes; the page's picture is a picture.
    expect(first.match(/<p:sp>/g)).toHaveLength(2);
    expect(first.match(/<p:pic>/g)).toHaveLength(1);
    expect(await part(zip, "ppt/slides/slide2.xml")).not.toContain("<a:t>");
    expect(await part(zip, "ppt/slides/slide2.xml")).not.toContain("<p:pic>");
    const served = answer("pdf-to-powerpoint", /slide/i);
    expect(served).toMatch(/One slide per PDF page/);
    expect(served).toMatch(/\bpictures?\b/i);
    expect(served).toMatch(/text box/i);
    expect(served).toMatch(/\bparagraph\b[^.]*\bone text box\b/i);
    expect(served).not.toMatch(/\bevery line\b[^.;]*\bis a text box\b/i);
    expect(served).not.toMatch(/not carried over|single text box|stay behind/i);
  });

  /**
   * Served at f4829880, written when pptx() packed slides and nothing else.
   * pptx-package.ts (8920ee1b) writes the master, layout and theme chain, so
   * both said the file lacks parts the engine puts in it. The "PowerPoint
   * rejects it" sentences beside them were never this ban's business. They
   * left the page on 2026-10-09, when a real job's file opened through
   * PowerPoint's COM interface, and capability-hedges.test.ts keeps all six
   * as fixtures. Until 2026-10-10 the page claimed neither "refuses" nor
   * "opens". The content file's exit for an "opens" claim, a production
   * download opening on a double-click with no repair prompt, was met that
   * day, and the page now says so, dated.
   */
  const SHIPPED_MISSING_MASTER = [
    "The package holds the slides and their text but none of the slide master, slide layout and theme parts that a presentation normally contains.",
    "Opened in PowerPoint's Windows desktop app, it is refused as corrupted and unreadable; the file lacks the slide master, layouts and theme a presentation normally carries.",
  ];
  /** A sentence saying the deck has no slide master / layout / theme. */
  const MISSING_MASTER =
    /\b(?:lacks?|none of|without|no|missing)\b[^.]{0,24}\bslide (?:masters?|layouts?)\b/i;

  it("no served sentence says the deck lacks the master chain the engine writes", async () => {
    for (const s of SHIPPED_MISSING_MASTER)
      expect(MISSING_MASTER.test(s), s).toBe(true);
    const zip = await exportFile("pdf-to-powerpoint", ["A\nB", "", "C"]);
    expect(
      [
        "ppt/slideMasters/slideMaster1.xml",
        "ppt/slideLayouts/slideLayout1.xml",
        "ppt/theme/theme1.xml",
      ].filter((name) => !zip.file(name)),
      "the engine no longer writes the chain; this ban's premise is gone",
    ).toEqual([]);
    expect(await part(zip, "ppt/presentation.xml")).toContain("<p:sldSz");
    const p = page("pdf-to-powerpoint");
    const served = [p.text, ...p.faq.flatMap((e) => [e.question, e.answer])]
      .flatMap((t) => t.split(/(?<=[.!?])\s+/))
      .filter((t) => t.length > 0);
    // Health: the reader's page is long and talks about PowerPoint.
    expect(served.length).toBeGreaterThan(20);
    expect(served.some((t) => /\bPowerPoint\b/.test(t))).toBe(true);
    expect(served.filter((t) => MISSING_MASTER.test(t))).toEqual([]);
  });
});

/**
 * INVERTED 2026-10-10 for PowerPoint, with Word and Excel unchanged. This was
 * "the three exports refuse a PDF with no text, as each page says": every
 * export answered `no_text` and every page's scanned answer said "refused".
 * A slide can carry a page as it looks, so PDF to PowerPoint keeps a scan's
 * pages as pictures and says their words are not text; Word and Excel, whose
 * files would be empty, still refuse. Each tool is asked, and each page must
 * say what its tool does — the shared answer that said "refused" for all
 * three would now be false on one of them.
 */
describe("a PDF with no text: Word and Excel refuse it, PowerPoint keeps it as pictures, as each page says", () => {
  it("every export tool is asked, and each page says what its tool does", async () => {
    expect(PDF_OFFICE_EXPORT_TOOLS.length).toBeGreaterThanOrEqual(3);
    const scan = await scannedPdf();
    let refused = 0;
    let kept = 0;
    for (const tool of PDF_OFFICE_EXPORT_TOOLS) {
      const run = await runPdfOfficeExport(
        tool,
        tool === "pdf-to-powerpoint" ? scan.pdf : new Uint8Array([1]),
        {
          extract: async () => extracted([""]),
          extractFlow: async () => linesAsFlow([""]),
          scanPages: scanPdfPages,
        },
      );
      const served = answer(tool, /scanned/i);
      expect(served, tool).toContain("OCR PDF");
      if (run.ok) {
        kept++;
        // What it kept, and the panel's evidence for saying so.
        expect(run.coverage, tool).toMatchObject({
          textPageCount: 0,
          picturePageCount: 1,
        });
        expect(served, tool).not.toMatch(/refused/);
        expect(served, tool).toMatch(/\bpictures?\b/i);
        expect(served, tool).toMatch(/not (?:editable )?text/i);
      } else {
        refused++;
        expect(run.kind, tool).toBe("no_text");
        expect(served, tool).toMatch(/refused/);
      }
    }
    // Health: both arms ran — a sweep where every tool took one arm would
    // not be asking the question this exists for.
    expect({ refused, kept }).toEqual({ refused: 2, kept: 1 });
  });
});

/* ------------------------------------------------------------------ *
 *  Request Signatures: a real package, unzipped, and filled
 * ------------------------------------------------------------------ */

async function twoPagePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([400, 500]);
  doc.addPage([400, 500]);
  return doc.save();
}

const REQUEST: SignatureRequestOptions = {
  signers: [
    { name: "Ada Signer", email: "ada@example.com" },
    { name: "Ben Signer", email: "ben@example.com" },
  ],
  fields: [
    {
      signer: 0,
      page: 2,
      type: "signature",
      x: 0.1,
      y: 0.1,
      width: 0.3,
      height: 0.05,
      required: true,
    },
    {
      signer: 1,
      page: 2,
      type: "signature",
      x: 0.1,
      y: 0.2,
      width: 0.3,
      height: 0.05,
      required: true,
    },
  ],
  routing: "sequential",
  deliver: false,
};

describe("Request Signatures: the download is the page's list", () => {
  it("the package holds exactly the files the page names", async () => {
    const run = await runSignatureRequest(
      await twoPagePdf(),
      REQUEST,
      signatureRequestDeps(),
    );
    if (!run.ok) throw new Error(run.message);
    const zip = await JSZip.loadAsync(run.output);
    const inZip = Object.keys(zip.files).sort();
    expect(inZip).toEqual(Object.values(REQUEST_PACKAGE_FILES).sort());
    const served = answer("request-signatures", /in the download/i);
    for (const name of inZip) expect(served, name).toContain(name);

    // Signers fill the prepared PDF's fields, as the page says — through the
    // Fill Forms engine itself.
    const prepared = await zip
      .file(REQUEST_PACKAGE_FILES.prepared)!
      .async("uint8array");
    const fields = (await PDFDocument.load(prepared)).getForm().getFields();
    expect(fields.length).toBe(REQUEST.fields.length);
    for (const f of fields) expect(f, f.getName()).toBeInstanceOf(PDFTextField);
    const filled = await applyFormValues(
      prepared,
      Object.fromEntries(fields.map((f) => [f.getName(), "Ada Signer"])),
    );
    expect(filled.appliedCount).toBe(fields.length);
    const how = answer("request-signatures", /fill it in/i);
    expect(how).toContain(REQUEST_PACKAGE_FILES.prepared);
    expect(how).toContain("Fill Forms");
    expect(how).toMatch(/text fields, not certified digital signatures/);
  });

  it("nothing is sent: production wires no provider, and asking to send is refused", async () => {
    const deps = signatureRequestDeps();
    expect("delivery" in deps).toBe(false);
    const run = await runSignatureRequest(
      await twoPagePdf(),
      { ...REQUEST, deliver: true },
      deps,
    );
    expect(run.ok === false && run.kind).toBe("delivery_unconfigured");
    const served = answer("request-signatures", /email my signers/i);
    expect(served).toMatch(/^No\./);
    expect(served).toContain(`up to ${MAX_REQUEST_SIGNERS} signers`);
    // The panel's own cap is the same constant, and the optional date field
    // the "Signers" fact mentions is a real choice that places a real field.
    const panel = withoutComments(
      read("src/components/tools/request-signatures-worker-panel.tsx"),
    );
    expect(panel).toMatch(/signers\.length >= MAX_REQUEST_SIGNERS/);
    expect(panel).toContain("Add a date field next to each signature");
    // Since L12 (067e62f) the panel builds the fields with
    // signatureBlockFields(...) instead of pushing them inline, so the date
    // choice is RUN here rather than matched in the panel's source.
    expect(panel).toMatch(
      /signatureBlockFields\(\s*cleanSigners\.length,\s*page,\s*includeDate,?\s*\)/,
    );
    const types = (includeDate: boolean) =>
      signatureBlockFields(2, 1, includeDate).map(
        (f) => `${f.signer}:${f.type}`,
      );
    expect(types(true)).toEqual([
      "0:signature",
      "0:date",
      "1:signature",
      "1:date",
    ]);
    expect(types(false)).toEqual(["0:signature", "1:signature"]);
    expect(page("request-signatures").text).toContain(
      `Up to ${MAX_REQUEST_SIGNERS} per request`,
    );
  });
});

/**
 * The sending claims, as they shipped. Every surface that speaks about
 * Request Signatures is read: its own page as served, every served page that
 * carries its card, and every guide that teaches it.
 */
describe("no copy says Request Signatures sends, tracks or collects", () => {
  const SHIPPED = [
    "Collect legally-binding e-signatures.",
    "Send a document to others, track status, and collect audited e-signatures in order.",
    "When the signature you need is someone else's, use Request Signatures instead — it sends a document to others, tracks status, and collects audited e-signatures in order.",
    "Sign PDF handles your own signature. To collect signatures from others, use the Request Signatures tool, which sends a document to recipients, tracks status, and collects audited e-signatures in order.",
  ];
  const CLAIMS = [
    /\bcollect(?:s|ing)?\b[^.]*\be-signatures\b/i,
    /\bsends?\s+a\s+document\s+to\b/i,
    /\btracks?\s+(?:its\s+|the\s+)?status\b/i,
  ];

  function surfaces(): { where: string; text: string }[] {
    const slug = "request-signatures";
    const out: { where: string; text: string }[] = [
      { where: `${slug} (served)`, text: page(slug).text },
      ...page(slug).faq.map((e) => ({
        where: `${slug} FAQ`,
        text: `${e.question} ${e.answer}`,
      })),
      ...page(slug).howTo.map((s) => ({ where: `${slug} step`, text: s })),
    ];
    for (const tool of tools) {
      if (tool.related?.includes(slug)) {
        out.push({ where: `${tool.slug} (card)`, text: page(tool.slug).text });
      }
    }
    for (const guide of guides) {
      if (guide.tools.includes(slug)) {
        for (const text of guideStrings(guide)) {
          out.push({ where: `guide ${guide.slug}`, text });
        }
      }
    }
    return out;
  }

  it("the corpus and the patterns cover each other", () => {
    for (const s of SHIPPED) {
      expect(
        CLAIMS.some((c) => c.test(s)),
        `no pattern catches: ${s}`,
      ).toBe(true);
    }
    for (const c of CLAIMS) {
      expect(
        SHIPPED.some((s) => c.test(s)),
        `${c} catches nothing shipped`,
      ).toBe(true);
    }
  });

  it("every surface that speaks about it is read, and none claims it", () => {
    const all = surfaces();
    const wheres = new Set(all.map((s) => s.where.split(" ")[0]));
    // Its own page, Sign PDF's card, and the Sign guide at least.
    expect(wheres.size, [...wheres].join(", ")).toBeGreaterThanOrEqual(3);
    const offenders = all.flatMap(({ where, text }) =>
      CLAIMS.filter((c) => c.test(text)).map((c) => `${where}: ${c}`),
    );
    expect(offenders).toEqual([]);
  });
});

/* ------------------------------------------------------------------ *
 *  The layout claims PDF to Word / Excel shipped
 * ------------------------------------------------------------------ */

describe("no copy promises the Office exports keep a PDF's layout or tables", () => {
  const SHIPPED = [
    "Editable DOCX from any PDF.",
    "Convert PDFs into editable Word documents while preserving layout and text flow.",
    "Extract tables into spreadsheets.",
    "Convert tables inside PDFs into editable Excel spreadsheets with rows and columns intact.",
    "The conversion is built to preserve layout and text flow, so the DOCX follows the structure of the original while staying fully editable.",
    "That is the point of converting rather than copying and pasting: pasted text loses its arrangement on the page, while the converted DOCX carries the layout with it.",
  ];
  const PROMISES = [
    /\bpreserv\w*\s+(?:the\s+)?layout/i,
    /\brows and columns intact\b/i,
    /\bcarr(?:y|ies)\s+the\s+layout\b/i,
    /\btables?\b[^.]*\binto\s+(?:editable\s+)?(?:excel\s+)?spreadsheets?\b/i,
    /\bfrom any PDF\b/i,
  ];

  function surfaces(): { where: string; text: string }[] {
    const out: { where: string; text: string }[] = [];
    for (const slug of PDF_OFFICE_EXPORT_TOOLS) {
      const tool = getToolBySlug(slug)!;
      out.push({ where: `${slug} tagline`, text: tool.tagline });
      out.push({ where: `${slug} description`, text: tool.description });
      // What the page serves around the FAQ since the authored content
      // (seo/content): the meta description and the whole visible page — the
      // intro and use cases under "About this tool" included.
      out.push({ where: `${slug} meta`, text: pageDescription(tool) });
      out.push({ where: `${slug} (served)`, text: page(slug).text });
      for (const e of page(slug).faq) {
        out.push({ where: `${slug} FAQ`, text: `${e.question} ${e.answer}` });
      }
      for (const s of page(slug).howTo) {
        out.push({ where: `${slug} step`, text: s });
      }
      for (const guide of guides) {
        if (!guide.tools.includes(slug)) continue;
        for (const text of guideStrings(guide)) {
          out.push({ where: `guide ${guide.slug}`, text });
        }
      }
    }
    return out;
  }

  it("the corpus and the patterns cover each other", () => {
    for (const s of SHIPPED) {
      expect(
        PROMISES.some((p) => p.test(s)),
        `uncaught: ${s}`,
      ).toBe(true);
    }
    for (const p of PROMISES) {
      expect(
        SHIPPED.some((s) => p.test(s)),
        `${p} catches nothing`,
      ).toBe(true);
    }
  });

  it("the tool pages serve their catalogue copy, and no surface makes the promise", () => {
    // "About this tool" renders the authored intro since seo/content, and the
    // catalogue description only where a tool has none — so the page is held
    // to serving the copy it renders (`pageIntro`), and every surface above,
    // the served page among them, is scanned for the promise.
    for (const slug of PDF_OFFICE_EXPORT_TOOLS) {
      for (const paragraph of pageIntro(getToolBySlug(slug)!))
        expect(page(slug).text).toContain(paragraph);
    }
    const all = surfaces();
    expect(all.length).toBeGreaterThan(20);
    const offenders = all.flatMap(({ where, text }) =>
      PROMISES.filter((p) => p.test(text)).map((p) => `${where}: ${p}`),
    );
    expect(offenders).toEqual([]);
  });
});

/* ------------------------------------------------------------------ *
 *  The table pages describing engines that were replaced under them
 * ------------------------------------------------------------------ */

/**
 * PDF to Excel and Extract Tables were both REWRITTEN under their pages.
 * PDF to Excel stopped splitting at commas and started placing values by
 * column and storing amounts as numbers (wave-1 L03, 2026-09-28); Extract
 * Tables stopped treating a page as one grid built from word left edges
 * (2026-09-27). Each page's derived FAQ was updated and held to the engine
 * above — and the AUTHORED copy around it (meta description, intro, use
 * cases, steps, FAQ) kept describing the old engines, contradicting the
 * answer printed under it. Every check above asked the derived answer
 * (`answer(slug, …)`), so none of them read the sentences a reader meets
 * first (house rule 5). Audited at 028d3a10.
 *
 * The SHIPPED sentences are the corpus, both ways. Each claim is also RUN:
 * the engine is asked to do what the sentence says and must not, so the ban
 * stands on the engine's behaviour, not on this list. The exit condition is
 * that property — if an engine starts doing one of these again, its
 * `refute` goes red here, and the sentence may be true again; nothing else
 * lifts a ban.
 */
describe("no table page describes the replaced comma split, text-only cells or whole-page grid", () => {
  const SHIPPED = [
    "Export the text layer of a PDF to an XLSX sheet: one row per line, new cells at tabs, commas and wide gaps.",
    "Each non-empty line becomes one spreadsheet row, cut into cells wherever it has a tab, a comma, or a run of two or more spaces; a single space never starts a new cell.",
    "Ruling lines and cell borders are ignored, merged cells are not rebuilt, and every value is stored as text.",
    'The comma rule cuts both ways: comma-separated values split neatly, but an amount printed as 1,250.00 becomes two cells, and so does "Doe, Jane".',
    "Lines of comma-separated values come back as columns you can sort and filter.",
    "A value that itself contains a comma, such as a quoted address, is split too.",
    "Money columns with thousands separators suit Extract Tables better.",
    "Convert number columns from text before summing, delete rows that came from page headers and footers, and check any row that had a blank field.",
    "Only when every row has a value in every column.",
    "A blank cell is not written as an empty cell, so the values after it move one column left and land under the wrong heading.",
    "Why does SUM return zero on my numbers?",
    "Every cell is written as text, figures and dates included, so the spreadsheet treats them as labels until you convert the column to numbers.",
    "PDF to Excel converts every line and splits it at gaps and commas, with no idea where a table starts.",
    "Extract Tables lays each page's words into a grid by their position, skips any page whose grid is mostly empty, and hands back a ZIP holding a CSV per table and one workbook with a sheet for each.",
    "It finds at most one table per page, so a page that mixes a table with paragraphs may be skipped or have the paragraphs in the grid.",
    "If only some pages are scans, the export succeeds and those pages add no rows, with nothing marking the gap.",
    "An open-password PDF fails with a general export error that does not mention the password, since this page has no password field; take it through Unlock PDF, which asks for that password, and convert the copy it returns.",
    "Columns stop at Z: when one line splits into more cells than there are letters from A to Z, the extra cells are all written to column Z of that row, and desktop Microsoft Excel then refuses to open the whole workbook, not just that row.",
    "Lines of prose with many commas can trip this as easily as a wide table.",
    "Turns each grid-like page of a text-based PDF into its own CSV file and Excel sheet, placing words by position on the page.",
    "Extract Tables reads the position of every word on a page, puts words that sit on the same line into one row and words whose left edges line up into one column, and keeps the page only if the result looks like a grid: at least two rows and two columns with two or more filled cells each, and at least half of all cells filled.",
    "The whole page is treated as a single grid, so a heading or footnote becomes an extra row, its words can open extra columns, and two tables on one page come out as one.",
    "A multi-page appendix yields one numbered CSV and one sheet per qualifying page, and each sheet name carries the page number, so every result can be traced back to where it came from.",
    "A scan with no text, or a file where no page forms a grid, shows an error beneath the button in place of a result.",
    "Compare each sheet with the page named in its tab, delete rows that came from headings or notes, and rejoin words split across columns.",
    "Extract Tables places each word by position, so 1,250.00 stays whole and an empty cell stays empty, but a description spreads over several columns; it also skips pages that do not form a grid and gives each qualifying page its own sheet and CSV.",
    "Why are words from one cell spread over several columns?",
    "Columns are built from the left edge of each individual word.",
    "Every word on the page goes into the grid, not just the table.",
    "Paragraphs, address blocks and long captions add many sparsely filled rows and columns, and once fewer than half of all cells hold text the page is rejected.",
    "Each page is analysed on its own, so a table spanning three pages comes out as up to three CSV files and three sheets, one for each page that passes the grid test, and a header row the PDF repeats on each page is repeated in each sheet too.",
    "Every cell in tables.xlsx is stored as a text string, so currency symbols, thousands separators and leading zeros survive, but nothing can be summed until you convert it, for example with Excel's Convert to Number.",
    "By where the text sits: it groups the PDF's selectable text into rows and columns by position, and keeps a grid only where columns and rows line up and most of its cells hold text.",
  ];

  /** A sentence's clauses: what one claim can be made in. */
  const clauses = (text: string) => text.split(/(?<=[.;:!?])\s+/);

  /** One run of PDF to Excel on `lines`, decoded. */
  async function excel(lines: readonly string[]) {
    return readXlsxSheet(await exportRun("pdf-to-excel", [lines.join("\n")]));
  }
  const excelCells = async (line: string) =>
    (await excel([line])).rows.flatMap((r) => r.cells);

  /** Extract Tables on poppler's real words for the report page. */
  const reportLayout = () => parseBboxLayout(REPORT_TABLES_BBOX);

  interface Claim {
    readonly says: string;
    readonly pattern: RegExp;
    /** Run the engine; it must NOT do what `says` says. */
    readonly refute: () => Promise<void>;
  }

  const commaSplits = async () => {
    for (const line of ["a,b", "Doe, Jane", "1,250.00"])
      expect(await excelCells(line), line).toHaveLength(1);
    // Control: the same probe sees a split where the engine makes one.
    expect(await excelCells("a  b")).toHaveLength(2);
  };
  const textOnly = async () => {
    const [, amount] = (await excel(["Total    1,250.00"])).rows[0]!.cells;
    expect(amount).toMatchObject({ type: "number", value: "1250.00" });
    const run = await runTableExtract(new Uint8Array([1]), {
      extractLayout: async () => reportLayout(),
    });
    if (!run.ok) throw new Error(run.message);
    const zip = await JSZip.loadAsync(run.output);
    const sheet = cellsByRef(
      await readXlsxSheet(await zip.file("tables.xlsx")!.async("uint8array")),
    );
    expect(sheet.get("D2")).toMatchObject({ type: "number", value: "5400.00" });
    // Control: the reader sees text where the writer writes text.
    expect(sheet.get("A2")).toMatchObject({
      type: "text",
      value: "North America",
    });
  };
  const blankShifts = async () => {
    const sheet = await excel([
      "Item      Qty      Price",
      "Pear               4.00",
    ]);
    expect(sheet.rows[1]!.cells.map((c) => c.ref)).toEqual(["A2", "C2"]);
  };
  const clampsAtZ = async () => {
    const line = (p: string) =>
      Array.from({ length: 30 }, (_, i) => `${p}${i + 1}`).join("   ");
    const refs = (await excel([line("h"), line("v")])).rows[1]!.cells.map(
      (c) => c.ref,
    );
    expect(new Set(refs).size).toBe(refs.length);
    expect(refs.filter((r) => /^[A-Z]{2}\d/.test(r)).length).toBeGreaterThan(0);
  };
  const wholePageGrid = async () => {
    // A title, a paragraph, two tables with a caption between, a note and a
    // footer, as poppler gives its words: exactly the two tables come back,
    // multi-word cells whole, right-aligned amounts in their header's column.
    const [page] = reportLayout().pages;
    const found = detectTablesOnPage(page!).map((t) => t.rows);
    expect(found).toEqual(REPORT_TABLES.map((t) => t.map((r) => [...r])));
    expect(found.length).toBeGreaterThan(1);
  };
  const silentGaps = async () => {
    const run = await runPdfOfficeExport("pdf-to-excel", new Uint8Array([1]), {
      extract: async () => extracted(["Item  Qty", ""]),
    });
    if (!run.ok) throw new Error(run.message);
    expect(run.coverage.pagesWithoutText).toEqual([2]);
  };
  const generalPasswordError = async () => {
    const run = await runPdfOfficeExport("pdf-to-excel", new Uint8Array([1]), {
      extract: async () => {
        throw new PdfTextExecError({
          exitCode: 1,
          killed: false,
          outputTooLarge: false,
        });
      },
      isEncrypted: async () => true,
    });
    expect(run).toMatchObject({ ok: false, kind: "password_protected" });
    if (!run.ok) expect(run.message).toMatch(/password/i);
  };

  const CLAIMS: Claim[] = [
    {
      says: "a comma starts a new cell",
      pattern: /^(?!.*\bnever\b).*\bcomma/i,
      refute: commaSplits,
    },
    {
      says: "an amount's thousands separator is a reason to go elsewhere",
      pattern: /\bthousands separators?\b.*\b(?:suit|better|splits?)\b/i,
      refute: commaSplits,
    },
    {
      says: "every cell is text",
      pattern: /\b(?:every|all)\s+(?:value|cell)s?\b.*\bas (?:a )?text\b/i,
      refute: textOnly,
    },
    {
      says: "numbers need converting from text",
      pattern: /\bnumber columns from text\b/i,
      refute: textOnly,
    },
    {
      says: "SUM returns zero",
      pattern: /\bSUM returns? (?:zero|0)\b/i,
      refute: textOnly,
    },
    {
      says: "a blank cell moves the values after it",
      pattern: /\b(?:moves?|shifts?)\b.*\bleft\b/i,
      refute: blankShifts,
    },
    {
      says: "rows line up only when no cell is blank",
      pattern: /\bevery row has a value in every column\b/i,
      refute: blankShifts,
    },
    {
      says: "columns clamp at Z",
      pattern: /\bcolumn Z\b|\bstops? at Z\b/i,
      refute: clampsAtZ,
    },
    {
      says: "a partly scanned PDF's missing pages go unmarked",
      pattern: /\bnothing mark(?:s|ing)\b/i,
      refute: silentGaps,
    },
    {
      says: "a locked PDF gets a general error",
      pattern: /\b(?:general|generic)\s+(?:export\s+)?error\b/i,
      refute: generalPasswordError,
    },
    {
      says: "a page is the unit of a table",
      pattern: /\b(?:grid-like|qualifying)\s+pages?\b/i,
      refute: wholePageGrid,
    },
    {
      says: "at most one table per page",
      pattern: /\bat most one table per page\b/i,
      refute: wholePageGrid,
    },
    {
      says: "the page is one grid",
      pattern: /\bsingle grid\b|\bevery word on the page goes into the grid\b/i,
      refute: wholePageGrid,
    },
    {
      says: "a page passes or forms the grid",
      pattern:
        /\bpages?\b(?:\s+that)?\s+(?:passes|pass|forms?)\s+(?:a|the)\s+grid\b/i,
      refute: wholePageGrid,
    },
    {
      says: "a fill ratio decides",
      pattern:
        /\bhalf of (?:all )?(?:the )?cells\b|\bmost of its cells\b|\bmostly empty\b/i,
      refute: wholePageGrid,
    },
    {
      says: "columns come from left edges",
      pattern: /\bleft edges?\b/i,
      refute: wholePageGrid,
    },
    {
      says: "a cell's words spread over columns",
      pattern:
        /\b(?:split|spread)s?\s+(?:over|across)\s+(?:several\s+)?columns\b/i,
      refute: wholePageGrid,
    },
  ];

  const caught = (pattern: RegExp, text: string) =>
    clauses(text).some((c) => pattern.test(c));

  function surfaces(): { where: string; text: string }[] {
    const out: { where: string; text: string }[] = [];
    for (const slug of ["pdf-to-excel", "extract-tables"]) {
      out.push({
        where: `${slug} meta`,
        text: pageDescription(getToolBySlug(slug)!),
      });
      out.push({ where: `${slug} (served)`, text: page(slug).text });
      for (const e of page(slug).faq)
        out.push({ where: `${slug} FAQ`, text: `${e.question} ${e.answer}` });
      for (const s of page(slug).howTo)
        out.push({ where: `${slug} step`, text: s });
      for (const guide of guides) {
        if (!guide.tools.includes(slug)) continue;
        for (const text of guideStrings(guide))
          out.push({ where: `guide ${guide.slug}`, text });
      }
    }
    return out;
  }

  it("the corpus and the patterns cover each other", () => {
    for (const s of SHIPPED)
      expect(
        CLAIMS.some((c) => caught(c.pattern, s)),
        `uncaught: ${s}`,
      ).toBe(true);
    for (const { says, pattern } of CLAIMS)
      expect(
        SHIPPED.some((s) => caught(pattern, s)),
        `${says}: ${pattern} catches nothing shipped`,
      ).toBe(true);
    // The comma claim lets a NEGATED comma through, and only that: the
    // sentences the pages now serve pass, and their un-negated twins do not.
    const comma = CLAIMS[0]!.pattern;
    expect(caught(comma, "A comma never splits a cell.")).toBe(false);
    expect(caught(comma, "A comma splits a cell.")).toBe(true);
  });

  for (const { says, refute } of CLAIMS)
    it(`the engine does not do it: ${says}`, refute);

  it("no surface either page serves makes one of the claims", () => {
    const all = surfaces();
    // Health: both pages, as served, with their FAQs and steps.
    expect(all.length).toBeGreaterThan(20);
    for (const slug of ["pdf-to-excel", "extract-tables"])
      expect(page(slug).text.length, slug).toBeGreaterThan(3000);
    const offenders = all.flatMap(({ where, text }) =>
      clauses(text).flatMap((clause) =>
        CLAIMS.filter((c) => c.pattern.test(clause)).map(
          (c) => `${where}: [${c.says}] ${clause}`,
        ),
      ),
    );
    expect(offenders, offenders.join("\n")).toEqual([]);
  });
});

/* ------------------------------------------------------------------ *
 *  Repair, PDF/A, Office → PDF, Translate, Webpage
 * ------------------------------------------------------------------ */

describe("no PDF to Word surface describes the replaced line-per-paragraph engine", () => {
  /*
   * WHAT SHIPPED until 2026-10-07: the PDF to Word page's authored copy
   * described the engine as it was before the wave-1 L03 merge (2026-09-28),
   * which made Word read poppler's reading order, and before a02c6a98, which
   * made a locked PDF a final, named failure. The derived answer on the SAME
   * page (PDF_TO_WORD_KEEPS) was held to the engine by the block above and
   * said the opposite; nothing read the authored half. Every sentence below
   * shipped, and each claim is RUN against the engine — through the processor
   * where the claim is about the job, not the file.
   */
  const SHIPPED = [
    "Convert a PDF to an editable Word DOCX: every line of selectable text becomes a paragraph you can rewrite.",
    "It is a text conversion, not a page replica: each line on the page becomes its own paragraph in Word's default Normal style, page after page.",
    "Fonts, bold and italics, colours, images and page breaks are not carried across, and a sentence wrapped over three lines arrives as three short paragraphs.",
    "The extractor keeps the horizontal spacing between words, so text that sat side by side on the page shares one paragraph.",
    "A table row that fits on one line stays on one line, and a two-column article comes out with a slice of each column on every line.",
    "Single-column prose arrives line by line in page order, ready to restyle in your own template.",
    "Indentation is trimmed from the start of each line, the blank gap between paragraphs is dropped, and running headers and page numbers come through as ordinary lines wherever they fall.",
    "If the DOCX seems short, look for pages you cannot highlight and run the whole file through OCR PDF before converting again.",
    "Line by line.",
    "Text sharing a line on the page shares a paragraph in Word, so table rows stay together without becoming Word table cells, and two columns end up interleaved.",
    "The worker cannot read text it cannot decrypt; it treats the failure as possibly temporary and retries, then the job fails with a general could-not-export message that does not mention the password.",
  ];

  /** A sentence's clauses: what one claim can be made in. */
  const clauses = (text: string) => text.split(/(?<=[.;:!?])\s+/);

  interface Claim {
    readonly says: string;
    readonly pattern: RegExp;
    /** Run the engine; it must NOT do what `says` says. */
    readonly refute: () => Promise<void>;
  }

  const twoColumnParagraphs = async () =>
    readDocxParagraphs(
      await exportRun("pdf-to-word", [""], flowOf(TWO_COLUMN_BBOX)),
    );
  const joinsWrappedLines = async () => {
    // Precondition: the column really is several printed lines.
    expect(LEFT_COLUMN.length).toBeGreaterThan(1);
    const paragraphs = await twoColumnParagraphs();
    expect(paragraphs).toContain(LEFT_COLUMN.join(" "));
    for (const line of LEFT_COLUMN)
      expect(paragraphs, line).not.toContain(line);
  };
  const columnsInOrder = async () => {
    const paragraphs = await twoColumnParagraphs();
    const hasLeft = (p: string) => LEFT_COLUMN.some((l) => p.includes(l));
    const hasRight = (p: string) => RIGHT_COLUMN.some((l) => p.includes(l));
    // Control: both columns are in the file, so "no mixed paragraph" is not
    // an empty file passing.
    expect(paragraphs.some(hasLeft) && paragraphs.some(hasRight)).toBe(true);
    expect(paragraphs.filter((p) => hasLeft(p) && hasRight(p))).toEqual([]);
    const lastLeft = Math.max(
      ...paragraphs.map((p, i) => (hasLeft(p) ? i : -1)),
    );
    expect(lastLeft).toBeLessThan(paragraphs.findIndex(hasRight));
  };
  // '<w:br w:type="page"/>' until 2026-12-26.
  const PAGE_BREAK = "<w:pageBreakBefore/>";
  const pageBreaks = async () => {
    const breaks = async (pagesText: readonly string[]) =>
      (
        await part(
          await exportFile("pdf-to-word", pagesText),
          "word/document.xml",
        )
      ).split(PAGE_BREAK).length - 1;
    expect(await breaks(["One", "Two"])).toBe(1);
    // Control: one page, no break — the count is of breaks, not of markup.
    expect(await breaks(["One"])).toBe(0);
  };
  const lockedIsFinalAndNamed = async () => {
    const processor = createPdfOfficeExportProcessor({
      extract: async () => extracted(["unused"]),
      extractFlow: async () => {
        throw new PdfTextExecError({
          exitCode: 1,
          killed: false,
          outputTooLarge: false,
        });
      },
      scanPages: noPictures,
      isEncrypted: async () => true,
    });
    const result = await processor.process({
      tool: "pdf-to-word",
      options: {},
      inputs: [
        {
          fileId: "f",
          filename: "locked.pdf",
          contentType: "application/pdf",
          bytes: new Uint8Array([1]),
        },
      ],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatchObject({
      code: OFFICE_EXPORT_ERROR_CODES.passwordProtected,
      retryable: false,
    });
    expect(result.error.message).toMatch(/password-protected/);
    expect(result.error.message).toContain("Unlock PDF");
  };
  const reportsTextlessPages = async () => {
    const processor = createPdfOfficeExportProcessor({
      extract: async () => extracted(["Text", "", "More"]),
      extractFlow: async () => linesAsFlow(["Text", "", "More"]),
      scanPages: noPictures,
    });
    const result = await processor.process({
      tool: "pdf-to-word",
      options: {},
      inputs: [
        {
          fileId: "f",
          filename: "partly-scanned.pdf",
          contentType: "application/pdf",
          bytes: new Uint8Array([1]),
        },
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // What the panel's coverage notice reads: the job's results, not the file.
    expect(result.results?.officeExport).toMatchObject({
      pageCount: 3,
      textPageCount: 2,
      pagesWithoutText: [2],
    });
  };

  const CLAIMS: Claim[] = [
    {
      says: "each printed line becomes its own paragraph",
      pattern: /\b(?:each|every) line\b|\bline by line\b|\bordinary lines\b/i,
      refute: joinsWrappedLines,
    },
    {
      says: "a wrapped sentence arrives as several paragraphs",
      pattern: /\bwrapped over\b|\bshort paragraphs\b/i,
      refute: joinsWrappedLines,
    },
    {
      says: "text side by side shares a paragraph, so columns interleave",
      pattern:
        /\binterleav|\bslice of each column\b|\bside by side\b.*\bparagraph\b|\bsharing a line\b|\bhorizontal spacing\b/i,
      refute: columnsInOrder,
    },
    {
      says: "page breaks are not carried",
      pattern: /\bpage breaks?\b.*\bnot\b/i,
      refute: pageBreaks,
    },
    {
      says: "a locked PDF is retried, then reported without the password",
      pattern:
        /\bretries\b|\b(?:general|generic)\b.*\bmessage\b|\bnot mention the password\b/i,
      refute: lockedIsFinalAndNamed,
    },
    {
      says: "the reader must hunt for the pages that had no text",
      pattern: /\bseems short\b|\blook for pages\b/i,
      refute: reportsTextlessPages,
    },
  ];

  const caught = (pattern: RegExp, text: string) =>
    clauses(text).some((c) => pattern.test(c));

  function surfaces(): { where: string; text: string }[] {
    const slug = "pdf-to-word";
    const out: { where: string; text: string }[] = [
      { where: `${slug} meta`, text: pageDescription(getToolBySlug(slug)!) },
      { where: `${slug} (served)`, text: page(slug).text },
    ];
    for (const e of page(slug).faq)
      out.push({ where: `${slug} FAQ`, text: `${e.question} ${e.answer}` });
    for (const s of page(slug).howTo)
      out.push({ where: `${slug} step`, text: s });
    for (const guide of guides) {
      if (!guide.tools.includes(slug)) continue;
      for (const text of guideStrings(guide))
        out.push({ where: `guide ${guide.slug}`, text });
    }
    return out;
  }

  it("the corpus and the patterns cover each other", () => {
    for (const s of SHIPPED)
      expect(
        CLAIMS.some((c) => caught(c.pattern, s)),
        `uncaught: ${s}`,
      ).toBe(true);
    for (const { says, pattern } of CLAIMS)
      expect(
        SHIPPED.some((s) => caught(pattern, s)),
        `${says}: ${pattern} catches nothing shipped`,
      ).toBe(true);
    // What the page says now passes: a table row is one paragraph, and a
    // locked PDF is NOT retried.
    expect(
      CLAIMS.some((c) =>
        caught(
          c.pattern,
          "A table whose cells each fit on one line comes through one row per paragraph; the job stops at once, without retrying.",
        ),
      ),
    ).toBe(false);
  });

  for (const { says, refute } of CLAIMS)
    it(`the engine does not do it: ${says}`, refute);

  it("no surface the page serves makes one of the claims", () => {
    const all = surfaces();
    // Health: the page as served, with its FAQs and steps, and its guide.
    expect(all.length).toBeGreaterThan(15);
    expect(all.some((s) => s.where.startsWith("guide "))).toBe(true);
    expect(page("pdf-to-word").text.length).toBeGreaterThan(3000);
    const offenders = all.flatMap(({ where, text }) =>
      clauses(text).flatMap((clause) =>
        CLAIMS.filter((c) => c.pattern.test(clause)).map(
          (c) => `${where}: [${c.says}] ${clause}`,
        ),
      ),
    );
    expect(offenders, offenders.join("\n")).toEqual([]);
  });
});

describe("Repair PDF takes what its page says, and returns no rubble", () => {
  const PDF_HEAD = new TextEncoder().encode(
    "%PDF-1.7\n1 0 obj\n<< /Type /Catalog",
  );
  const truncated = new Uint8Array([
    ...PDF_HEAD,
    ...new TextEncoder().encode(" /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Ty"),
  ]);
  const goodPdf = async () => {
    const d = await PDFDocument.create();
    d.addPage();
    return d.save();
  };

  it("a truncated file is taken in; a non-PDF is refused; rubble is not handed back", async () => {
    let called = 0;
    const repaired = await runRepair(truncated, {
      qpdf: {
        repair: async () => {
          called += 1;
          return { bytes: await goodPdf(), warnings: ["xref rebuilt"] };
        },
        linearize: async () => ({ bytes: new Uint8Array(), warnings: [] }),
      },
    });
    expect(called).toBe(1);
    expect(repaired.ok).toBe(true);
    expect(repaired.ok && repaired.meta.recoveredWithWarnings).toBe(true);

    const refused = await runRepair(
      new TextEncoder().encode("this is a text file, not a PDF at all....."),
      {
        qpdf: {
          repair: async () => ({ bytes: await goodPdf(), warnings: [] }),
          linearize: async () => ({ bytes: new Uint8Array(), warnings: [] }),
        },
      },
    );
    expect(refused.ok === false && refused.kind).toBe("invalid_pdf");

    const rubble = await runRepair(truncated, {
      qpdf: {
        repair: async () => ({
          bytes: new TextEncoder().encode("not a pdf"),
          warnings: [],
        }),
        linearize: async () => ({ bytes: new Uint8Array(), warnings: [] }),
      },
    });
    expect(rubble.ok).toBe(false);
    // REPAIR_TAKES first, then the %PDF- detail the authored refusal question
    // carried before it merged into this one (audit repair-pdf#7).
    expect(answer("repair-pdf", /damaged files/i)).toMatch(
      new RegExp(`^${REPAIR_TAKES.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
    );
  });
});

/**
 * WHAT SHIPPED until 2026-10-07: Repair PDF's intro and first FAQ said a qpdf
 * error exit is retried before the job fails. Since exit 2 became a typed
 * QpdfRefusedError (pdf-structure.refusal.test.ts), qpdf refusing the
 * DOCUMENT is final at once and named; only a timeout, another exit, or
 * unusable output is retried. The pages read are every tool the
 * pdf-structure processor owns — discovered from the processor, not typed —
 * plus every guide that teaches one of them; the claim is refuted by running
 * the real native runner (exec and fs stubbed as execFile answers), engine and
 * processor.
 */
describe("no qpdf page says a refused document is retried", () => {
  const SHIPPED = [
    "qpdf has to finish without an error inside the worker's time limit, and what it writes has to carry both a header and an end-of-file marker. A run that misses any of those is retried, and if it keeps failing the job fails with no file.",
    "If qpdf exits with an error, runs past the worker's time limit, or writes something without a PDF header and end-of-file marker, the worker tries again and then fails the job with no file produced.",
  ];
  const clauses = (text: string) => text.split(/(?<=[.;:!?])\s+/);
  /** qpdf's error exit named as something a run can miss and be retried for. */
  const CLAIM =
    /\bexits? with an error\b|\b(?:finish|finishes|run|runs) without an error\b/i;
  const caught = (text: string) => clauses(text).some((c) => CLAIM.test(c));

  const pdfBytes = () =>
    new TextEncoder().encode(`%PDF-1.7\n${"0".repeat(40)}\n%%EOF\n`);
  /** qpdf as execFile reports it: `main` for the rewrite, `probe` for the probe. */
  const qpdf = (
    main: QpdfStructureExecResult,
    probe?: QpdfStructureExecResult,
  ) => {
    const exec: QpdfStructureExec = async (_command, args) =>
      args[0] === "--requires-password" ? probe! : main;
    const fs: QpdfStructureFs = {
      mkdtemp: async (prefix) => `${prefix}dir`,
      writeFile: async () => {},
      readFile: async () => pdfBytes(),
      rm: async () => {},
    };
    return nativePdfStructureDeps({}, { resolveOnPath: () => true, exec, fs });
  };
  const TOOLS = [
    ...createPdfStructureProcessor(qpdf({ code: 0, timedOut: false })).tools,
  ];
  const run = (tool: string, deps: ReturnType<typeof qpdf>) =>
    createPdfStructureProcessor(deps).process({
      tool,
      options: {},
      inputs: [
        {
          fileId: "f_1234567890",
          filename: "statement.pdf",
          contentType: "application/pdf",
          bytes: pdfBytes(),
        },
      ],
    });

  it("the corpus and the pattern cover each other", () => {
    for (const s of SHIPPED) expect(caught(s), s).toBe(true);
    // What the page says now does not trip it.
    expect(
      caught(
        "If qpdf refuses the file outright, the job ends at once without a retry and says why. If qpdf does not finish inside the worker's time limit, the run is retried.",
      ),
    ).toBe(false);
  });

  // INVERTED 2026-11-06 (audit #36): the control below was "a timeout is
  // retried", pinning the behaviour the pages described. A timeout on the same
  // bytes repeats, so it is final now, and the pages say so (next describe).
  it("the processor does not do it: a refusal is final, and so is a timeout", async () => {
    expect(TOOLS).toContain("repair-pdf");
    for (const tool of TOOLS) {
      for (const probe of [0, 2]) {
        const refused = await run(
          tool,
          qpdf({ code: 2, timedOut: false }, { code: probe, timedOut: false }),
        );
        expect(refused.ok, `${tool} probe ${probe}`).toBe(false);
        if (refused.ok) return;
        expect(refused.error.retryable, `${tool} probe ${probe}`).toBe(false);
      }
      const slow = await run(tool, qpdf({ code: -1, timedOut: true }));
      expect(slow.ok === false && slow.error.retryable, tool).toBe(false);
      // POSITIVE CONTROL: what the page still says is retried — output with
      // no header or end marker — is.
      const rubble = await run(
        tool,
        nativePdfStructureDeps(
          {},
          {
            resolveOnPath: () => true,
            exec: async () => ({ code: 0, timedOut: false }),
            fs: {
              mkdtemp: async (prefix) => `${prefix}dir`,
              writeFile: async () => {},
              readFile: async () => new TextEncoder().encode("not a pdf"),
              rm: async () => {},
            },
          },
        ),
      );
      expect(rubble.ok === false && rubble.error.retryable, tool).toBe(true);
    }
  });

  it("no page or guide for those tools says it", () => {
    const all: { where: string; text: string }[] = [];
    for (const slug of TOOLS) {
      all.push({ where: `${slug} (served)`, text: page(slug).text });
      for (const e of page(slug).faq)
        all.push({ where: `${slug} FAQ`, text: `${e.question} ${e.answer}` });
      for (const step of page(slug).howTo)
        all.push({ where: `${slug} step`, text: step });
    }
    for (const guide of guides) {
      if (!guide.tools.some((t) => TOOLS.includes(t))) continue;
      for (const text of guideStrings(guide))
        all.push({ where: `guide ${guide.slug}`, text });
    }
    expect(all.length).toBeGreaterThan(15);
    expect(page("repair-pdf").text).toContain("without a retry");
    const offenders = all.filter(({ text }) => caught(text));
    expect(
      offenders.map((o) => o.where),
      offenders.map((o) => o.text).join("\n"),
    ).toEqual([]);
  });
});

/**
 * WHAT SHIPPED until 2026-11-06 (audit #36): Repair PDF's intro and an FAQ said a
 * run past the time limit is retried. qpdf's limit is per run and the bytes are the
 * same, so it timed out again on every attempt; a timeout is now final with its own
 * sentence (pdf-structure.refusal.test.ts). Same pages as above, discovered from the
 * processor; the corpus and the pattern are checked against each other both ways.
 */
describe("no qpdf page says a timeout is retried", () => {
  const SHIPPED = [
    "If qpdf does not finish inside our server's time limit, or what it writes lacks a PDF header or an end-of-file marker, the run is retried, and if it keeps failing the job fails with no file.",
    "A run that goes past our server's time limit, or writes something without a PDF header and end-of-file marker, is tried again and then fails the job with no file produced.",
  ];
  /**
   * Not shipped, but the shapes the same claim takes in other words (review of
   * 2026-11-06: CLAIM once required the literal "time limit", so "a run that
   * times out is retried" walked past it). One per alternative left unused by
   * the shipped two, so every word below catches some sentence.
   */
  const REALISTIC = [
    "A run that times out is retried.",
    "If qpdf timed out, the worker tries again before failing the job.",
    "On a timeout we retry the run once, then fail the job.",
  ];
  /** The claim, with the negation that excuses it: each must stay CLAIMed. */
  const NEGATED_CONTROLS = [
    "A run that hits our time limit is not retried.",
    "A timeout ends the job without a retry.",
    "A run that times out is never retried.",
    "When qpdf timed out there is no retry: the job ends.",
  ];
  const TIMEOUT_WORDS = ["time limit", "times out", "timed out", "timeout"];
  const RETRY_WORDS = ["retried", "tried again", "tries again", "retry"];
  const NEGATIONS = [
    "not retried",
    "without a retry",
    "never retried",
    "no retry",
  ];
  const any = (words: readonly string[]) =>
    new RegExp(String.raw`\b(?:${words.join("|")})\b`, "i");
  const clauses = (text: string) => text.split(/(?<=[.;:!?])\s+/);
  const TIMEOUT = any(TIMEOUT_WORDS);
  const RETRY = any(RETRY_WORDS);
  const NEGATED = any(NEGATIONS);
  /** A timeout and a retry in the same clause, either order. */
  const claims = (clause: string) => TIMEOUT.test(clause) && RETRY.test(clause);
  const caught = (text: string) =>
    clauses(text).some((c) => claims(c) && !NEGATED.test(c));

  it("the corpus and the pattern cover each other", () => {
    for (const s of [...SHIPPED, ...REALISTIC]) expect(caught(s), s).toBe(true);
    // Both directions (CLAUDE.md rule 1): every word catches some sentence.
    for (const word of [...TIMEOUT_WORDS, ...RETRY_WORDS])
      expect(
        [...SHIPPED, ...REALISTIC].some((s) => any([word]).test(s)),
        word,
      ).toBe(true);
    // Each negation excuses a sentence that IS the claim otherwise.
    for (const word of NEGATIONS) {
      const control = NEGATED_CONTROLS.find((s) => any([word]).test(s));
      expect(control, word).toBeDefined();
      expect(clauses(control!).some(claims), control).toBe(true);
      expect(caught(control!), control).toBe(false);
    }
    // And the converse: every control is a claim excused by exactly one negation,
    // so a negation dropped from the list turns its control red.
    for (const control of NEGATED_CONTROLS) {
      expect(clauses(control).some(claims), control).toBe(true);
      expect(caught(control), control).toBe(false);
      expect(
        NEGATIONS.filter((w) => any([w]).test(control)),
        control,
      ).toHaveLength(1);
    }
    // The copy that shipped in their place is not caught.
    expect(
      caught(
        "If qpdf does not finish inside our server's time limit, the job ends at once with a message saying the file took too long, because the same file would take just as long again.",
      ),
    ).toBe(false);
  });

  it("no page or guide for those tools says it", () => {
    const TOOLS = [
      ...createPdfStructureProcessor(
        nativePdfStructureDeps({}, { resolveOnPath: () => true }),
      ).tools,
    ];
    expect(TOOLS).toContain("repair-pdf");
    const all: { where: string; text: string }[] = [];
    for (const slug of TOOLS) {
      all.push({ where: `${slug} (served)`, text: page(slug).text });
      for (const e of page(slug).faq)
        all.push({ where: `${slug} FAQ`, text: `${e.question} ${e.answer}` });
      for (const step of page(slug).howTo)
        all.push({ where: `${slug} step`, text: step });
    }
    for (const guide of guides) {
      if (!guide.tools.some((t) => TOOLS.includes(t))) continue;
      for (const text of guideStrings(guide))
        all.push({ where: `guide ${guide.slug}`, text });
    }
    expect(all.length).toBeGreaterThan(15);
    // The page does describe the timeout, so the search is not blind to it.
    expect(page("repair-pdf").text).toMatch(/time limit/);
    const offenders = all.filter(({ text }) => caught(text));
    expect(
      offenders.map((o) => o.where),
      offenders.map((o) => o.text).join("\n"),
    ).toEqual([]);
  });
});

/**
 * WHAT SHIPPED until 2026-10-07: Unlock PDF's FAQ on "The password is
 * incorrect, or this PDF cannot be unlocked with it" said qpdf's error exit
 * is what "the worker reads as a rejected password", hedged "because qpdf
 * uses that same status for other errors, so a damaged file can also end
 * here". The native runner stopped reading exit 2 alone: it asks a second,
 * narrower question with the same password (`--requires-password`), and only
 * 0 there is a wrong password; 2 is a file qpdf cannot open, which gets
 * UNREADABLE_MESSAGE. The pages read are every tool the pdf-security
 * processor owns (discovered from the processor) plus their guides; the claim
 * is refuted through the real native runner, engine and processor, with exec
 * and fs stubbed as execFile answers.
 */
describe("no qpdf security page says a damaged file gets the wrong-password message", () => {
  const SHIPPED = [
    "qpdf exited with the error status the worker reads as a rejected password.",
    "The wording is hedged because qpdf uses that same status for other errors, so a damaged file can also end here.",
  ];
  const clauses = (text: string) => text.split(/(?<=[.;:!?])\s+/);
  const CLAIM =
    /\breads? as a rejected password\b|\ba damaged file can also end here\b|\bthat same status for other errors\b/i;
  const caught = (text: string) => clauses(text).some((c) => CLAIM.test(c));

  const pdfBytes = () =>
    new TextEncoder().encode(`%PDF-1.7\n${"0".repeat(40)}\n%%EOF\n`);
  /**
   * qpdf as execFile reports it. A password-bearing argv arrives as an
   * at-file, so the last at-file written says which question was asked.
   */
  const qpdf = (decrypt: number, check: number) => {
    let atFile = "";
    const exec: QpdfExec = async (_command, args) => {
      const argv = args[0]?.startsWith("@") ? atFile.split("\n") : args;
      if (argv.includes("--decrypt")) return { code: decrypt, timedOut: false };
      if (argv.includes("--requires-password"))
        return argv.some((a) => a.startsWith("--password="))
          ? { code: check, timedOut: false }
          : // No password: the file needs one to open.
            { code: 0, timedOut: false };
      return { code: 0, timedOut: false };
    };
    const fs: QpdfFs = {
      mkdtemp: async (prefix) => `${prefix}dir`,
      writeFile: async (file, data) => {
        if (file.endsWith("qpdf.args")) atFile = new TextDecoder().decode(data);
      },
      readFile: async () => pdfBytes(),
      rm: async () => {},
    };
    return nativePdfSecurityDeps({}, { resolveOnPath: () => true, exec, fs });
  };
  const TOOLS = [...createPdfSecurityProcessor(qpdf(0, 0)).tools];
  const unlock = (decrypt: number, check: number) =>
    createPdfSecurityProcessor(qpdf(decrypt, check)).process({
      tool: "unlock-pdf",
      options: { password: "guess" },
      inputs: [
        {
          fileId: "f_1234567890",
          filename: "statement.pdf",
          contentType: "application/pdf",
          bytes: pdfBytes(),
        },
      ],
    });

  it("the corpus and the pattern cover each other", () => {
    for (const s of SHIPPED) expect(caught(s), s).toBe(true);
    expect(
      caught(
        "qpdf could not decrypt the file with that password, and a second check with the same password confirmed the file needs a different one.",
      ),
    ).toBe(false);
  });

  it("the processor does not do it: a file qpdf cannot open is unreadable, a refused password is wrong", async () => {
    expect(TOOLS).toContain("unlock-pdf");
    const damaged = await unlock(2, 2);
    expect(damaged.ok).toBe(false);
    if (damaged.ok) return;
    expect(damaged.error.message).toBe(UNREADABLE_MESSAGE);
    expect(UNREADABLE_MESSAGE).not.toBe(WRONG_PASSWORD_MESSAGE);
    // POSITIVE CONTROL: the message the FAQ is about is still reachable.
    const wrong = await unlock(2, 0);
    expect(wrong.ok === false && wrong.error.message).toBe(
      WRONG_PASSWORD_MESSAGE,
    );
  });

  it("no page or guide for those tools says it", () => {
    const all: { where: string; text: string }[] = [];
    for (const slug of TOOLS) {
      all.push({ where: `${slug} (served)`, text: page(slug).text });
      for (const e of page(slug).faq)
        all.push({ where: `${slug} FAQ`, text: `${e.question} ${e.answer}` });
      for (const step of page(slug).howTo)
        all.push({ where: `${slug} step`, text: step });
    }
    for (const guide of guides) {
      if (!guide.tools.some((t) => TOOLS.includes(t))) continue;
      for (const text of guideStrings(guide))
        all.push({ where: `guide ${guide.slug}`, text });
    }
    expect(all.length).toBeGreaterThan(15);
    expect(answer("unlock-pdf", /password is incorrect/)).toContain(
      "second check",
    );
    const offenders = all.filter(({ text }) => caught(text));
    expect(
      offenders.map((o) => o.where),
      offenders.map((o) => o.text).join("\n"),
    ).toEqual([]);
  });
});

describe("PDF to PDF/A names the part Ghostscript is asked for", () => {
  it("the page's standard is the -dPDFA part in the argv", () => {
    const m = /^PDF\/A-(\d)([abu])$/.exec(PDF_A_STANDARD);
    expect(m, PDF_A_STANDARD).not.toBeNull();
    // L13 (75d7a4b) added the PDF/A definition file and ICC profile paths;
    // the part flag this checks does not depend on them.
    expect(
      ghostscriptPdfAArgs("in.pdf", "out.pdf", "PDFA_def.ps", "srgb.icc"),
    ).toContain(`-dPDFA=${m![1]}`);
    const served = answer("pdf-to-pdfa", /validated/i);
    expect(served).toMatch(/^No\./);
    expect(served).toContain(PDF_A_STANDARD);
    // The panel says the same — no validation step exists to contradict.
    expect(read("src/components/tools/pdf-archive-worker-panel.tsx")).toMatch(
      /We do not validate/,
    );
  });
});

describe("PDF to PDF/A says how much of Ghostscript's report reaches the reader", () => {
  /*
   * HISTORY: the answer said "everything it reports is listed with your
   * download". The notes pass `boundToolNotes` on the way to the job record,
   * which keeps at most MAX_TOOL_NOTES lines, withholds path-like ones, and
   * appends a count of what it dropped — so a conversion reporting more than
   * that was never listed in full.
   */
  it("a report longer than the bound is cut to it, with a count, and the page says so", () => {
    const extra = 3;
    const report = Array.from(
      { length: MAX_TOOL_NOTES + extra },
      (_, i) => `note ${i + 1}: cannot be represented in XMP, discarding`,
    );
    const { notes } = buildPdfAResultMeta({ hadNotes: true, notes: report });
    // What the panel receives: the bound, then the count line.
    expect(notes).toHaveLength(MAX_TOOL_NOTES + 1);
    expect(notes.at(-1)).toMatch(new RegExp(`^${extra} further message`));
    const served = answer("pdf-to-pdfa", /remove/i);
    expect(served).toContain(`up to ${MAX_TOOL_NOTES} of its messages`);
    expect(served).toMatch(/count of any it leaves out/);
    expect(served).not.toMatch(/\beverything\b/i);
  });
});

describe("Office → PDF pages name the extensions the worker takes", () => {
  it("the page's set is the engine's set, both ways", () => {
    expect([...OFFICE_TO_PDF_SLUGS].sort()).toEqual(
      [...OFFICE_TO_PDF_TOOLS].sort(),
    );
    const allExts = OFFICE_TO_PDF_TOOLS.flatMap(
      (slug) => getToolBySlug(slug)!.accept,
    ).map((f) => f.toLowerCase());
    for (const slug of OFFICE_TO_PDF_TOOLS) {
      const own = getToolBySlug(slug)!.accept.map((f) => f.toLowerCase());
      expect(own.length).toBeGreaterThan(0);
      // The formats question, whichever words asked it: since audit
      // powerpoint-to-pdf#7 an authored one that names every format replaces
      // the derived "Which files can … convert?" (`pageFaq`).
      const served = answer(slug, FORMAT_TOPIC);
      for (const ext of allExts) {
        const taken = supportsOfficeInput(slug, `file.${ext}`);
        expect(taken, `${slug} .${ext}`).toBe(own.includes(ext));
        if (taken) expect(served, ext).toContain(`.${ext}`);
      }
      expect(supportsOfficeInput(slug, "file.pdf")).toBe(false);
    }
  });
});

describe("Translate PDF's languages are in the HTML Google indexes", () => {
  it("every language, by name, on the served page and in the guide", () => {
    const served = answer("translate-pdf", /languages/i);
    expect(served).toBe(TRANSLATE_LANGUAGES_ANSWER);
    expect(served).toContain(`${TRANSLATE_LANGUAGES.length} languages`);
    for (const code of TRANSLATE_LANGUAGES) {
      expect(served, code).toContain(LANGUAGE_NAMES[code]);
    }
    const guide = guides.find((g) => g.tools[0] === "translate-pdf");
    expect(guide).toBeDefined();
    expect(guide!.faq.map((f) => f.answer)).toContain(served);
    // The panel offers the same list, and the label the answer quotes.
    const panel = read("src/components/tools/translate-worker-panel.tsx");
    expect(panel).toMatch(/TRANSLATE_LANGUAGES\.map/);
    expect(panel).toContain(">Auto-detect<");
  });
});

/**
 * Audit #29 slice 5 (2026-11-16): column order and page headings, read where
 * the reader meets them — the SERVED page, not the content module. The
 * sentences are defined once (`@/lib/jobs/translate-reading-copy`, whose
 * docblock states the live bound); the guards on their wording live in
 * translate-reading-order-copy.test.ts and capability-hedges.test.ts.
 */
describe("Translate PDF's served page says how columns are read and how the PDF heads pages", () => {
  it("the column sentence, with its fallback clause, is in the served HTML", () => {
    const served = page("translate-pdf").text;
    expect(TRANSLATE_COLUMN_ORDER.length).toBeGreaterThan(0);
    expect(served).toContain(TRANSLATE_COLUMN_ORDER);
    // The retired admission is gone from the page as served.
    expect(served).not.toMatch(/interleav/i);
  });

  it("the page-heading sentence is in the layout answer, as JSON-LD carries it", () => {
    const served = answer("translate-pdf", /keep the original layout/i);
    expect(served).toContain(TRANSLATE_PAGE_HEADINGS);
  });
});

describe("Webpage to PDF refuses the addresses its page says it refuses", () => {
  it("each named private address, and credentials in the URL, are refused; a public page is not", () => {
    expect(PRIVATE_ADDRESS_EXAMPLES.length).toBeGreaterThan(0);
    const served = answer("webpage-to-pdf", /which pages/i);
    for (const host of PRIVATE_ADDRESS_EXAMPLES) {
      expect(isSafePublicHttpUrl(`http://${host}/`), host).toBe(false);
      expect(served).toContain(host);
    }
    expect(isSafePublicHttpUrl("https://user:secret@example.com/")).toBe(false);
    expect(served).toMatch(/username or password/);
    expect(isSafePublicHttpUrl("https://example.com/")).toBe(true);
  });
});

/*
 * The Chromium pages described the print of the CLI the renderer replaced.
 *
 * WHAT SHIPPED: until 2026-09 the renderer ran `chromium --print-to-pdf`,
 * which stamps the date, the <title>, the address and "n/N" on every page.
 * It now drives Chromium over CDP and asks `Page.printToPDF` for
 * `PRINT_TO_PDF_OPTIONS` (no header or footer, backgrounds on, the
 * stylesheet's @page size). Both pages kept selling the old stamp — Webpage
 * to PDF as a dated record ("Each page of the PDF carries the render's date
 * and source address") and as a token leak, HTML to PDF with a whole
 * question about the file path on every page — and no test read the served
 * copy against the print call.
 *
 * The subjects are the engine's own tool list, not a typed slug. The ban
 * has the shipped sentences as its corpus in both directions; the replacement
 * copy, which NEGATES the stamp in the same words, is the served text the
 * ban runs over, so a pattern too loose to tell the two apart goes red here.
 * There is no exit condition: the option is pinned in the same test, so
 * turning the header back on turns this red and the copy gets rewritten.
 */
const PRINTED_STAMP_CLAIMS: readonly RegExp[] = [
  /\bprints its (?:own |standard )?header and footer\b/i,
  /\b(?:each|every) page of the PDF carries\b/i,
  /\bpage-number lines are Chromium's\b/i,
  /\bis there a date\b[^?]*\bon every page\b/i,
  /\bprinted in the top and bottom margins comes from Chromium\b/i,
];
const SHIPPED_STAMP_CLAIMS: readonly string[] = [
  "Chromium also prints its own header and footer on every page: the render's date and time on the worker's clock, the page title, the full address including any query string, and page numbers, so a private token in a link ends up printed in the PDF.",
  "Each page of the PDF carries the render's date and source address, so the version you relied on sits in your own files.",
  "The PDF shows the result of your print CSS rather than your screen layout, though the date, address and page-number lines are Chromium's, not your stylesheet's.",
  "Why is there a date, a title and a file path on every page?",
  "Chromium prints its standard header and footer: the render's date and time and the document's <title> at the top, and at the bottom the location it printed from, which is a temporary path on the worker ending in input.html, next to the page count.",
  "Anything printed in the top and bottom margins comes from Chromium rather than from your CSS.",
];

describe("the Chromium pages describe the print the renderer asks for", () => {
  it("the ban's corpus runs both ways: every shipped sentence caught, every pattern used", () => {
    for (const s of SHIPPED_STAMP_CLAIMS)
      expect(
        PRINTED_STAMP_CLAIMS.some((p) => p.test(s)),
        s,
      ).toBe(true);
    for (const p of PRINTED_STAMP_CLAIMS)
      expect(
        SHIPPED_STAMP_CLAIMS.some((s) => p.test(s)),
        String(p),
      ).toBe(true);
  });

  it("no Chromium page claims a stamp the print call turns off", () => {
    expect(PRINT_TO_PDF_OPTIONS.displayHeaderFooter).toBe(false);
    expect(HTML_RENDER_TOOLS.length).toBeGreaterThanOrEqual(2);
    const hits: string[] = [];
    for (const slug of HTML_RENDER_TOOLS) {
      const p = page(slug);
      const served = [
        p.text,
        ...p.faq.flatMap((e) => [e.question, e.answer]),
        ...p.howTo,
      ].join("\n");
      expect(served.length, slug).toBeGreaterThan(2_000);
      for (const pattern of PRINTED_STAMP_CLAIMS)
        if (pattern.test(served)) hits.push(`${slug}: ${pattern}`);
    }
    expect(hits).toEqual([]);
  });

  it("Webpage to PDF names what the print call turns ON", () => {
    expect(PRINT_TO_PDF_OPTIONS.printBackground).toBe(true);
    expect(PRINT_TO_PDF_OPTIONS.preferCSSPageSize).toBe(true);
    const text = page(WEBPAGE_TO_PDF_TOOL).text;
    expect(text).toMatch(/\bbackgrounds (?:included|printed)\b/);
    expect(text).toMatch(/\bpage size the site's print stylesheet sets\b/);
  });
});

/* ------------------------------------------------------------------ *
 *  Labels a worker page quotes exist in the panel it mounts
 * ------------------------------------------------------------------ */

/**
 * slug → the source of the worker panel `/tools/[slug]` mounts, plus the
 * components that panel imports from its own directory. Resolved from the
 * registry the page indexes (`@/components/tools/worker-panels`) through the
 * one parse every source-reading guard shares — never a typed list.
 *
 * WAS a private walk of the page's `tool.slug === "…" ? <XWorkerPanel` chain
 * and its imports. The chain became the registry (WP-06, 2026-10-10). And
 * since 2026-10-09 (#175) each panel the registry binds is a `next/dynamic`
 * loader, so `panelFile` is the module that DEFINES the panel, followed
 * through the loader (`@/tests/tool-panel-modules`) — a single-name import
 * regex found none of them.
 */
function workerPanelSources(): Map<string, string> {
  const out = new Map<string, string>();
  for (const arm of panelDispatchArms()) {
    // The panel and every sibling module it reaches through `./x` imports,
    // transitively: since WP-10 the shared labels ("Check again", "Try
    // again", the badge's words) live in the shell, two hops from a panel.
    const seen = new Set<string>([panelFile(arm)]);
    const queue = [panelFile(arm)];
    const parts: string[] = [];
    while (queue.length > 0) {
      const file = queue.shift()!;
      let text: string;
      try {
        text = read(file);
      } catch {
        continue;
      }
      parts.push(text);
      // A list the panel maps into controls (`LIST.map(…)`, imported from
      // `@/lib/…`) is where those controls' labels are written — Protect's
      // permission switches since 2026-10-24. Its module is read too; it is
      // not walked further, so this adds the lists a panel draws and nothing
      // they import.
      for (const use of text.matchAll(/\b([A-Z][A-Z0-9_]*)\.map\(/g)) {
        const spec = new RegExp(
          `import\\s*\\{[^}]*\\b${use[1]}\\b[^}]*\\}\\s*from\\s*"@/(lib/[^"]+)"`,
        ).exec(text)?.[1];
        if (!spec) continue;
        const next = path.join("src", `${spec}.ts`);
        if (seen.has(next)) continue;
        seen.add(next);
        try {
          parts.push(read(next));
        } catch {
          // A `.tsx` or a folder index is not a label list; nothing to add.
        }
      }
      // A batch the panel loads (2026-12-23, audit webpage-to-pdf#6): the
      // `lib/batch` words it draws, and below, what it imports beside it.
      const inBatch = path.basename(path.dirname(file)) === "batch";
      if (inBatch)
        for (const m of text.matchAll(/from\s+"@\/(lib\/batch\/[\w-]+)"/g)) {
          const next = path.join("src", `${m[1]}.ts`);
          if (seen.has(next)) continue;
          seen.add(next);
          parts.push(read(next));
        }
      // And the parts a panel loads on demand (`import("./runner/batch/…")`,
      // 2026-12-23): OCR PDF's batch draws “Combine into one PDF” itself.
      for (const m of text.matchAll(/(?:from\s+|\bimport\()"\.\/([\w/-]+)"/g)) {
        for (const ext of [".tsx", ".ts"]) {
          const next = path.join(
            inBatch ? path.dirname(file) : "src/components/tools",
            `${m[1]}${ext}`,
          );
          if (!seen.has(next)) {
            seen.add(next);
            queue.push(next);
          }
        }
      }
    }
    // Health: the walk reached the shell, where the shared labels are.
    if (!parts.some((t) => t.includes("export function WorkerPanelShell")))
      throw new Error(`${panelFile(arm)}: the walk never reached the shell`);
    const source = parts.join("\n");
    for (const slug of arm.slugs) out.set(slug, source);
  }
  return out;
}

/**
 * WHAT SHIPPED until 2026-10-08: two worker pages paired a status check that
 * did not answer with the "Notify me when this ships" button. Every worker
 * panel renders WorkerStatusPending for that phase — "We couldn't reach the
 * worker status service just now…" and a "Check again" button, no NotifyMe
 * (worker-panel-pending.test.tsx renders each panel with the endpoint down
 * and holds that). NotifyMe appears only once the check ANSWERS that the
 * worker cannot run the tool. The subjects are every rendered tool page.
 */
const SHIPPED_FAILED_CHECK_NOTIFY = [
  'When the status check fails, or the worker or its AI model is not ready, a short reason takes the place of that box, alongside a button labelled "Notify me when this ships".',
  'If the badge reads "Not enabled" or "Status unknown", it shows a "Notify me when this ships" button instead of taking a file it cannot convert.',
];
/** Ways the copy names a status check that did not answer. */
const FAILED_CHECK: readonly RegExp[] = [
  /\bStatus unknown\b/,
  /\bstatus check fails\b/i,
];
const NOTIFY_BUTTON = /Notify me when this ships/;
const pairsFailedCheckWithNotify = (sentence: string) =>
  NOTIFY_BUTTON.test(sentence) && FAILED_CHECK.some((p) => p.test(sentence));

describe("no page pairs a status check that did not answer with the notify button", () => {
  it("the patterns and the sentences that shipped catch each other (both directions)", () => {
    for (const s of SHIPPED_FAILED_CHECK_NOTIFY)
      expect(pairsFailedCheckWithNotify(s), s).toBe(true);
    for (const p of FAILED_CHECK)
      expect(
        SHIPPED_FAILED_CHECK_NOTIFY.some(
          (s) => p.test(s) && NOTIFY_BUTTON.test(s),
        ),
        `${p} catches no shipped sentence`,
      ).toBe(true);
  });

  it("no served sentence on any tool page says it", () => {
    const sentences = [...pages.entries()].flatMap(([slug, p]) =>
      [p.text, ...p.howTo, ...p.faq.flatMap((e) => [e.question, e.answer])]
        .flatMap((t) => t.split(/(?<=[.!?])\s+/))
        .map((sentence) => ({ slug, sentence })),
    );
    // Health: the reader sees every page, and the notify button is described
    // on many of them, so an absence below is not blindness.
    expect(pages.size).toBeGreaterThanOrEqual(50);
    expect(
      new Set(
        sentences
          .filter(({ sentence }) => NOTIFY_BUTTON.test(sentence))
          .map(({ slug }) => slug),
      ).size,
    ).toBeGreaterThanOrEqual(5);
    expect(
      sentences
        .filter(({ sentence }) => pairsFailedCheckWithNotify(sentence))
        .map(({ slug, sentence }) => `${slug}: ${sentence}`),
    ).toEqual([]);
  });
});

describe("every label a worker page quotes exists in the panel it mounts", () => {
  it("resolves plausibly many panels (the walk cannot quietly empty)", () => {
    const panels = workerPanelSources();
    expect(panels.size).toBeGreaterThanOrEqual(15);
    expect(panels.get("request-signatures")).toContain("Add signer");
    // Reached only through the list the panel maps (PDF_PERMISSIONS).
    expect(panels.get("protect-pdf")).toContain("Copying text and images");
    // Control: Unlock mounts the same panel file, and the walk does not
    // invent a label nobody writes.
    expect(panels.get("protect-pdf")).not.toContain("Faxing the document");
  });

  it("each quoted label is in the panel's source, or is a name the engine writes", () => {
    const panels = workerPanelSources();
    /** Quoted names that are OUTPUT, verified above by decoding the file. */
    const ENGINE_NAMES = new Set<string>([
      XLSX_SHEET_NAME,
      // Bank Statement to Excel's two, decoded from the workbook by
      // `bank-statement-copy.test.ts`.
      STATEMENT_SHEET_NAME,
      STATEMENT_OTHER_SHEET_NAME,
    ]);
    const missing: string[] = [];
    let checked = 0;
    for (const tool of tools) {
      const cap = capabilityForMode(tool.processing);
      if (cap !== "secure-worker" && cap !== "ai") continue;
      const texts = [
        ...page(tool.slug).howTo,
        ...page(tool.slug).faq.map((e) => e.answer),
      ];
      for (const label of texts.flatMap((t) =>
        [...t.matchAll(/“([^”]+)”/g)].map((m) => m[1]!),
      )) {
        if (ENGINE_NAMES.has(label)) continue;
        checked += 1;
        // Added 2026-11-16 (plain-copy ruling): a quoted FAQ QUESTION of the
        // same page is a name the reader sees there, not a panel label —
        // PDF_TO_WORD_WRAPS points to the tables FAQ by its question. It
        // counts only while that question is on the page.
        if (page(tool.slug).faq.some((e) => e.question === label)) continue;
        const source = panels.get(tool.slug);
        if (!source?.includes(label)) missing.push(`${tool.slug}: “${label}”`);
      }
    }
    expect(checked, "implausibly few quoted labels").toBeGreaterThanOrEqual(8);
    expect(missing, missing.join("\n")).toEqual([]);
    // Positive control, through the same resolver.
    expect(panels.get("repair-pdf")?.includes("Rotate to landscape")).toBe(
      false,
    );
  });
});
