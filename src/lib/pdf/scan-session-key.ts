/**
 * Scan to PDF's session database name — a leaf, so the browser-storage
 * registry (`src/lib/browser-storage.ts`, rendered by /privacy) can name it
 * without importing the IndexedDB code that opens it (`./scan-session-store`).
 */
export const SCAN_SESSION_DB_NAME = "pdfxyz-scan-session";

/**
 * How long a kept scan lasts after its last change, in hours, and in
 * milliseconds for the store that enforces it (`./scan-session-store`, which
 * deletes an older session when it reads one). A leaf too, so the copy that
 * states it (/privacy, the tool page) reads the figure that is enforced.
 */
export const SCAN_SESSION_LIFETIME_HOURS = 24;
export const SCAN_SESSION_LIFETIME_MS =
  SCAN_SESSION_LIFETIME_HOURS * 60 * 60 * 1000;
