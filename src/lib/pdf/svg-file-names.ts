/**
 * What PDF to SVG's files are called: PDF to JPG's names (`./pdf-to-image`),
 * so a page has one number in both tools. A leaf of the worker's engine.
 */
import { baseName, sanitizeSegment } from "./files";
import { pageNumberWidth } from "./pdf-to-image";

/** `plan-page-03.svg`; a PDF of one page keeps its own name. */
export function svgPageFileName(
  stem: string,
  page: number,
  pageCount: number,
): string {
  if (pageCount <= 1) return `${stem}.svg`;
  const number = String(page).padStart(pageNumberWidth(pageCount), "0");
  return `${stem}-page-${number}.svg`;
}

export const svgZipName = (stem: string): string => `${stem}-svg.zip`;

/** The upload's name without its ending, short enough for any file system. */
export const svgStem = (sourceName: string): string =>
  sanitizeSegment(baseName(sourceName)).slice(0, 100).trim() || "document";
