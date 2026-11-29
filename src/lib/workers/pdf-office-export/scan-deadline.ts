/**
 * How long the worker spends reading a PDF's pages for PDF to PowerPoint
 * (and the other PDF to Office exports) before it gives up: the figure the
 * tool page states (audit wave 2 pdf-to-powerpoint#2).
 *
 * The deadline the worker applies is `pdf-text/native-config.ts`'s
 * `timeoutMs`, passed by `./native` as `limits.scanTimeoutMs`. This module
 * is the figure the PAGE states; `./scan-deadline.test.ts` holds the two
 * equal through the daemon's own factory, so the page cannot name a time the
 * worker does not keep. Kept free of imports so the tool page can read it
 * without loading the page reader. The sentence itself lives in the page's
 * content file, inside the copy guards' walk.
 */

/** The page scan's deadline per attempt, in milliseconds. */
export const PAGE_SCAN_DEADLINE_MS = 120_000;
