/**
 * Scan to PDF's webcam words, one owner each: the live view shows them and
 * the tool page quotes them.
 *
 * NOT a "use client" module, on purpose. The tool page's content
 * (`src/lib/tools/content/scan-to-pdf.ts`) is rendered on the server, and a
 * server module that imports from a "use client" module gets a client
 * reference in place of every export: a string label became the source of a
 * function that throws "Attempted to call ... from the server", and the
 * served page printed it in its steps, its answers and its structured data
 * (review of audit lane w1, 2026-11-29). The labels lived in
 * `./scan-camera.tsx` then. `src/deploy/ssr-content.test.ts` now reads every
 * built page for that stub, and `src/lib/tools/content-client-imports.test.ts`
 * refuses a content or guide module that reaches a "use client" module.
 */

export const CAMERA_CAPTURE_LABEL = "Capture page";
export const CAMERA_DONE_LABEL = "Done";
export const CAMERA_FALLBACK_LABEL = "Choose photos instead";
