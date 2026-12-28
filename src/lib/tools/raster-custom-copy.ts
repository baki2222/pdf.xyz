/**
 * What PDF to JPG's and PDF to PNG's pages say about the Custom DPI's top
 * end — review of audit pdf-to-jpg#4, 2026-12-06.
 *
 * HISTORY: the pages offered Custom "from 50 to 600", "600 for fine print"
 * and "for anything in between, or above", while no side of a page image may
 * pass `RASTER_MAX_DEVICE_PX`: an A4 page asked for at 600 DPI came out at
 * 427 DPI, a US Letter page at 454. Only a page up to 8.3 inches long gets
 * 600. The lane's own 600 DPI proof used a 5 x 7 in card, the one shape
 * where it works.
 *
 * Every figure here is computed by the renderer's own function
 * (`rasterPageScale`) on the page sizes the image tools offer, and floored
 * the way the result's note floors it, so the page and the note agree.
 * Server-side copy only: no runner imports this module.
 */
import { RASTER_CUSTOM_DPI } from "@/lib/pdf/raster-custom-dpi";
import { IMAGE_PAGE_SIZES } from "@/lib/pdf/image-page-layout";
import { RASTER_MAX_DEVICE_PX, rasterPageScale } from "@/lib/pdf/render-utils";
import { rasterCapInches } from "@/lib/pdf/pdf-to-image";

/** The DPI a portrait page of `id` (from IMAGE_PAGE_SIZES) gets at `dpi`. */
export function dpiOnPaper(id: string, dpi: number): number {
  const size = IMAGE_PAGE_SIZES.find((s) => s.id === id)?.size;
  if (!size) throw new Error(`raster-custom-copy: no page size "${id}"`);
  return Math.floor(rasterPageScale(size.width, size.height, dpi).dpi);
}

const max = RASTER_CUSTOM_DPI.max;

/**
 * "No side of a page image can be more than 5,000 pixels, so 600 DPI fits
 * only a page up to 8.3 inches long: an A4 page comes out at about 427 DPI
 * and a US Letter page at about 454, and the result says so."
 */
export const CUSTOM_DPI_CEILING_SENTENCE = `No side of a page image can be more than ${RASTER_MAX_DEVICE_PX.toLocaleString("en-US")} pixels, so ${max} DPI fits only a page up to ${rasterCapInches(max, RASTER_MAX_DEVICE_PX)} inches long: an A4 page comes out at about ${dpiOnPaper("a4", max)} DPI and a US Letter page at about ${dpiOnPaper("letter", max)}, and the result says so.`;

/** True of every colour mode: `pdf-to-image-dpi.test.ts` reads it back. */
export const STATED_DPI_SENTENCE =
  "Each image states the DPI it was made at, so a program that reads it opens the page at its size on paper.";
