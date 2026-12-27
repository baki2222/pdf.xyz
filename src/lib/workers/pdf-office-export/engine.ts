import JSZip from "jszip";
import type { ExtractedPdfText, ExtractedTextPage } from "@/lib/pdf/text";
import { XLSX_SHEET_NAME } from "@/lib/jobs/pdf-office-export";
import { pageSheetName } from "@/lib/jobs/pdf-to-excel-options";
import {
  buildOfficeExportResultMeta,
  measureOfficeExportPages,
  type OfficeExportResultMeta,
} from "@/lib/jobs/office-export-results";
import { flowPageText, type PdfFlowText } from "../pdf-text/flow";
import type { FlowWithTables } from "../pdf-text/ruled-flow";
import {
  mostFromRight,
  type ReadCell,
  rightToLeftBookView,
  SheetStyles,
  STYLES_CONTENT_TYPE_OVERRIDE,
  stylesRelationship,
  worksheetXml,
  xmlEscape,
} from "../ooxml/sheet-cells";
import { deckFromScan } from "./deck-from-scan";
import {
  docxDocumentOf,
  scannedPictures,
  type DocxDocument,
  type DocxStyledRun,
} from "./docx-layout";
import { DOCX_PICTURE_OVERHEAD_BYTES, docxPackage } from "./docx-package";
import { readDocxBody } from "./docx-read";
import {
  asXmlCarries,
  docxPageTexts,
  inspectDocxStructure,
} from "./docx-structure";
import { classifyPdfTextFailure } from "./encryption";
import { isPdfTextTimeout } from "../pdf-text/errors";
import {
  anySignal,
  rethrowIfAttemptAbort,
  type RunControl,
} from "../attempt-abort";
import { withLamAlefs } from "./docx-lam-alef";
import { readMarkedCell } from "../pdf-text/sheet-marks";
import { gridOf, layoutGrid, type Segment } from "./layout-grid";
import {
  PageScanDecodeBudgetError,
  PageScanTimeoutError,
  PageScanUnreadableError,
  PageScanTooLargeError,
  scannedPageText,
  type PdfPageScan,
  type PdfPageScanner,
} from "./page-scan";
import { inspectPptxPackage } from "./pptx-inspect";
import { MAX_DOCX_PICTURES } from "./picture-limits";
import { pptxPackage, type PptxDeck } from "./pptx-package";

export const PDF_TO_WORD_TOOL = "pdf-to-word";
export const PDF_TO_EXCEL_TOOL = "pdf-to-excel";
export const PDF_TO_POWERPOINT_TOOL = "pdf-to-powerpoint";
export const PDF_OFFICE_EXPORT_TOOLS = [
  PDF_TO_WORD_TOOL,
  PDF_TO_EXCEL_TOOL,
  PDF_TO_POWERPOINT_TOOL,
] as const;
export type PdfOfficeExportTool = (typeof PDF_OFFICE_EXPORT_TOOLS)[number];
/**
 * The engine name that ships inside every PDF→Office job result.
 *
 * RENAMED 2026-08-11 from `pdfjs-office-openxml`, which named an extractor this
 * worker did not use: pdfjs's MAIN build is browser-only and throws under Node
 * before reading a byte, which is why `pdf-text/native` shells out to
 * `pdftotext`. Job records written before that date carry the old value.
 *
 * PDF to PowerPoint has read pages through pdfjs's LEGACY build since
 * 2026-10-10 (`./page-scan`), which runs under Node, and reports
 * {@link PDF_TO_POWERPOINT_ENGINE} instead; Word and Excel still report this.
 */
export const PDF_OFFICE_EXPORT_ENGINE = "pdftotext-office-openxml" as const;
/**
 * PDF to PowerPoint's engine since 2026-10-10: pdftotext opens the file first
 * (so a locked or damaged PDF is classified as it always was), then pdfjs
 * reads every page's pictures, text and drawing (`./page-scan`).
 */
export const PDF_TO_POWERPOINT_ENGINE = "pdfjs-pptx-faithful" as const;
/**
 * PDF to Word's engine since 2026-10-17: poppler's reading order for the
 * text (as before), and pdfjs's page reader for the pictures, placed among
 * the paragraphs (`./docx-layout`). Word reported
 * {@link PDF_OFFICE_EXPORT_ENGINE} until then, and wrote no picture.
 */
export const PDF_TO_WORD_ENGINE = "pdftotext-pdfjs-docx-pictures" as const;

