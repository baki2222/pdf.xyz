import {
  looksCompletePdf,
  looksLikePdf,
  looksRepairable,
} from "../compression/engine";
import { PDF_A_STANDARD } from "@/lib/jobs/pdfa-results";
import {
  inspectPdfAMarkers,
  type PdfAExpectedId,
  type PdfAMarkerReport,
} from "./pdfa-markers";
import {
  DEFAULT_PDFA_LEVEL,
  type PdfALevel,
  type PdfAStandard,
} from "./levels";
import { rethrowIfAttemptAbort, signalOption } from "../attempt-abort";
import { PICTURE_LOST_ADVICE } from "@/lib/pdf/pictures-kept-copy";
import { PictureLostError } from "../page-pictures/lost-error";
import {
  ReaderCrashedError,
  ReadStoppedError,
  type ReadStoppedAt,
} from "../isolate/stopped";

export const PDF_TO_PDFA_TOOL = "pdf-to-pdfa";
export const PDF_ARCHIVE_TOOLS = [PDF_TO_PDFA_TOOL] as const;
export type PdfArchiveTool = (typeof PDF_ARCHIVE_TOOLS)[number];

export const PDF_ARCHIVE_ENGINE = "ghostscript" as const;
export { PDF_A_STANDARD };

/**
 * What a PDF/A conversion produced, and what Ghostscript said about producing it.
 *
 * `notes` is non-empty when gs reported something — most importantly, when it
 * DELETED content PDF/A cannot represent. Measured on the production worker
 * (gs 10.00.0, production argv): a one-page PDF with transparency came back with
 * exit 0, a valid file, and two `discarding DOCINFO` lines nobody read.
 */
export interface PdfAConversion {
  bytes: Uint8Array;
  notes: string[];
  /**
   * What `bytes` declare, when the reader that last wrote them read that too
   * (`GhostscriptSeams.rewriteDocInfo`): the same question, not asked twice.
   */
  markers?: PdfAMarkerReport;
}

export interface GhostscriptPdfARunner {
  convertToPdfA(
    input: Uint8Array,
    options: {
      /** The level the job asked for (`./levels`); PDF/A-2b by default. */
      standard: PdfAStandard;
      /** The identification that level must declare. */
      expected?: PdfAExpectedId;
      /** The attempt's abort signal; the runner kills its child on abort. */
      signal?: AbortSignal;
    },
  ): Promise<PdfAConversion>;
}

/**
 * WHY a conversion failed, as the runner knows it. Carried as a type rather
 * than a sentence because the retry decision hangs on it.
 *
 * Every Ghostscript failure used to be one bare `throw`, which the engine
 * mapped to one `failed`, which the processor marked `retryable: true`. So an
 * open-password PDF — which Ghostscript cannot read, every time — ran three
 * times and ended in "could not process this file"; and a file that hit the
 * 120 s engine timeout held the single serial worker for about six minutes
 * (3 × 120 s + back-off), stalling every other worker tool for every user.
 * The same bytes fail the same way. Only the failures that are NOT about the
 * bytes — the temp directory, the spawn — are worth a second attempt.
 */
export type GhostscriptFailureReason =
  /** Ghostscript exited non-zero. Deterministic for the same bytes. */
  | "engine_exit"
  /** Killed at the engine timeout. Deterministic enough: a retry costs another full timeout. */
  | "timeout"
  /** Exit 0 but no usable PDF came back. Deterministic. */
  | "bad_output"
  /**
   * Exit 0, and it said it processed no page: the "output" is one blank page.
   * The file's own damage, so deterministic.
   */
  | "no_pages"
  /** The input needs an OPEN password (qpdf `--requires-password` exit 0). */
  | "password_required"
  /** Temp-dir / file I/O on the worker. Not about the bytes: retryable. */
  | "io"
  /** The process could not be started (ENOENT, EAGAIN, …). Not about the bytes: retryable. */
  | "spawn";

