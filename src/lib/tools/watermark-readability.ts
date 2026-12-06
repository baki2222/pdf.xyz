/**
 * How small a shrunk watermark may get before the result warns about it
 * (audit watermark-pdf#5, 2026-11-06). The engine shrinks a mark too wide for
 * a page to the largest size that fits, with no lower floor, and reports the
 * smallest text size it drew (`WatermarkReport.smallestFontSize`). This adds
 * a WARNING, not a floor: the mark is still drawn at the size that fits.
 *
 * Its own module, imported by the editor, the batch and the tool's page copy.
 * The editor is in the watermark page's first load, so these words are too
 * (that page only; measured with the rest of lane w5b's growth).
 */

/**
 * Below this many points a watermark is likely too small to read. Body text
 * is printed at 10 to 12 pt in full black; a watermark is drawn faint (18%
 * opacity by default) and usually tilted, so it needs at least the top of
 * that range to be read at all.
 */
export const MIN_READABLE_WATERMARK_PT = 12;

/** "9.4 pt", "24 pt": one decimal below 10, whole points from 10 up. */
export function watermarkPtLabel(points: number): string {
  const shown = points < 10 ? Math.floor(points * 10) / 10 : Math.floor(points);
  return `${shown} pt`;
}

/** What the result says about a shrink: the line, and a warning or null. */
export interface WatermarkShrinkNote {
  /** "Shrunk to fit on 1 of 3 pages, down to 9.4 pt", or null for no shrink. */
  shrunk: string | null;
  /** Said when the smallest text drawn is under the readable size. */
  warning: string | null;
}

/**
 * The shrink as a person reads it. `kind` is the mark: an image has no point
 * size (the report's figure is the untouched slider value), so only text
 * names one or warns.
 */
export function watermarkShrinkNote(
  report: { shrunkPages: number; pages: number; smallestFontSize: number },
  kind: "text" | "image",
): WatermarkShrinkNote {
  if (report.shrunkPages === 0) return { shrunk: null, warning: null };
  const plural = report.pages === 1 ? "" : "s";
  const where = `Shrunk to fit on ${report.shrunkPages} of ${report.pages} page${plural}`;
  if (kind === "image") return { shrunk: where, warning: null };
  const pt = watermarkPtLabel(report.smallestFontSize);
  return {
    shrunk: `${where}, down to ${pt}`,
    warning:
      report.smallestFontSize < MIN_READABLE_WATERMARK_PT
        ? `At ${pt} the watermark may be too small to read. Shorten the text so it can be drawn larger.`
        : null,
  };
}
