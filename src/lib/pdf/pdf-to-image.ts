/**
 * Pure, DOM-free helpers for the "PDF to image" tools (PDF → PNG, PDF → JPG):
 * format/MIME/extension mapping, render-resolution presets, JPEG quality
 * clamping, the single-vs-ZIP decision, and download-file naming. The
 * browser-only rasterization (pdfjs + canvas) lives in "./render"; everything
 * here is plain data so it can be unit-tested exhaustively and imported from
 * anywhere without pulling in the heavy rendering pipeline.
 */

import { baseName, sanitizeSegment } from "./files";
import { formatPageNumbers, parsePageList } from "./ranges";
import {
  RASTER_RESOLUTIONS,
  type RasterFormat,
  type RasterResolution,
} from "./raster-format";
export {
  RASTER_RESOLUTIONS,
  rasterFormatForSlug,
  type RasterFormat,
  type RasterResolution,
} from "./raster-format";
// The choices WITH Custom live beside its range, out of `./raster-format`,
// which the catalogue puts in the /tools page's first load (review of audit
// pdf-to-jpg#4, 2026-12-06: they cost that page 46 B gz there).
export {
  RASTER_CUSTOM_DPI,
  RASTER_RESOLUTION_CHOICES,
} from "./raster-custom-dpi";

/**
 * Colour modes offered in the UI; the first is the default. "Black & white"
 * (audit pdf-to-jpg#7 and pdf-to-png#3, 2026-12-06) cuts each page into pure
 * black and white (`./raster-bilevel`): a true 1-bit PNG, or a one-component
 * JPEG of only black and white pixels, apart from JPEG's ringing.
 */
export const RASTER_COLORS = [
  { id: "color", label: "Colour" },
  { id: "gray", label: "Grayscale" },
  { id: "bw", label: "Black & white" },
] as const;

export type RasterColorId = (typeof RASTER_COLORS)[number]["id"];

/**
 * What Black & white makes, said under the Colour chips once it is chosen
 * and quoted by the tool pages. Measured 2026-12-06
 * (`raster-bilevel.test.ts`, on a text page AND a scanned page): the
 * 1-bit PNG was 29 to 700 times smaller than the Grayscale PNG on both, so
 * the PNG sentence says "much smaller". The black-and-white JPEG was larger
 * than the Grayscale JPEG on the text page and about half its size on the
 * scan, so the JPEG sentence claims no size at all
 * (`black-white-size-claims.test.ts`). HISTORY: it said "the file is not
 * smaller than Grayscale", measured on the text page alone, and false for
 * the scans it recommended (review, 2026-12-06).
 */
export const BLACK_WHITE_HINT: Record<RasterFormat, string> = {
  png: "Each page becomes pure black and white, saved as a true 1-bit PNG on a white background, much smaller than a Grayscale PNG of the same page.",
  jpg: "Each page becomes black and white. A JPEG cannot store true 1-bit pixels, so a few grey pixels can remain beside edges; for true 1-bit images, use PDF to PNG.",
};

/**
 * PDF to PNG's page background (audit pdf-to-png#5, 2026-11-07): white, as
 * every page was until then, or transparent wherever the page paints
 * nothing. PNG only — JPEG has no alpha channel.
 */
export const RASTER_BACKGROUNDS = [
  { id: "white", label: "White" },
  { id: "transparent", label: "Transparent" },
] as const;

export type RasterBackgroundId = (typeof RASTER_BACKGROUNDS)[number]["id"];

export const DEFAULT_RASTER_BACKGROUND: RasterBackgroundId = "white";

/** The section heading the runner shows and the page names. */
export const RASTER_BACKGROUND_LABEL = "Background";

/** Pages render in colour unless the reader picks Grayscale. */
export const DEFAULT_RASTER_COLOR: RasterColorId = "color";

/** Which pages to render: every page (the default), or a typed range. */
export interface RasterPageChoice {
  mode: "all" | "range";
  /** "1-3, 5" — read only while `mode` is "range". */
  range: string;
}

/**
 * The 0-based page indices to render, in reading order. A range goes through
 * the same parser Split and Extract Pages use (`parsePageList`), so "1-3,5",
 * "7-" and "-2" mean the same thing on every tool, and a range the PDF cannot
 * satisfy throws its `PageRangeError` with the parser's own words.
 */
export function rasterPageSelection(
  choice: RasterPageChoice,
  pageCount: number,
): number[] {
  if (choice.mode === "range") return parsePageList(choice.range, pageCount);
  return Array.from({ length: pageCount }, (_, i) => i);
}

