/**
 * The frame of the shared page preview (`page-stamp-preview.tsx`): sizes
 * known before anything is read, so the preview's height never changes
 * after it is drawn. Imported only by the lazy preview modules; each editor
 * that waits for one keeps the same room with its own copy of these figures
 * (a module the three editors shared re-cut their first-load chunks: +1 KB
 * gz on Overlay and Resize, measured 2026-11-29), and the served-page test
 * "the preview's arrival moves nothing below it"
 * (`e2e/page-stamp-preview.spec.ts`) holds the two equal.
 *
 * WHY (2026-11-29, review of lane w2): each editor showed a 160 px box while
 * the preview's chunk loaded, and the preview's height then depended on the
 * page's shape, the caption's length and a status box that arrives after the
 * page's text is read. Whenever one of those changed after the pick's input
 * window, what follows the editor moved: `e2e/continue-chain.spec.ts` read
 * CLS 0.08-0.15 for Header & Footer in 1 of 20 runs on the lane's first
 * head. So the sheet is fitted into a square, the caption has room by page
 * count, and Header & Footer's status box has room of its own.
 */

/** Width (and height: the frame is square) the sheet is fitted into, CSS px. */
export const STAMP_PREVIEW_WIDTH = 320;

/**
 * Room for the caption, in CSS px: four lines of its 12 px text (line height
 * 1.625, 19.5 px), and with more than one page the Preview page field under
 * them (74 px with its gap). Measured 2026-11-29 at 390, 768 and 1280 px
 * wide: at most 59 px of text on one page and 133 px with the field.
 */
export function stampCaptionPx(pageCount: number): number {
  return pageCount > 1 ? 4 * 19.5 + 74 : 4 * 19.5;
}

/**
 * Header & Footer's status box under its preview (whether text already on
 * the page sits under a line), in CSS px: five lines of 14 px text at a line
 * height of 20, its 12 px padding top and bottom, and its border.
 */
export const HEADER_FOOTER_STATUS_PX = 5 * 20 + 2 * 12 + 2;

/** The square the sheet is fitted into. */
export const STAMP_FRAME_STYLE = {
  aspectRatio: "1 / 1",
  maxWidth: STAMP_PREVIEW_WIDTH,
} as const;
