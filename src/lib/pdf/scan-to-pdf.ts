import { encodeGrayJpeg } from "./gray-jpeg";
import {
  IMAGE_MARGINS,
  IMAGE_ORIENTATIONS,
  IMAGE_PAGE_SIZES,
  imagePageLayout,
  type ImageMarginId,
  type ImageOrientationId,
  type ImagePageLayout,
  type ImagePageSizeId,
} from "./image-page-layout";
import { PdfEngineError } from "./engine-errors";
import { loadPdfLib } from "./pdf-lib";
import { drawRasterImage, embedRasterImage } from "./raster-image";
import { packBits, type ScanEnhancement } from "./scan-enhance";
import {
  estimateFlateBytes,
  flateCannotWin,
  flateProbe,
} from "./scan-gray-choice";

/**
 * Scan to PDF's writer — DOM-free, so the Node tests drive the same code the
 * browser runner does. The runner turns each photo upright (the browser
 * applies its EXIF orientation as it decodes), scales it to at most
 * {@link MAX_SCAN_SIDE_PX} on its long side, applies the chosen clean-up
 * (`./scan-enhance`) and hands the pixels here:
 *
 *  - "original": a colour JPEG (the canvas encoder's), embedded as-is.
 *  - "document": a ONE-channel plane, stored as a DeviceGray image — a
 *    one-component JPEG (`./gray-jpeg`) or the lossless plane under Flate,
 *    whichever is smaller, exactly as Grayscale PDF stores its pages — except
 *    that the Flate is not made when a sample of the page shows it cannot
 *    win (`./scan-gray-choice`: measured, with its tolerance tested).
 *  - "bw": a 0/255 plane, stored as a 1-bit DeviceGray image under Flate.
 *
 * Page sizes are Image to PDF's table (`./image-page-layout`): every paper
 * size it has, and "Fit to photo" (audit scan-to-pdf#5 added US Legal, A3
 * and A5). The photo FILLS the space inside the margin (scaled up or down,
 * proportions kept, centred): unlike Image to PDF, a scan is a page, not a
 * picture on one, so the margin starts at None. "Fit to photo" gives each
 * page the photo's shape at A4's long side, plus the margin on every side.
 * Orientation is Auto (a wide photo gets a landscape page), or Portrait or
 * Landscape for every page; it does not apply to "Fit to photo".
 */

/** The long side, in pixels, each photo is scaled to (at most) before saving. */
export const MAX_SCAN_SIDE_PX = 2400;

/** JPEG quality for colour and grayscale pages. */
export const SCAN_JPEG_QUALITY = 0.85;

export type ScanPageSizeId = ImagePageSizeId;

export const SCAN_PAGE_SIZES: readonly {
  id: ScanPageSizeId;
  label: string;
  size?: { width: number; height: number };
}[] = [
  // Paper sizes first, in Image to PDF's order; "Fit to photo" last.
  ...IMAGE_PAGE_SIZES.filter((s) => s.id !== "fit"),
  ...IMAGE_PAGE_SIZES.filter((s) => s.id === "fit"),
].map(({ id, label, size }) => ({
  id,
  label: id === "fit" ? "Fit to photo" : label,
  ...(size ? { size } : {}),
}));

export type ScanOrientationId = ImageOrientationId;
export const SCAN_ORIENTATIONS = IMAGE_ORIENTATIONS;

/** Image to PDF's margins without its typed one. */
export type ScanMarginId = Exclude<ImageMarginId, "custom">;
export const SCAN_MARGINS: readonly {
  id: ScanMarginId;
  label: string;
  points: number;
}[] = IMAGE_MARGINS.flatMap((m) =>
  m.id === "custom" ? [] : [{ id: m.id, label: m.label, points: m.points }],
);

/** How every page is laid out, beside its size. */
export interface ScanLayout {
  orientation: ScanOrientationId;
  margin: ScanMarginId;
}

/** What Scan to PDF did before it had these choices: Auto, no margin. */
export const DEFAULT_SCAN_LAYOUT: Readonly<ScanLayout> = {
  orientation: "auto",
  margin: "none",
};

const A4 = IMAGE_PAGE_SIZES.find((s) => s.id === "a4")!.size!;

/**
 * Where a `width` × `height` photo goes on its page. Built on
 * `imagePageLayout`, which only ever scales DOWN: the photo is first sized so
 * it is at least as large as the page, then that function fits it exactly.
 */
export function scanPageLayout(
  width: number,
  height: number,
  pageSize: ScanPageSizeId,
  { orientation, margin }: ScanLayout = DEFAULT_SCAN_LAYOUT,
): ImagePageLayout {
  if (pageSize === "fit") {
    const k = A4.height / Math.max(width, height);
    return imagePageLayout(width * k, height * k, {
      pageSize: "fit",
      orientation: "auto",
      margin,
    });
  }
  const size = SCAN_PAGE_SIZES.find((s) => s.id === pageSize)!.size!;
  const k = (Math.max(size.width, size.height) / Math.min(width, height)) * 2;
  return imagePageLayout(width * k, height * k, {
    pageSize,
    orientation,
    margin,
  });
}

