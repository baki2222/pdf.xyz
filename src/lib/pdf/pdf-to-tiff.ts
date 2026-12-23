/**
 * PDF to TIFF's run: each page drawn by pdf.js, read off its canvas a band of
 * rows at a time, compressed (`./tiff-encode`), and let go before the next
 * page is drawn. What stays is one Blob of compressed data and a few numbers
 * a page, so memory follows the largest page and not the document.
 *
 * Loaded when a run starts, never with the page.
 */
import { bitonalThreshold, blackShare } from "./grayscale-bitonal";
import {
  TIFF_BW_CUT,
  TIFF_MAX_DEVICE_PX,
  TIFF_MAX_OUTPUT_BYTES,
  TIFF_PREVIEW_LIMIT,
} from "./pdf-to-tiff-options";
import {
  capturePdfPages,
  luminancePlane,
  type RasterPageFailure,
} from "./render";
import { rasterPageScale } from "./render-utils";
import { areaTurnedBlack } from "./tiff-shade";
import {
  encodeLzw,
  encodeTiffBilevel,
  lzwRowsPerStrip,
  predictRow,
  type EncodedTiffPage,
  type TiffPageMode,
} from "./tiff-encode";

export { assembleTiff } from "./tiff-encode";
export { zipBlobs } from "./zip-blobs";

/** One converted page: its data, and what the result says about it. */
export interface TiffRunPage extends EncodedTiffPage {
  /** 0-based index in the PDF. */
  index: number;
  /** The page's size as displayed, in points. */
  pageWidth: number;
  pageHeight: number;
  dpiCapped: boolean;
  undecodedImages: number;
  /** A small PNG of the page as stored, as a data: URL; the first pages only. */
  preview: string | null;
  /** The share of the page that came out black; black and white only. */
  black?: number;
  /** A coloured or shaded area turned black; black and white only. */
  shaded?: boolean;
}

export interface TiffRunOptions {
  mode: TiffPageMode;
  dpi: number;
  pages: readonly number[];
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  onPageFailed?: (failure: RasterPageFailure) => void;
  /** For tests: stands in for {@link TIFF_MAX_OUTPUT_BYTES}. */
  maxBytes?: number;
}

export interface TiffRun {
  pages: TiffRunPage[];
  /** True when the run stopped because the pages reached the size limit. */
  full: boolean;
}

/** Rows read from the canvas at once; a whole number of strips. */
const BAND_ROWS = 256;
const PREVIEW_PX = 240;

/** Let the tab answer a tap (Cancel) if this page has held it a while. */
function breather(): () => Promise<void> {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < 60) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
    since = performance.now();
  };
}

/**
 * One drawn page, compressed. `null` when the canvas holds nothing: a browser
 * that cannot make a canvas this large may hand back transparent pixels
 * instead of an error, and those would become a solid black page. A page here
 * is always painted on opaque white.
 *
 * With `paintBits` a black-and-white page is drawn back on the canvas as the
 * bits that were stored, so its preview shows what the cut did. `dpi` is the
 * page's own scale, for the size of an area that turned black.
 */
export async function encodeTiffCanvas(
  canvas: HTMLCanvasElement,
  mode: TiffPageMode,
  paintBits = false,
  dpi = 150,
): Promise<
  | (Pick<EncodedTiffPage, "rowsPerStrip" | "strips" | "data"> & {
      black?: number;
      shaded?: boolean;
    })
  | null
> {
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const { width, height } = canvas;
  const read = (y: number, rows: number) =>
    ctx.getImageData(0, y, width, rows).data;
  if (read(0, 1)[3] !== 255 || read(height - 1, 1)[3] !== 255) return null;

  const rest = breather();
  if (mode === "bw") {
    const plane = new Uint8Array(width * height);
    for (let y = 0; y < height; y += BAND_ROWS) {
      const rows = Math.min(BAND_ROWS, height - y);
      plane.set(luminancePlane(read(y, rows)), y * width);
      await rest();
    }
    const cut = bitonalThreshold(plane, TIFF_BW_CUT);
    const strip = encodeTiffBilevel(plane, width, height, cut);
    if (paintBits) {
      for (let y = 0; y < height; y += BAND_ROWS) {
        const image = ctx.getImageData(
          0,
          y,
          width,
          Math.min(BAND_ROWS, height - y),
        );
        for (let i = 0, p = y * width; i < image.data.length; i += 4, p++) {
          const v = plane[p]! < cut ? 0 : 255;
          image.data[i] = image.data[i + 1] = image.data[i + 2] = v;
        }
        ctx.putImageData(image, 0, y);
        await rest();
      }
    }
    return {
      black: blackShare(plane, cut),
      shaded: areaTurnedBlack(plane, width, height, cut, dpi),
      rowsPerStrip: height,
      strips: [strip.byteLength],
      data: new Blob([strip as BlobPart]),
    };
  }

  const perPixel = mode === "color" ? 3 : 1;
  const rowBytes = width * perPixel;
  const rowsPerStrip = lzwRowsPerStrip(rowBytes);
  const bandRows = rowsPerStrip * Math.ceil(BAND_ROWS / rowsPerStrip);
  const strips: Uint8Array[] = [];
  for (let top = 0; top < height; top += bandRows) {
    const rows = Math.min(bandRows, height - top);
    const pixels = read(top, rows);
    const samples = mode === "color" ? rgbOf(pixels) : luminancePlane(pixels);
    for (let y = 0; y < rows; y++)
      predictRow(samples, y * rowBytes, rowBytes, perPixel);
    for (let y = 0; y < rows; y += rowsPerStrip) {
      strips.push(
        encodeLzw(
          samples.subarray(
            y * rowBytes,
            Math.min(y + rowsPerStrip, rows) * rowBytes,
          ),
        ),
      );
      await rest();
    }
  }
  return {
    rowsPerStrip,
    strips: strips.map((s) => s.byteLength),
    data: new Blob(strips as BlobPart[]),
  };
}

