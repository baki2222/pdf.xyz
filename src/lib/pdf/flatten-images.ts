import { loadPdfLib } from "./pdf-lib";
import { drawRasterImage, embedRasterImage } from "./raster-image";
import { PdfEngineError } from "./engine";
import { DYNAMIC_XFA_MESSAGE, inspectForm } from "./flatten";
import { FLATTEN_IMAGE_FORMAT } from "./flatten-images-options";
// Types only: the rasterizer loads when a run starts (below).
import type { RasterPage, RasterizeOptions } from "./render";

/**
 * Flatten PDF's "Flatten to images" (audit flatten-pdf#4, 2026-11-29).
 *
 * Every page is drawn by pdf.js — page content, form answers and comments as
 * a reader shows them — at the chosen resolution, and the download is a NEW
 * document holding one picture per page and nothing else. Nothing on it can
 * be selected, copied, edited or filled in, because nothing but the picture
 * is there: no text, no fonts, no form, no annotations, no links, bookmarks,
 * attachments or document details. That is the whole promise, and it is kept
 * the same way Redact PDF keeps its own: the builder below is handed the page
 * pictures and never the source file, so nothing of it can leak through.
 *
 * Proven on the downloaded bytes in `flatten-images.test.ts`: each page is
 * one image XObject whose pixel width is the page width / 72 × DPI, with no
 * font, annotation or AcroForm anywhere in the file.
 */

export interface FlattenImagesOptions {
  /** Resolution of each page picture, in dots per inch. */
  dpi: number;
  /** JPEG quality in [0, 1]; defaults to 0.9. */
  quality?: number;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

export interface FlattenImagesResult {
  bytes: Uint8Array;
  pageCount: number;
  /** The resolution asked for. */
  dpi: number;
  /**
   * Pages drawn at a LOWER resolution than asked, because the asked one would
   * have made a picture too large for the browser. The runner names them.
   */
  cappedPages: number[];
  /** Images pdf.js could not decode, so absent from the pictures. */
  undecodedImages: number;
  /** The source carried a filled digital signature (now a picture of one). */
  signed: boolean;
}

export async function flattenToImages(
  bytes: Uint8Array,
  options: FlattenImagesOptions,
  /**
   * The rasterizer. Always `rasterizePdf` in the product; a parameter so a
   * test can hand it a recording one. CALLS `rasterizePdf` rather than naming
   * it, so the size guard (`tools/size-neighbours.test.ts`) that finds tools
   * rebuilding pages as images by that call finds this one.
   */
  rasterize: (
    bytes: Uint8Array,
    options: RasterizeOptions,
  ) => Promise<RasterPage[]> = async (pdf, opts) =>
    (await import("./render")).rasterizePdf(pdf, opts),
): Promise<FlattenImagesResult> {
  if (!Number.isFinite(options.dpi) || options.dpi <= 0) {
    throw new PdfEngineError("Choose a resolution for the page pictures.");
  }
  // A dynamic XFA form's pages are a placeholder: a picture of "Please
  // wait…" is not the form. Refused before anything is drawn.
  const inspection = await inspectForm(bytes);
  if (inspection.dynamicXfa) throw new PdfEngineError(DYNAMIC_XFA_MESSAGE);

  const pages = await rasterize(bytes, {
    format: FLATTEN_IMAGE_FORMAT,
    dpi: options.dpi,
    quality: options.quality ?? 0.9,
    signal: options.signal,
    onProgress: options.onProgress,
  });
  if (options.signal?.aborted) {
    throw new PdfEngineError("Flattening was cancelled.");
  }
  if (pages.length === 0) {
    throw new PdfEngineError("No pages could be drawn from this PDF.");
  }

  return {
    bytes: await assembleImagePdf(pages),
    pageCount: pages.length,
    dpi: options.dpi,
    cappedPages: pages.filter((p) => p.dpiCapped).map((p) => p.index + 1),
    undecodedImages: pages.reduce((sum, p) => sum + p.undecodedImages, 0),
    signed: inspection.signed,
  };
}

/**
 * A fresh document, one page per picture, each page the source page's
 * displayed size. Given the pictures ALONE — no access to the source — so
 * nothing of the original's text, form, annotations, outline, attachments or
 * document information can reach the output.
 */
export async function assembleImagePdf(
  pages: readonly Pick<
    RasterPage,
    "bytes" | "pageWidth" | "pageHeight" | "width" | "height"
  >[],
): Promise<Uint8Array> {
  const { PDFDocument } = await loadPdfLib();
  const doc = await PDFDocument.create();
  doc.setProducer("pdf.xyz");
  doc.setCreator("pdf.xyz");
  for (const page of pages) {
    const width = page.pageWidth > 0 ? page.pageWidth : page.width;
    const height = page.pageHeight > 0 ? page.pageHeight : page.height;
    const out = doc.addPage([width, height]);
    const image = await embedRasterImage(doc, page.bytes, FLATTEN_IMAGE_FORMAT);
    await drawRasterImage(out, image, { x: 0, y: 0, width, height });
  }
  return doc.save();
}
