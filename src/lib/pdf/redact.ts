import { drawRasterImage, embedRasterImage, loadPdfLib } from "./pdf-lib";
import { PdfEngineError, loadPdf } from "./engine";
import { outputName } from "./files";
import { displayedPageSize, visiblePageFrame } from "./page-frame";
import { parsePageList } from "./ranges";
// Types only: the rasterizer loads when a redaction runs (below), not with
// Redact PDF's page.
import type { RasterCanvasInfo, RasterPage, RasterizeOptions } from "./render";
import type { RedactionFill, RedactionRect } from "./redact-defaults";
import {
  DEFAULT_REDACT_PRESET_ID,
  REDACTED_PDF_TITLE,
  REDACT_DPI_PRESETS,
  REDACT_IMAGE_FORMAT,
  type RedactDpiPreset,
} from "./redact-output";

export {
  DEFAULT_REDACT_PRESET_ID,
  REDACTED_PDF_TITLE,
  REDACT_DPI_PRESETS,
  REDACT_IMAGE_FORMAT,
  type RedactDpiPreset,
};

/**
 * Privacy-safe, in-browser PDF redaction.
 *
 * The only way to redact a PDF safely is to *destroy* the covered content, not
 * draw an opaque box on top of it — a vector rectangle laid over text leaves the
 * text selectable/extractable underneath. So we rasterize every page to an
 * image, paint solid fill directly over the redaction rectangles' pixels, and
 * rebuild a fresh PDF from those flattened images. There is no recoverable text,
 * vector, form, or annotation layer left under a box.
 *
 * The trade-off is intentional and honest: the output is a raster PDF. Selectable
 * text everywhere on a redacted page is flattened into an image — that flattening
 * is exactly what makes the redaction permanent.
 *
 * The geometry (validation + point→pixel mapping) is pure so it can be unit
 * tested with plain numbers. Only the pdfjs page render inside
 * {@link rasterizePdf} needs a browser: {@link getRedactPageSizes} runs in Node,
 * and so does {@link redactPdf} when handed a rasterizer, which is how
 * `redact-paint.test.ts` reads the painted bitmap the encoder receives.
 */

const PRODUCER = "pdf.xyz";

// The tool's plain data lives in a leaf module because the browser proof
// (e2e/client-proof/cases.ts) imports it under Playwright's CommonJS loader,
// where `./render`'s `import.meta.url` is a SyntaxError. Re-exported here so
// the runner and the unit tests keep one import site.
export {
  DEFAULT_REDACTION_DRAFT,
  REDACTION_FILL_OPTIONS,
  type RedactionFill,
  type RedactionRect,
} from "./redact-defaults";

/** A page's displayed size in PDF points. */
export interface PageSize {
  width: number;
  height: number;
}

