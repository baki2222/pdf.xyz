/**
 * Text to PDF's heading controls (audit text-to-pdf#6, 2026-12-06), one
 * owner for the words the panel shows and the tool page repeats: the page
 * names these controls by reading them from here, so a renamed control
 * cannot leave the page describing one that is gone.
 */

/** The box that holds the heading; it starts on the loaded file's name. */
export const TEXT_HEADING_LABEL = "Heading";

/** The switch that draws the heading at the top of every page, or not. */
export const TEXT_SHOW_HEADING_LABEL = "Show heading on pages";

/** Under the box: where the heading goes, shown or not. */
export const TEXT_HEADING_HINT =
  "Starts as the file's name; clear it for pages with no heading. It is also saved as the PDF's Title, which many readers show in the window or tab, even when it is not shown on the pages; a cleared box saves the file's name there.";
