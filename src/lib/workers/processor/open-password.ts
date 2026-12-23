/**
 * Open a locked PDF ONCE, with the password typed on the page, before
 * anything reads it: PDF to Word, PDF to Excel, PDF to PowerPoint and Extract
 * Tables (audit wave 2: pdf-to-word#8, pdf-to-powerpoint#7, extract-tables#6).
 *
 * The step is Unlock PDF's own (`runUnlock`: the at-file transport, the exit
 * statuses, the check that the copy really is decrypted), and its output goes
 * to OCR and the readers in place of the upload. So no reader learns about
 * passwords: poppler gets no `-upw`, pdf.js and OCRmyPDF no option, and the
 * password reaches exactly one process, through a file and never an argument.
 *
 * A file that opens without a password is converted as it always was, typed
 * password or not: `not_encrypted` and `owner_password_required` (it opens
 * freely; the author only restricted it) hand back the upload itself.
 *
 * Nothing here puts the password in a result, an error or a log line.
 */
import type { JobError } from "@/lib/jobs";
import { OFFICE_EXPORT_ERROR_CODES } from "@/lib/jobs/office-export-results";
import {
  parsePdfOpenPassword,
  PDF_OPEN_PASSWORD_UNAVAILABLE_MESSAGE,
  PDF_WRONG_PASSWORD_CODE,
  PDF_WRONG_PASSWORD_MESSAGE,
} from "@/lib/jobs/pdf-open-password";
import { runUnlock, type PdfSecurityDeps } from "../pdf-security/engine";
import { pdfSecurityJobError } from "./pdf-security";
import { processorFail, type Processor, type ProcessorResult } from "./types";

export type OpenedInput =
  { ok: true; bytes: Uint8Array } | { ok: false; result: ProcessorResult };

const fail = (error: JobError): OpenedInput => ({
  ok: false,
  result: processorFail(error),
});

/**
 * The bytes the rest of the job reads. `security` is the registry's own
 * qpdf wiring, the one Protect and Unlock run on.
 */
export async function openWithTypedPassword(
  input: Parameters<Processor["process"]>[0],
  bytes: Uint8Array,
  security: PdfSecurityDeps | undefined,
): Promise<OpenedInput> {
  const parsed = parsePdfOpenPassword(input.options);
  if (!parsed.ok)
    return fail({
      code: parsed.error.body.error.code,
      message: parsed.error.body.error.message,
      retryable: false,
    });
  if (parsed.value === null) return { ok: true, bytes };
  const run = await runUnlock(
    bytes,
    { password: parsed.value },
    security ?? {},
    input.signal,
  );
  if (run.ok) return { ok: true, bytes: run.output };
  switch (run.kind) {
    case "not_encrypted":
    case "owner_password_required":
      return { ok: true, bytes };
    case "wrong_password":
      return fail({
        code: PDF_WRONG_PASSWORD_CODE,
        message: PDF_WRONG_PASSWORD_MESSAGE,
        retryable: false,
      });
    case "unreadable":
      // The panel's next step for this code is Repair PDF, as when a reader
      // refuses the file.
      return fail({
        code: OFFICE_EXPORT_ERROR_CODES.unreadable,
        message: run.message,
        retryable: false,
      });
    case "unsupported":
      return fail({
        code: "not_implemented",
        message: PDF_OPEN_PASSWORD_UNAVAILABLE_MESSAGE,
        retryable: false,
      });
    default:
      return fail(pdfSecurityJobError(run));
  }
}
