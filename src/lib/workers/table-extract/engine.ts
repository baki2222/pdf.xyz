import JSZip from "jszip";
import { CSV_BOM, toCsv } from "../ooxml/csv";
import { mostFromRight } from "../ooxml/sheet-cells";
import { buildWorkbook } from "../ooxml/workbook-write";
import {
  COMBINED_SHEET_NAME,
  COMBINED_ZIP_FILES,
  STATEMENT_OTHER_SHEET_NAME,
  STATEMENT_SHEET_NAME,
} from "@/lib/jobs/extract-tables-options";
import type { TableExtractResultMeta } from "@/lib/jobs/table-extract-results";
import { classifyPdfTextFailure } from "../pdf-office-export/encryption";
import { isPdfTextTimeout } from "../pdf-text/errors";
import {
  rethrowIfAttemptAbort,
  signalOption,
  type RunControl,
} from "../attempt-abort";
import {
  placeTablesOnPage,
  placeWholeTablesOnPage,
  type DetectedTable,
  type PdfLayoutPage,
} from "./detect";
import {
  restoreTesseractWordWidths,
  tesseractLayerPages,
} from "./ocr-geometry";
import { statementSheet, type StatementSheet } from "./statement";

// Detection lives in `./detect` (moved 2026-11-08) so PDF to Markdown's
// in-browser reader can use the same detector without this module's ZIP and
// XLSX writers. Re-exported so every existing importer keeps its path.
export {
  detectTablesOnPage,
  LOOSE_EDGE_PITCHES,
  PHRASE_GAP_HEIGHTS,
  TABLE_BREAK_PITCHES,
} from "./detect";
export type {
  DetectedTable,
  PdfLayoutPage,
  PositionedTextItem,
} from "./detect";

/**
 * Table extraction engine for the `extract-tables` tool.
 *
 * This is a real, heuristic table detector — not an AI model and not a fabricated
 * output. It works purely from the *positioned* selectable text of a PDF (each
 * run with its page coordinates), clusters those runs into rows and columns by
 * geometry, and only reports a table when an aligned grid of at least two columns
 * and two rows actually emerges. Scanned/image-only PDFs have no selectable text
 * and fail honestly as `no_text`; prose or single-column PDFs fail honestly as
 * `no_tables`. When tables are found, it emits a real ZIP holding one RFC-4180
 * CSV per table plus a combined multi-sheet XLSX workbook.
 *
 * The engine takes its layout extractor as an injected dependency so it stays
 * node-free and unit-testable: the production worker wires the NATIVE
 * `pdftotext -bbox-layout` extractor (`./native` → `pdf-text/native`), tests wire
 * a deterministic fake.
 *
 * ⚠️ IT IS NOT pdfjs, and this docblock said it was — twice: *"the same text pdfjs
 * exposes"* and *"the production worker wires the pdfjs-backed extractor"*. That
 * extractor loads pdfjs's main build, which throws under Node before reading a
 * byte, which is the whole reason `pdf-text/native` exists. The two extractors also do not agree on the
 * text: see `pdf-text/parse.ts`.
 */

export const EXTRACT_TABLES_TOOL = "extract-tables" as const;
/**
 * The engine name that ships inside every extract-tables job result.
 *
 * RENAMED 2026-08-11 from `pdfjs-layout-tables`, which named an extractor this
 * worker does not use — the pdfjs extractor it named loads pdfjs's main build,
 * which throws under Node before reading a byte. A contract that misdescribes itself is worse than
 * a contract change, and this is an opaque string only our own surfaces consume.
 * Job records written before that date carry the old value.
 */
export const EXTRACT_TABLES_ENGINE = "pdftotext-layout-tables" as const;

/** The positioned-text layout of a whole PDF. */
export interface PdfLayout {
  pageCount: number;
  pages: PdfLayoutPage[];
}

/** Pull the positioned layout of a PDF; absent ⇒ the engine fails as `unsupported`. */
export type PdfLayoutExtractor = (
  bytes: Uint8Array,
  run?: RunControl,
) => Promise<PdfLayout>;

