/**
 * What one PDF to SVG job may use. The process that reads the PDF has limits of
 * its own above these (`../isolate/limits`): 4 minutes and 4 GB for it and for
 * mutool together, enforced from outside.
 */
import { MAX_SVG_PAGES } from "@/lib/jobs/pdf-to-svg-results";

const MB = 1024 * 1024;

export const SVG_LIMITS = {
  /** Pages of one job. */
  pages: MAX_SVG_PAGES,
  /** Pages one mutool draws; a fault costs a new start, not the pages done. */
  pagesPerRun: 20,
  /** One page's file, as drawn and as delivered. */
  pageBytes: 50 * MB,
  /** What one mutool may leave on the disk before it is ended. */
  runBytes: 400 * MB,
  /** Every page of the download together. */
  jobBytes: 150 * MB,
  /** One mutool's time: a page that is slower than this is left out. */
  runMs: 60_000,
  /** Writing one page anew: past this it is too detailed for an SVG. */
  cleanMs: 30_000,
  /**
   * Turning print colours into screen colours, once and for the whole file
   * (`./print-colours`). It is taken out of `drawMs`.
   */
  screenColoursMs: 60_000,
  /** The PDF that comes out of it. */
  screenColoursBytes: 200 * MB,
  /**
   * All drawing together. What is drawn by then may be written anew for one
   * `cleanMs` more, and packing still fits.
   */
  drawMs: 150_000,
} as const;
export type SvgLimits = { -readonly [K in keyof typeof SVG_LIMITS]: number };
