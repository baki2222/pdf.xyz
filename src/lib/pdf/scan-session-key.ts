/**
 * Scan to PDF's session database name — a leaf, so the browser-storage
 * registry (`src/lib/browser-storage.ts`, rendered by /privacy) can name it
 * without importing the IndexedDB code that opens it (`./scan-session-store`).
 */
export const SCAN_SESSION_DB_NAME = "pdfxyz-scan-session";