export type PdfTextExtractor = (
  bytes: Uint8Array,
  run?: RunControl,
) => Promise<ExtractedPdfText>;
/** A page's text as PDF to Excel takes it. */
export interface SheetTextPage extends ExtractedTextPage {
  /**
   * A page that is turned (`../pdf-text/reading-tables`): its lines, which
   * `text` alone does not place.
   */
  turned?: { lines: readonly (readonly Segment[])[]; rightToLeft: boolean };
}
export type PdfSheetsExtractor = (
  bytes: Uint8Array,
  run?: RunControl,
) => Promise<ExtractedPdfText & { pages: SheetTextPage[] }>;
/** Reading-order paragraphs, for PDF to Word. See `../pdf-text/flow`. */
export type PdfFlowExtractor = (
  bytes: Uint8Array,
  run?: RunControl,
) => Promise<FlowWithTables>;
export interface PdfOfficeExportDeps {
  /** The page's visual arrangement (`-layout`) — Excel and PowerPoint. */
  extract?: PdfTextExtractor;
  /**
   * The same for Excel, with the pages that read from the right turned
   * (`../pdf-text/reading-tables`). Without it Excel takes `extract`.
   */
  extractSheets?: PdfSheetsExtractor;
  /**
   * Reading order (`-bbox-layout` flows and blocks) — Word. Separate because
   * `-layout` glues a two-column page's columns together line by line, and
   * Excel's column placement depends on exactly that padding. Word never falls
   * back to `extract`: without this it reports `unsupported`.
   */
  extractFlow?: PdfFlowExtractor;
  /**
   * Whether the document carries an encryption dictionary. Asked only after
   * the extractor refused to open it. Defaults to a pdf-lib parse.
   */
  isEncrypted?: (bytes: Uint8Array) => Promise<boolean>;
  /**
   * The page reader: each page's pictures, positioned text and other ink, in
   * paint order (`./page-scan`). PowerPoint reads all of it; Word, since
   * 2026-10-17, its pictures (`picturesOnly`). Both answer `unsupported`
   * without it: there is no text-only fallback, because a deck or a document
   * with no pictures is the defect this replaced, not a lesser success.
   */
  scanPages?: PdfPageScanner;
  /**
   * The worker's Repair PDF engine (qpdf's rewrite, `../pdf-structure`), as
   * PDF to PowerPoint and PDF to Word use it: the rebuilt PDF, or null when it could not be
   * rebuilt. Asked only for a file the page reader cannot read ahead
   * (`PageScanUnreadableError`); absent where qpdf is, and then such a file
   * is refused.
   */
  repairPdf?: (
    bytes: Uint8Array,
    run?: RunControl,
  ) => Promise<Uint8Array | null>;
  /**
   * The PowerPoint writer. Defaults to `./pptx-package`; injectable so a test
   * can hand the engine a writer that regressed and see what it delivers.
   */
  writePptx?: (deck: PptxDeck) => Promise<Uint8Array>;
  /**
   * The Word writer. Defaults to `./docx-package`; injectable for the same
   * reason: the engine's check before delivery (`undeliverableDocx`) is
   * tested against a writer that loses a picture or a page break.
   */
  writeDocx?: typeof docxPackage;
  /**
   * This engine, run in a process of its own (`../isolate/deps`). The
   * processor runs it instead of `runPdfOfficeExport` when it is here, and
   * it reads the PDF with the child's OWN readers, never with the ones on
   * this object: they are here to say the host has them, and for the
   * start-up proofs. Set by the daemon's deps builder alone.
   */
  isolated?: typeof runPdfOfficeExport;
  limits?: {
    maxInputBytes?: number;
    maxOutputBytes?: number;
    /** How long the page scan (PowerPoint, Word) may run, in ms. */
    scanTimeoutMs?: number;
    /** Word: the most pictures one document carries (`MAX_DOCX_PICTURES`). */
    maxPictures?: number;
    /**
     * Word: the document's decode budget, when not the page reader's
     * (`DOCUMENT_DECODE_BUDGET_BYTES`) — for tests, which cannot decode 16 GiB.
     */
    decodeBudgetBytes?: number;
  };
}
export interface PdfOfficeExportMeta {
  engine:
    | typeof PDF_OFFICE_EXPORT_ENGINE
    | typeof PDF_TO_POWERPOINT_ENGINE
    | typeof PDF_TO_WORD_ENGINE;
  tool: PdfOfficeExportTool;
  pageCount: number;
  inputBytes: number;
  outputBytes: number;
  characterCount: number;
}
export type PdfOfficeExportFailureKind =
  | "unsupported"
  | "no_text"
  | "too_large"
  /** Needs a password to open — the same answer on every retry. */
  | "password_protected"
  /** Refused by the extractor and not encrypted: damaged, or not a PDF. */
  | "unreadable"
  /**
   * The file this engine wrote failed its own inspection before delivery.
   * Our defect, not the PDF's, and the same on every attempt.
   */
  | "incomplete_output"
  /**
   * The page scan passed its deadline. The deadline is per attempt and the
   * bytes are the same, so a retry can only time out again (audit #36,
   * 2026-11-06: it was `failed`, and retried).
   */
  | "timeout"
  /**
   * The process reading the PDF passed its memory limit and was stopped
   * (`../isolate/runner`). Final for the same reason: the same bytes need
   * the same memory.
   */
  | "out_of_memory"
  /** Anything that might not happen again: a spawn failure, an IO error. */
  | "failed";
export type PdfOfficeExportRun =
  | {
      ok: true;
      output: Uint8Array;
      filenameExt: "docx" | "xlsx" | "pptx";
      contentType: string;
      meta: PdfOfficeExportMeta;
      /** Which pages had text to export, measured from what was written. */
      coverage: OfficeExportResultMeta;
    }
  | {
      ok: false;
      kind: PdfOfficeExportFailureKind;
      limitBytes?: number;
      message: string;
    };
type Failure = Extract<PdfOfficeExportRun, { ok: false }>;

/** PDF to Excel's options; absent = one sheet holding every page. */
export interface PdfToExcelRenderOptions {
  /** One sheet per page, named by `pageSheetName` (audit pdf-to-excel#3). */
  sheetPerPage?: boolean;
}

/**
 * The XLSX: every page's `-layout` lines placed into columns by position
 * (`./layout-grid`), one sheet row per non-blank line, pages in order. Cells
 * go through the shared writer, so a value is a number when its whole text is
 * one and a column past Z is AA — see `../ooxml/sheet-cells`.
 *
 * By default the pages share the one sheet {@link XLSX_SHEET_NAME}. With
 * `sheetPerPage` (since 2026-11-08) each page is a sheet of its own, an empty
 * page an empty sheet, so sheet N is always page N.
 */
