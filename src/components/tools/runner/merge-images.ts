import { imagesToPdf, sniffRasterFormat } from "@/lib/pdf/image-to-pdf";
import type { ImagePageOptions } from "@/lib/pdf/image-page-layout";
import { PdfEngineError } from "@/lib/pdf/engine-errors";

/**
 * Merge PDF's photo step (audit merge-pdf#4, 2026-11-29): a JPG or PNG
 * dropped into the list becomes a ONE-PAGE PDF here, in the browser, through
 * Image to PDF's own engine (`imagesToPdf`), and then joins the list like any
 * PDF — so its place in the order, Arrange pages, page selection and
 * alternating all work on it unchanged. Loaded by the merge runner with a
 * dynamic import the first time a photo arrives, so a visit that only merges
 * PDFs never fetches it.
 *
 * The page is the photo's own size ("Fit to image", no margin): the image is
 * embedded as it is (a JPEG's bytes, a PNG's pixels), never scaled or
 * re-encoded, and camera and location details are removed from a JPEG, as
 * Image to PDF does by default. The format is read from the BYTES, so a PNG
 * saved as .jpg still goes in as a PNG.
 */
export const MERGE_IMAGE_PAGE: Readonly<ImagePageOptions> = {
  pageSize: "fit",
  orientation: "auto",
  margin: "none",
  photoDetails: "remove",
};

export async function imageToMergePdf(file: {
  name: string;
  type: string;
  bytes: Uint8Array;
}): Promise<Uint8Array> {
  const format = sniffRasterFormat(file.bytes);
  if (!format)
    throw new PdfEngineError(
      `"${file.name}" could not be read as a JPG or PNG image.`,
    );
  return imagesToPdf(format, [file], MERGE_IMAGE_PAGE);
}
