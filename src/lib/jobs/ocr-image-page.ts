/**
 * Apart from `./ocr` since 2026-12-23: the OCR page's first load carries that
 * module, and this one brings Image to PDF's whole page-size table, which only
 * the photo builder's chunk and the worker read.
 */
import { IMAGE_PAGE_SIZES } from "@/lib/pdf/image-page-layout";

/**
 * The page an image's searchable PDF may be no longer than: a phone photo
 * declaring 72 dpi has its resolution raised until its longer side fits this
 * page's (`workers/ocr-image`, audit #9). The OCR page names its label.
 */
export const OCR_IMAGE_PAGE_BOUND = IMAGE_PAGE_SIZES.find(
  (s) => s.id === "a4",
)!;
