/**
 * How many note and heading targets, book-wide, EPUB to PDF points at
 * their exact page (audit wave 2 epub-to-pdf#2), as a LEAF module so the
 * page copy can state the figure without loading the engine. Past it, a
 * link or bookmark opens its chapter's first page, as before; the FAQ on
 * /tools/epub-to-pdf says so, and `anchors.test.ts` holds `anchorTargets`
 * to this cap.
 */
export const MAX_ANCHOR_TARGETS = 5_000;
