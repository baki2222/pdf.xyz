import { drawRasterImage, embedRasterImage, loadPdfLib } from "./pdf-lib";
import { loadPdf } from "./engine";
import { pageSizeForRaster } from "./redact";
import { REDACTED_PDF_TITLE, REDACT_IMAGE_FORMAT } from "./redact-output";
import type { RasterPage } from "./render";

/*
 * Its own module so Redact PDF's first load does not carry it: `redactPdf`
 * imports it only when "Flatten only pages with boxes" is ticked.
 */

const PRODUCER = "pdf.xyz";

/**
 * Page entries that hold something besides what the page draws: its
 * comments, form widgets and links (/Annots), its own XMP and application
 * data, its thumbnail, its open/close actions, and its tagged-structure key.
 * Removed from every page "Only pages with boxes" copies through, BEFORE the
 * copy, so pdf-lib never brings the objects they point at into the new file
 * (it saves every object it copied, reachable or not).
 */
const COPIED_PAGE_DROPS = [
  "Annots",
  "Metadata",
  "PieceInfo",
  "Thumb",
  "AA",
  "B",
  "StructParents",
] as const;

/**
 * "Only pages with boxes" (audit redact-pdf#6, 2026-11-29): a fresh
 * document in which each page that had a box is its image, and every other
 * page is the original page copied through — its content, fonts and pictures,
 * so its text can still be selected and searched — minus the entries in
 * {@link COPIED_PAGE_DROPS}. Nothing of the original document's own is
 * carried: not its properties, XMP, bookmarks, attachments, form or
 * JavaScript, because the copy starts from an empty document and only pages
 * are copied into it. Pinned in `redact-marked-pages.test.ts` by scanning
 * every string and stream of the output.
 */
export async function assembleMarkedPdf(
  source: Uint8Array,
  images: readonly Pick<
    RasterPage,
    "index" | "bytes" | "pageWidth" | "pageHeight" | "width" | "height"
  >[],
): Promise<Uint8Array> {
  const { PDFDocument, PDFName, rgb } = await loadPdfLib();
  const src = await loadPdf(source);
  const byIndex = new Map(images.map((image) => [image.index, image]));
  const copied = src
    .getPages()
    .map((_, i) => i)
    .filter((i) => !byIndex.has(i));
  for (const i of copied) {
    const node = src.getPage(i).node;
    for (const key of COPIED_PAGE_DROPS) node.delete(PDFName.of(key));
  }
  const doc = await PDFDocument.create();
  doc.setProducer(PRODUCER);
  doc.setCreator(PRODUCER);
  doc.setTitle(REDACTED_PDF_TITLE);
  const copies = new Map(
    (await doc.copyPages(src, copied)).map((page, k) => [copied[k]!, page]),
  );
  for (let i = 0; i < src.getPageCount(); i++) {
    const image = byIndex.get(i);
    if (!image) {
      doc.addPage(copies.get(i)!);
      continue;
    }
    const [pageWidth, pageHeight] = pageSizeForRaster(image);
    const outPage = doc.addPage([pageWidth, pageHeight]);
    outPage.drawRectangle({
      x: 0,
      y: 0,
      width: pageWidth,
      height: pageHeight,
      color: rgb(1, 1, 1),
    });
    const embedded = await embedRasterImage(
      doc,
      image.bytes,
      REDACT_IMAGE_FORMAT,
    );
    await drawRasterImage(outPage, embedded, {
      x: 0,
      y: 0,
      width: pageWidth,
      height: pageHeight,
    });
  }
  return doc.save();
}