export type ScanPageInput =
  | { enhancement: "original"; jpeg: Uint8Array; width: number; height: number }
  | {
      enhancement: Exclude<ScanEnhancement, "original">;
      plane: Uint8Array;
      width: number;
      height: number;
    };

export interface ScanPageRecord {
  enhancement: ScanEnhancement;
  /** How the image is stored in the PDF. */
  encoding: "rgb-jpeg" | "gray-jpeg" | "gray-flate" | "1-bit-flate";
  imageBytes: number;
  /** Set when a sample showed Flate could not win, so it was not made. */
  flateSkipped?: true;
}

export interface ScanResult {
  bytes: Uint8Array;
  pages: ScanPageRecord[];
}

export const SCAN_TITLE = "Scanned document";

/**
 * A PDF built one page at a time: each page's photo is encoded the moment it
 * is added, so the caller can let go of its pixels before decoding the next
 * photo (a 60-photo scan held all 60 planes, ~260 MB, until the end — perf
 * sweep 2026-11-18). Nothing here yields; a caller that adds many pages
 * yields between them ({@link scansToPdf} does).
 */
export interface ScanWriter {
  addPage(input: ScanPageInput): Promise<void>;
  save(): Promise<ScanResult>;
}

export async function createScanWriter(
  pageSize: ScanPageSizeId,
  layoutChoice: ScanLayout = DEFAULT_SCAN_LAYOUT,
): Promise<ScanWriter> {
  const lib = await loadPdfLib();
  const doc = await lib.PDFDocument.create();
  const records: ScanPageRecord[] = [];

  const addPage = async (input: ScanPageInput): Promise<void> => {
    const { width, height } = input;
    if (
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width < 1 ||
      height < 1
    ) {
      throw new PdfEngineError("A photo could not be read.");
    }
    const layout = scanPageLayout(width, height, pageSize, layoutChoice);
    const page = doc.addPage([layout.pageWidth, layout.pageHeight]);
    const box = {
      x: layout.x,
      y: layout.y,
      width: layout.width,
      height: layout.height,
    };

    if (input.enhancement === "original") {
      // The browser's JPEG encoder made these bytes; if anything else
      // arrives, pdf-lib's own "SOI not found" must not reach the user
      // (hostile matrix CI-12).
      let image;
      try {
        image = await embedRasterImage(doc, input.jpeg, "jpg");
      } catch {
        throw new PdfEngineError("A photo could not be read.");
      }
      await drawRasterImage(page, image, box);
      records.push({
        enhancement: "original",
        encoding: "rgb-jpeg",
        imageBytes: input.jpeg.length,
      });
      return;
    }

    if (input.plane.length !== width * height) {
      throw new PdfEngineError("A photo could not be read.");
    }
    const imageDict = {
      Type: "XObject",
      Subtype: "Image",
      Width: width,
      Height: height,
      ColorSpace: "DeviceGray",
    };
    let stream;
    let encoding: ScanPageRecord["encoding"];
    if (input.enhancement === "bw") {
      stream = doc.context.flateStream(packBits(input.plane, width, height), {
        ...imageDict,
        BitsPerComponent: 1,
      });
      encoding = "1-bit-flate";
    } else {
      const jpeg = encodeGrayJpeg(
        input.plane,
        width,
        height,
        SCAN_JPEG_QUALITY,
      );
      // The full Flate is skipped when a sample shows it cannot win
      // (`./scan-gray-choice` has the measurement and the tolerance).
      const probe = flateProbe(input.plane, width, height);
      const flateSkipped =
        probe !== null &&
        flateCannotWin(
          estimateFlateBytes(
            doc.context.flateStream(probe, {}).contents.length,
            probe.length,
            input.plane.length,
          ),
          jpeg.length,
        );
      const flate = flateSkipped
        ? null
        : doc.context.flateStream(input.plane, {
            ...imageDict,
            BitsPerComponent: 8,
          });
      if (flate && flate.contents.length <= jpeg.length) {
        stream = flate;
        encoding = "gray-flate";
      } else {
        // pdf-lib maps a one-component JPEG to DeviceGray.
        const image = await embedRasterImage(doc, jpeg, "jpg");
        await drawRasterImage(page, image, box);
        records.push({
          enhancement: "document",
          encoding: "gray-jpeg",
          imageBytes: jpeg.length,
          ...(flateSkipped ? { flateSkipped: true as const } : {}),
        });
        return;
      }
    }
    const name = page.node.newXObject("Im", doc.context.register(stream));
    page.pushOperators(
      lib.pushGraphicsState(),
      lib.concatTransformationMatrix(box.width, 0, 0, box.height, box.x, box.y),
      lib.drawObject(name),
      lib.popGraphicsState(),
    );
    records.push({
      enhancement: input.enhancement,
      encoding,
      imageBytes: stream.contents.length,
    });
  };

  const save = async (): Promise<ScanResult> => {
    if (records.length === 0) {
      throw new PdfEngineError("Add at least one photo first.");
    }
    doc.setTitle(SCAN_TITLE);
    doc.setProducer("pdf.xyz");
    doc.setCreator("pdf.xyz");
    return { bytes: await doc.save(), pages: records };
  };

  return { addPage, save };
}