/** A rectangle in device pixels with a top-left origin (canvas space). */
export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RedactOptions {
  /** The rectangles to redact. Must contain at least one box. */
  rects: RedactionRect[];
  /** Fill color painted over each box; defaults to black. */
  fill?: RedactionFill;
  /** Rasterization resolution in DPI; defaults to 150 (print). */
  dpi?: number;
  /** JPEG quality in [0, 1] for the rebuilt page images; defaults to 0.85. */
  quality?: number;
  /**
   * Flatten only the pages that have a box; copy the others through with
   * their own text (audit redact-pdf#6). See {@link assembleMarkedPdf}.
   */
  onlyMarkedPages?: boolean;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

export interface RedactResult {
  bytes: Uint8Array;
  pageCount: number;
  /** Number of redaction boxes baked into the output. */
  redactionCount: number;
  totalImageBytes: number;
  /** 1-based pages rebuilt as images; every page unless only marked ones. */
  flattenedPages: number[];
  /**
   * Images the renderer could not decode, which are therefore ABSENT from the
   * output — not hidden under a box, gone. Reported so the tool can say so:
   * a redacted scan that silently lost its content is the worst outcome this
   * tool has, and pdfjs already knows it happened.
   */
  undecodedImages: number;
}

/** A single problem with a proposed redaction rectangle. */
export interface RedactionIssue {
  /** 0-based index of the offending rect within the input list. */
  index: number;
  code: "page-out-of-range" | "invalid" | "empty" | "out-of-bounds";
  message: string;
}

/** Tolerance (points) when checking a box against page edges. */
const EDGE_EPSILON = 0.5;

export function redactedOutputName(sourceName: string): string {
  return outputName(sourceName || "document", "redacted");
}

export function redactPresetById(
  id: string,
): (typeof REDACT_DPI_PRESETS)[number] {
  return (
    REDACT_DPI_PRESETS.find((preset) => preset.id === id) ??
    REDACT_DPI_PRESETS.find((preset) => preset.id === DEFAULT_REDACT_PRESET_ID)!
  );
}

/** Hex fill for a redaction color, used both on the canvas and for pdf-lib. */
export function redactionFillHex(fill: RedactionFill | undefined): string {
  return fill === "white" ? "#ffffff" : "#000000";
}

// A redaction rectangle is expressed in the page as the viewer sees it. The
// rotation-aware size lives in page-frame.ts so Edit PDF sizes its pages with the
// same definition; re-exported here for existing callers.
export { displayedPageSize };

function isFiniteNumber(value: number): boolean {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Validate proposed redaction rectangles against the document's page sizes.
 * Returns one issue per problem (empty when everything is valid), so a UI can
 * surface exactly which box is wrong and why.
 */
export function validateRedactions(
  rects: RedactionRect[],
  pageSizes: PageSize[],
): RedactionIssue[] {
  const issues: RedactionIssue[] = [];
  const pageCount = pageSizes.length;

  rects.forEach((rect, index) => {
    const label = `Redaction ${index + 1}`;

    if (
      !Number.isInteger(rect.page) ||
      rect.page < 1 ||
      rect.page > pageCount
    ) {
      issues.push({
        index,
        code: "page-out-of-range",
        message: `${label}: page ${rect.page} is out of range (1–${pageCount}).`,
      });
      return;
    }

    if (
      !isFiniteNumber(rect.x) ||
      !isFiniteNumber(rect.y) ||
      !isFiniteNumber(rect.width) ||
      !isFiniteNumber(rect.height)
    ) {
      issues.push({
        index,
        code: "invalid",
        message: `${label}: coordinates must be finite numbers.`,
      });
      return;
    }

    if (rect.width <= 0 || rect.height <= 0) {
      issues.push({
        index,
        code: "empty",
        message: `${label}: width and height must be greater than 0.`,
      });
      return;
    }

    const size = pageSizes[rect.page - 1]!;
    const withinBounds =
      rect.x >= -EDGE_EPSILON &&
      rect.y >= -EDGE_EPSILON &&
      rect.x + rect.width <= size.width + EDGE_EPSILON &&
      rect.y + rect.height <= size.height + EDGE_EPSILON;

    if (!withinBounds) {
      issues.push({
        index,
        code: "out-of-bounds",
        message: `${label}: the box extends outside the ${Math.round(size.width)}×${Math.round(size.height)} pt page.`,
      });
    }
  });

  return issues;
}

/**
 * One box per page in `pages` ("3, 7-9", the range parser's syntax), each the
 * size of its page AS DISPLAYED — the space every redaction box is in — so a
 * whole page is blacked out by the same path as a typed box (audit
 * redact-pdf#5). Throws `PageRangeError` for an empty list or a page past the
 * end; sorted and de-duplicated.
 */
export function wholePageRedactions(
  pages: string,
  pageSizes: readonly PageSize[],
): RedactionRect[] {
  return parsePageList(pages, pageSizes.length).map((index) => ({
    page: index + 1,
    x: 0,
    y: 0,
    width: pageSizes[index]!.width,
    height: pageSizes[index]!.height,
  }));
}

function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Map a redaction rectangle (PDF points, bottom-left origin) onto a rendered
 * page bitmap (device pixels, top-left origin). Rounds the box *outward* so it
 * can never leave a readable sliver, then clamps it to the canvas.
 */
export function redactionRectToPixels(
  rect: Pick<RedactionRect, "x" | "y" | "width" | "height">,
  page: Pick<RasterCanvasInfo, "width" | "height" | "pageWidth" | "pageHeight">,
): PixelRect {
  const scaleX = page.pageWidth > 0 ? page.width / page.pageWidth : 1;
  const scaleY = page.pageHeight > 0 ? page.height / page.pageHeight : 1;

  // Canvas y grows downward, so the box's top edge sits at (pageHeight - top-in-
  // points) where top-in-points = y + height (its upper edge from the bottom).
  const leftPx = rect.x * scaleX;
  const rightPx = (rect.x + rect.width) * scaleX;
  const topPx = (page.pageHeight - (rect.y + rect.height)) * scaleY;
  const bottomPx = (page.pageHeight - rect.y) * scaleY;

  const x0 = clampInt(Math.floor(leftPx), 0, page.width);
  const x1 = clampInt(Math.ceil(rightPx), 0, page.width);
  const y0 = clampInt(Math.floor(topPx), 0, page.height);
  const y1 = clampInt(Math.ceil(bottomPx), 0, page.height);

  return {
    x: x0,
    y: y0,
    width: Math.max(0, x1 - x0),
    height: Math.max(0, y1 - y0),
  };
}

/** Resolve a rebuilt page's size in points, falling back to pixel dimensions. */
export function pageSizeForRaster(
  page: Pick<RasterPage, "pageWidth" | "pageHeight" | "width" | "height">,
): [number, number] {
  const width =
    Number.isFinite(page.pageWidth) && page.pageWidth > 0
      ? page.pageWidth
      : page.width;
  const height =
    Number.isFinite(page.pageHeight) && page.pageHeight > 0
      ? page.pageHeight
      : page.height;
  return [Math.max(1, width), Math.max(1, height)];
}

/**
 * Read each page's displayed size (rotation-aware, in points). Used by the UI to
 * bound and validate boxes before running the redaction.
 *
 * It is the size the RASTER is painted against — pdf.js's
 * `getViewport({ scale: 1 })` — because {@link redactionRectToPixels} maps a
 * box by `canvas / pageWidth` with pdf.js's width. So it reads the page as
 * pdf.js does: the visible frame ({@link visiblePageFrame}: boxes
 * normalized, a zero-area box replaced as pdf.js replaces it, `/Rotate`
 * read as the viewer applies it), times the page's `/UserUnit`, which
 * pdf.js's viewport multiplies in (`scale *= userUnit`; a positive number,
 * else 1 — `Page.userUnit`).
 *
 * HISTORY (hostile matrix CO-04, CO-05): this read pdf-lib's raw CropBox.
 * Under `/UserUnit 2` a whole-page box covered a QUARTER of the raster and
 * the rest stayed readable in a "redacted" file; an inverted MediaBox
 * measured -300×-200 and a `[0 0 0 0]` one 0×0, refusing every box.
 */
export async function getRedactPageSizes(
  bytes: Uint8Array,
): Promise<PageSize[]> {
  const { PDFName, PDFNumber } = await loadPdfLib();
  const doc = await loadPdf(bytes);
  return doc.getPages().map((page) => {
    const { width, height } = visiblePageFrame(page);
    const raw = page.node.lookup(PDFName.of("UserUnit"));
    const unit = raw instanceof PDFNumber ? raw.asNumber() : 1;
    const scale = Number.isFinite(unit) && unit > 0 ? unit : 1;
    return { width: width * scale, height: height * scale };
  });
}

/** Group rectangles by their 1-based page number. */
function groupByPage(rects: RedactionRect[]): Map<number, RedactionRect[]> {
  const byPage = new Map<number, RedactionRect[]>();
  for (const rect of rects) {
    const list = byPage.get(rect.page);
    if (list) list.push(rect);
    else byPage.set(rect.page, [rect]);
  }
  return byPage;
}

/** Paint every redaction box for a page onto its rendered canvas (in place). */
function paintRedactions(
  canvas: HTMLCanvasElement,
  rects: RedactionRect[],
  page: RasterCanvasInfo,
  fillHex: string,
): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = fillHex;
  for (const rect of rects) {
    const px = redactionRectToPixels(rect, page);
    if (px.width > 0 && px.height > 0) {
      ctx.fillRect(px.x, px.y, px.width, px.height);
    }
  }
}

/**
 * Redact a PDF by rasterizing every page, painting solid fill over the given
 * rectangles, and rebuilding a new PDF from those images. Runs entirely in the
 * browser — nothing is uploaded, and the pdfjs worker is bundled locally.
 *
 * Throws a typed, user-facing error when no boxes are given or nothing can be
 * rendered. Out-of-canvas geometry is clamped rather than rejected here; callers
 * should pre-validate with {@link validateRedactions} to catch bad input early.
 */
export async function redactPdf(
  bytes: Uint8Array,
  options: RedactOptions,
  /**
   * The rasterizer. Always {@link rasterizePdf} in the product; a parameter so
   * `redact-paint.test.ts` can hand the REAL paint path a pixel canvas in Node
   * and read the bitmap the encoder would receive — the pdfjs render itself
   * needs a browser, but the paint that makes a redaction a redaction does not.
   * (A `vi.mock` of ./render would poison this module in the shared test cache:
   * see src/tests/mock-isolation.test.ts.)
   *
   * The default CALLS `rasterizePdf` rather than naming it: the size-promise
   * guard (`tools/size-neighbours.test.ts`) finds the tools that rebuild pages
   * as images by their `rasterizePdf(` call, and a bare reference made Redact
   * drop out of that set at the merge of this parameter (L13) with the guard
   * (L06).
   */
  rasterize: (
    bytes: Uint8Array,
    options: RasterizeOptions,
  ) => Promise<RasterPage[]> = async (pdf, opts) =>
    (await import("./render")).rasterizePdf(pdf, opts),
): Promise<RedactResult> {
  const rects = options.rects ?? [];
  if (rects.length === 0) {
    throw new PdfEngineError(
      "Add at least one redaction area before redacting.",
    );
  }

  const pageSizes = await getRedactPageSizes(bytes);
  const issues = validateRedactions(rects, pageSizes);
  if (issues.length > 0) {
    const first = issues[0]!;
    const rest = issues.length - 1;
    throw new PdfEngineError(
      rest > 0
        ? `${first.message} (${rest} more issue${rest === 1 ? "" : "s"}.)`
        : first.message,
    );
  }

  const fillHex = redactionFillHex(options.fill);
  const byPage = groupByPage(rects);
  const marked = options.onlyMarkedPages
    ? [...byPage.keys()].sort((a, b) => a - b).map((n) => n - 1)
    : undefined;

  const pages = await rasterize(bytes, {
    ...(marked ? { pages: marked } : {}),
    format: REDACT_IMAGE_FORMAT,
    dpi: options.dpi ?? redactPresetById(DEFAULT_REDACT_PRESET_ID).dpi,
    quality: options.quality ?? 0.85,
    signal: options.signal,
    onProgress: options.onProgress,
    onCanvas: (canvas, page) => {
      const pageRects = byPage.get(page.index + 1);
      if (pageRects && pageRects.length > 0) {
        paintRedactions(canvas, pageRects, page, fillHex);
      }
    },
  });
  if (pages.length === 0) {
    throw new PdfEngineError("No pages could be rendered from this PDF.");
  }

  return {
    bytes: marked
      ? await assembleMarkedPdf(bytes, pages)
      : await assembleRedactedPdf(pages),
    pageCount: marked ? pageSizes.length : pages.length,
    flattenedPages: pages.map((page) => page.index + 1),
    redactionCount: rects.length,
    totalImageBytes: pages.reduce(
      (sum, page) => sum + page.bytes.byteLength,
      0,
    ),
    undecodedImages: pages.reduce((sum, page) => sum + page.undecodedImages, 0),
  };
}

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

/**
 * Build the redacted document from the page images ALONE — a fresh
 * `PDFDocument`, one page per image, nothing else. It is given no access to the
 * original file, which is what makes the tool page's answers true: nothing of
 * the original's text, drawings, form, annotations, outline or document
 * information can reach the output, because none of it is in scope here.
 * Exported so `redact-answers.test.ts` can build a real output from real JPEG
 * bytes — the rasterizer needs a browser canvas, this does not.
 */
export async function assembleRedactedPdf(
  pages: readonly Pick<
    RasterPage,
    "bytes" | "pageWidth" | "pageHeight" | "width" | "height"
  >[],
): Promise<Uint8Array> {
  const { PDFDocument, rgb } = await loadPdfLib();
  const doc = await PDFDocument.create();
  doc.setProducer(PRODUCER);
  doc.setCreator(PRODUCER);
  doc.setTitle(REDACTED_PDF_TITLE);

  for (const page of pages) {
    const [pageWidth, pageHeight] = pageSizeForRaster(page);
    const outPage = doc.addPage([pageWidth, pageHeight]);
    outPage.drawRectangle({
      x: 0,
      y: 0,
      width: pageWidth,
      height: pageHeight,
      color: rgb(1, 1, 1),
    });
    const image = await embedRasterImage(doc, page.bytes, REDACT_IMAGE_FORMAT);
    await drawRasterImage(outPage, image, {
      x: 0,
      y: 0,
      width: pageWidth,
      height: pageHeight,
    });
  }

  return doc.save();
}
