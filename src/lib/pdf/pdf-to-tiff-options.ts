/**
 * PDF to TIFF's choices, names, limits and sentences: plain data, no DOM and
 * no renderer, so the runner, the tool page and the guides read one list
 * (audit catalogue-missing-tools#4 and search-demand#9, 2026-12-23).
 */
import { baseName, sanitizeSegment } from "./files";
import { MOSTLY_BLACK } from "./grayscale-bitonal";
import { pageNumberWidth } from "./pdf-to-image";
import { formatPageNumbers } from "./ranges";
import type { TiffPageMode } from "./tiff-encode";

/** The Resolution chips. The DPI is written into the TIFF. */
export const TIFF_RESOLUTIONS = [
  { id: "150", label: "Screen", dpi: 150 },
  { id: "200", label: "Fax", dpi: 200 },
  { id: "300", label: "Archive", dpi: 300 },
  { id: "400", label: "Fine", dpi: 400 },
  { id: "600", label: "Finest", dpi: 600 },
] as const;
export type TiffResolutionId = (typeof TIFF_RESOLUTIONS)[number]["id"];
export const DEFAULT_TIFF_RESOLUTION_ID: TiffResolutionId = "300";

export function tiffResolution(id: string) {
  return (
    TIFF_RESOLUTIONS.find((r) => r.id === id) ??
    TIFF_RESOLUTIONS.find((r) => r.id === DEFAULT_TIFF_RESOLUTION_ID)!
  );
}

/** The Colour chips, each with how its pages are stored. */
export const TIFF_COLORS: readonly {
  id: TiffPageMode;
  label: string;
  compression: string;
  hint: string;
}[] = [
  {
    id: "color",
    label: "Colour",
    compression: "LZW",
    hint: "24-bit colour, compressed with LZW. Nothing is lost, so photos make large files.",
  },
  {
    id: "gray",
    label: "Grayscale",
    compression: "LZW",
    hint: "256 shades of grey, compressed with LZW. Nothing is lost.",
  },
  {
    id: "bw",
    label: "Black & white",
    compression: "CCITT Group 4",
    hint: "One bit a pixel, compressed with CCITT Group 4, the kind fax and archive systems ask for. Grey text turns black and pale tints turn white. Green, turquoise, pink or orange highlighter turns black and hides the text under it, so use Grayscale for that. A photo keeps only its darkest shapes.",
  },
];
export const DEFAULT_TIFF_COLOR: TiffPageMode = "color";

export const tiffColor = (id: TiffPageMode) =>
  TIFF_COLORS.find((c) => c.id === id)!;

/** The File chips. */
export const TIFF_FILES = [
  { id: "one", label: "One TIFF" },
  { id: "each", label: "One TIFF per page" },
] as const;
export type TiffFilesId = (typeof TIFF_FILES)[number]["id"];
export const DEFAULT_TIFF_FILES: TiffFilesId = "one";
export const TIFF_FILES_LABEL = "File";

/**
 * The brightness cut for Black & white on white paper, scaled down by a
 * page's own paper as Grayscale PDF's is (`bitonalThreshold`).
 *
 * CHOSEN BY MEASURING, 2026-12-23 (10 pt text at 300 DPI, F1 of the black
 * pixels against the same text drawn in solid black; the test beside
 * `pdf-to-tiff.ts` keeps the rows that decide it):
 *
 *   text on white    cut 128   cut 170   cut 190   cut 200   Otsu
 *   black              1.000     0.943     0.923     0.910   0.984
 *   #888888            0.000     0.994     0.945     0.929   0.929
 *   #999999            0.000     0.965     0.971     0.944   0.928
 *   #AAAAAA            0.000     0.000     0.994     0.961   0.911
 *   #BBBBBB            0.000     0.000     0.903     0.990   0.910
 *
 * 128 loses all grey text and 170 (what Grayscale PDF and PDF to PNG use)
 * loses #AAAAAA. Otsu loses nothing here but turns half of a blank, noisy
 * scan black. 190 keeps every grey to #BBBBBB, and Word's "White, Darker
 * 25%" shading (#BFBFBF, 191) still falls to white. Its cost is slightly
 * heavier strokes on black text, and two highlighters: turquoise (179) and
 * orange (173) turn black here and would be white at 170. Pink (158) and
 * bright green (150) turn black at both. No one cut keeps a light-blue word
 * and drops a green band, so the result names the pages where an area turned
 * black ({@link tiffShadeNote}).
 */