/**
 * Hand the event loop a turn: a TASK, not a microtask, so input, paint and a
 * Cancel press get in between pages. A zero-delay timer, not
 * `scheduler.yield`: in Chromium 149 the work that resumes after
 * `scheduler.yield()` is never reported as a long task (measured 2026-11-18:
 * six 200 ms loops, the three after `scheduler.yield` missing from the
 * PerformanceObserver), so a page built on it would hide its own blocking
 * from every long-task instrument, ours and a visitor's browser's alike.
 */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export interface ScanBuildOptions {
  /**
   * Checked before and after every step — preparing a photo, adding its
   * page, saving the PDF; an aborted run rejects with an AbortError, even
   * when the step in hand finished (a finished save is not a result).
   */
  signal?: AbortSignal;
  /** Called before each photo is prepared: the 1-based page, and how many. */
  onPrepare?: (page: number, total: number) => void;
  /** Called after each page is made, with how many are done so far. */
  onPage?: (done: number, total: number) => void;
  /** Called once every page is in, as the PDF is saved. */
  onSave?: () => void;
  /** Orientation and margin for every page (default: Auto, no margin). */
  layout?: ScanLayout;
}

/**
 * Build one PDF, one page per photo, in the order given — the loop Scan to
 * PDF's page runs. With `prepare`, each item (a photo file, in the browser)
 * is turned into its page input only when its turn comes, and its page is
 * encoded before the next is prepared: one decoded photo in memory at a
 * time (all 60 planes of a 60-photo scan, ~260 MB, were held until the end —
 * perf sweep 2026-11-18).
 *
 * The event loop gets a TASK between preparing a page and encoding it, and
 * another after each page (perf sweep 2026-11-18, P1: the 60-page loop was
 * ONE task of ~20 s). In Chromium the photo's decode in `prepare` already
 * ends a task, so on the page the first turn is not what keeps it
 * responsive (review 2026-11-18: with both removed the responsiveness spec
 * still passed); they make the bound hold whatever `prepare` awaits —
 * `scan-to-pdf-yield.test.ts` pins both, on this loop.
 */
export function scansToPdf<T>(
  items: readonly T[],
  pageSize: ScanPageSizeId,
  options: ScanBuildOptions & { prepare: (item: T) => Promise<ScanPageInput> },
): Promise<ScanResult>;
// Last, so `Parameters<typeof scansToPdf>` reads the plain form.
export function scansToPdf(
  inputs: readonly ScanPageInput[],
  pageSize: ScanPageSizeId,
  options?: ScanBuildOptions,
): Promise<ScanResult>;
export async function scansToPdf<T>(
  items: readonly T[],
  pageSize: ScanPageSizeId,
  {
    signal,
    onPrepare,
    onPage,
    onSave,
    layout,
    prepare,
  }: ScanBuildOptions & {
    prepare?: (item: T) => Promise<ScanPageInput>;
  } = {},
): Promise<ScanResult> {
  if (items.length === 0) {
    throw new PdfEngineError("Add at least one photo first.");
  }
  const writer = await createScanWriter(pageSize, layout);
  for (const [index, item] of items.entries()) {
    signal?.throwIfAborted();
    onPrepare?.(index + 1, items.length);
    const input = prepare
      ? await prepare(item)
      : (item as unknown as ScanPageInput);
    if (prepare) await yieldToEventLoop();
    signal?.throwIfAborted();
    await writer.addPage(input);
    onPage?.(index + 1, items.length);
    await yieldToEventLoop();
  }
  signal?.throwIfAborted();
  onSave?.();
  const result = await writer.save();
  signal?.throwIfAborted();
  return result;
}

/** "scan-2026-10-30.pdf", from the day the scan was made. */
export function scanOutputName(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `scan-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.pdf`;
}

/** The size a photo is scaled to so its long side is at most the cap. */
export function scanTargetSize(
  width: number,
  height: number,
  maxSide = MAX_SCAN_SIDE_PX,
): { width: number; height: number } {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}