export class GhostscriptRunError extends Error {
  constructor(
    readonly reason: GhostscriptFailureReason,
    message: string,
  ) {
    super(message);
    this.name = "GhostscriptRunError";
  }
}

export interface PdfArchiveDeps {
  ghostscript?: GhostscriptPdfARunner;
  validate?: (bytes: Uint8Array) => boolean | Promise<boolean>;
  /**
   * The PDF/A declaration check run on every output before it ships. Defaults
   * to {@link inspectPdfAMarkers}; injectable only so a test can prove the
   * engine consults it.
   */
  inspectOutput?: (
    bytes: Uint8Array,
    expected: PdfAExpectedId,
    signal?: AbortSignal,
  ) => Promise<PdfAMarkerReport>;
  limits?: { maxInputBytes?: number };
}

export interface PdfArchiveResultMeta {
  engine: typeof PDF_ARCHIVE_ENGINE;
  /** The level the output declares: the one the job asked for. */
  standard: PdfAStandard;
  inputBytes: number;
  outputBytes: number;
  /**
   * True when Ghostscript reported anything while converting — most often that
   * it removed content PDF/A cannot represent. A separate flag from
   * `notes.length` so a run whose every line was dropped by sanitizing still
   * reads as "something happened" rather than as a clean conversion.
   */
  hadNotes: boolean;
  /** Sanitized Ghostscript output. Empty on a silent run — never `null`. */
  notes: string[];
}

/**
 * Why a `failed` run failed. `transient` is the ONLY retryable reason — see
 * {@link GhostscriptFailureReason} for what it cost when every reason was.
 * `not_pdfa`: the engine returned a PDF that does not declare PDF/A-2b (no
 * `/GTS_PDFA1` OutputIntent, or no XMP `part 2 / B`), which the same argv will
 * reproduce on every attempt.
 */
export type PdfArchiveFailureReason =
  "engine_exit" | "timeout" | "bad_output" | "not_pdfa" | "transient";

export type PdfArchiveRun =
  | { ok: true; output: Uint8Array; meta: PdfArchiveResultMeta }
  | { ok: false; kind: "unsupported"; message: string }
  | { ok: false; kind: "invalid_pdf"; message: string }
  /** Cut off, or no page Ghostscript could read. Its message names Repair PDF. */
  | { ok: false; kind: "damaged"; message: string }
  | { ok: false; kind: "password_required"; message: string }
  /** The copy lacked a picture that the upload shows (`../page-pictures`). */
  | { ok: false; kind: "picture_lost"; page: number; message: string }
  /** A read of the file passed its time or memory limit: it would again. */
  | { ok: false; kind: ReadStoppedAt; message: string }
  | { ok: false; kind: "too_large"; limitBytes: number; message: string }
  | {
      ok: false;
      kind: "failed";
      reason: PdfArchiveFailureReason;
      message: string;
    };

const unsupported = (): PdfArchiveRun => ({
  ok: false,
  kind: "unsupported",
  message:
    "PDF/A conversion requires the native Ghostscript engine and its sRGB colour profile, which are not installed in this environment.",
});

export const PASSWORD_REQUIRED_MESSAGE =
  "This PDF needs a password to open, so it can't be converted as it is. Unlock it first with Unlock PDF, then convert the unlocked copy to PDF/A.";

/**
 * "May be able to", measured in the worker image on 2026-12-23: Repair PDF
 * rebuilt a PDF cut off after its trailer dictionary, and the repaired file
 * then became PDF/A; it could not rebuild one cut off before it.
 */
const DAMAGED_MESSAGE =
  "This PDF looks damaged or incomplete: its end is missing, so it may have been cut off. Download or copy it again if you can. If not, Repair PDF may be able to rebuild it; then convert the repaired file.";

const NO_PAGES_MESSAGE =
  "The PDF/A engine found no page it could read in this PDF, so it looks damaged or cut off. Download or copy it again if you can. If not, Repair PDF may be able to rebuild it; then convert the repaired file.";