async function xlsx(
  pages: readonly SheetTextPage[],
  options: PdfToExcelRenderOptions = {},
): Promise<Uint8Array> {
  const rowsOf = ({
    turned,
    text,
  }: SheetTextPage): (string | ReadCell | null)[][] =>
    turned
      ? gridOf(turned.lines, true).map((row) =>
          row.map((cell) => (cell ? readMarkedCell(cell) : null)),
        )
      : layoutGrid(text);
  const read = pages.map((page) => ({
    name: pageSheetName(page.pageNumber),
    rows: rowsOf(page),
    rightToLeft: page.turned?.rightToLeft === true,
  }));
  const parts = options.sheetPerPage
    ? read
    : [
        {
          name: XLSX_SHEET_NAME,
          rows: read.flatMap((page) => page.rows),
          rightToLeft: mostFromRight(read),
        },
      ];
  const styles = new SheetStyles();
  const sheets = parts.map((part) => worksheetXml(part.rows, styles, part));
  const n = parts.length;
  const each = (f: (i: number) => string) =>
    Array.from({ length: n }, (_, i) => f(i + 1)).join("");
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${each((i) => `<Override PartName="/xl/worksheets/sheet${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)}${STYLES_CONTENT_TYPE_OVERRIDE}</Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${each((i) => `<Relationship Id="rId${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i}.xml"/>`)}${stylesRelationship(`rId${n + 1}`)}</Relationships>`,
  );
  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${rightToLeftBookView(parts)}<sheets>${each((i) => `<sheet name="${xmlEscape(parts[i - 1]!.name)}" sheetId="${i}" r:id="rId${i}"/>`)}</sheets></workbook>`,
  );
  sheets.forEach((sheet, i) =>
    zip.file(`xl/worksheets/sheet${i + 1}.xml`, sheet),
  );
  zip.file("xl/styles.xml", styles.xml());
  return new Uint8Array(await zip.generateAsync({ type: "uint8array" }));
}

/** A PDF past the worker's size limit, or null: asked before any reader runs. */
export function officeInputTooLarge(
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

/** The time limit passed: by the page scan, or by the whole job. */
export const OFFICE_TIMEOUT: Failure = {
  ok: false,
  kind: "timeout",
  message:
    "This PDF took too long to read, so it was not converted, and trying again would take just as long. Split it into smaller PDFs with Split PDF, then convert each part.",
};
/** The memory limit passed. Its own sentence: memory is not time. */
export const OFFICE_OUT_OF_MEMORY: Failure = {
  ok: false,
  kind: "out_of_memory",
  message:
    "This PDF needed more memory than our server gives one file, so it was not converted, and trying again would need just as much. Split it into smaller PDFs with Split PDF, then convert each part.",
};
/** The run did not finish, for a reason that may not happen again. */
export const OFFICE_FAILED: Failure = {
  ok: false,
  kind: "failed",
  message: "The PDF could not be exported to an Office file.",
};

const UNSUPPORTED: Failure = {
  ok: false,
  kind: "unsupported",
  message:
    "PDF to Office export requires the PDF text extractor, which is not available in this environment.",
};
/**
 * A PDF the page reader cannot read ahead (`PageScanUnreadableError`) is not
 * scanned: until 2026-10-11 it was, with no decode bound. These are what the
 * user reads instead. Deterministic, so `unreadable`: the panel links Repair
 * PDF by that code (`OFFICE_EXPORT_NEXT_STEPS`).
 */
const DAMAGED: Failure = {
  ok: false,
  kind: "unreadable",
  message:
    "This PDF looks damaged: its structure could not be read, so it was not converted. Repair PDF can often rebuild it; then convert the repaired file.",
};
const DAMAGED_NOT_REBUILT: Failure = {
  ok: false,
  kind: "unreadable",
  message:
    "This PDF looks damaged: its structure could not be read, and rebuilding it the way Repair PDF does did not make it readable, so it was not converted.",
};

const NO_TEXT: Failure = {
  ok: false,
  kind: "no_text",
  message:
    "This PDF has no selectable text to export. Run OCR first, then try again.",
};

/**
 * Classify a thrown extraction failure.
 *
 * Every failure here used to become one retryable `failed`, so a locked PDF —
 * which fails identically on every attempt — was requeued with backoff and
 * then reported as "could not be exported", naming neither the lock nor the
 * tool that removes it. The two deterministic answers are checked first: an
 * output ceiling, and the extractor refusing the document. Only a refusal
 * asks whether the file is encrypted, because an owner-password PDF is
 * encrypted AND opens — it never reaches this branch, and a pre-check on
 * `/Encrypt` would have started refusing it.
 */
async function classifyFailure(
  error: unknown,
  input: Uint8Array,
  deps: PdfOfficeExportDeps,
): Promise<Failure> {
  switch (await classifyPdfTextFailure(error, input, deps.isEncrypted)) {
    case "too_large":
      return {
        ok: false,
        kind: "too_large",
        message: "The text extracted from this PDF exceeds the worker's limit.",
      };
    case "password_protected":
      return {
        ok: false,
        kind: "password_protected",
        message:
          "This PDF is password-protected. Unlock it with Unlock PDF, then convert it.",
      };
    case "unreadable":
      return {
        ok: false,
        kind: "unreadable",
        message:
          "This PDF could not be opened. It may be damaged; Repair PDF can often fix that.",
      };
    default:
      return OFFICE_FAILED;
  }
}

interface Rendered {
  output: Uint8Array;
  filenameExt: "docx" | "xlsx" | "pptx";
  contentType: string;
  pageCount: number;
  characterCount: number;
  coverage: OfficeExportResultMeta;
}

/**
 * The scan, with the rebuild a file the page reader cannot read ahead gets:
 * rebuilt the way Repair PDF does and the rebuilt copy scanned, bounded like
 * any other; with nothing to rebuild it, or a rebuild still unreadable,
 * refused — never scanned without a bound. Shared by PowerPoint and Word.
 */
async function scanOrRebuild(
  input: Uint8Array,
  scanPages: PdfPageScanner,
  deps: PdfOfficeExportDeps,
  options: Parameters<PdfPageScanner>[1],
): Promise<{ scan: PdfPageScan; rebuilt: Uint8Array | null } | Failure> {
  try {
    return { scan: await scanPages(input, options), rebuilt: null };
  } catch (error) {
    if (!(error instanceof PageScanUnreadableError)) throw error;
    if (!deps.repairPdf) return DAMAGED;
    const rebuilt = await repairWithin(
      deps.repairPdf,
      input,
      options?.deadline,
    );
    if (!rebuilt) return DAMAGED_NOT_REBUILT;
    try {
      return { scan: await scanPages(rebuilt, options), rebuilt };
    } catch (again) {
      if (again instanceof PageScanUnreadableError) return DAMAGED_NOT_REBUILT;
      throw again;
    }
  }
}

/**
 * The rebuild, inside the scan's deadline when there is one. Verify of
 * lane w5 (2026-11-29): the rebuild ran under qpdf's own timeout, which
 * nothing clamped, between a first scan that could fail late and the
 * rebuilt copy's scan, so the page's stated "at most" could be passed.
 * Now a deadline already spent never starts it, and one that passes while
 * it runs aborts it (qpdf is killed) and is the timeout verdict, not
 * "could not be rebuilt". Held by `./scan-deadline.test.ts`.
 */
async function repairWithin(
  repairPdf: NonNullable<PdfOfficeExportDeps["repairPdf"]>,
  input: Uint8Array,
  deadline: number | undefined,
): Promise<Uint8Array | null> {
  const remaining = deadline === undefined ? undefined : deadline - Date.now();
  if (remaining !== undefined && remaining <= 0)
    throw new PageScanTimeoutError();
  const budget = remaining === undefined ? undefined : new AbortController();
  const timer =
    budget === undefined
      ? undefined
      : setTimeout(() => budget.abort(), remaining);
  try {
    const rebuilt = await repairPdf(
      input,
      budget ? { signal: budget.signal } : undefined,
    );
    if (budget?.signal.aborted) throw new PageScanTimeoutError();
    return rebuilt;
  } catch (failure) {
    if (failure instanceof PageScanTimeoutError) throw failure;
    if (budget?.signal.aborted) throw new PageScanTimeoutError();
    // "Could not be rebuilt" is about the file; a lost attempt is not.
    rethrowIfAttemptAbort(failure);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The scan's options from the engine's limits. */
function scanOptions(deps: PdfOfficeExportDeps) {
  const timeout = deps.limits?.scanTimeoutMs;
  return {
    ...(timeout !== undefined ? { deadline: Date.now() + timeout } : {}),
    ...(deps.limits?.maxOutputBytes !== undefined
      ? { maxMediaBytes: deps.limits.maxOutputBytes }
      : {}),
  };
}

/**
 * The .docx, inspected before anyone downloads it: read back by
 * `./docx-read` (which shares nothing with the writer), it must hold every
 * picture the document was planned with, each showing a media part that is
 * in the package, and one page break between each pair of pages written.
 * PowerPoint's deck gets the same treatment (`undeliverablePptx`). A pass is
 * necessary, not sufficient: Word itself is the instrument for "it opens"
 * (`scripts/prove-docx-opens.ts`).
 *
 * Since 2026-11-15, when the writer began putting formatting on each word,
 * two more, read by `./docx-structure` (which also shares nothing with the
 * writer):
 *   - STRUCTURE: nothing in it Word could refuse or misread
 *     (`docxStructureProblems`: well-formed parts, run properties in schema
 *     order and range, tables Word can lay out, every part typed);
 *   - TEXT CONSERVATION: page by page, the text read back
 *     (`docxPageTexts`) is EXACTLY poppler's (`flowPageText`) for every page
 *     the document holds — `expected`, built from the flow, never from the
 *     writer. Splitting a paragraph into one run per formatting is the step
 *     that can lose, double or reorder a word, and no other check here reads
 *     words. Both sides pass through `asXmlCarries` (the characters XML
 *     cannot hold, and its line ends): the one difference XML itself forces.
 */
async function undeliverableDocx(
  output: Uint8Array,
  plan: { pictures: number; pageBreaks: number },
  expected: readonly string[],
): Promise<Failure | null> {
  let problem: string | null = null;
  try {
    const body = await readDocxBody(output);
    const breaks = body.paragraphs.length
      ? body.paragraphs[body.paragraphs.length - 1]!.segment
      : 0;
    if (body.pictures.length !== plan.pictures)
      problem = `${body.pictures.length} of ${plan.pictures} pictures`;
    else if (
      body.pictures.some((p) => !p.bytes || p.width <= 0 || p.height <= 0)
    )
      problem = "a picture without its image";
    else if (breaks !== plan.pageBreaks)
      problem = `${breaks} of ${plan.pageBreaks} page breaks`;
    else {
      const { structure, problems } = await inspectDocxStructure(output);
      if (problems.length > 0 || !structure)
        problem = problems.slice(0, 3).join("; ") || "unreadable package";
      else {
        const read = docxPageTexts(structure).map(asXmlCarries);
        const want = expected.map(asXmlCarries);
        if (read.length !== want.length)
          problem = `${read.length} of ${want.length} pages of text`;
        else {
          const page = want.findIndex((text, k) => read[k] !== text);
          if (page >= 0)
            problem = `the text differs from the PDF's on page ${page + 1} of the document`;
        }
      }
    }
  } catch {
    problem = "unreadable package";
  }
  return problem
    ? {
        ok: false,
        kind: "incomplete_output",
        message: `The Word file came out incomplete, so it was not delivered. This is a fault in pdf.xyz, not in your PDF. (${problem})`,
      }
    : null;
}

