import { looksLikePdf } from "../compression/engine";
import { describeByteCeiling } from "../engine-file-ceilings";
import {
  isEncryptedOdf,
  isEncryptedOoxml,
  LibreOfficeRunError,
} from "./errors";
import { officeContentRefusal, SIGNED_OFFICE_INPUTS } from "./input-content";
import {
  rethrowIfAttemptAbort,
  signalOption,
  type RunControl,
} from "../attempt-abort";
import { ReadStoppedError } from "../isolate/stopped";
import type { PdfArchiveDeps } from "../pdf-archive/engine";
import { DOCUMENT_WORDS } from "./document-words";
import {
  FIT_COLUMNS_TO_WIDTH_LABEL,
  ORIENTATION_LABEL,
  acceptsPageSetup,
  needsPageSetup,
  type SheetLayout,
} from "./sheet-layout";
import {
  CSV_IMPORT_CSV_ONLY_MESSAGE,
  acceptsCsvImport,
  choosesCsvImport,
  type CsvImportChoice,
} from "./csv-import";
import { needsSlideExport, type SlideExport } from "./slide-export";
import type { WordPdfType } from "./word-export";
import { isEncryptedDoc } from "./doc-lock";
import {
  EXCEL_TO_PDF_TOOL,
  POWERPOINT_TO_PDF_TOOL,
  WORD_TO_PDF_TOOL,
  type OfficeToPdfTool,
} from "./tools";

export {
  EXCEL_TO_PDF_TOOL,
  OFFICE_TO_PDF_TOOLS,
  POWERPOINT_TO_PDF_TOOL,
  WORD_TO_PDF_TOOL,
  type OfficeToPdfTool,
} from "./tools";
export const OFFICE_TO_PDF_ENGINE = "libreoffice" as const;

export interface LibreOfficePdfRunner {
  convertToPdf(
    input: Uint8Array,
    filename: string,
    run?: OfficeRunControl,
    /** Excel to PDF's page layout; absent is LibreOffice's plain export. */
    layout?: SheetLayout,
    /** A .csv's delimiter and character set (`./csv-import`); absent is Auto. */
    csv?: CsvImportChoice,
    /** PowerPoint's notes and hidden slides (`./slide-export`); absent is the default. */
    slides?: SlideExport,
    /** Word's PDF type (`./word-export`); absent is the plain export. */
    wordPdfType?: WordPdfType,
  ): Promise<Uint8Array>;
  /**
   * Save a .csv, .xls or .ods as .xlsx, so Excel to PDF can write its page
   * setup (audit wave 2 excel-to-pdf#1). Absent on a runner built before
   * it, and the engine then refuses page setup on such a file, as before.
   */
  convertToXlsx?(
    input: Uint8Array,
    filename: string,
    run?: OfficeRunControl,
    csv?: CsvImportChoice,
  ): Promise<Uint8Array>;
}

/**
 * A run's controls, plus the time limit it SHARES with the job's other
 * soffice starts (review of excel-to-pdf#1, 2026-11-28). The via-.xlsx path
 * starts soffice twice; both carry the same `timeLimit` object, the runner
 * stamps the first start's time on it, and every start gets only what is
 * left of the one limit, so the job never runs past it.
 */
export interface OfficeRunControl extends RunControl {
  timeLimit?: { startedAt?: number };
}

export interface OfficeConversionDeps {
  libreoffice?: LibreOfficePdfRunner;
  validate?: (bytes: Uint8Array) => boolean | Promise<boolean>;
  /** Reads the PDF/A declaration (defaults to `inspectPdfAMarkers`, here). */
  inspectOutput?: PdfArchiveDeps["inspectOutput"];
  limits?: { maxInputBytes?: number; maxOutputBytes?: number };
}

export interface OfficeConversionResultMeta {
  engine: typeof OFFICE_TO_PDF_ENGINE;
  tool: OfficeToPdfTool;
  inputBytes: number;
  outputBytes: number;
}

export type OfficeConversionRun =
  | { ok: true; output: Uint8Array; meta: OfficeConversionResultMeta }
  | { ok: false; kind: "unsupported"; message: string }
  | { ok: false; kind: "invalid_input"; message: string }
  | { ok: false; kind: "too_large"; limitBytes: number; message: string }
  /**
   * Word to PDF was asked for PDF/A and LibreOffice's PDF does not declare it.
   * Final: the same document gives the same file.
   */
  | { ok: false; kind: "not_pdfa"; message: string }
  /** Needs a password to open: an encrypted OOXML or OpenDocument package, or a locked .doc. Final. */
  | { ok: false; kind: "password_protected"; message: string }
  /** LibreOffice could not load it, or wrote no usable PDF. Final. */
  | { ok: false; kind: "unreadable"; message: string }
  /** Hit the conversion timeout. Final: the same bytes time out again. */
  | { ok: false; kind: "timeout"; message: string }
  /** A run that did not finish for reasons outside the document. Retryable. */
  | { ok: false; kind: "failed"; message: string };

