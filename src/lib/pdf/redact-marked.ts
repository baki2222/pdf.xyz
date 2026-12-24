import type { PDFDocument } from "pdf-lib";
import { loadPdfLib, type PdfLibModule } from "./pdf-lib";
import { drawRasterImage, embedRasterImage } from "./raster-image";
import { assemblePages } from "./page-copy";
import { PdfEngineError, loadPdf } from "./engine";
import { repairFieldTree } from "./form-tree";
import { pageSizeForRaster } from "./redact";
import { REDACTED_PDF_TITLE, REDACT_IMAGE_FORMAT } from "./redact-output";
import type { RasterPage } from "./render";

/*
 * Its own module so Redact PDF's first load does not carry it: `redactPdf`
 * imports it only when "Flatten only pages with boxes" is ticked.
 */

const PRODUCER = "pdf.xyz";

/**
 * Page entries that hold something besides what the page draws: what is left
 * of its comments, form widgets and links once the answers and visible
 * comments are drawn in (/Annots), its own XMP and application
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
 * so its text can still be selected and searched, with its form answers and
 * visible comments drawn in — minus the entries in
 * {@link COPIED_PAGE_DROPS}. Nothing of the original document's own is
 * carried: not its properties, XMP, bookmarks, attachments, form or
 * JavaScript, because the copy starts from an empty document and only pages
 * are copied into it. Pinned in `redact-marked-pages.test.ts` by scanning
 * every string and stream of the output. Returns the file and, in the
 * reader's words, what on the copied pages could not be drawn in and so was
 * removed (see {@link notDrawnOn}).
 */
export async function assembleMarkedPdf(
  source: Uint8Array,
  images: readonly Pick<
    RasterPage,
    "index" | "bytes" | "pageWidth" | "pageHeight" | "width" | "height"
  >[],
): Promise<{ bytes: Uint8Array; notDrawn: string[] }> {
  const lib = await loadPdfLib();
  const { PDFName, rgb } = lib;
  const src = await loadPdf(source);
  const byIndex = new Map(images.map((image) => [image.index, image]));
  const copied = src
    .getPages()
    .map((_, i) => i)
    .filter((i) => !byIndex.has(i));
  // The answers typed into form fields and the comments a reader shows are
  // drawn into their pages first, as Flatten PDF draws them (review finding
  // 3, 2026-11-29: dropping /Annots and /AcroForm whole took the answers off
  // every page "copied as they are"). Only the copied pages are kept, so
  // what is drawn onto a boxed page goes with it. What cannot be drawn — a
  // signature, a field with no look, an answer no shipped font draws, a link,
  // an attached file — is still removed with /Annots below.
  if (copied.length > 0) await drawAnswersAndComments(src, lib);
  // What is still an annotation now was not drawn in, and goes with /Annots:
  // named for the reader, as Flatten PDF names what it leaves (verifier
  // finding, lane w3, 2026-11-29: it was removed without a word).
  const notDrawn = copied.flatMap((i) => notDrawnOn(src, lib, i));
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
  return { bytes: await doc.save(), notDrawn };
}

/** What a kind of annotation is called for the reader; the rest are comments. */
const KIND_WORDS: Readonly<Record<string, string>> = {
  Text: "a sticky note",
  FreeText: "a text box",
  Stamp: "a stamp",
  Ink: "a drawing",
  FileAttachment: "an attached file",
  Redact: "a redaction mark not yet applied",
  Sound: "a sound clip",
  Movie: "a video",
  Screen: "a media player",
  RichMedia: "a media player",
  "3D": "a 3D model",
};

/**
 * What is still an annotation on page `index` once the answers and comments
 * are drawn in — so what dropping /Annots removes — in the reader's words: a
 * field by its name, anything else by its kind. Links and pop-ups are not
 * listed: a link is not something a reader typed or drew, and a pop-up is
 * part of the comment it belongs to.
 */
function notDrawnOn(
  doc: PDFDocument,
  lib: PdfLibModule,
  index: number,
): string[] {
  const { PDFArray, PDFDict, PDFName, PDFString, PDFHexString } = lib;
  const annots = doc.getPage(index).node.lookup(PDFName.of("Annots"));
  if (!(annots instanceof PDFArray)) return [];
  const out: string[] = [];
  const page = `on page ${index + 1}`;
  for (let i = 0; i < annots.size(); i++) {
    const dict = annots.lookup(i);
    if (!(dict instanceof PDFDict)) continue;
    const subtype = dict.lookup(PDFName.of("Subtype"));
    const kind = subtype instanceof PDFName ? subtype.decodeText() : "";
    if (kind === "Link" || kind === "Popup") continue;
    if (kind === "Widget") {
      const parts: string[] = [];
      let node: unknown = dict;
      for (let depth = 0; node instanceof PDFDict && depth < 32; depth++) {
        const t = node.lookup(PDFName.of("T"));
        if (t instanceof PDFString || t instanceof PDFHexString)
          parts.unshift(t.decodeText());
        node = node.lookup(PDFName.of("Parent"));
      }
      out.push(
        parts.length > 0
          ? `the field “${parts.join(".")}” ${page}`
          : `a form field ${page}`,
      );
      continue;
    }
    out.push(`${KIND_WORDS[kind] ?? "a comment"} ${page}`);
  }
  return out;
}

/**
 * Draw every form answer and every visible comment into its page, with Flatten
 * PDF's own steps, so the result is what a reader showed. A font that cannot
 * be downloaded stops the run in its own words; any other failure says what
 * to do instead.
 */
async function drawAnswersAndComments(
  doc: PDFDocument,
  lib: PdfLibModule,
): Promise<void> {
  const { flattenAnnotations, flattenFormFields } = await import("./flatten");
  repairFieldTree(lib, doc);
  try {
    // Every field is drawn by Flatten PDF's own step, which checks the text
    // it hands Helvetica (`assertFormFieldTextDrawable`); a PDF with no form
    // passes through it untouched. The document saved below is a fresh one
    // with no form, so its save draws no field.
    await flattenFormFields(doc, lib);
    await flattenAnnotations(doc, lib);
  } catch (error) {
    if (error instanceof PdfEngineError) throw error;
    throw new PdfEngineError(
      "The form answers and comments on the pages without a box couldn't be drawn into them. Untick “Flatten only pages with boxes” to rebuild every page as a picture instead.",
      { cause: error },
    );
  }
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