/**
 * The text each page of `doc` must read back as, from poppler's flow alone:
 * one entry per PDF page the document holds (a page with nothing on it adds
 * no page to the .docx, so none here), its `flowPageText` — "" for a page of
 * pictures only. The writer is not asked: the expectation and the file must
 * not share an author.
 */
function writtenPageTexts(doc: DocxDocument, flow: PdfFlowText): string[] {
  const textOf = new Map(
    flow.pages.map((page) => [page.pageNumber, flowPageText(page)]),
  );
  const out: string[] = [];
  doc.pages.forEach((blocks, k) => {
    if (blocks.length > 0) out.push(textOf.get(k + 1) ?? "");
  });
  return out;
}

/** A scan of no page: the text-only document, for its size. */
const NO_PAGES: PdfPageScan = {
  pageCount: 0,
  pages: [],
  undecodedImages: 0,
  tooLargeImages: 0,
};

/** `scan` with every picture taken off its page and counted as left out. */
function withoutPictures(scan: PdfPageScan): PdfPageScan {
  return {
    ...scan,
    pages: scan.pages.map((p) => ({
      ...p,
      items: p.items.filter((i) => i.kind !== "picture"),
      picturesOverBudget:
        (p.picturesOverBudget ?? 0) + scannedPictures(p).length,
    })),
  };
}

/** A flow without the way to read it again, and all that holds on to. */
const wordsAlone = ({ pageCount, pages }: PdfFlowText): PdfFlowText => ({
  pageCount,
  pages,
});

/** Whether any word of `doc` names a typeface (`w:rFonts`). */
function namesTypefaces(doc: DocxDocument): boolean {
  const named = (runs: readonly DocxStyledRun[] | undefined) =>
    (runs ?? []).some((r) => r.style?.typeface ?? r.style?.eastAsia);
  return doc.pages.some((blocks) =>
    blocks.some((b) =>
      b.kind === "text"
        ? (b.runs ?? []).some(named)
        : b.kind === "table"
          ? b.rows.some((row) => row.slots.some((s) => (s ?? []).some(named)))
          : false,
    ),
  );
}

type DocxWriter = NonNullable<PdfOfficeExportDeps["writeDocx"]>;

/** A document as it is delivered, and what it left out for its size. */
interface WrittenWord {
  /** What it was made from. */
  flow: PdfFlowText;
  scan: PdfPageScan;
  doc: DocxDocument;
  output: Uint8Array;
  plan: { pictures: number; pageBreaks: number };
  placementForSize: boolean;
  typefacesForSize: boolean;
  /** Word tables written as tabbed rows (`tablesAsTextForSize`). */
  tablesForSize: number;
}

/**
 * The document with the tables the pages draw, or why there is none. They
 * were added last, so nothing else pays for them: whatever goes wrong with
 * them, and a file they make too large, gives the document the words alone
 * make, whole. Until the review of 2026-12-27 a table that could not be
 * written refused the job, and one over the limit took the places and the
 * typefaces of the whole document with it.
 */
