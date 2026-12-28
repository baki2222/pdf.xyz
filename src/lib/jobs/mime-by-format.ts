/**
 * The exact MIME types each catalogue format is accepted as, and the one type
 * a client must DECLARE for a file of that format.
 *
 * A leaf module on purpose — no imports — so the browser job clients can use
 * it without pulling `validation.ts` (and through it the whole tool catalogue)
 * into the client bundle. `validation.ts` re-exports `MIME_BY_FORMAT` from
 * here, so the server's per-tool contract and the client's declaration are
 * literally the same table.
 *
 * ── WHY THE DECLARATION LIVES HERE ──────────────────────────────────────────
 *
 * Until 2026-09-27 the shared browser job runner (`runSecurityJob` in
 * `@/lib/workers/pdf-security-client`) declared every upload as
 * `application/pdf`, a constant written when that runner only served Protect
 * and Unlock. It was later reused for Word, Excel, PowerPoint and HTML to PDF,
 * and the intake rejects a `.docx` declared as a PDF — correctly:
 *
 *   POST /api/uploads {tool:"word-to-pdf", files:[{filename:"letter.docx",
 *                      contentType:"application/pdf"}]}
 *   → 415 "A file's declared type does not match its filename extension."
 *
 * Measured against production that day for all four tools. Every real user of
 * those four tools had been refused before a byte was uploaded — while
 * `worker:prove-tools` reported all four PASS, because the proof harness builds
 * its own requests with the right types and never runs the browser client.
 * The proof was measuring the path next to the one users take.
 *
 * `mime-by-format.test.ts` now sends the client's declaration for every format
 * of every upload-backed tool through the REAL intake gate and the REAL
 * per-tool validator, so the two cannot disagree again without a red test.
 */
export const MIME_BY_FORMAT: Record<string, readonly string[]> = {
  PDF: ["application/pdf"],
  DOC: ["application/msword"],
  DOCX: [
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ],
  XLS: ["application/vnd.ms-excel"],
  XLSX: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  CSV: ["text/csv"],
  PPT: ["application/vnd.ms-powerpoint"],
  PPTX: [
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ],
  ODT: ["application/vnd.oasis.opendocument.text"],
  ODS: ["application/vnd.oasis.opendocument.spreadsheet"],
  ODP: ["application/vnd.oasis.opendocument.presentation"],
  // 2026-11-29 (audit wave 2 powerpoint-to-pdf#2): PowerPoint Show and
  // template files, which PowerPoint to PDF hands LibreOffice like a deck.
  // The legacy two share .ppt's registered type.
  PPSX: [
    "application/vnd.openxmlformats-officedocument.presentationml.slideshow",
  ],
  POTX: [
    "application/vnd.openxmlformats-officedocument.presentationml.template",
  ],
  PPS: ["application/vnd.ms-powerpoint"],
  POT: ["application/vnd.ms-powerpoint"],
  RTF: ["application/rtf", "text/rtf"],
  JPG: ["image/jpeg", "image/jpg"],
  JPEG: ["image/jpeg", "image/jpg"],
  PNG: ["image/png"],
  WEBP: ["image/webp"],
  GIF: ["image/gif"],
  BMP: ["image/bmp", "image/x-ms-bmp"],
  // 2026-11-04: JPG / PNG to PDF read TIFF in the browser (`pdf/tiff.ts`).
  TIFF: ["image/tiff"],
  // 2026-12-27: SVG to PDF, on the worker. A .svgz is the same file, packed.
  SVG: ["image/svg+xml"],
  SVGZ: ["image/svg+xml"],
  HTML: ["text/html"],
  HTM: ["text/html"],
  // 2026-11-06: EPUB to PDF, on the worker.
  EPUB: ["application/epub+zip"],
  MD: ["text/markdown", "text/plain"],
  MARKDOWN: ["text/markdown", "text/plain"],
  TXT: ["text/plain"],
};

/**
 * The filename extensions each format is recognised by, keyed by the SAME
 * labels as {@link MIME_BY_FORMAT} — so `JPEG`, `HTM` and `MARKDOWN` stay keys
 * of their own, looked up by a tool's raw `accept` token. Each label's own
 * spelling, plus the two extra spellings an in-browser runner already opens:
 * `.text` (Text to PDF) and `.mdown` (Markdown to PDF). Recognising a file by
 * a narrower list than its runner would only cost a pick; a WIDER one would
 * carry a file the runner refuses, which `capability.test.ts` holds against
 * every runner's own check — over a corpus BUILT FROM this table, so an
 * extension added here is tested the moment it is added (widening TXT with
 * "log" turned it red, measured 2026-10-09).
 */
export const EXTENSIONS_BY_FORMAT: Record<string, readonly string[]> = {
  PDF: ["pdf"],
  DOC: ["doc"],
  DOCX: ["docx"],
  XLS: ["xls"],
  XLSX: ["xlsx"],
  CSV: ["csv"],
  PPT: ["ppt"],
  PPTX: ["pptx"],
  ODT: ["odt"],
  ODS: ["ods"],
  ODP: ["odp"],
  PPSX: ["ppsx"],
  POTX: ["potx"],
  PPS: ["pps"],
  POT: ["pot"],
  RTF: ["rtf"],
  JPG: ["jpg"],
  JPEG: ["jpeg"],
  PNG: ["png"],
  WEBP: ["webp"],
  GIF: ["gif"],
  BMP: ["bmp"],
  TIFF: ["tif", "tiff"],
  SVG: ["svg"],
  SVGZ: ["svgz"],
  HTML: ["html"],
  HTM: ["htm"],
  EPUB: ["epub"],
  MD: ["md", "mdown"],
  MARKDOWN: ["markdown"],
  TXT: ["txt", "text"],
};

/** The labels that are another spelling of one format. */
const FORMAT_ALIASES: Readonly<Record<string, string>> = {
  JPEG: "JPG",
  HTM: "HTML",
  SVGZ: "SVG",
  MARKDOWN: "MD",
};

/**
 * One spelling per format: JPEG is JPG, HTM is HTML, SVGZ is SVG, MARKDOWN is MD; every
 * other label is itself, upper-cased. For comparing formats ("does this tool
 * take what that one makes?") — never apply it before a
 * {@link MIME_BY_FORMAT} lookup, whose aliases are keys of their own.
 */
export function normalizeFormatLabel(label: string): string {
  const upper = label.trim().toUpperCase();
  return FORMAT_ALIASES[upper] ?? upper;
}

/**
 * Is this catalogue format an image — read from its MIME types, never from a
 * typed list? So "3 images" (not "3 files") follows a format the moment it
 * joins the table: JPG and PNG were typed as THE images in three places, and
 * WebP, GIF and BMP (2026-10-30) would have been "files" in all of them.
 */
export function isImageFormatLabel(label: string): boolean {
  const mimes = MIME_BY_FORMAT[label.trim().toUpperCase()];
  return !!mimes && mimes.every((mime) => mime.startsWith("image/"));
}

/**
 * The content type a client must declare for `filename`: the canonical (first)
 * MIME of its extension's format, or `null` when the extension is not a format
 * any tool accepts — the caller then refuses locally with a clear message
 * rather than sending a request the server is certain to reject.
 */
export function declaredContentTypeFor(filename: string): string | null {
  const dot = filename.lastIndexOf(".");
  if (dot < 0 || dot === filename.length - 1) return null;
  const format = filename.slice(dot + 1).toUpperCase();
  return MIME_BY_FORMAT[format]?.[0] ?? null;
}
