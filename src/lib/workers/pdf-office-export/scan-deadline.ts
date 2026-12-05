/**
 * How long the worker spends reading a PDF for PDF to PowerPoint (and the
 * other PDF to Office exports) before it gives up: the figure the tool page
 * states (audit wave 2 pdf-to-powerpoint#2).
 *
 * Reading is two runs in a row, each with its own deadline: pdftotext
 * first (`PDF_TEXT_DEADLINE_MS`), then the page scan
 * (`PAGE_SCAN_DEADLINE_MS`; a damaged file's rebuild and the rebuilt
 * copy's scan share that deadline, `repairWithin` in `./engine`).
 * The page states their SUM. Until the 2026-11-29 review it stated the
 * scan's 2 minutes alone, while the worst case was 4.
 *
 * Both are `pdf-text/native-config.ts`'s `timeoutMs` by default, which an
 * env var can override; `./native` CLAMPS both to these figures, so no
 * override in a deployment the repo cannot see can make the page's "at
 * most" false (a constant and an env var have no relationship to
 * constrain, so the bound is enforced where it is applied).
 * `./scan-deadline.test.ts` holds all of it through the daemon's own
 * factory. Kept free of imports so the tool page can read it without
 * loading the page reader.
 */

/** pdftotext's deadline per attempt, in milliseconds. */
export const PDF_TEXT_DEADLINE_MS = 120_000;

/** The page scan's deadline per attempt, in milliseconds. */
export const PAGE_SCAN_DEADLINE_MS = 120_000;

/** The most a PDF to Office export spends reading one PDF: both runs. */
export const PDF_READING_LIMIT_MS =
  PDF_TEXT_DEADLINE_MS + PAGE_SCAN_DEADLINE_MS;