async function wordWithDrawnTables(
  { readTables }: Pick<Partial<FlowWithTables>, "readTables">,
  scan: PdfPageScan,
  write: DocxWriter,
  maxOutput: number | undefined,
): Promise<{ written: WrittenWord } | { tooLarge: number } | { none: true }> {
  const rules = new Map(
    scan.pages.flatMap((p) => (p.rules ? [[p.pageNumber, p.rules]] : [])),
  );
  if (rules.size === 0 || !readTables) return { none: true };
  try {
    const flow = withLamAlefs(await readTables(rules), scan);
    const count = flow.pages.reduce(
      (n, { tables }) =>
        n + (tables ?? []).filter((row) => row?.ruled?.row === 0).length,
      0,
    );
    if (count === 0) return { none: true };
    let doc = docxDocumentOf(flow, scan);
    let { bytes: output, plan } = await write(doc);
    // Its own borders go before the table does: it keeps its cells, and all
    // of its lines are the same.
    if (maxOutput !== undefined && output.byteLength > maxOutput) {
      doc = docxDocumentOf(flow, scan, { borders: false });
      ({ bytes: output, plan } = await write(doc));
      if (output.byteLength > maxOutput) return { tooLarge: count };
    }
    if (await undeliverableDocx(output, plan, writtenPageTexts(doc, flow)))
      return { none: true };
    return {
      written: {
        flow,
        scan,
        doc,
        output,
        plan,
        placementForSize: false,
        typefacesForSize: false,
        tablesForSize: 0,
      },
    };
  } catch (error) {
    rethrowIfAttemptAbort(error);
    return { none: true };
  }
}

/** The document of the words alone, what does not fit left out step by step. */
async function wordOfWords(
  words: PdfFlowText,
  scan: PdfPageScan,
  write: DocxWriter,
  maxOutput: number | undefined,
): Promise<WrittenWord> {
  const flow = withLamAlefs(words, scan);
  let doc = docxDocumentOf(flow, scan);
  let { bytes: output, plan } = await write(doc);
  // Where each paragraph stands (`./docx-placement`, 2026-12-26) costs bytes
  // too, and it is what this engine added last: over the limit it goes FIRST,
  // so a document that kept its fonts, tables and pictures still keeps them.
  let placementForSize = false;
  if (
    maxOutput !== undefined &&
    output.byteLength > maxOutput &&
    doc.placedPages
  ) {
    placementForSize = true;
    doc = docxDocumentOf(flow, scan, { placement: false });
    ({ bytes: output, plan } = await write(doc));
  }
  const noPlacement = placementForSize ? { placement: false } : {};
  // #28 slice 4 (typefaces, 2026-11-15): each word's `w:rFonts` costs bytes
  // the pictures' budget never saw (it was measured on the plain text).
  // Over the limit the typefaces go next (first, until 2026-12-26) — before
  // the tables, the formatting and the pictures main delivered — since they
  // are what this slice added, and the note says the document opens in Word's default
  // font (`typefacesDroppedForSize`). Every later step keeps them dropped.
  let typefacesForSize = false;
  if (
    maxOutput !== undefined &&
    output.byteLength > maxOutput &&
    namesTypefaces(doc)
  ) {
    typefacesForSize = true;
    doc = docxDocumentOf(flow, scan, { ...noPlacement, typefaces: false });
    ({ bytes: output, plan } = await write(doc));
  }
  const dropped: NonNullable<Parameters<typeof docxDocumentOf>[2]> = {
    ...noPlacement,
    ...(typefacesForSize ? { typefaces: false } : {}),
  };
  // Word tables the size fallback below wrote as tabbed rows: reported, and
  // named in the note beside the download (`tablesAsTextForSize`).
  let tablesForSize = 0;
  if (
    maxOutput !== undefined &&
    output.byteLength > maxOutput &&
    (doc.tables?.written ?? 0) > 0
  ) {
    // #28 slice 2 (tables): a Word table costs more bytes than its tabbed
    // rows (each cell's `w:tc` and width, every empty slot). Over the limit
    // the tables go FIRST — before the formatting and the pictures main
    // delivered, since they are what this slice added — back to the tabbed
    // rows main wrote. Reordered 2026-11-15 (review round 2): they went
    // last, so a file whose formatting fitted on main lost its formatting,
    // and then its tables too. Counted, and the note says so: until then
    // the count (`tables.asTabs`) was written and nothing read it.
    tablesForSize = doc.tables!.written;
    doc = docxDocumentOf(flow, scan, { ...dropped, tables: false });
    ({ bytes: output, plan } = await write(doc));
  }
  if (
    maxOutput !== undefined &&
    output.byteLength > maxOutput &&
    (doc.formatting?.pages ?? []).some((p) => p.matched > 0)
  ) {
    // Formatting costs bytes the pictures' budget never saw: it was measured
    // on the PLAIN text, before the page reader ran. Over the limit, the
    // formatting goes first — plain text and these pictures fit by
    // construction, as they did before words kept their formatting — and
    // every page is named as unformatted. Added 2026-11-15 (review round 1
    // follow-up): without it, a PDF whose pictures fit on main lost them all
    // here to its own formatting.
    scan = {
      ...scan,
      pages: scan.pages.map((p) => ({ ...p, textUnread: true as const })),
    };
    doc = docxDocumentOf(flow, scan, {
      ...dropped,
      ...(tablesForSize > 0 ? { tables: false } : {}),
    });
    ({ bytes: output, plan } = await write(doc));
  }
  if (
    maxOutput !== undefined &&
    output.byteLength > maxOutput &&
    plan.pictures > 0
  ) {
    // The budget is a bound, so this should not happen; if the file comes
    // out over the limit anyway (a rebuilt copy's text is longer, say), the
    // document goes out with its text and no picture, every one counted —
    // what this engine delivered before it carried pictures, never a
    // refusal of the text.
    scan = withoutPictures(scan);
    doc = docxDocumentOf(flow, scan, {
      ...dropped,
      ...(tablesForSize > 0 ? { tables: false } : {}),
    });
    ({ bytes: output, plan } = await write(doc));
  }
  return {
    flow,
    scan,
    doc,
    output,
    plan,
    placementForSize,
    typefacesForSize,
    tablesForSize,
  };
}