const damaged = (message: string): PdfArchiveRun => ({
  ok: false,
  kind: "damaged",
  message,
});

const OBJECT_KEYWORD = new TextEncoder().encode(" obj");
/** "12 0 obj", and not the "12 objects" of a log line. */
const OBJECT_HEADER = /\d\s+\d+ obj(?![a-z])/;

/**
 * Is there a PDF object after the file's last `%%EOF`? Then a section was
 * started and never finished: the file was cut off.
 *
 * {@link looksCompletePdf} alone cannot see it, because it takes a `%%EOF`
 * anywhere. A web-optimized (linearized) PDF has one in its first few hundred
 * bytes and an updated PDF one per earlier version. Measured in the worker
 * image on 2026-12-23: a 20-page linearized PDF cut at 10% to 95% passed it,
 * and Ghostscript answered exit 0 with one blank page. Padding or a log line
 * after the end holds no object, so such a file is still converted.
 */
function endsInsideASection(bytes: Uint8Array): boolean {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = file.lastIndexOf("%%EOF");
  while ((at = file.indexOf(OBJECT_KEYWORD, at + 1)) >= 0)
    if (
      // A digit straight before it, or it is no header: a look at one byte, so
      // that a file of nothing but the word is read in one quick pass.
      file[at - 1]! >= 0x30 &&
      file[at - 1]! <= 0x39 &&
      OBJECT_HEADER.test(file.toString("latin1", Math.max(0, at - 16), at + 5))
    )
      return true;
  return false;
}

const FAILURE_MESSAGES: Record<PdfArchiveFailureReason, string> = {
  engine_exit:
    "The PDF/A engine could not process this file. No output was produced.",
  timeout:
    "The PDF/A engine ran out of time on this file, so no output was produced. Very large or complex files can take longer than the worker allows; splitting the file into smaller parts may help.",
  bad_output: "The PDF/A engine produced no usable PDF output.",
  not_pdfa: notPdfAMessage(DEFAULT_PDFA_LEVEL.standard),
  transient:
    "The worker hit a temporary problem before the PDF/A engine could finish. No output was produced.",
};

/** The `not_pdfa` sentence, naming the level the job asked for. */
function notPdfAMessage(standard: PdfAStandard): string {
  return `The converter's output did not carry the ${standard} identification and colour profile an archive checks for, so it was not returned rather than handed to you as PDF/A. No output was produced.`;
}

function failed(reason: PdfArchiveFailureReason): PdfArchiveRun {
  return {
    ok: false,
    kind: "failed",
    reason,
    message: FAILURE_MESSAGES[reason],
  };
}

export const PDFA_STOPPED: Record<ReadStoppedAt, string> = {
  timeout:
    "This PDF took too long to read, so it was not converted, and trying again would take just as long. Split it into smaller PDFs with Split PDF, then convert each part.",
  out_of_memory:
    "This PDF needed more memory than our server gives one file, so it was not converted, and trying again would need just as much. Split it into smaller PDFs with Split PDF, then convert each part.",
};

/** What a visitor is told of a PDF/A copy without one of its pictures. */
export const pdfaPictureLostMessage = (page: number) =>
  `The PDF/A copy came out without a picture that your PDF shows on page ${page}, so it was not returned. ${PICTURE_LOST_ADVICE}`;

/** Map what the runner threw to a run. An untyped throw is NOT assumed transient. */
function runFailure(error: unknown): PdfArchiveRun {
  if (error instanceof ReadStoppedError)
    return { ok: false, kind: error.at, message: PDFA_STOPPED[error.at] };
  if (error instanceof ReaderCrashedError) return failed("transient");
  if (error instanceof PictureLostError)
    return {
      ok: false,
      kind: "picture_lost",
      page: error.page,
      message: pdfaPictureLostMessage(error.page),
    };
  if (!(error instanceof GhostscriptRunError)) return failed("engine_exit");
  switch (error.reason) {
    case "password_required":
      return {
        ok: false,
        kind: "password_required",
        message: PASSWORD_REQUIRED_MESSAGE,
      };
    case "no_pages":
      return damaged(NO_PAGES_MESSAGE);
    case "io":
    case "spawn":
      return failed("transient");
    default:
      return failed(error.reason);
  }
}