export interface TableExtractDeps {
  extractLayout?: PdfLayoutExtractor;
  /**
   * Asked only after the extractor REFUSED the document: does it need a
   * password? Injectable for tests; defaults to the pdf-lib + byte-scan probe.
   */
  isEncrypted?: (bytes: Uint8Array) => Promise<boolean>;
  /**
   * Which pages' text is Tesseract's layer, whose word boxes poppler reports
   * one character short (`./ocr-geometry`). Injectable for tests; defaults to
   * the pdf-lib font probe.
   */
  tesseractPages?: (bytes: Uint8Array) => Promise<ReadonlySet<number>>;
  /**
   * This engine, run in a process of its own (`../isolate/deps`), with the
   * child's own extractor and never the one on this object. The processor
   * runs it instead of `runTableExtract` when it is here.
   */
  isolated?: typeof runTableExtract;
  limits?: { maxInputBytes?: number; maxOutputBytes?: number };
}

export interface TableExtractMeta {
  engine: typeof EXTRACT_TABLES_ENGINE;
  tool: typeof EXTRACT_TABLES_TOOL;
  tableCount: number;
  pageCount: number;
  /** True when the tables were written as one sheet and one CSV. */
  combined: boolean;
  inputBytes: number;
  outputBytes: number;
}

export type TableExtractRun =
  | {
      ok: true;
      output: Uint8Array;
      filenameExt: "zip";
      contentType: "application/zip";
      meta: TableExtractMeta;
      /** What was found and where, for the job record (audit extract-tables#4). */
      findings: TableExtractResultMeta;
    }
  | {
      ok: false;
      kind:
        | "unsupported"
        | "no_text"
        | "no_tables"
        /** Tables, but none that reads as a statement's transactions. */
        | "no_statement"
        | "too_large"
        | "password_protected"
        | "unreadable"
        /** The process reading the PDF passed its time limit. Final. */
        | "timeout"
        /** It passed its memory limit. Final, like the time limit. */
        | "out_of_memory"
        | "failed";
      limitBytes?: number;
      message: string;
    };
type Failure = Extract<TableExtractRun, { ok: false }>;

/** A PDF past the worker's size limit, or null: asked before any reader runs. */
export function tablesInputTooLarge(
  input: Uint8Array,
  maxInput: number | undefined,
): Failure | null {
  return maxInput !== undefined && input.byteLength > maxInput
    ? {
        ok: false,
        kind: "too_large",
        limitBytes: maxInput,
        message: "The PDF input exceeds the worker's size limit.",
      }
    : null;
}

export const TABLES_TIMEOUT: Failure = {
  ok: false,
  kind: "timeout",
  message:
    "This PDF took too long to read, so no tables were extracted, and trying again would take just as long. Split it into smaller PDFs with Split PDF, then extract the tables from each part.",
};
export const TABLES_OUT_OF_MEMORY: Failure = {
  ok: false,
  kind: "out_of_memory",
  message:
    "This PDF needed more memory than our server gives one file, so no tables were extracted, and trying again would need just as much. Split it into smaller PDFs with Split PDF, then extract the tables from each part.",
};
export const TABLES_FAILED: Failure = {
  ok: false,
  kind: "failed",
  message: "The PDF could not be processed for table extraction.",
};

// ---------------------------------------------------------------------------
// CSV / XLSX serialization
// ---------------------------------------------------------------------------

// The CSV writer is shared with AI Data Extraction's in-browser CSV
// (`ai-extract-package.ts`), so both files neutralise formulas the same way.
export { CSV_BOM, CSV_FORMULA_LEADS, toCsv } from "../ooxml/csv";

// The workbook writer (`buildWorkbook`) moved to `../ooxml/workbook-write`
// on 2026-11-17, unchanged, so AI Data Extraction builds its XLSX in the
// browser with the writer this engine uses.

function sameRow(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((cell, i) => cell === b[i]);
}

/**
 * Every table stacked into one grid, for "Combine tables into one sheet"
 * (audit extract-tables#2): in page order, an empty row between tables.
 *
 * A table on the NEXT page whose first row is the same header, cell for cell,
 * as the table it follows is the same table carried on, so it is joined and
 * its repeated header left out. Nothing else is joined: a part two pages on,
 * or under a different header, starts a table of its own — a guess that two
 * tables are one would put rows under the wrong heading.
 */
export function combineTables(tables: readonly DetectedTable[]): string[][] {
  const rows: string[][] = [];
  let header: readonly string[] | null = null;
  let lastPage = -1;
  for (const table of tables) {
    const first = table.rows[0] ?? [];
    if (header && table.pageNumber === lastPage + 1 && sameRow(first, header)) {
      rows.push(...table.rows.slice(1));
    } else {
      if (rows.length > 0) rows.push([]);
      rows.push(...table.rows);
      header = first;
    }
    lastPage = table.pageNumber;
  }
  return rows;
}