/**
 * The DOCX, since 2026-10-17: every page's paragraphs in poppler's reading
 * order (`../pdf-text/flow`), as before, and every raster picture the page
 * reader finds (`./page-scan`, pictures only) placed among them
 * (`./docx-layout`) at the size the page shows it, fitted to the text area.
 * Until then Word wrote the text alone, and the owner's 33-page tutorial came
 * back with none of its 37 pictures.
 *
 * A PDF with no selectable text at all is still refused (`no_text`, pointing
 * to OCR PDF), though its pages are pictures it could now carry: a Word
 * document of page pictures has nothing in it to edit, and it would arrive
 * under "Your DOCX file is ready." OCR PDF first gives the words AND keeps
 * the scan, which then comes through as a picture. A page without text in a
 * PDF that has some carries its pictures, and the result names it.
 *
 * NEVER REFUSED FOR ITS PICTURES (the review of 2026-10-17). The output
 * limit, the document's decode budget, the scan's deadline and the picture
 * count ({@link MAX_DOCX_PICTURES}) are each a place to stop carrying
 * pictures: the text is all there, the pictures that fit are, and the rest
 * are counted by page (`picturesOverBudget`). Until then a 68.9 MB photo
 * PDF was refused as too large, a 350-page colour scan as having pictures
 * too large in total, and a slow one timed out three times — where the
 * text-only engine of the week before had converted all of them.
 */
async function renderWord(
  input: Uint8Array,
  extractFlow: PdfFlowExtractor,
  scanPages: PdfPageScanner,
  deps: PdfOfficeExportDeps,
): Promise<Rendered | Failure | null> {
  let extracted = await extractFlow(input);
  let flow = wordsAlone(extracted);
  const hasText = (f: PdfFlowText) =>
    f.pages.some((page) => flowPageText(page).trim().length > 0);
  if (!hasText(flow)) return null;
  const write = deps.writeDocx ?? docxPackage;
  const maxOutput = deps.limits?.maxOutputBytes;
  // The pictures get what the text leaves of the output limit — the text
  // alone, written, is the measure — and every picture is charged its XML
  // and zip entries besides its media, so the budget bounds the FILE.
  //
  // Measured on the text as main wrote it, its tables as tabbed rows
  // (review round 2, 2026-11-15): with the Word tables in it, a table's
  // bytes came out of the pictures' budget, and a picture main delivered
  // was left out while the tables stayed. Tables that then do not fit go
  // first, below.
  const textOnly =
    maxOutput === undefined
      ? 0
      : (await write(docxDocumentOf(flow, NO_PAGES, { tables: false }))).bytes
          .byteLength;
  const scanned = await scanOrRebuild(input, scanPages, deps, {
    ...scanOptions(deps),
    picturesOnly: true,
    maxPictures: deps.limits?.maxPictures ?? MAX_DOCX_PICTURES,
    pictureOverheadBytes: DOCX_PICTURE_OVERHEAD_BYTES,
    ...(maxOutput !== undefined
      ? { maxMediaBytes: Math.max(0, maxOutput - textOnly) }
      : {}),
    ...(deps.limits?.decodeBudgetBytes !== undefined
      ? { documentDecodeBudgetBytes: deps.limits.decodeBudgetBytes }
      : {}),
  });
  if ("ok" in scanned) return scanned;
  let { scan } = scanned;
  const { rebuilt } = scanned;
  // The rebuilt copy is what the pictures came from, so the text does too.
  if (rebuilt) {
    extracted = await extractFlow(rebuilt);
    flow = wordsAlone(extracted);
  }
  // The tables the pages draw (2026-12-27): the words are put in their cells
  // only now, since the lines come from the page reader.
  const drawn = await wordWithDrawnTables(extracted, scan, write, maxOutput);
  // Nothing below asks again.
  extracted = flow;
  let made = "written" in drawn ? drawn.written : null;
  if (!made) {
    made = await wordOfWords(flow, scan, write, maxOutput);
    if ("tooLarge" in drawn)
      made.tablesForSize = Math.max(
        made.tablesForSize,
        drawn.tooLarge - (made.doc.tables?.written ?? 0),
      );
    const refused = await undeliverableDocx(
      made.output,
      made.plan,
      writtenPageTexts(made.doc, made.flow),
    );
    if (refused) return refused;
  }
  const { doc, output, placementForSize, typefacesForSize, tablesForSize } =
    made;
  ({ flow, scan } = made);
  const pageCount = doc.pages.length;
  // The same per-page text the DOCX is written from — measured, not
  // re-extracted, so the coverage notice cannot name a different page.
  const pageTexts = flow.pages.map((page) => ({
    pageNumber: page.pageNumber,
    text: flowPageText(page),
  }));
  const withText = new Set(
    pageTexts.filter((p) => p.text.trim()).map((p) => p.pageNumber),
  );
  const asPictures = scan.pages
    .filter((p) => !withText.has(p.pageNumber) && scannedPictures(p).length > 0)
    .map((p) => p.pageNumber);
  const lost = losses(scan);
  // Pages with ANY word written in Word's default style
  // (`./docx-run-style`): the page reader did not read their text, they
  // were over the per-page word cap, the words are an OCR layer, or the
  // matcher could not tell a word's style for certain. A scan that THREW is
  // a failure of the job, above, never counted here.
  //
  // CHANGED 2026-11-15 (review round 1): until then a page was named only
  // when NO word on it matched, so an OCR'd page with one visible Bates
  // stamp came through with its recognised words plain and unnamed, while
  // the FAQ said the note names the pages with OCR text.
  const formatting = doc.formatting?.pages ?? [];
  const unformatted = formatting
    .filter(
      (p) =>
        withText.has(p.pageNumber) &&
        (p.textUnread || p.capped || p.matched < p.total),
    )
    .map((p) => p.pageNumber);
  const unmatchedWords = formatting.reduce(
    (n, p) => n + (p.total - p.matched),
    0,
  );
  // Seen to be empty, as PowerPoint's `emptySlideCount` is: no text, no
  // picture carried, none lost, none left out, none the reader may have
  // missed. Until the review of 2026-10-17 the notice SUBTRACTED (pages
  // without text, less picture pages) and called a page whose picture was
  // lost "no selectable text and no picture".
  const empty = scan.pages
    .filter(
      (p) =>
        !withText.has(p.pageNumber) &&
        scannedPictures(p).length === 0 &&
        lostOn(p) === 0 &&
        !p.picturesUnverified,
    )
    .map((p) => p.pageNumber);
  return {
    output,
    filenameExt: "docx",
    contentType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    pageCount,
    characterCount: pageTexts.reduce((n, page) => n + page.text.length, 0),
    coverage: buildOfficeExportResultMeta({
      ...measureOfficeExportPages(pageCount, pageTexts),
      picturePageCount: asPictures.length,
      pagesAsPictures: asPictures,
      picturesNotCarried: lost.picturesNotCarried,
      picturesTooLarge: lost.picturesTooLarge,
      picturesOverBudget: scan.pages.reduce(
        (n, p) => n + (p.picturesOverBudget ?? 0),
        0,
      ),
      pagesMissingPictures: lost.pagesMissingPictures,
      emptyPageCount: empty.length,
      pagesEmpty: empty,
      ...(doc.formatting
        ? {
            formattingMissingPageCount: unformatted.length,
            pagesWithoutFormatting: unformatted,
            unmatchedWords,
          }
        : {}),
      tablesAsTextForSize: tablesForSize,
      ...(typefacesForSize ? { typefacesDroppedForSize: true as const } : {}),
      ...(placementForSize ? { placementDroppedForSize: true as const } : {}),
      ...(rebuilt ? { repairedBeforeConversion: true as const } : {}),
    }),
  };
}

