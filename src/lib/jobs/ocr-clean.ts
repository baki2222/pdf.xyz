/**
 * "Clean up noisy scans" (audit ocr-pdf#7, 2026-12-23): the option's name, its
 * words in every panel that offers it, and what `POST /api/jobs` says when the
 * running worker cannot do it.
 *
 * WHAT IT IS. OCRmyPDF's `--clean`: unpaper takes specks out of a COPY of
 * each page (OCRmyPDF turns unpaper's black-edge and grey filters off, so
 * no sentence here offers those), Tesseract reads the copy, and the
 * text goes onto the page as it was scanned. The other choice was
 * `--clean-final`, which puts unpaper's page in the file a person downloads.
 * It was not taken, for three reasons read in OCRmyPDF 14.0.1's own source:
 *  - it changes what the reader sees, and its help says "Might remove desired
 *    content": a stamp, a fine rule or a signature stroke can go with the dirt;
 *  - it redraws every page as a new image, as Straighten does;
 *  - it is refused with `--redo-ocr`, while `--clean` is accepted beside
 *    every other choice this product offers.
 * `pnpm worker:ocr-clean-proof` measures both in the built image: the page
 * picture is the same with `--clean` and is not with `--clean-final`.
 *
 * A leaf with no imports, so the job route and the panels' lazy parts read it
 * without the OCR contract, and `./ocr` (in the pages' first load) carries
 * none of these words.
 *
 * Copy: walked by `copyFiles()` (listed singly; `src/lib/jobs` is not a
 * walked root).
 */

/** The job option that asks for it; only `true` means anything. */
export const OCR_CLEAN_OPTION = "cleanScan";

/** The checkbox's label, in OCR PDF and every "OCR first" switch. */
export const OCR_CLEAN_LABEL = "Clean up noisy scans";

/**
 * What it does and where to go for the look of the page: said under the box.
 * The visible page is untouched. Where to get a whiter page is not said here:
 * the "OCR first" switches show these words too. OCR PDF's panel says it, with
 * the order that keeps the words (Grayscale PDF first, then OCR).
 */
export const OCR_CLEAN_HINT =
  "For scans covered in specks. Our server reads a cleaned copy of each page; the page itself keeps every mark. Leave it off for clean pages: small or faint marks in the text can be lost.";

/** Said in place of the hint while the running worker cannot do it. */
export const OCR_CLEAN_UNAVAILABLE =
  "Not available on our OCR server right now.";

/** Does this job's options bag ask for the clean-up? */
export function carriesOcrClean(
  options: Record<string, unknown> | undefined,
): boolean {
  return options?.[OCR_CLEAN_OPTION] === true;
}

/**
 * Said when a job asks for the clean-up but the running worker does not prove
 * it can do it (`ocrClean` on its heartbeat): an image built before the
 * option reads the pages as they are without a word, so the job is refused
 * here, before anything is queued or charged.
 */
export const OCR_CLEAN_NOT_RUNNING_MESSAGE =
  "Our OCR server can't clean up noisy scans right now. Turn off “Clean up noisy scans” and run it again, or try again later. Nothing was processed.";