/** How the archive is laid out. */
export interface TablesZipOptions {
  /** One CSV and one sheet for every table together ({@link combineTables}). */
  combine?: boolean;
  /** Read the tables as one bank statement (`./statement`). */
  statement?: boolean;
}

/**
 * A statement's archive: `tables.csv` with the transactions as printed, and
 * `tables.xlsx` with the same rows, their amounts and dates as values, and a
 * second sheet for every other table of the PDF when it has one. With
 * `rightToLeft` its first column is at the right, as on the page.
 */
export async function buildStatementZip(
  sheet: StatementSheet,
  rightToLeft = false,
): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    COMBINED_ZIP_FILES.csv,
    CSV_BOM +
      toCsv(
        sheet.rows.map((row) => row.map((cell) => cell.text)),
        // Read as an amount or a date, so `-250,00` is no formula.
        (r, c) => sheet.rows[r]![c]!.number !== null,
      ),
  );
  zip.file(
    "tables.xlsx",
    await buildWorkbook([
      {
        name: STATEMENT_SHEET_NAME,
        rows: sheet.rows,
        fitText: true,
        rightToLeft,
      },
      ...(sheet.other.length > 0
        ? [
            {
              name: STATEMENT_OTHER_SHEET_NAME,
              rows: sheet.other.flatMap((table, i) =>
                i > 0 ? [[], ...table.rows] : table.rows,
              ),
              fitText: true,
              rightToLeft: mostFromRight(sheet.other),
            },
          ]
        : []),
    ]),
  );
  return new Uint8Array(await zip.generateAsync({ type: "uint8array" }));
}

/**
 * Package detected tables into a real ZIP: one RFC-4180 CSV per table
 * (`table-1.csv`, `table-2.csv`, …) plus a combined `tables.xlsx` workbook
 * with a sheet per table — or, with `combine`, one `tables.csv`
 * ({@link COMBINED_ZIP_FILES}) and a workbook of the one sheet
 * {@link COMBINED_SHEET_NAME}.
 *
 * Each CSV starts with {@link CSV_BOM}. Without it, Excel opens a
 * double-clicked CSV in the legacy code page and accented, Bengali or Cyrillic
 * text comes out garbled; pandas (`utf-8-sig`) and R read the mark and drop it.
 * Until 2026-11-06 the files had none (audit #31).
 */
