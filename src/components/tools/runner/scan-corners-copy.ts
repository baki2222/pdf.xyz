/**
 * The words of Scan to PDF's crop and straighten (audit scan-to-pdf#1), one
 * owner each: the page tile and the corner editor show them, and the tool
 * page and the phone guide quote them. Not a "use client" module, for the
 * reason `./scan-camera-copy` gives.
 */

/** The button on each page's tile, and the editor's heading. */
export const CORNERS_LABEL = "Crop and straighten";
export const CORNERS_APPLY_LABEL = "Apply";
export const CORNERS_WHOLE_LABEL = "Use whole photo";
export const CORNERS_SUGGEST_LABEL = "Find page edges";

/** The four handles, clockwise from the top left. */
export const CORNER_NAMES = [
  "Top left corner",
  "Top right corner",
  "Bottom right corner",
  "Bottom left corner",
] as const;

export const CORNERS_HINT =
  "Drag each corner onto a corner of the paper. By keyboard, Tab to a corner and move it with the arrow keys; hold Shift for bigger steps.";

/** What the editor opened on. */
export const CORNERS_FOUND =
  "These corners are a suggestion from the photo. Check each one before you apply.";
export const CORNERS_NOT_FOUND =
  "The page's four corners were not all found, so the handles start at the edges of the photo.";
export const CORNERS_KEPT = "The corners are where you left them.";
/** The editor's own code did not arrive; shown on the page's tile. */
export const CORNERS_LOAD_FAILED = `The corner editor didn't load. Check your connection and press ${CORNERS_LABEL} again.`;
/** A move that would cross or flatten the shape. */
export const CORNERS_REFUSED =
  "That would cross or flatten the page, so the corner stays where it is.";
