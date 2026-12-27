// @native-canvas
/**
 * From a PDF to the words in the finished Word, Excel and CSV files: each tool
 * as the worker runs it, pdf.js on the real file, and poppler answering with
 * what it answered in the worker's image (`src/tests/fixtures/cut-words`).
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type * as TS from "typescript";
import { describe, expect, it } from "vitest";
import {
  cutWordsPage,
  type CutWordsPage,
  missingFrom,
  typedWords,
} from "@/tests/cut-words";
import { partsOf, recordedPoppler } from "@/tests/left-to-right-table-pins";
import {
  docxPageTexts,
  readDocxStructure,
} from "../pdf-office-export/docx-structure";
import { runPdfOfficeExport } from "../pdf-office-export/engine";
import { pdfOfficeExportDeps } from "../pdf-office-export/native";
import { runTableExtract } from "../table-extract/engine";
import { tableExtractDeps } from "../table-extract/native";
import type { GlyphReader } from "./drawn-glyphs";

/** As it was before 2026-12-27: no page's glyphs are read. */
const AS_BEFORE: GlyphReader = async () => {};

const seamsOf = (page: CutWordsPage, readGlyphs?: GlyphReader) => {
  const { asked, seams } = recordedPoppler({
    bbox: page.xhtml,
    layout: page.layout,
  });
  return { asked, seams: { ...seams, ...(readGlyphs ? { readGlyphs } : {}) } };
};
const wordsIn = (text: string) => text.split(/\s+/).filter(Boolean);

async function office(
  tool: "pdf-to-word" | "pdf-to-excel",
  page: CutWordsPage,
  readGlyphs?: GlyphReader,
) {
  const { asked, seams } = seamsOf(page, readGlyphs);
  const run = await runPdfOfficeExport(
    tool,
    page.bytes,
    pdfOfficeExportDeps({}, seams),
  );
  if (!run.ok) throw new Error(run.message);
  return { run, asked };
}

async function docx(page: CutWordsPage, readGlyphs?: GlyphReader) {
  const { run } = await office("pdf-to-word", page, readGlyphs);
  const structure = await readDocxStructure(run.output);
  return {
    words: wordsIn(docxPageTexts(structure).join("\n")),
    unmatched: run.coverage.unmatchedWords!,
  };
}

async function xlsx(page: CutWordsPage, readGlyphs?: GlyphReader) {
  const { run, asked } = await office("pdf-to-excel", page, readGlyphs);
  const parts = await partsOf(run.output);
  const sheets = Object.keys(parts).filter((name) => /\/sheet\d/.test(name));
  expect(sheets.length).toBeGreaterThan(0);
  const text = sheets
    .map((name) => parts[name]!.replace(/<[^>]*>/g, " "))
    .join(" ");
  return { words: wordsIn(text), asked };
}

async function csv(page: CutWordsPage, readGlyphs?: GlyphReader) {
  const run = await runTableExtract(page.bytes, {
    ...tableExtractDeps({}, seamsOf(page, readGlyphs).seams),
    tesseractPages: async () => new Set(),
  });
  if (!run.ok) throw new Error(run.message);
  const parts = await partsOf(run.output);
  const files = Object.keys(parts).filter((name) => name.endsWith(".csv"));
  return files.map((name) =>
    parts[name]!.replace(/^\ufeff/, "")
      .trim()
      .split(/\r?\n/)
      .map((line) =>
        [...line.matchAll(/"([^"]*)"|([^,"]+)/g)].map((m) => m[1] ?? m[2]!),
      ),
  );
}

const PROSE = "word-bengali";
const SHEET = "excel-sheet";
const TABLES = "word-invoice";