export async function buildTablesZip(
  tables: DetectedTable[],
  options: TablesZipOptions = {},
): Promise<Uint8Array> {
  const zip = new JSZip();
  if (options.combine) {
    const rows = combineTables(tables);
    zip.file(COMBINED_ZIP_FILES.csv, CSV_BOM + toCsv(rows));
    zip.file(
      "tables.xlsx",
      await buildWorkbook([
        {
          name: COMBINED_SHEET_NAME,
          rows,
          rightToLeft: mostFromRight(tables),
        },
      ]),
    );
  } else {
    tables.forEach((table, i) =>
      zip.file(`table-${i + 1}.csv`, CSV_BOM + toCsv(table.rows)),
    );
    zip.file(
      "tables.xlsx",
      await buildWorkbook(
        tables.map((table, i) => ({
          name: `Table ${i + 1} (p${table.pageNumber})`,
          rows: table.rows,
          rightToLeft: table.rightToLeft === true,
        })),
      ),
    );
  }
  return new Uint8Array(await zip.generateAsync({ type: "uint8array" }));
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

/**
 * Run the full table-extraction flow honestly: reject oversized input before
 * touching the extractor, fail as `unsupported` when no extractor is wired, as
 * `no_text` for scanned/image-only PDFs, as `no_tables` when no aligned grid is
 * found, and as `failed` if the extractor throws — never a fabricated ZIP. On
 * success, return a real ZIP of CSVs + a combined XLSX.
 */
export async function runTableExtract(
  input: Uint8Array,
  deps: TableExtractDeps,
  /** The attempt's abort signal, passed to pdftotext. */
  signal?: AbortSignal,
  /** How the archive is laid out; absent = one CSV and sheet per table. */
  options: TablesZipOptions = {},
): Promise<TableExtractRun> {
  const { extractLayout } = deps;
  if (!extractLayout) {
    return {
      ok: false,
      kind: "unsupported",
      message:
        "Table extraction requires the PDF layout extractor, which is not available in this environment.",
    };
  }
  const tooLarge = tablesInputTooLarge(input, deps.limits?.maxInputBytes);
  if (tooLarge) return tooLarge;
  try {
    const layout = await extractLayout(input, signalOption(signal));
    const hasText = layout.pages.some((page) =>
      page.items.some((item) => item.text.trim().length > 0),
    );
    if (!hasText) {
      return {
        ok: false,
        kind: "no_text",
        message:
          "This PDF has no selectable text, so no tables can be extracted. Run OCR PDF first, then try again.",
      };
    }
    // An OCR'd page's word boxes are each one character short, which made
    // every word space of a scanned letter wide enough to be a gutter and
    // two of its lines a table (2026-11-08). Restored before detection.
    const ocrPages = await (deps.tesseractPages ?? tesseractLayerPages)(input);
    const pages = layout.pages.map((page) =>
      (options.statement ? placeTablesOnPage : placeWholeTablesOnPage)(
        ocrPages.has(page.pageNumber) ? restoreTesseractWordWidths(page) : page,
      ),
    );
    const tables: DetectedTable[] = pages.flatMap((page) => page.tables);
    // First: a statement reads its own columns, also where no gap runs down
    // enough rows to make a table.
    const statement = options.statement ? statementSheet(pages) : null;
    if (tables.length === 0 && !statement) {
      return {
        ok: false,
        kind: "no_tables",
        message:
          "No table-like structure was detected in this PDF's selectable text.",
      };
    }
    if (options.statement && !statement) {
      return {
        ok: false,
        kind: "no_statement",
        message:
          "This PDF has tables, but none with a column of dates and a column of amounts, so there are no transactions to list.",
      };
    }
    const combined = options.combine === true || statement !== null;
    // A statement is a table, also when the finder saw none in it.
    const tableCount = Math.max(tables.length, statement ? 1 : 0);
    const output = await (statement
      ? buildStatementZip(statement, mostFromRight(tables))
      : buildTablesZip(tables, options));
    const maxOutput = deps.limits?.maxOutputBytes;
    if (maxOutput !== undefined && output.byteLength > maxOutput) {
      // Deterministic: the same PDF builds the same archive on every attempt,
      // so a retryable `failed` here could only fail again.
      return {
        ok: false,
        kind: "too_large",
        limitBytes: maxOutput,
        message: "The extracted tables archive exceeds the worker size limit.",
      };
    }
    return {
      ok: true,
      output,
      filenameExt: "zip",
      contentType: "application/zip",
      meta: {
        engine: EXTRACT_TABLES_ENGINE,
        tool: EXTRACT_TABLES_TOOL,
        tableCount,
        pageCount: layout.pageCount,
        combined,
        inputBytes: input.byteLength,
        outputBytes: output.byteLength,
      },
      findings: {
        tableCount,
        pageCount: layout.pageCount,
        tablePages: [...new Set(tables.map((t) => t.pageNumber))],
        tablePagesTruncated: false,
        combined,
        ...(statement ? { statement: statement.found } : {}),
      },
    };
  } catch (error) {
    rethrowIfAttemptAbort(error);
    // The same bytes would take pdftotext as long again.
    if (isPdfTextTimeout(error)) return TABLES_TIMEOUT;
    // Every throw used to land here as one retryable `failed`, so a
    // password-protected statement was requeued twice with nothing changed
    // and then reported as "could not be processed". Ask the shared
    // classifier what the failure says about the DOCUMENT first; only a run
    // that did not finish stays retryable.
    switch (await classifyPdfTextFailure(error, input, deps.isEncrypted)) {
      case "too_large":
        return {
          ok: false,
          kind: "too_large",
          message:
            "The text layout extracted from this PDF exceeds the worker's limit.",
        };
      case "password_protected":
        return {
          ok: false,
          kind: "password_protected",
          message:
            "This PDF is password-protected. Unlock it with Unlock PDF, then extract its tables.",
        };
      case "unreadable":
        return {
          ok: false,
          kind: "unreadable",
          message:
            "This PDF could not be opened. It may be damaged; Repair PDF can often fix that.",
        };
      default:
        return TABLES_FAILED;
    }
  }
}