/** What a deck is counted for before it is delivered. */
const DECK_PARTS = [
  "slides",
  "pictures",
  "links",
  "shapes",
  "connectors",
  "backgrounds",
] as const;
type DeckPart = (typeof DECK_PARTS)[number];

/**
 * The deck, inspected before anyone downloads it.
 *
 * Every deck this tool shipped until 2026-09-27 was refused by PowerPoint, and
 * both checks that passed it ran somewhere other than here: a unit test on
 * `main` and a deployment proof after the fact. This runs `./pptx-inspect` —
 * the same inspector the worker's start-up probe runs, which needs nothing the
 * image lacks — over the bytes about to be delivered, and requires one slide
 * per page and every picture the deck was planned with (each one a `p:pic`
 * whose blip resolves to an image part), since 2026-12-23 every link, and since
 * 2026-12-26 every drawn shape, line and background. A pass is necessary, not
 * sufficient: PowerPoint itself is the only instrument for "it opens"
 * (`scripts/prove-pptx-opens.ts`).
 */
async function undeliverablePptx(
  output: Uint8Array,
  planned: Record<DeckPart, number>,
): Promise<Failure | null> {
  const { problems, counts } = await inspectPptxPackage(output);
  const short = DECK_PARTS.find((part) => counts[part] !== planned[part]);
  if (problems.length === 0 && !short) return null;
  const failed = [...new Set(problems.map((p) => p.check))];
  return {
    ok: false,
    kind: "incomplete_output",
    message: `The PowerPoint file came out incomplete, so it was not delivered. This is a fault in pdf.xyz, not in your PDF. (${
      failed.length > 0
        ? `failed: ${failed.slice(0, 4).join(", ")}`
        : `${counts[short!]} of ${planned[short!]} ${short}`
    })`,
  };
}

async function renderExcel(
  input: Uint8Array,
  extract: PdfSheetsExtractor,
  options: PdfToExcelRenderOptions,
): Promise<Rendered | null> {
  const extracted = await extract(input);
  if (!extracted.hasText || extracted.text.trim().length === 0) return null;
  return {
    pageCount: extracted.pageCount,
    characterCount: extracted.characterCount,
    coverage: measureOfficeExportPages(extracted.pageCount, extracted.pages),
    output: await xlsx(extracted.pages, options),
    filenameExt: "xlsx",
    contentType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  };
}

/**
 * Which slides carry their page without words: no text was found on the page,
 * and something was drawn on it, as pictures or (since 2026-12-26) as shapes.
 * A page of nothing but boxes is still one to name. Measured from the scan the deck was
 * written from, never re-extracted.
 */
function picturePages(scan: PdfPageScan): number[] {
  return scan.pages
    .filter(
      (page) =>
        page.items.length > 0 && page.items.every((i) => i.kind !== "text"),
    )
    .map((page) => page.pageNumber);
}

/**
 * What the slides do NOT carry that their pages paint, and which slides are
 * empty because their page is — from the same scan the deck was written
 * from. Until 2026-10-11 a picture the scan could not carry (too large for
 * the worker's memory, or undecodable) left no trace: its page read as
 * having "nothing on it", a sentence the panel said about a page that held a
 * full-page scan.
 */
/** Pictures page `p` paints that are not in the file, for any reason. */
function lostOn(p: PdfPageScan["pages"][number]): number {
  return p.picturesTooLarge + p.picturesUndecoded + (p.picturesOverBudget ?? 0);
}

function losses(scan: PdfPageScan) {
  const lost = lostOn;
  const missing = scan.pages.filter((p) => lost(p) > 0);
  const flattened = scan.pages.filter((p) => p.flattened);
  return {
    picturesNotCarried: scan.pages.reduce((n, p) => n + lost(p), 0),
    picturesTooLarge: scan.pages.reduce((n, p) => n + p.picturesTooLarge, 0),
    pagesMissingPictures: missing.map((p) => p.pageNumber),
    // Never a page pdf.js may have removed a picture from unseen
    // (`picturesUnverified`): "nothing on it" is a claim the scan must have
    // seen, and until 2026-10-11 it was said of a page holding a full-page
    // scan.
    emptySlideCount: scan.pages.filter(
      (p) => p.items.length === 0 && lost(p) === 0 && !p.picturesUnverified,
    ).length,
    flattenedPageCount: flattened.length,
    pagesFlattened: flattened.map((p) => p.pageNumber),
  };
}

/**
 * The PPTX, since 2026-10-10: every page read by `./page-scan` and laid out
 * by `./deck-from-scan` — pictures where the page paints them, text in boxes
 * at its position, the rest of the ink as transparent pictures, in paint
 * order. pdftotext still runs FIRST: a locked or damaged PDF is refused, and
 * classified, exactly as Word and Excel refuse it. A PDF with no text at all
 * is NOT refused here, unlike those two: its slides carry its pages as
 * pictures, and the result says which pages hold no editable text.
 */
