import { drawRasterImage, embedRasterImage, loadPdfLib } from "./pdf-lib";
import { assemblePages } from "./page-copy";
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
  const lib = await loadPdfLib();
  const { PDFName, rgb } = lib;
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
  // The source's own document-level state goes before the copy, so the
  // shared assembler (which carries a subset's form, bookmarks, labels and
  // metadata) finds none to carry. Optional-content layers stay: the copied
  // pages' content uses them, and the assembler keeps each one's default
  // visibility.
  for (const key of COPIED_CATALOG_DROPS) src.catalog.delete(PDFName.of(key));
  const { out: doc } = await assemblePages(
    lib,
    [{ doc: src, indices: copied }],
    { documentState: "subset" },
  );
  // A fresh information dictionary: nothing of the source's author,
  // subject or keywords, only ours.
  const oldInfo = doc.context.trailerInfo.Info;
  if (oldInfo instanceof lib.PDFRef) doc.context.delete(oldInfo);
  doc.context.trailerInfo.Info = doc.context.register(doc.context.obj({}));
  doc.setProducer(PRODUCER);
  doc.setCreator(PRODUCER);
  doc.setTitle(REDACTED_PDF_TITLE);
  for (let i = 0; i < src.getPageCount(); i++) {
    const image = byIndex.get(i);
    if (!image) continue;
    const [pageWidth, pageHeight] = pageSizeForRaster(image);
    const outPage = doc.insertPage(i, [pageWidth, pageHeight]);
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

/** Catalog entries that are the document's, not a page's. */
const COPIED_CATALOG_DROPS = [
  "AcroForm",
  "Outlines",
  "Names",
  "Metadata",
  "PageLabels",
  "Lang",
  "StructTreeRoot",
  "MarkInfo",
  "OpenAction",
  "AA",
  "Dests",
  "Threads",
] as const;
