/**
 * PDF to JPG's and PDF to PNG's "Black & white" colour (audit pdf-to-jpg#7
 * and pdf-to-png#3, 2026-12-06): each rendered page's luminance plane cut
 * into pure black and pure white, at the same per-page cut Grayscale PDF's
 * Black and white uses (`bitonalThreshold`: 170 on white paper, scaled by the
 * page's own paper brightness, so a grey photocopy does not turn solid
 * black).
 *
 *  - PNG: a real 1-bit grayscale PNG (`./png-bilevel`), lossless, so every
 *    pixel is exactly 0 or 255 and a page of text is a fraction of the
 *    Grayscale PNG's size.
 *  - JPEG: the cut plane through the one-component encoder
 *    (`encodeGrayJpeg`). JPEG cannot store one bit per pixel and rings
 *    around hard edges, so a few pixels by each stroke come out grey; the
 *    page copy says so and points to PDF to PNG for true 1-bit output.
 *
 * Its own module, loaded only when Black & white is chosen or a grey JPEG
 * page is drawn: render.ts reaches it through `./gray-output`
 * (`rasterizePdfBilevel`), the chunk its grey JPEG encoder already had, so
 * it adds no entry to the runtime every page loads. It drives the shared
 * page loop (`capturePdfPages`) with its own encode step; render.ts,
 * shared with Grayscale, Compare and Scan, gains only that three-line door.
 */
import type { RasterFormat } from "./raster-format";
import { bitonalThreshold, packBitonal } from "./grayscale-bitonal";
import { encodeGrayJpeg } from "./gray-jpeg";
import { stampImageDpi } from "./image-dpi-stamp";
import { encodeBilevelPng } from "./png-bilevel";
import { clampJpegQuality, DEFAULT_JPEG_QUALITY } from "./pdf-to-image";
import {
  capturePdfPages,
  luminancePlane,
  type CapturedPage,
  type RasterPage,
  type RasterizeOptions,
} from "./render";

/** `plane` with every sample below `threshold` black (0), the rest white (255). */
export function thresholdPlane(
  plane: Uint8Array,
  threshold: number,
): Uint8Array {
  const out = new Uint8Array(plane.length);
  for (let i = 0; i < plane.length; i++)
    out[i] = plane[i]! < threshold ? 0 : 255;
  return out;
}

/** Encode one page's luminance plane as a black-and-white image. */
export async function encodeBilevel(
  plane: Uint8Array,
  width: number,
  height: number,
  format: RasterFormat,
  quality?: number,
): Promise<Uint8Array> {
  const threshold = bitonalThreshold(plane);
  if (format === "png")
    return encodeBilevelPng(
      packBitonal(plane, width, height, threshold),
      width,
      height,
    );
  return encodeGrayJpeg(
    thresholdPlane(plane, threshold),
    width,
    height,
    clampJpegQuality(quality ?? DEFAULT_JPEG_QUALITY),
  );
}

/**
 * {@link rasterizePdf}'s Black & white: the same pages, pixel cap, progress,
 * cancelling and per-page failure reporting, with each page encoded by
 * {@link encodeBilevel}. Always on white: a transparent page has no paper to
 * cut against, and 1-bit grey has no alpha.
 */
export async function rasterizeBilevel(
  bytes: Uint8Array,
  {
    format,
    quality,
    onPage,
    ...rest
  }: Omit<RasterizeOptions, "grayscale" | "transparent" | "background">,
): Promise<RasterPage[]> {
  const toRasterPage = ({ data, ...page }: CapturedPage<Uint8Array>) => ({
    ...page,
    bytes: data,
  });
  const pages = await capturePdfPages(bytes, {
    ...rest,
    capture: async (canvas, { dpi }) => {
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const image = await encodeBilevel(
        luminancePlane(data),
        canvas.width,
        canvas.height,
        format,
        quality,
      );
      return stampImageDpi(image, dpi);
    },
    onPage: onPage && ((page) => onPage(toRasterPage(page))),
  });
  return pages.map(toRasterPage);
}