async function renderPowerPoint(
  input: Uint8Array,
  extract: PdfTextExtractor,
  scanPages: PdfPageScanner,
  deps: PdfOfficeExportDeps,
): Promise<Rendered | Failure> {
  await extract(input);
  // A file the page reader cannot read ahead is rebuilt first, the way
  // Repair PDF does, and the rebuilt copy scanned — bounded, like any other.
  // With nothing to rebuild it, or a rebuild the reader still cannot read,
  // it is refused: never scanned without a bound.
  const scanned = await scanOrRebuild(
    input,
    scanPages,
    deps,
    scanOptions(deps),
  );
  if ("ok" in scanned) return scanned;
  const { scan } = scanned;
  const repaired = scanned.rebuilt !== null;
  const deck = deckFromScan(scan);
  const output = await (deps.writePptx ?? pptxPackage)(deck);
  const shapes = deck.slides.flatMap((slide) => slide.shapes);
  const drawn = shapes.flatMap((s) => (s.kind === "drawing" ? [s] : []));
  const refused = await undeliverablePptx(output, {
    slides: scan.pageCount,
    pictures: shapes.filter((s) => s.kind === "picture").length,
    shapes: drawn.filter((s) => s.geom !== "line").length,
    connectors: drawn.filter((s) => s.geom === "line").length,
    backgrounds: deck.slides.filter((s) => s.background).length,
    links: shapes.reduce(
      (n, s) =>
        n +
        (s.kind === "link"
          ? 1
          : s.kind === "text"
            ? s.paragraphs.flat().filter((run) => run.href).length
            : 0),
      0,
    ),
  });
  if (refused) return refused;
  const pageTexts = scan.pages.map((page) => ({
    pageNumber: page.pageNumber,
    text: scannedPageText(page),
  }));
  const asPictures = picturePages(scan);
  return {
    pageCount: scan.pageCount,
    characterCount: pageTexts.reduce(
      (n, page) => n + page.text.replace(/\n/g, "").length,
      0,
    ),
    coverage: buildOfficeExportResultMeta({
      ...measureOfficeExportPages(scan.pageCount, pageTexts),
      picturePageCount: asPictures.length,
      pagesAsPictures: asPictures,
      ...losses(scan),
      ...(repaired ? { repairedBeforeConversion: true } : {}),
    }),
    output,
    filenameExt: "pptx",
    contentType:
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  };
}

/**
 * The deps with every call that starts a child process (pdftotext, qpdf's
 * rebuild) bound to the attempt's signal, so no render path below has to
 * remember to pass it. The page reader (`scanPages`) is pdf.js on this
 * thread and starts no child: its deadline is asked between pages, so what
 * ends it inside a page is that the daemon runs this whole engine in a
 * process it can kill (`../isolate/runner`).
 */
function boundToAttempt(
  deps: PdfOfficeExportDeps,
  signal: AbortSignal | undefined,
): PdfOfficeExportDeps {
  if (!signal) return deps;
  const run: RunControl = { signal };
  const { extract, extractSheets, extractFlow, repairPdf } = deps;
  return {
    ...deps,
    ...(extract ? { extract: (bytes) => extract(bytes, run) } : {}),
    ...(extractSheets
      ? { extractSheets: (bytes) => extractSheets(bytes, run) }
      : {}),
    ...(extractFlow ? { extractFlow: (bytes) => extractFlow(bytes, run) } : {}),
    ...(repairPdf
      ? {
          // The attempt's signal, and the scan deadline's when the engine
          // passes one (`repairWithin`): either kills qpdf.
          repairPdf: (bytes, control) =>
            repairPdf(bytes, { signal: anySignal(signal, control?.signal) }),
        }
      : {}),
  };
}

export async function runPdfOfficeExport(
  tool: PdfOfficeExportTool,
  input: Uint8Array,
  unbound: PdfOfficeExportDeps,
  /** The attempt's abort signal, passed to every child process the export starts. */
  signal?: AbortSignal,
  /** PDF to Excel's options; ignored by Word and PowerPoint. */
  excel: PdfToExcelRenderOptions = {},
): Promise<PdfOfficeExportRun> {
  const deps = boundToAttempt(unbound, signal);
  const { extract, extractFlow, scanPages } = deps;
  if (
    tool === PDF_TO_WORD_TOOL
      ? !extractFlow || !scanPages
      : !extract || (tool === PDF_TO_POWERPOINT_TOOL && !scanPages)
  )
    return UNSUPPORTED;
  const tooLarge = officeInputTooLarge(input, deps.limits?.maxInputBytes);
  if (tooLarge) return tooLarge;
  try {
    const rendered =
      tool === PDF_TO_WORD_TOOL
        ? await renderWord(input, extractFlow!, scanPages!, deps)
        : tool === PDF_TO_EXCEL_TOOL
          ? await renderExcel(input, deps.extractSheets ?? extract!, excel)
          : await renderPowerPoint(input, extract!, scanPages!, deps);
    if (!rendered) return NO_TEXT;
    if ("ok" in rendered) return rendered;
    const maxOutput = deps.limits?.maxOutputBytes;
    if (maxOutput !== undefined && rendered.output.byteLength > maxOutput)
      // Deterministic: the same PDF renders the same file on every attempt,
      // so this was a retryable `failed` that could only fail again.
      return {
        ok: false,
        kind: "too_large",
        limitBytes: maxOutput,
        message: "The exported Office file exceeds the worker size limit.",
      };
    return {
      ok: true,
      output: rendered.output,
      filenameExt: rendered.filenameExt,
      contentType: rendered.contentType,
      meta: {
        engine:
          tool === PDF_TO_POWERPOINT_TOOL
            ? PDF_TO_POWERPOINT_ENGINE
            : tool === PDF_TO_WORD_TOOL
              ? PDF_TO_WORD_ENGINE
              : PDF_OFFICE_EXPORT_ENGINE,
        tool,
        pageCount: rendered.pageCount,
        inputBytes: input.byteLength,
        outputBytes: rendered.output.byteLength,
        characterCount: rendered.characterCount,
      },
      coverage: rendered.coverage,
    };
  } catch (error) {
    rethrowIfAttemptAbort(error);
    if (error instanceof PageScanTooLargeError)
      return {
        ok: false,
        kind: "too_large",
        limitBytes: error.limitBytes,
        message: "The exported Office file exceeds the worker size limit.",
      };
    if (error instanceof PageScanDecodeBudgetError)
      return {
        ok: false,
        kind: "too_large",
        limitBytes: error.limitBytes,
        message:
          "This PDF's pictures are too large in total for the worker to convert. Split it into smaller PDFs, or compress its images, then try again.",
      };
    // pdftotext ended by its own limit is the same verdict as the page scan
    // past its own: the same bytes would take as long again. PowerPoint said
    // so since 2026-11-29; Word and Excel retried it until 2026-12-23.
    if (error instanceof PageScanTimeoutError || isPdfTextTimeout(error))
      return OFFICE_TIMEOUT;
    return classifyFailure(error, input, deps);
  }
}
