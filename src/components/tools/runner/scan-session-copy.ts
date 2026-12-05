import {
  MAX_SCAN_PAGES,
  SCAN_PAGES_WARN_AT,
} from "@/lib/pdf/scan-session-store";

/**
 * Scan to PDF's words for the page ceiling and the kept session (audit
 * scan-to-pdf#4), one owner each: the runner shows them and the tool page
 * quotes them. Figures come from the constants that enforce them
 * (`@/lib/pdf/scan-session-store`).
 */

/** Why there is a ceiling. */
export const SCAN_CEILING_REASON =
  "Every page is made into one PDF inside this browser tab, and on a phone the browser can close a tab that grows too large, losing the scan.";

/** Shown from SCAN_PAGES_WARN_AT pages on. */
export function scanCeilingNote(pages: number): string {
  const left = MAX_SCAN_PAGES - pages;
  return left > 0
    ? `${pages} of ${MAX_SCAN_PAGES} pages. A scan holds at most ${MAX_SCAN_PAGES} pages: ${SCAN_CEILING_REASON} For more, create this PDF and start another.`
    : `This scan has ${MAX_SCAN_PAGES} pages, the most one scan holds. ${SCAN_CEILING_REASON} Create this PDF, then start another for the rest.`;
}

/** A photo turned away because the scan is full. */
export const SCAN_FULL_REASON = `This scan already has ${MAX_SCAN_PAGES} pages, the most one scan holds. Create this PDF, then start another.`;

export const SCAN_RESTORE_LABEL = "Restore";
export const SCAN_DISCARD_LABEL = "Discard";

/** The offer after a reload or a closed tab. */
export function scanRestoreOffer(photos: number): string {
  return `${photos} photo${photos === 1 ? "" : "s"} from a scan you had not finished ${photos === 1 ? "is" : "are"} still on this device. Restore ${photos === 1 ? "it" : "them"} to carry on, or discard ${photos === 1 ? "it" : "them"}.`;
}

export { MAX_SCAN_PAGES, SCAN_PAGES_WARN_AT };
