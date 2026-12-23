/**
 * The words OCR PDF uses for a digitally signed PDF (audit ocr-pdf#8), named
 * once for the panel, the batch, the tool page and the worker's refusal.
 * Feature-scoped: no first load carries it.
 *
 * WHAT HAPPENS, measured 2026-12-23 in the worker image (OCRmyPDF 14.0.1) on
 * a one-page scan with a real certificate signature. OCRmyPDF does not check
 * for signatures: it made the searchable copy and said nothing. The copy
 * keeps the signature field, and `pdfsig` reads it as "Digest Mismatch"
 * where it read the upload as "Signature is Valid". So until then a signed
 * PDF was handed back with its signature quietly broken; now the person
 * chooses that, or gets the refusal below.
 */

/** The box the panel draws for a signed PDF. */
export const OCR_SIGNED_COPY_LABEL =
  "Make a searchable copy whose signature no longer verifies";

/** Beside the box: what the copy is, and what stays as it was. */
export const OCR_SIGNED_COPY_NOTE =
  "This PDF is digitally signed. Adding searchable text changes the file, so PDF readers will report the signature in the copy as not valid. Your signed original is not changed, so keep it. “Text sidecar” makes no copy, so it needs no tick.";

/** Under the box while Redo existing OCR is ticked. */
export const OCR_SIGNED_REDO_NOTE =
  "“Redo existing OCR” cannot run on a signed PDF. Untick it to go on.";

/**
 * Beside Run while the box holds it, and announced: on a phone the box is
 * well above Run, so each says what to do and where.
 */
export const OCR_SIGNED_TICK_FIRST = `This PDF is digitally signed. First tick “${OCR_SIGNED_COPY_LABEL}”, under the file's name.`;
export const OCR_SIGNED_REDO_FIRST =
  "Untick “Redo existing OCR” first: it cannot run on a digitally signed PDF.";

/** The worker's refusal of a signed PDF nobody chose a copy for. */
export const OCR_SIGNED_REFUSAL = `This PDF is digitally signed, and a searchable copy would break the signature, so OCR was not run. To make the copy anyway, open the PDF on its own in OCR PDF and tick “${OCR_SIGNED_COPY_LABEL}”. Or choose “Text sidecar” under Output, which leaves the PDF alone. Nothing was processed.`;

/** A batch row left out before anything of it is uploaded. */
export const OCR_SIGNED_BATCH_REASON = `Digitally signed: open it on its own and tick “${OCR_SIGNED_COPY_LABEL}”, or choose “Text sidecar” under Output.`;

/** Combine into one PDF, stopped before the upload. */
export const ocrSignedCombineMessage = (name: string) =>
  `${name} is digitally signed, and combining it would break the signature. Untick “Combine into one PDF” and run that file on its own, or choose “Text sidecar” under Output. Nothing was uploaded.`;
