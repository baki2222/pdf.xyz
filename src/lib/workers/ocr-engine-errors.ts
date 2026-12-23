/**
 * Which OCR engine failures belong to the DOCUMENT, and what the user can do
 * about each.
 *
 * Until 2026-09-27 the OCR processor caught every runner throw with a bare
 * `catch {}` and returned one retryable `internal_error`: "The OCR engine could
 * not process this file." A password-protected PDF fails identically on every
 * attempt, so it was retried twice more and then reported with nothing saying
 * it was locked or where to unlock it. The same was true of a PDF that already
 * carried text, a digitally signed one, and a damaged one.
 *
 * OCRmyPDF says which by its exit status (`ocrmypdf.ExitCode`), and those are
 * stable across releases: 2 `input_file`, 6 `already_done_ocr`, 8
 * `encrypted_pdf`. Exit 2 is shared, though — argparse also exits 2 on a bad
 * command line, which would be OUR defect, never the user's file — so for 2 the
 * engine's own stderr decides between "our argv" and "this document", and
 * refines the document case (signed, tagged, unreadable). Stderr is read ONLY to
 * classify: it never reaches a message, a log, or the job record.
 *
 * Everything else — a timeout, a signal kill, a crashed Tesseract or
 * Ghostscript (7), "other error" (15), a spawn failure — stays on the retryable
 * path: those are the run, and a retry may succeed.
 *
 * Node-free, so the processor can import it without pulling `child_process`.
 */
import { OCR_SIGNED_REFUSAL } from "@/lib/pdf/ocr-signed-copy";

/** OCRmyPDF exit statuses that describe the input document. */
export const OCRMYPDF_EXIT_CODES = {
  /** `ExitCode.input_file` — not a readable PDF, or refused as input (signed, tagged). */
  inputFile: 2,
  /** `ExitCode.missing_dependency` — a program OCRmyPDF needs is not there. */
  missingDependency: 3,
  /** `ExitCode.already_done_ocr` — `PriorOcrFoundError`: a page already has text. */
  alreadyDoneOcr: 6,
  /** `ExitCode.encrypted_pdf` — `EncryptedPdfError`: password-protected input. */
  encryptedPdf: 8,
} as const;

/** The document-level refusals, each with its own next step. */
export const OCR_REFUSAL_KINDS = [
  "encrypted",
  "restricted",
  "prior-text",
  "signed",
  "form-redo",
  "clean-unavailable",
  "unreadable",
  "wrong-owner-password",
  "took-too-long",
  "too-much-memory",
  "restrictions-not-kept",
] as const;
export type OcrRefusalKind = (typeof OCR_REFUSAL_KINDS)[number];

/**
 * The refusals the runner decides BEFORE OCRmyPDF starts, from the upload
 * itself: no exit status ever produces them, so {@link classifyOcrmypdfFailure}
 * never returns one (`ocr-engine-errors.test.ts` holds both halves).
 */
export const OCR_PRECHECK_REFUSAL_KINDS = [
  "wrong-owner-password",
  "took-too-long",
  "too-much-memory",
] as const satisfies readonly OcrRefusalKind[];

/**
 * The refusals the runner decides AFTER OCRmyPDF succeeded, from what it
 * made (review finding, 2026-11-18): no exit status produces them either.
 * Until then a searchable copy that qpdf could not restrict like the upload
 * was a plain `Error`, so a retryable `internal_error`, and the whole OCR
 * run was repeated up to the attempt cap to fail the same way: the same
 * bytes and the same qpdf write the same copy.
 */
export const OCR_AFTER_RUN_REFUSAL_KINDS = [
  "restrictions-not-kept",
] as const satisfies readonly OcrRefusalKind[];

/**
 * The fixed, content-free copy for each refusal. Typed as a total record over
 * the kinds, so a new kind without a message does not compile.
 */