/** RGBA to RGB. */
function rgbOf(rgba: Uint8ClampedArray): Uint8Array {
  const out = new Uint8Array((rgba.length >> 2) * 3);
  for (let i = 0, o = 0; i < rgba.length; i += 4) {
    out[o++] = rgba[i]!;
    out[o++] = rgba[i + 1]!;
    out[o++] = rgba[i + 2]!;
  }
  return out;
}

/**
 * The page as stored, small: no browser but Safari draws a TIFF. The canvas
 * scaled down, its colour dropped for the two kinds that keep none.
 */
function previewOf(
  canvas: HTMLCanvasElement,
  mode: TiffPageMode,
): string | null {
  try {
    const scale = PREVIEW_PX / Math.max(canvas.width, canvas.height);
    const small = document.createElement("canvas");
    small.width = Math.max(1, Math.round(canvas.width * scale));
    small.height = Math.max(1, Math.round(canvas.height * scale));
    const ctx = small.getContext("2d");
    if (!ctx) return null;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(canvas, 0, 0, small.width, small.height);
    if (mode !== "color") {
      const image = ctx.getImageData(0, 0, small.width, small.height);
      const plane = luminancePlane(image.data);
      for (let i = 0; i < plane.length; i++)
        image.data.fill(plane[i]!, i * 4, i * 4 + 3);
      ctx.putImageData(image, 0, 0);
    }
    const url = small.toDataURL("image/png");
    small.width = small.height = 0;
    return url;
  } catch {
    return null; // A picture beside the list, never the result.
  }
}

/** Convert the chosen pages, in order. */
export async function convertPdfToTiff(
  bytes: Uint8Array,
  {
    mode,
    dpi,
    pages: wanted,
    signal,
    onProgress,
    onPageFailed,
    maxBytes = TIFF_MAX_OUTPUT_BYTES,
  }: TiffRunOptions,
): Promise<TiffRun> {
  // The run's own stop, beside the reader's: a full file ends it early with
  // the pages made so far, as Cancel does.
  const stop = new AbortController();
  const onAbort = () => stop.abort();
  if (signal?.aborted) stop.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  let made = 0;
  let full = false;
  let previews = 0;
  try {
    const captured = await capturePdfPages(bytes, {
      dpi,
      pages: wanted,
      maxDevicePx: TIFF_MAX_DEVICE_PX,
      signal: stop.signal,
      onProgress: (done, total) => {
        onProgress?.(done, total);
        // Checked between pages, after the page is kept: the page that
        // reaches the limit is in the file, and no page after it.
        if (made >= maxBytes && done < total) {
          full = true;
          stop.abort();
        }
      },
      onPageFailed,
      capture: async (canvas, info) => {
        const pictured = previews++ < TIFF_PREVIEW_LIMIT;
        // The scale the page was drawn at, which is what the file states.
        const drawn = rasterPageScale(
          info.pageWidth,
          info.pageHeight,
          dpi,
          TIFF_MAX_DEVICE_PX,
        );
        const encoded = await encodeTiffCanvas(
          canvas,
          mode,
          pictured,
          drawn.dpi,
        );
        if (!encoded) return null;
        made += encoded.data.size;
        const preview = pictured ? previewOf(canvas, mode) : null;
        return {
          ...encoded,
          preview,
          mode,
          dpi: drawn.dpi,
        };
      },
    });
    return {
      full,
      pages: captured.map(({ data, ...page }) => ({ ...page, ...data })),
    };
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}