describe("words in Indian scripts, in the finished files", () => {
  it.each([
    [PROSE, 4],
    ["chrome-bengali", 0],
    ["writer-bengali", 0],
    ["word-hindi", 0],
    [SHEET, 0],
    [TABLES, 0],
  ])("a .docx of %s has every word as typed but %i", async (name, still) => {
    const page = cutWordsPage(name);
    const typed = typedWords(page.typed!);
    expect(missingFrom(typed, (await docx(page)).words)).toHaveLength(still);
    // CONTROL: without the rule many more are cut.
    expect(
      missingFrom(typed, (await docx(page, AS_BEFORE)).words).length,
    ).toBeGreaterThan(still + 5);
  });

  it("a joined word keeps its formatting: more words are matched, not fewer", async () => {
    for (const [name, most] of [
      [PROSE, 0],
      [SHEET, 0],
      [TABLES, 0],
    ] as const) {
      const page = cutWordsPage(name);
      const { unmatched } = await docx(page);
      expect(unmatched, name).toBeLessThanOrEqual(most);
      expect(unmatched, name).toBeLessThan(
        (await docx(page, AS_BEFORE)).unmatched,
      );
    }
    // 187 and 226 of these were written plain, until the page reader had the
    // words that Chrome and LibreOffice name (`pdf-office-export/scan-words`).
    for (const name of ["chrome-bengali", "writer-bengali"])
      expect((await docx(cutWordsPage(name))).unmatched, name).toBe(0);
  });

  it.each([
    ["chrome-bengali", 0],
    // Poppler's other answer prints the last sign of these a line below.
    [SHEET, 2],
    [TABLES, 3],
  ])("an .xlsx of %s has them but %i", async (name, still) => {
    const page = cutWordsPage(name);
    const typed = typedWords(page.typed!);
    const { words, asked } = await xlsx(page);
    expect(missingFrom(typed, words)).toHaveLength(still);
    expect(
      missingFrom(typed, (await xlsx(page, AS_BEFORE)).words).length,
    ).toBeGreaterThan(still + 4);
    // Each of poppler's two answers is asked for once.
    expect(asked).toEqual(["layout", "bbox"]);
  });

  it("a .csv has every cell of the sheet as typed, in its place", async () => {
    const page = cutWordsPage(SHEET);
    const typed = page.typed!.map((line) => line.split(" | "));
    const spelledOut = (tables: string[][][]) =>
      tables.map((rows) =>
        rows.map((row) => row.map((c) => c.normalize("NFC"))),
      );
    const expected = [typed.map((row) => row.map((c) => c.normalize("NFC")))];
    expect(spelledOut(await csv(page))).toEqual(expected);
    expect(spelledOut(await csv(page, AS_BEFORE))).not.toEqual(expected);
  });

  it("an .xlsx is made from the text alone when the words cannot be read", async () => {
    const page = cutWordsPage(SHEET);
    const { seams } = recordedPoppler({ layout: page.layout });
    const run = await runPdfOfficeExport(
      "pdf-to-excel",
      page.bytes,
      pdfOfficeExportDeps({}, seams),
    );
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    const before = await office("pdf-to-excel", page, AS_BEFORE);
    expect(await partsOf(run.output)).toEqual(await partsOf(before.run.output));
  });
});

/**
 * Who reads poppler's words as they are, and why. All of them run in the
 * daemon's own process, where a visitor's PDF is not opened with pdf.js
 * (`../isolate/wiring.guard.test.ts`).
 */
const AS_POPPLER_CUTS_THEM: Record<string, string> = {
  runWithWholeWords: "it is what puts them together",
  createNativePdfSheetsExtractor:
    "`-layout` first: only its answer says whether the words are needed",
  createNativePdfTextExtractor:
    "for the AI tools, OCR's check and what a PowerPoint page holds",
  createNativePdfFlowExtractor: "for Translate, which a model reads",
  resolveNativePdfTextReader:
    "it compares two PDFs, both cut the same way, or looks for a text",
};
const THROUGH_THE_RULE = [
  "createNativePdfLayoutExtractor",
  "createNativePdfSheetsExtractor",
  "createNativePdfTablesExtractor",
];

/** The functions of the module that call `name`. */
function callersOf(source: string, name: string): string[] {
  const ts = createRequire(import.meta.url)("typescript") as typeof TS;
  const file = ts.createSourceFile(
    "native.ts",
    source,
    ts.ScriptTarget.ES2022,
    true,
  );
  const found = new Set<string>();
  for (const statement of file.statements) {
    if (!ts.isFunctionDeclaration(statement)) continue;
    const visit = (node: TS.Node): void => {
      if (
        ts.isIdentifier(node) &&
        node.text === name &&
        node !== statement.name
      )
        found.add(statement.name!.text);
      ts.forEachChild(node, visit);
    };
    visit(statement);
  }
  return [...found].sort();
}

describe("everyone who asks poppler for words", () => {
  const source = readFileSync("src/lib/workers/pdf-text/native.ts", "utf8");

  it("goes through the rule, or is listed with its reason", () => {
    expect(source).not.toMatch(/export (?:async )?function runPdfText\b/);
    expect(callersOf(source, "runPdfText")).toEqual(
      Object.keys(AS_POPPLER_CUTS_THEM).sort(),
    );
    expect(callersOf(source, "runWithWholeWords")).toEqual(THROUGH_THE_RULE);
  });

  it("CONTROL: a new one is seen, however it calls", () => {
    const more = `${source}
export function createAnother() { return wrap(runPdfText); }`;
    expect(callersOf(more, "runPdfText")).toContain("createAnother");
  });
});
