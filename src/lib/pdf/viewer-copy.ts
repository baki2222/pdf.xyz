import {
  MAX_ZOOM,
  MIN_ZOOM,
  VIEWER_MAX_TEXT_ITEMS,
  VIEWER_PRINT_DPI,
  VIEWER_PRINT_MAX_PAGES,
  VIEWER_PRINT_MAX_PIXELS,
  type PrintPlan,
} from "./viewer-geometry";

/**
 * The PDF Viewer's words: its control labels (which the tool page's steps
 * quote by import, so a renamed button renames the step) and the notes it
 * shows. Every figure is read from the constant it states.
 */

export const VIEWER_LABELS = {
  thumbnails: "Thumbnails",
  bookmarks: "Bookmarks",
  previous: "Previous page",
  next: "Next page",
  pageNumber: "Page number",
  zoomOut: "Zoom out",
  zoomIn: "Zoom in",
  zoom: "Zoom",
  fitWidth: "Fit width",
  fitPage: "Fit page",
  rotate: "Rotate view",
  search: "Search",
  searchField: "Find in document",
  matchCase: "Match case",
  previousMatch: "Previous match",
  nextMatch: "Next match",
  fullScreen: "Full screen",
  exitFullScreen: "Exit full screen",
  print: "Print",
  printFrom: "Print from page",
  download: "Download PDF",
  doMore: "Do more with this PDF",
} as const;

const pct = (zoom: number) => `${Math.round(zoom * 100)}%`;

/** The zoom range the buttons and menu cover, as the copy states it. */
export const VIEWER_ZOOM_RANGE = `${pct(MIN_ZOOM)} to ${pct(MAX_ZOOM)}`;

export const VIEWER_ROTATE_NOTE =
  "Rotate view turns the pages on this screen only; the file is not changed.";

/**
 * Said once the file holds an image over the browser's raster budget, which
 * this view leaves out (pdf.js skips it before decoding it). The file's
 * fact, never a page's: pdf.js does not report which page skipped it, so
 * no page is named.
 */
export const VIEWER_IMAGE_NOTE =
  "Some large images are not drawn in this view: they are bigger than a browser tab can decode safely. The file itself is unchanged.";

export const VIEWER_PAGE_FAILED = "This page could not be drawn.";

/**
 * On a page whose text passed the item cap: what can be selected (and
 * searched) is its first part, said where the selection is made, not only
 * in a search's tally.
 */
export const VIEWER_TEXT_CAPPED_NOTE = `Only the first ${VIEWER_MAX_TEXT_ITEMS.toLocaleString("en-US")} pieces of text on this page can be selected or searched.`;

/** Print's description while the page sizes it plans from are still read. */
export const VIEWER_PRINT_WAITING =
  "Print is ready once the page sizes are read.";

/**
 * Which pages a print sends when it is not all of them, why it stops, and
 * where the next part starts. Null when it sends the whole document.
 *
 * Until 2026-12-28 it read "Printing pages 1 to 45 of 60" before anything was
 * printed, and sent the reader to another program for the other pages.
 */
export function viewerPrintNote(plan: PrintPlan, total: number): string | null {
  const from = (plan.pages[0]?.index ?? 0) + 1;
  const to = from + plan.pages.length - 1;
  if (from === 1 && to >= total) return null;
  const n = (page: number) => page.toLocaleString("en-US");
  const pages =
    from === to ? `page ${n(from)}` : `pages ${n(from)} to ${n(to)}`;
  const sends = `Print sends ${pages} of ${n(total)}.`;
  if (plan.stoppedBy === null) return sends;
  const why =
    plan.stoppedBy === "pages"
      ? `One print holds at most ${VIEWER_PRINT_MAX_PAGES} pages`
      : `Each page is drawn as an image at ${VIEWER_PRINT_DPI} dpi, and one print holds at most ${VIEWER_PRINT_MAX_PIXELS / 1_000_000} megapixels`;
  return `${sends} ${why}. The next part starts at page ${n(to + 1)}.`;
}
