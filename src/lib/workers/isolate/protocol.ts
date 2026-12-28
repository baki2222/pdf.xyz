/**
 * What the worker daemon and the process that reads a visitor's PDF say to
 * each other (`./runner`, `./child-main`): one JSON line each way on file
 * descriptor 3, and the bytes as files in the attempt's private folder.
 *
 * WHAT CANNOT BE SAID, on purpose: there is no field for a password or for
 * the job's option bag, and a type that cannot carry one cannot leak one.
 * Where a password decides something, the child reads the file and the
 * daemon tries the password (`read-encryption`). A throw is reported
 * without its message, which could quote the document.
 *
 * THE WORDS THAT ARE SAID, because they are written into the PDF: the names
 * and labels of the boxes a signature request adds, the title, author,
 * subject and keywords the uploaded PDF carried, a book's title, author,
 * subject and contents, and the title of a translated PDF, which is the
 * uploaded file's name. SVG to PDF writes that title too. PDF to SVG names its
 * files after the upload, and is told the pages as they were typed. Each has its own typed field below. Coming back,
 * {@link Refused} is a sentence an engine wrote for the visitor.
 *
 * The parent treats every line as untrusted: a child that is misbehaving is
 * exactly the one whose words matter.
 */
import type { JoinBook } from "../epub/engine";
import type { CarriedDocInfo } from "../pdf-archive/docinfo";
import type { PdfAExpectedId } from "../pdf-archive/pdfa-markers";
import type { PdfOfficeExportTool } from "../pdf-office-export/engine";
import type { PdfToSvgRequest } from "../pdf-to-svg/engine";
import type { PlacedField } from "../request-signatures/engine";
import type { JoinDrawings } from "../svg-to-pdf/join";
import type { TranslationStamp } from "../translate/pdf-render";
import type { Preload } from "./limits";

export const PROTOCOL_VERSION = 1;

/** The files of a job, inside the folder the parent made for it. */
export const inputFile = (n: number) =>
  n === 0 ? "input.pdf" : `input-${n}.pdf`;
export const OUTPUT_FILE = "output.bin";

/**
 * The longest line the parent sends. A book's contents may be thousands of
 * lines of text; more than this is not a book's, and the job fails instead.
 */
export const MAX_JOB_LINE_BYTES = 8 * 1024 * 1024;

/** An engine's own refusal, in the words it has for the visitor. */
export interface Refused {
  refused: string;
}

/** Everything the child can be asked to do. */
export type IsolatedRequest =
  | {
      task: "office-export";
      args: { tool: PdfOfficeExportTool; sheetPerPage: boolean };
    }
  | { task: "table-extract"; args: { combine: boolean; statement: boolean } }
  /** The pages as they were typed, and what the files are called. */
  | { task: "pdf-to-svg"; args: PdfToSvgRequest }
  /** OCR's Redo pre-pass (`../strip-invisible-text`). */
  | { task: "strip-invisible-text"; args: Record<string, never> }
  /** Input 0 is Tesseract's page of words, input 1 a JPG or PNG. */
  | { task: "picture-under-words"; args: Record<string, never> }
  | { task: "count-pages"; args: { maxBytes: number } }
  | { task: "opens-without-password"; args: Record<string, never> }
  /** The encryption dictionary's own values; never a password. */
  | { task: "read-encryption"; args: Record<string, never> }
  /** Compress PDF's Lossless. */
  | { task: "lossless-repack"; args: Record<string, never> }
  /** Compress PDF's checks of input 0; input 1 is the original, when sent. */
  | {
      task: "compress-check";
      args: { colour: boolean; maxBytes: number; original: boolean };
    }
  | { task: "signature-inspect"; args: Record<string, never> }
  | { task: "signature-place"; args: { fields: PlacedField[] } }
  | { task: "pdfa-read-info"; args: Record<string, never> }
  | {
      task: "pdfa-write-info";
      args: { info: CarriedDocInfo; expected: PdfAExpectedId | null };
    }
  | { task: "pdfa-markers"; args: { expected: PdfAExpectedId } }
  /** Input 0 is the original, input 1 what Ghostscript made of it. */
  | { task: "restore-letters"; args: Record<string, never> }
  /** What Ghostscript needs to see a picture (`../page-pictures`). */
  | { task: "repair-pictures"; args: Record<string, never> }
  /** Every input is a chapter, in the book's order. */
  | { task: "epub-join"; args: { book: JoinBook; chapters: number } }
  /** Every input is one printed drawing, in the order of the files. */
  | { task: "svg-join"; args: JoinDrawings }
  | { task: "translate-stamp"; args: { stamp: TranslationStamp } }
  /** The start-up proof: a loop that never yields. */
  | { task: "probe-spin"; args: Record<string, never> }
  /** The start-up proof: the child's pid and the NAMES in its environment. */
  | { task: "probe-env"; args: Record<string, never> };

export type IsolatedTask = IsolatedRequest["task"];

/** What the child of `request` should have loaded: a head start, no more. */
export function preloadFor(request: IsolatedRequest): Preload {
  return request.task === "office-export" &&
    request.args.tool !== "pdf-to-excel"
    ? "pdfjs"
    : "pdf-lib";
}

/** The one line the parent sends. */
export type JobLine = IsolatedRequest & {
  v: typeof PROTOCOL_VERSION;
  dir: string;
};

/** What the child may send back, parsed. */
export type ChildLine =
  | { type: "ready" }
  | { type: "result"; value: unknown; outputBytes: number | null }
  | { type: "threw" };

/** One line from the child, or null when it is not one a child may send. */
export function parseChildLine(line: string): ChildLine | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const { v, type, value, outputBytes } = parsed as Record<string, unknown>;
  if (v !== PROTOCOL_VERSION) return null;
  if (type === "ready" || type === "threw") return { type };
  if (type !== "result") return null;
  if (outputBytes === null) return { type, value, outputBytes };
  return typeof outputBytes === "number" &&
    Number.isSafeInteger(outputBytes) &&
    outputBytes >= 0
    ? { type, value, outputBytes }
    : null;
}