/**
 * What each tool's users call the file and the program that saves it. Lives in
 * the leaf `./tools` so the browser panel's drop zone says the same noun the
 * refusals do; re-exported here for the pages that already import it.
 */
export { DOCUMENT_WORDS } from "./document-words";

/**
 * Where an OpenDocument file's password comes off: LibreOffice saves a copy
 * without one from Save As. Exported for the pages that quote the refusal.
 */
export const ODF_PASSWORD_REMOVAL = {
  app: "LibreOffice",
  steps: "File > Save As, saving a copy without its password",
} as const;

/**
 * The extensions each tool passes to LibreOffice. Exported for the tests that
 * hold it equal to the catalogue's `accept` row and walk it for the content
 * check. OpenDocument and RTF joined on 2026-11-04.
 */
export const OFFICE_INPUT_EXTENSIONS: Record<
  OfficeToPdfTool,
  readonly string[]
> = {
  [WORD_TO_PDF_TOOL]: ["docx", "doc", "odt", "rtf"],
  [EXCEL_TO_PDF_TOOL]: ["xlsx", "xls", "csv", "ods"],
  // PowerPoint Show and template files since 2026-11-29 (audit wave 2
  // powerpoint-to-pdf#2): LibreOffice opens them with the same import.
  [POWERPOINT_TO_PDF_TOOL]: [
    "pptx",
    "ppt",
    "odp",
    "ppsx",
    "potx",
    "pps",
    "pot",
  ],
};

/**
 * The words of the "could not be converted" advice, by the INPUT's extension.
 *
 * Until 2026-11-06 (audit #40) the advice was DOCUMENT_WORDS[tool] for every
 * input, so a damaged .odt or .rtf was told to open it in Word and "save it
 * again as .docx", an .ods to use Excel and .xlsx, an .odp PowerPoint and
 * .pptx. The extensions whose bytes say the file is NOT a Microsoft format —
 * the content-checked ones, `SIGNED_OFFICE_INPUTS` — now get their own: an
 * OpenDocument file goes back to LibreOffice (or the app that saved it) as
 * its own type, with the password route `ODF_PASSWORD_REMOVAL` names; an RTF
 * or CSV file, which cannot carry a password, back to the app that saved it.
 * Any other Microsoft format, legacy or current, keeps the tool's words.
 */
function resaveAdvice(tool: OfficeToPdfTool, ext: string): string {
  const signed = SIGNED_OFFICE_INPUTS[ext];
  // Plain-text formats carry no password, so no password route is offered:
  // RTF (content-checked) and CSV (not, so not in SIGNED_OFFICE_INPUTS — it
  // was told to "remove the password in Excel" until 2026-11-06).
  if (signed?.format === "RTF" || ext === "csv")
    return `Open it in the app that saved it, save it again as .${ext}, and retry.`;
  if (signed)
    return `If it is password-protected, open it in ${ODF_PASSWORD_REMOVAL.app} (or the app that saved it) and choose ${ODF_PASSWORD_REMOVAL.steps}; otherwise open it there, save it again as .${ext}, and retry.`;
  const words = DOCUMENT_WORDS[tool];
  return `If it is password-protected, remove the password in ${words.app} and try again; otherwise open it in ${words.app}, save it again as ${words.ext}, and retry.`;
}

function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot > 0 ? filename.slice(dot + 1).toLowerCase() : "";
}

export function supportsOfficeInput(
  tool: OfficeToPdfTool,
  filename: string,
): boolean {
  return OFFICE_INPUT_EXTENSIONS[tool].includes(extensionOf(filename));
}