export const OCR_REFUSAL_MESSAGES: Record<OcrRefusalKind, string> = {
  encrypted:
    "This PDF is password-protected, so OCR can't read it. Remove the password with Unlock PDF, then run OCR again. Nothing was processed.",
  // CHANGED 2026-11-17 (competitor-audit backlog #11): it said "OCR can't
  // add a text layer to an encrypted file without removing them. Unlock PDF
  // removes them with the owner (permissions) password that set them; then
  // run OCR again." A worker that proves `ocrOwnerPassword` now runs OCR
  // with that password and keeps the restrictions, so this is said by both
  // kinds of worker: it reaches a person whose job carried no owner
  // password (the page shows the field only while the live worker proves
  // it), or whose worker could not use one. True of each.
  restricted:
    "This PDF opens without a password, but its author locked it with restrictions, and OCR can't add a text layer to a locked file. Remove them with Unlock PDF and the owner (permissions) password that set them, then run OCR again — or, when this page shows an Owner password field for the file, type that password there and OCR keeps the restrictions on the result, except that screen readers are always allowed to read it. Nothing was processed.",
  // CHANGED 2026-11-08: "… to replace a poor text layer." Redo then replaced
  // only the layers OCRmyPDF detects, not its own. Since the worker's
  // pre-pass it replaces every measured shape (REDO_OCR_LAYER_OUTCOMES); this line
  // stays, being true either way.
  "prior-text":
    "This PDF already has a text layer, and the OCR engine would not add a second one. Turn on “Redo existing OCR” to have its pages read again. Nothing was processed.",
  signed:
    // CHANGED 2026-12-23 (audit ocr-pdf#8): said OCR was not run and named no
    // next step. The processor gives it now, before OCRmyPDF starts: the
    // image's 14.0.1 has no such check and broke the signature quietly.
    OCR_SIGNED_REFUSAL,
  // Added 2026-12-23: OCRmyPDF 14 refuses --redo-ocr on any PDF with an
  // AcroForm, exit 2, and the person was told the file may be damaged.
  "form-redo":
    "This PDF has fillable fields, and “Redo existing OCR” cannot run on a PDF that has them. Untick it and run OCR again, or remove the fields with Flatten PDF first. Nothing was processed.",
  // Added 2026-12-23: `--clean` on a worker without unpaper. OCRmyPDF exits 3
  // naming it, the same on every attempt, so it is final and says which box
  // to untick. The job API refuses the option before this on a worker that
  // does not prove it (`src/lib/jobs/ocr-clean.ts`).
  "clean-unavailable":
    "Our OCR server can't clean up noisy scans right now, so this one was not read. Turn off “Clean up noisy scans” and run it again. Nothing was processed.",
  unreadable:
    "This file could not be read as a PDF — it may be damaged. Try Repair PDF, then run OCR again. Nothing was processed.",
  // Added 2026-11-17 (backlog #11): the typed owner password did not
  // authenticate as the file's OWNER password against its own encryption
  // dictionary (`./ocr-owner-password`), so nothing was decrypted.
  "wrong-owner-password":
    "That password is not this PDF's owner password, so OCR was not run. Check it and try again. Nothing was processed.",
  // Added 2026-12-23: Redo reads the whole upload before OCRmyPDF starts,
  // in a process of its own (`./isolate/deps`). These say that process was
  // stopped at its time or its memory limit, which the same file would meet
  // again. A page OCRmyPDF itself was slow on is not this.
  "took-too-long":
    "This PDF took too long to read, so OCR was not run, and trying again would take just as long. Split it into smaller PDFs with Split PDF, then run OCR on each part. Nothing was processed.",
  "too-much-memory":
    "This PDF needed more memory than our server gives one file, so OCR was not run, and trying again would need just as much. Split it into smaller PDFs with Split PDF, then run OCR on each part. Nothing was processed.",
  // Added 2026-11-18 (review finding): OCR ran, but the searchable copy
  // could not be restricted like the upload (qpdf could not write it, or
  // the read-back found it restricted differently), so it was withheld.
  // OCR DID run, so this one says nothing was delivered, not processed.
  "restrictions-not-kept":
    "We could not keep this PDF's restrictions on the searchable copy, so it was not delivered. Remove them with Unlock PDF and the owner (permissions) password that set them, then run OCR again. Nothing was delivered.",
};

/**
 * A runner failure that belongs to the document. Thrown by the native runner,
 * mapped by the processor to a NON-retryable `unprocessable_entity` — the same
 * input returns the same answer, so retrying only makes the user wait.
 */
export class OcrEngineRefusal extends Error {
  readonly kind: OcrRefusalKind;

  constructor(kind: OcrRefusalKind) {
    super(OCR_REFUSAL_MESSAGES[kind]);
    this.name = "OcrEngineRefusal";
    this.kind = kind;
  }
}

/** argparse's own usage error: exit 2 about the command line, not the file. */
const ARGPARSE_ERROR = /^usage:|: error: (unrecognized arguments|argument )/m;
const SIGNED = /digital signature/i;
const TAGGED = /tagged pdf/i;
const FORM_REDO = /fillable form/i;
const UNPAPER = /\bunpaper\b/i;

/**
 * What the worker read from the uploaded file itself. OCRmyPDF's exit 8 is
 * ANY encryption, including a PDF that opens in every viewer and only
 * carries its author's restrictions; until 2026-11-08 that file was told it
 * was "password-protected" (audit ocr-pdf#4). `null`: the file could not be
 * asked, and the message true of both is used.
 */
export interface OcrFailureContext {
  opensWithoutPassword: boolean | null;
}

/**
 * Classify a rejected OCRmyPDF `execFile` call. Returns the refusal kind when
 * the failure belongs to the document, or `null` when it belongs to the run
 * (and so stays retryable).
 */
export function classifyOcrmypdfFailure(
  error: unknown,
  context?: OcrFailureContext,
): OcrRefusalKind | null {
  if (typeof error !== "object" || error === null) return null;
  const { code, killed, signal, stderr } = error as {
    code?: unknown;
    killed?: unknown;
    signal?: unknown;
    stderr?: unknown;
  };
  // A timeout or any signal kill is the run, whatever the code says.
  if (killed === true || (typeof signal === "string" && signal.length > 0)) {
    return null;
  }
  if (typeof code !== "number") return null;
  const text = typeof stderr === "string" ? stderr : "";
  switch (code) {
    case OCRMYPDF_EXIT_CODES.encryptedPdf:
      return context?.opensWithoutPassword === true
        ? "restricted"
        : "encrypted";
    case OCRMYPDF_EXIT_CODES.missingDependency:
      // Any other missing program is the image's defect, not this choice's.
      return UNPAPER.test(text) ? "clean-unavailable" : null;
    case OCRMYPDF_EXIT_CODES.alreadyDoneOcr:
      return "prior-text";
    case OCRMYPDF_EXIT_CODES.inputFile:
      if (ARGPARSE_ERROR.test(text)) return null;
      if (SIGNED.test(text)) return "signed";
      if (TAGGED.test(text)) return "prior-text";
      if (FORM_REDO.test(text)) return "form-redo";
      return "unreadable";
    default:
      return null;
  }
}