export const TIFF_BW_CUT = 190;

/**
 * The most pixels on a side of a page: 12 inches at 600 DPI, so Letter and
 * A4 are never lowered. A larger page is drawn at a lower DPI, and the
 * result says which.
 */
export const TIFF_MAX_DEVICE_PX = 7200;

/**
 * The most page data one run may make. A TIFF points at its pages with
 * 32-bit offsets, and a reader that takes them as signed stops at 2 GB, so
 * this leaves half. Checked in Chromium on 2026-12-23: a run of photo pages
 * at 600 DPI stopped after 44 of 46, saved 1.09 GB, and libtiff read the
 * last page. Past this the run stops and keeps the pages it has, and the
 * result says so.
 */
export const TIFF_MAX_OUTPUT_BYTES = 1024 * 1024 * 1024;

/** How many pages the result shows, each with its size and its own download. */
export const TIFF_PREVIEW_LIMIT = 24;

const base = (sourceName: string) =>
  sanitizeSegment(baseName(sourceName ?? ""));

/** "report.tif": the file with every page. */
export const tiffOutputName = (sourceName: string) => `${base(sourceName)}.tif`;

/** "report-page-03.tif": page 3 of a 12-page PDF, numbered as in the PDF. */
export function tiffPageName(
  sourceName: string,
  index: number,
  documentPages: number,
): string {
  if (documentPages <= 1) return tiffOutputName(sourceName);
  const n = String(index + 1).padStart(pageNumberWidth(documentPages), "0");
  return `${base(sourceName)}-page-${n}.tif`;
}

/** "report-tiff.zip": the ZIP of one TIFF per page. */
export const tiffZipName = (sourceName: string) =>
  `${base(sourceName)}-tiff.zip`;

/** 612 points → "8.5"; never more than two decimals. */
const inches = (points: number) =>
  String(Math.round((points / 72) * 100) / 100);

/** "8.5 × 11 in · 2,550 × 3,300 px · 300 DPI": a page as it is in the file. */
export function tiffPageFacts(page: {
  pageWidth: number;
  pageHeight: number;
  width: number;
  height: number;
  dpi: number;
}): string {
  const n = (v: number) => v.toLocaleString("en-US");
  // Floored: 213.8 DPI of scale is not 214 DPI.
  return `${inches(page.pageWidth)} × ${inches(page.pageHeight)} in · ${n(page.width)} × ${n(page.height)} px · ${Math.floor(page.dpi + 1e-6)} DPI`;
}

/** What the result says when a run stopped at {@link TIFF_MAX_OUTPUT_BYTES}. */
export function tiffFullNote(done: number, asked: number): string {
  return `The pages reached ${TIFF_MAX_OUTPUT_BYTES / 1024 ** 3} GB, the most one run makes here, after ${done} of ${asked}. Those ${done} are here. Convert the rest with a page range, or choose Black & white or a lower resolution.`;
}

/** Names the pages that came out mostly black; null when none did. */
export function tiffBlackNote(
  pages: readonly { index: number; black?: number }[],
): string | null {
  const dark = pages.filter((p) => (p.black ?? 0) > MOSTLY_BLACK);
  if (dark.length === 0) return null;
  const numbers = formatPageNumbers(dark.map((p) => p.index + 1));
  return dark.length === 1
    ? `Page ${numbers} came out more than half black. Grayscale keeps a dark page or a photo readable.`
    : `Pages ${numbers} came out more than half black. Grayscale keeps dark pages and photos readable.`;
}

/**
 * Names the pages where a coloured or shaded area turned black over its text
 * (`tiff-shade.ts`); null when none did. A page more than half black is left
 * to {@link tiffBlackNote}.
 */
export function tiffShadeNote(
  pages: readonly { index: number; black?: number; shaded?: boolean }[],
): string | null {
  const hit = pages.filter((p) => p.shaded && (p.black ?? 0) <= MOSTLY_BLACK);
  if (hit.length === 0) return null;
  const numbers = formatPageNumbers(hit.map((p) => p.index + 1));
  return `A coloured or shaded area on page${hit.length === 1 ? "" : "s"} ${numbers} turned black, and dark text on it cannot be read. Grayscale keeps it readable.`;
}