/** Canvas / Blob MIME type for each output format. */
export const RASTER_MIME: Record<RasterFormat, string> = {
  png: "image/png",
  jpg: "image/jpeg",
};

/** Download-file extension for each output format. */
export const RASTER_EXT: Record<RasterFormat, string> = {
  png: "png",
  jpg: "jpg",
};

/** Default resolution id — a good balance of sharpness and file size. */
export const DEFAULT_RESOLUTION_ID = "high";

/** Resolve a preset id to its resolution, falling back to the default. */
export function resolutionById(id: string): RasterResolution {
  const found = RASTER_RESOLUTIONS.find((r) => r.id === id);
  if (found) return found;
  // The default id is guaranteed to exist in the preset list.
  return RASTER_RESOLUTIONS.find((r) => r.id === DEFAULT_RESOLUTION_ID)!;
}

/** PDF user space is 72 dpi; the pdfjs render scale to hit `dpi` is dpi / 72. */
export function rasterScaleForDpi(dpi: number): number {
  if (!Number.isFinite(dpi) || dpi <= 0) return 1;
  return dpi / 72;
}

/**
 * Cap on either rendered dimension (px) for full-page rasterization. Higher
 * than the thumbnail cap so print-DPI output stays crisp, but still bounds peak
 * canvas memory (one page's bitmap is freed before the next renders). Lives
 * here, beside the presets, because the tool pages state it: at Print, a page
 * larger than about 16 inches on a side is rendered below the preset.
 */
export const RASTER_MAX_DEVICE_PX = 5000;

/** Default JPEG quality (0..1) — high, visually near-lossless but compact. */
export const DEFAULT_JPEG_QUALITY = 0.92;

/**
 * PDF to JPG's Quality choice (audit pdf-to-jpg#3, 2026-11-07); until then
 * every JPEG was encoded at {@link DEFAULT_JPEG_QUALITY} and the page said
 * there was no quality slider. The default preset IS that quality, so a
 * reader who touches nothing gets the JPEGs they always got.
 */
export const RASTER_JPEG_QUALITIES = [
  { id: "smaller", label: "Smaller file", quality: 0.75 },
  { id: "standard", label: "Standard", quality: DEFAULT_JPEG_QUALITY },
  { id: "maximum", label: "Maximum", quality: 1 },
] as const;

export type RasterJpegQualityId = (typeof RASTER_JPEG_QUALITIES)[number]["id"];

export const DEFAULT_JPEG_QUALITY_ID: RasterJpegQualityId = "standard";

/** The section heading the runner shows and the page names. */
export const JPEG_QUALITY_LABEL = "Quality";

/** Resolve a quality preset id, falling back to the default preset. */
export function jpegQualityById(id: string) {
  return (
    RASTER_JPEG_QUALITIES.find((q) => q.id === id) ??
    RASTER_JPEG_QUALITIES.find((q) => q.id === DEFAULT_JPEG_QUALITY_ID)!
  );
}

/** Clamp a JPEG quality into canvas' meaningful [0.1, 1] range; NaN → default. */
export function clampJpegQuality(quality: number): number {
  if (!Number.isFinite(quality)) return DEFAULT_JPEG_QUALITY;
  return Math.min(1, Math.max(0.1, quality));
}

/**
 * How many rendered pages get a preview — and with it, their own download
 * button. The ZIP still holds every page. Here rather than in the runner
 * because the tool page says which pages can be saved one by one.
 */
export const RASTER_PREVIEW_LIMIT = 24;

/** More than one page is delivered as a ZIP; a single page downloads directly. */
export function shouldZipPages(pageCount: number): boolean {
  return pageCount > 1;
}

/** Zero-pad width so page numbers sort in reading order, e.g. 10 pages → 2. */
export function pageNumberWidth(pageCount: number): number {
  return String(Math.max(1, Math.floor(pageCount) || 1)).length;
}

/**
 * Download name for one rendered page. A single-page document keeps the source
 * name (`report.png`); multi-page documents get a zero-padded page suffix
 * (`report-page-03.png`) so the files sort in reading order.
 */
export function pageImageName(
  sourceName: string,
  index: number,
  pageCount: number,
  format: RasterFormat,
): string {
  const base = sanitizeSegment(baseName(sourceName ?? ""));
  const ext = RASTER_EXT[format];
  if (pageCount <= 1) return `${base}.${ext}`;
  const n = String(index + 1).padStart(pageNumberWidth(pageCount), "0");
  return `${base}-page-${n}.${ext}`;
}

