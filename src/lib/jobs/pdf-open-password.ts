/**
 * The password of a PDF that needs one to open, typed on the page of PDF to
 * Word, PDF to Excel, PDF to PowerPoint or Extract Tables (audit wave 2:
 * pdf-to-word#8, pdf-to-powerpoint#7, extract-tables#6, 2026-12-23). Until
 * then those tools refused the file and sent the person to Unlock PDF first.
 *
 * Read by `POST /api/jobs` (is one carried?) and by the worker's processors
 * (`@/lib/workers/processor/open-password`), so its one import is the shared
 * password rule. The field is named `password`, one of
 * `SEALED_OPTION_FIELDS`, so the queue holds it sealed like Unlock PDF's.
 *
 * Copy: walked by `copyFiles()` (listed singly; `src/lib/jobs` is not a
 * walked root).
 */
import { parsePassword } from "./pdf-password";
import type { ParseResult } from "./responses";

/** The tools whose job may carry one. */
export const PDF_OPEN_PASSWORD_TOOLS = [
  "pdf-to-word",
  "pdf-to-excel",
  "pdf-to-powerpoint",
  "extract-tables",
  // Since the tool exists (2026-12-27).
  "pdf-to-svg",
] as const;

/** The field's label, and the name its refusals use. */
export const PDF_OPEN_PASSWORD_LABEL = "PDF password";

/** Is this a conversion job that carries a PDF password? */
export function carriesPdfOpenPassword(
  tool: string,
  options: Record<string, unknown> | undefined,
): boolean {
  return (
    (PDF_OPEN_PASSWORD_TOOLS as readonly string[]).includes(tool) &&
    options?.password !== undefined
  );
}

/** The typed password, or null when the job carries none. */
export function parsePdfOpenPassword(
  options: Record<string, unknown>,
): ParseResult<string | null> {
  if (options.password === undefined) return { ok: true, value: null };
  return parsePassword(
    options.password,
    "options.password",
    PDF_OPEN_PASSWORD_LABEL,
  );
}

/**
 * The job error code of a wrong password. Its own code, not
 * `pdf_password_protected`: that one's next step is Unlock PDF, which would
 * ask for the same password.
 */
export const PDF_WRONG_PASSWORD_CODE = "pdf_wrong_password";
export const PDF_WRONG_PASSWORD_MESSAGE =
  "That password doesn't open this PDF. Check capitals, spaces and the keyboard layout, then type it again. No file was made.";

/** Said when this worker has no qpdf to open the file with. */
export const PDF_OPEN_PASSWORD_UNAVAILABLE_MESSAGE =
  "Our server can't open a password-protected PDF right now, so nothing was converted. Try again later.";

/**
 * Said when a job carries a password but the running worker does not prove
 * it can use one (`pdfOpenPassword` on its heartbeat): an image built before
 * the feature would ignore it and refuse the file as locked, so the job is
 * refused here, before anything is queued.
 */
export const PDF_OPEN_PASSWORD_NOT_RUNNING_MESSAGE =
  "Our server can't use a PDF password on this page right now. Remove the password with Unlock PDF and convert the unlocked copy, or try again later. Nothing was processed.";