export async function runPdfToPdfA(
  input: Uint8Array,
  deps: PdfArchiveDeps,
  /** The attempt's abort signal, passed to Ghostscript and the qpdf probe. */
  signal?: AbortSignal,
  /** The PDF/A level the job asked for (`./levels`). */
  level: PdfALevel = DEFAULT_PDFA_LEVEL,
): Promise<PdfArchiveRun> {
  if (!deps.ghostscript) return unsupported();
  const limit = deps.limits?.maxInputBytes;
  if (limit !== undefined && input.byteLength > limit) {
    return {
      ok: false,
      kind: "too_large",
      limitBytes: limit,
      message:
        "The input PDF exceeds the worker's size limit for PDF/A conversion.",
    };
  }
  const validate = deps.validate ?? looksLikePdf;
  // The input floor is optimize-web's (`pdf-structure/engine.ts`): no header
  // is not a PDF, and names no other tool because Repair PDF refuses the same
  // bytes; a header with no `%%EOF` after it was cut off, and so was one with
  // an object after its last `%%EOF`. Other bytes after the end are allowed,
  // unlike in the output: Ghostscript reads such a file.
  if (!looksRepairable(input)) {
    return {
      ok: false,
      kind: "invalid_pdf",
      message: "The input could not be read as a PDF.",
    };
  }
  if (!looksCompletePdf(input) || endsInsideASection(input))
    return damaged(DAMAGED_MESSAGE);

  // Against the level ASKED FOR: a 1b request answered with a part-2 file is
  // as false a claim as no declaration at all.
  const expected = { part: level.part, conformance: level.conformance };
  let conversion: PdfAConversion;
  try {
    conversion = await deps.ghostscript.convertToPdfA(input, {
      standard: level.standard,
      expected,
      ...signalOption(signal),
    });
  } catch (error) {
    // Not `engine_exit`: an untyped throw would read as the file's fault.
    rethrowIfAttemptAbort(error);
    return runFailure(error);
  }
  const output = conversion.bytes;
  if (!(await validate(output))) return failed("bad_output");

  // The file is about to be handed over as PDF/A-2b. Before this check the only
  // gate was `looksLikePdf` above — a `%PDF-` header — so an output that claimed
  // part 2 in its XMP but carried no OutputIntent (which is what the argv
  // produced until the Ghostscript PDF/A recipe was followed) shipped as a
  // success. A validator at the user's archive would reject it; nothing here
  // could. Refuse instead: no file is better than a false claim.
  let markers: PdfAMarkerReport;
  try {
    markers =
      conversion.markers ??
      (await (deps.inspectOutput ?? inspectPdfAMarkers)(
        output,
        expected,
        signal,
      ));
  } catch (error) {
    rethrowIfAttemptAbort(error);
    return runFailure(error);
  }
  if (!markers.ok)
    return {
      ok: false,
      kind: "failed",
      reason: "not_pdfa",
      message: notPdfAMessage(level.standard),
    };

  // A conversion that discarded something is NOT a failure. The user asked for
  // PDF/A and PDF/A cannot hold what was removed — the file is correct and the
  // removal is inherent to the format. Ship it; tell them what went. This is the
  // opposite call from compression's page loss, and deliberately so: there the
  // output was wrong, here the output is right and incomplete by definition.
  return {
    ok: true,
    output,
    meta: {
      engine: PDF_ARCHIVE_ENGINE,
      standard: level.standard,
      inputBytes: input.byteLength,
      outputBytes: output.byteLength,
      hadNotes: conversion.notes.length > 0,
      notes: conversion.notes,
    },
  };
}