export async function runOfficeToPdf(
  tool: OfficeToPdfTool,
  input: Uint8Array,
  filename: string,
  deps: OfficeConversionDeps,
  /** The attempt's abort signal, passed to LibreOffice. */
  signal?: AbortSignal,
  /** Excel to PDF's page layout (`./sheet-layout`); ignored by the others. */
  layout?: SheetLayout,
  /** Excel to PDF's CSV choices (`./csv-import`); ignored by the others. */
  csv?: CsvImportChoice,
  /** PowerPoint to PDF's notes and hidden slides (`./slide-export`); ignored by the others. */
  slides?: SlideExport,
  /** Word to PDF's PDF type (`./word-export`); ignored by the others. */
  wordPdfType?: WordPdfType | null,
): Promise<OfficeConversionRun> {
  if (!supportsOfficeInput(tool, filename)) {
    return {
      ok: false,
      kind: "invalid_input",
      message:
        "The uploaded file type does not match this Office conversion tool.",
    };
  }
  // Before LibreOffice, which converts by CONTENT: a spreadsheet named .odt
  // would otherwise come back from Word to PDF as a laid-out spreadsheet.
  const mismatch = officeContentRefusal(extensionOf(filename), input);
  if (mismatch !== null)
    return { ok: false, kind: "invalid_input", message: mismatch };
  if (!deps.libreoffice) {
    return {
      ok: false,
      kind: "unsupported",
      message:
        "Office to PDF conversion requires the native LibreOffice engine, which is not installed in this environment.",
    };
  }
  const maxInput = deps.limits?.maxInputBytes;
  if (maxInput !== undefined && input.byteLength > maxInput) {
    return {
      ok: false,
      kind: "too_large",
      limitBytes: maxInput,
      // The number, not just the fact: the page stated one before the upload,
      // and a refusal that cannot be compared with it reads as a broken tool.
      message: `This document is larger than ${describeByteCeiling(maxInput)}, the most Office to PDF converts per file.`,
    };
  }
  const words = DOCUMENT_WORDS[tool];
  // Checked before LibreOffice runs: a locked package cannot convert, and
  // soffice's answer to one is an empty exit that says nothing about why.
  // A locked legacy .doc says so in its own header (word-to-pdf#8).
  if (
    isEncryptedOoxml(input) ||
    (tool === WORD_TO_PDF_TOOL && isEncryptedDoc(input))
  ) {
    return {
      ok: false,
      kind: "password_protected",
      message: `This ${words.noun} is password-protected. Remove the password in ${words.app} (${words.protect}), save it, and try again.`,
    };
  }
  // A locked OpenDocument file is still a readable ZIP with its own type
  // first, so the content check passes it; soffice then exits 0 with no PDF.
  if (isEncryptedOdf(input)) {
    return {
      ok: false,
      kind: "password_protected",
      message: `This ${words.noun} is password-protected. Open it in ${ODF_PASSWORD_REMOVAL.app} (or the app that saved it), choose ${ODF_PASSWORD_REMOVAL.steps}, and convert the copy.`,
    };
  }
  const unreadable: OfficeConversionRun = {
    ok: false,
    kind: "unreadable",
    message: `This ${words.noun} could not be converted. ${resaveAdvice(tool, extensionOf(filename))}`,
  };
  // A delimiter or character set is a .csv's alone. Refused, never ignored,
  // on any other file, before anything is rewritten or converted.
  const csvChosen = tool === EXCEL_TO_PDF_TOOL && choosesCsvImport(csv);
  if (csvChosen && !acceptsCsvImport(filename))
    return {
      ok: false,
      kind: "invalid_input",
      message: CSV_IMPORT_CSV_ONLY_MESSAGE,
    };
  const pageSetup =
    tool === EXCEL_TO_PDF_TOOL && layout && needsPageSetup(layout)
      ? layout
      : null;
  // Audit wave 2 excel-to-pdf#1: a .csv, .xls or .ods is saved as .xlsx by
  // LibreOffice first, and that .xlsx is rewritten and converted. A runner
  // without that step (built before it) refuses, as every file but .xlsx
  // was refused until then.
  const viaXlsx = pageSetup !== null && !acceptsPageSetup(filename);
  const libreoffice = deps.libreoffice;
  if (
    viaXlsx &&
    !(acceptsPageSetup(filename, true) && libreoffice.convertToXlsx)
  )
    return {
      ok: false,
      kind: "invalid_input",
      message: `${ORIENTATION_LABEL} and ${FIT_COLUMNS_TO_WIDTH_LABEL} work on .xlsx files only, so this file was not converted. Convert it without them.`,
    };
  let output: Uint8Array;
  try {
    let source = input;
    let name = filename;
    let csvForPdf = csvChosen;
    // The two starts of the via-.xlsx path share one time limit.
    const run: OfficeRunControl = viaXlsx
      ? { ...signalOption(signal), timeLimit: {} }
      : signalOption(signal);
    if (pageSetup) {
      if (viaXlsx) {
        // A .csv's choices are read HERE, where the CSV is opened; the
        // .xlsx it becomes needs none.
        source = await libreoffice.convertToXlsx!(
          input,
          filename,
          run,
          csvChosen ? csv : undefined,
        );
        name = `${filename.slice(0, filename.lastIndexOf("."))}.xlsx`;
        csvForPdf = false;
      }
      // Orientation and fit-to-width are written into the workbook's own
      // page setup before LibreOffice opens it (`./xlsx-page-setup`,
      // loaded only here).
      const { applyXlsxPageSetup } = await import("./xlsx-page-setup");
      const applied = await applyXlsxPageSetup(source, {
        orientation: pageSetup.orientation,
        fitColumnsToWidth: pageSetup.fitColumnsToWidth,
      });
      if (!applied.ok)
        return {
          ok: false,
          kind: "unreadable",
          message: `This workbook's page setup could not be changed, so it was not converted. Convert it without ${ORIENTATION_LABEL} and ${FIT_COLUMNS_TO_WIDTH_LABEL}, or open it in Excel, save it again as .xlsx, and retry.`,
        };
      source = applied.bytes;
    }
    // The layout and the CSV choices go to LibreOffice only for a
    // spreadsheet that asked for more than the default, so every other run
    // is called exactly as before.
    const onePage = tool === EXCEL_TO_PDF_TOOL && layout?.onePagePerSheet;
    const slideExport =
      tool === POWERPOINT_TO_PDF_TOOL && needsSlideExport(slides);
    const wordType = tool === WORD_TO_PDF_TOOL ? wordPdfType : null;
    output = wordType
      ? await libreoffice.convertToPdf(
          source,
          name,
          run,
          undefined,
          undefined,
          undefined,
          wordType,
        )
      : slideExport
        ? await libreoffice.convertToPdf(
            source,
            name,
            run,
            undefined,
            undefined,
            slides,
          )
        : csvForPdf
          ? await libreoffice.convertToPdf(
              source,
              name,
              run,
              onePage ? layout : undefined,
              csv,
            )
          : onePage
            ? await libreoffice.convertToPdf(source, name, run, layout)
            : await libreoffice.convertToPdf(source, name, run);
  } catch (error) {
    rethrowIfAttemptAbort(error);
    if (!(error instanceof LibreOfficeRunError))
      return {
        ok: false,
        kind: "failed",
        message: "LibreOffice could not convert this document to PDF.",
      };
    switch (error.reason) {
      case "timeout":
        return {
          ok: false,
          kind: "timeout",
          message: `This ${words.noun} took too long to convert. Try splitting it into smaller files or reducing large embedded images and media, then try again.`,
        };
      case "too_large":
        return {
          ok: false,
          kind: "too_large",
          limitBytes: deps.limits?.maxOutputBytes ?? 0,
          message: "The converted PDF exceeds the worker size limit.",
        };
      default:
        return unreadable;
    }
  }
  const maxOutput = deps.limits?.maxOutputBytes;
  if (maxOutput !== undefined && output.byteLength > maxOutput) {
    return {
      ok: false,
      kind: "too_large",
      limitBytes: maxOutput,
      message: "The converted PDF exceeds the worker size limit.",
    };
  }
  const validate = deps.validate ?? looksLikePdf;
  if (!(await validate(output))) return unreadable;
  // Asked for PDF/A: handed over only when the file declares it, by the same
  // check PDF to PDF/A applies to its own output. Loaded only here.
  if (tool === WORD_TO_PDF_TOOL && wordPdfType === "pdfa-2b") {
    let declared: boolean;
    try {
      const inspect =
        deps.inspectOutput ??
        (await import("../pdf-archive/pdfa-markers")).inspectPdfAMarkers;
      declared = (
        await inspect(output, { part: "2", conformance: "B" }, signal)
      ).ok;
    } catch (error) {
      rethrowIfAttemptAbort(error);
      return error instanceof ReadStoppedError
        ? {
            ok: false,
            kind: "not_pdfa",
            message:
              "This document's PDF was too large or complex for us to check that it declares PDF/A-2b, so it was not handed to you as one. Convert it as a Standard PDF instead.",
          }
        : {
            ok: false,
            kind: "failed",
            message: "The PDF made from this document could not be checked.",
          };
    }
    if (!declared)
      return {
        ok: false,
        kind: "not_pdfa",
        message:
          "LibreOffice's PDF of this document did not declare PDF/A-2b, so it was not handed to you as one. Convert it as a Standard PDF, then use PDF to PDF/A.",
      };
  }
  return {
    ok: true,
    output,
    meta: {
      engine: OFFICE_TO_PDF_ENGINE,
      tool,
      inputBytes: input.byteLength,
      outputBytes: output.byteLength,
    },
  };
}