/** Download name for the ZIP bundling every rendered page. */
export function zipOutputName(
  sourceName: string,
  format: RasterFormat,
): string {
  const base = sanitizeSegment(baseName(sourceName ?? ""));
  return `${base}-${format}.zip`;
}

/** The next preset below `id`, or `undefined` when `id` is already the lowest. */
export function lowerResolutionThan(id: string): RasterResolution | undefined {
  const at = RASTER_RESOLUTIONS.findIndex((r) => r.id === id);
  return at > 0 ? RASTER_RESOLUTIONS[at - 1] : undefined;
}

/**
 * The sentence appended to "the ZIP could not be prepared" on the PDF-to-image
 * result — only what the page can actually do. A lower preset makes smaller
 * images and so a smaller archive; per-page downloads exist only for pages that
 * have a preview button, which is not every page of a long document.
 */
export function zipFailureFallback({
  lowerResolution,
  everyPageHasButton,
}: {
  lowerResolution: string | undefined;
  everyPageHasButton: boolean;
}): string | undefined {
  const lower = lowerResolution
    ? `re-render at ${lowerResolution} resolution for a smaller ZIP`
    : null;
  const pages = everyPageHasButton
    ? "download the pages one at a time below"
    : null;
  if (lower && pages) return `If it keeps failing, ${lower}, or ${pages}.`;
  if (lower ?? pages) return `If it keeps failing, ${lower ?? pages}.`;
  return undefined;
}

/**
 * The longest page side, in inches, that `dpi` renders at full resolution
 * under the rasterizer's `maxDevicePx` cap — what a preset chip promises
 * before anything renders. Floored to a tenth, never rounded: 5000 / 300 is
 * 16.67 in, and "16.7 in" would name a 16.68 in page as safe when the cap
 * lowers it.
 */
export function rasterCapInches(dpi: number, maxDevicePx: number): string {
  return (Math.floor((maxDevicePx / dpi) * 10) / 10).toFixed(1);
}

/**
 * What the result panel says when the rasterizer rendered pages BELOW the DPI
 * the user picked — `null` when it did not. Pages longer than
 * `maxDevicePx / requestedDpi` inches are capped (see `RASTER_MAX_DEVICE_PX`);
 * the preset label alone would then overstate every one of them.
 *
 * The DPI is floored, never rounded: 213.8 DPI of scale is at most 213 DPI of
 * whole pixels, and the note exists to stop overstating.
 */
export function rasterCapNote(
  pages: readonly { dpi: number; dpiCapped: boolean }[],
  requestedDpi: number,
  maxDevicePx: number,
): string | null {
  const capped = pages.filter((p) => p.dpiCapped);
  if (capped.length === 0) return null;
  const floors = capped.map((p) => Math.floor(p.dpi));
  const lowest = floors.reduce((a, b) => Math.min(a, b));
  const same = floors.every((d) => d === lowest);
  const single = pages.length === 1;
  const subject = single
    ? "This page is"
    : capped.length === pages.length
      ? `All ${pages.length} pages are`
      : `${capped.length} of ${pages.length} pages are`;
  const verb = single ? "it was" : "they were";
  const at = same ? `${lowest} DPI` : `as low as ${lowest} DPI`;
  return `${subject} too large for ${requestedDpi} DPI — ${verb} rendered at ${at}, because images are limited to ${maxDevicePx.toLocaleString("en-US")} pixels on a side.`;
}

/**
 * What the result panel says when pages could not be rendered and were left
 * out (audit #37) — `null` when none were. The images that did render are
 * delivered; this names the ones that are missing, so a ZIP one page short
 * is never mistaken for the whole document. A lower preset is offered when
 * there is one: a page too heavy for the canvas at one DPI may fit at less.
 */
export function skippedPagesNote(
  failed: readonly number[],
  lowerResolution: string | undefined,
): string | null {
  if (failed.length === 0) return null;
  const numbers = formatPageNumbers(
    [...failed].sort((a, b) => a - b).map((i) => i + 1),
  );
  const subject =
    failed.length === 1
      ? `Page ${numbers} could not be rendered, so it was`
      : `Pages ${numbers} could not be rendered, so they were`;
  const retry = lowerResolution
    ? ` Rendering again at ${lowerResolution} may get ${failed.length === 1 ? "it" : "them"} through.`
    : "";
  return `${subject} left out; every other page is here.${retry}`;
}

/**
 * What the result panel says after the reader pressed Cancel (audit #37):
 * the run stopped, and the pages finished before it are kept.
 */
export function cancelledRunNote(done: number, asked: number): string {
  return `Rendering was stopped after ${done} of ${asked} pages; the pages finished before that are here.`;
}
