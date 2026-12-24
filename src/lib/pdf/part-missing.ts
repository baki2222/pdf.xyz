import { PdfEngineError } from "./engine-errors";

/** What a visitor reads when pdf.js could not get a part of itself. */
export const PART_MISSING_MESSAGE =
  "A part needed to read this PDF did not load, so nothing was saved. Check your connection and try again.";

/**
 * A character map or an image decoder pdf.js asked for did not arrive, so the
 * page it was drawing or reading has a hole. Raised by `./pdfjs-parts`, on
 * the page operation itself. It is not about the file and not about the page:
 * code that skips a page it cannot read must let this one through
 * ({@link isPartMissing}), because the next try can succeed.
 */
export class PdfPartMissingError extends PdfEngineError {
  constructor(options?: ErrorOptions) {
    super(PART_MISSING_MESSAGE, options);
    this.name = "PdfPartMissingError";
  }
}

export const isPartMissing = (err: unknown): err is PdfPartMissingError =>
  err instanceof PdfPartMissingError;

/** For a `catch` that goes on without a page: throw a missing part on. */
export function rethrowPartMissing(err: unknown): void {
  if (isPartMissing(err)) throw err;
}
