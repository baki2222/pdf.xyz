/**
 * Coarse **upload family** classification for the intake guardrails.
 *
 * This is a deliberately *tool-agnostic* allowlist: it answers only "is this a
 * kind of file pdf.xyz ever accepts, and does the declared MIME agree with the
 * filename's extension?" — the cheap, platform-wide gate that runs before the
 * precise, per-tool MIME check in `@/lib/jobs` (`parseCreateUploadSessionRequest`).
 * Keeping it coarse is the point: intake rejects an `.exe`/`application/x-...`
 * outright, while a *recognized-but-wrong-for-this-tool* type (a PNG sent to a
 * PDF-only tool) still passes intake and is caught, with a precise message, by the
 * tool validator. The two layers never disagree in a way that lets a bad type
 * through — a drift-guard test pins that every MIME the validator accepts maps to a
 * family here.
 *
 * Pure and dependency-free (no Node, no framework); safe to import anywhere.
 */

/** The coarse families the platform accepts as uploads. */
export type UploadFamily =
  | "pdf"
  | "image"
  | "word"
  | "spreadsheet"
  | "presentation"
  | "web"
  | "ebook"
  | "drawing"
  | "archive"
  | "text";

/** A family's recognized MIME types and filename extensions (both lower-case). */
interface FamilySpec {
  readonly mimes: readonly string[];
  readonly extensions: readonly string[];
}

/**
 * The family table. MIME lists are a superset-union of every type in
 * `MIME_BY_FORMAT` (see the drift-guard in `families.test.ts`); extensions are the
 * intake layer's own signal for MIME/extension coherence. `image/jpg` is a
 * non-standard alias some clients send for JPEG and is accepted alongside it, to
 * match the tool validator.
 */
export const UPLOAD_FAMILIES: Record<UploadFamily, FamilySpec> = {
  pdf: {
    mimes: ["application/pdf"],
    extensions: ["pdf"],
  },
  // WebP, GIF and BMP joined MIME_BY_FORMAT on 2026-10-30 for JPG / PNG to
  // PDF, which run in the browser and upload nothing. No upload-backed tool
  // lists them, so the per-tool validator still refuses them at intake; they
  // are named here because this table must cover MIME_BY_FORMAT. TIFF joined
  // the same way on 2026-11-04.
  image: {
    mimes: [
      "image/jpeg",
      "image/jpg",
      "image/png",
      "image/webp",
      "image/gif",
      "image/bmp",
      "image/x-ms-bmp",
      "image/tiff",
    ],
    extensions: ["jpg", "jpeg", "png", "webp", "gif", "bmp", "tif", "tiff"],
  },
  word: {
    mimes: [
      "application/msword",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.oasis.opendocument.text",
      "application/rtf",
      "text/rtf",
    ],
    extensions: ["doc", "docx", "odt", "rtf"],
  },
  spreadsheet: {
    mimes: [
      "application/vnd.ms-excel",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "text/csv",
      "application/vnd.oasis.opendocument.spreadsheet",
    ],
    extensions: ["xls", "xlsx", "csv", "ods"],
  },
  presentation: {
    mimes: [
      "application/vnd.ms-powerpoint",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "application/vnd.oasis.opendocument.presentation",
      // 2026-11-29: PowerPoint Show and template files (the legacy .pps and
      // .pot declare .ppt's type above).
      "application/vnd.openxmlformats-officedocument.presentationml.slideshow",
      "application/vnd.openxmlformats-officedocument.presentationml.template",
    ],
    extensions: ["ppt", "pptx", "odp", "ppsx", "potx", "pps", "pot"],
  },
  web: {
    mimes: ["text/html"],
    extensions: ["html", "htm"],
  },
  // 2026-11-06, with EPUB to PDF.
  ebook: {
    mimes: ["application/epub+zip"],
    extensions: ["epub"],
  },
  // 2026-12-27, with SVG to PDF. Not an image: the tools that take photos
  // read none.
  drawing: {
    mimes: ["image/svg+xml"],
    extensions: ["svg", "svgz"],
  },
  // 2026-11-14, with ZIP pages for HTML to PDF: the only upload a ZIP may
  // be (the per-tool validator admits it for that tool alone). Mirrors
  // `HTML_ZIP_MIMES` in `@/lib/workers/html-render/zip-config`, written out
  // because this module stays import-free; `families.test.ts` holds the two
  // equal.
  archive: {
    mimes: ["application/zip", "application/x-zip-compressed"],
    extensions: ["zip"],
  },
  text: {
    mimes: ["text/plain", "text/markdown"],
    extensions: ["txt", "md", "markdown"],
  },
};

/**
 * Shape of a plausible MIME type. Defined once, here: the job validator
 * (`@/lib/jobs/validation.ts`) imports {@link normalizeContentType} rather than
 * keeping a copy, so the intake and the validator read a content type the same way.
 * This module stays import-free so that direction costs the browser bundle nothing.
 */
const MIME_SHAPE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;

/** The longest content type {@link normalizeContentType} accepts, in characters. */
export const MAX_CONTENT_TYPE_LENGTH = 255;

/**
 * Reverse indexes, built on first use, for O(1) lookups.
 *
 * LAZY on purpose (2026-10-30). Every tool page loads this module for
 * {@link normalizeContentType} and {@link extensionOf} alone (through
 * `intent/formats.ts`), and a loop at module top level is a side effect no
 * minifier may drop: it kept the whole family table, and the loop over it,
 * in the shared chunk of every page that never classifies an upload: that
 * chunk went from 1,781 to 1,617 bytes gzipped (`next build`, gzip -9,
 * measured 2026-10-30). Built inside the two
 * lookups, the table is shaken out wherever they are not called.
 */
let indexes:
  | { mime: Map<string, UploadFamily>; ext: Map<string, UploadFamily> }
  | undefined;
function familyIndexes() {
  if (indexes) return indexes;
  const mime = new Map<string, UploadFamily>();
  const ext = new Map<string, UploadFamily>();
  for (const [family, spec] of Object.entries(UPLOAD_FAMILIES) as [
    UploadFamily,
    FamilySpec,
  ][]) {
    for (const m of spec.mimes) mime.set(m, family);
    for (const e of spec.extensions) ext.set(e, family);
  }
  return (indexes = { mime, ext });
}

/**
 * Normalize a client-declared Content-Type to its bare, lower-cased `type/subtype`
 * (parameters like `; charset=utf-8` are stripped), or `null` when the value is
 * missing or not a plausibly-shaped MIME type. Bounding the shape here means a
 * hostile string (a path, a URL, a filename) can never reach an error message as
 * an "unrecognized type" — it fails this gate and is treated as absent.
 */
export function normalizeContentType(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const base = value.split(";")[0]?.trim().toLowerCase() ?? "";
  if (base.length === 0 || base.length > MAX_CONTENT_TYPE_LENGTH) return null;
  return MIME_SHAPE.test(base) ? base : null;
}

/** The family a recognized MIME type belongs to, or `null` if unrecognized. */
export function familyForMime(
  normalizedMime: string | null,
): UploadFamily | null {
  if (normalizedMime === null) return null;
  return familyIndexes().mime.get(normalizedMime) ?? null;
}

/** Lower-cased final extension (no dot) of a name, or `null` when it has none. */
export function extensionOf(filename: unknown): string | null {
  if (typeof filename !== "string") return null;
  const segment = filename.split(/[/\\]/).pop() ?? "";
  const dot = segment.lastIndexOf(".");
  if (dot <= 0 || dot === segment.length - 1) return null;
  const ext = segment.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]{1,16}$/.test(ext) ? ext : null;
}

/** The family a recognized extension belongs to, or `null` if unrecognized. */
export function familyForExtension(filename: unknown): UploadFamily | null {
  const ext = extensionOf(filename);
  if (ext === null) return null;
  return familyIndexes().ext.get(ext) ?? null;
}

/** The verdict of classifying a declared (filename, contentType) pair. */
export type ClassifyResult =
  | { ok: true; family: UploadFamily }
  /** The declared MIME is not part of any accepted upload family. */
  | { ok: false; reason: "unrecognized" }
  /** The MIME and the filename extension resolve to *different* families. */
  | { ok: false; reason: "mismatch" };

/**
 * Classify a declared file by its Content-Type, using the filename extension only
 * as a coherence check.
 *
 * Rules, chosen to reject the clearly-wrong without false-positiving on the merely
 * unusual:
 *  - MIME unrecognized ⇒ `unrecognized` (e.g. `application/x-msdownload`).
 *  - MIME recognized, extension recognized, families differ ⇒ `mismatch`
 *    (e.g. `report.exe` declared as `application/pdf`, or `bill.pdf` declared as
 *    `image/png`). Catches the common "wrong extension for a real type" trick.
 *  - MIME recognized, extension unknown or absent ⇒ accept the MIME's family. A
 *    missing/odd extension is not, by itself, grounds to reject a plausibly-typed
 *    upload; the tool validator still has the final, exact say.
 */
export function classifyDeclaredType(
  filename: unknown,
  contentType: unknown,
): ClassifyResult {
  const mimeFamily = familyForMime(normalizeContentType(contentType));
  if (mimeFamily === null) return { ok: false, reason: "unrecognized" };

  const extFamily = familyForExtension(filename);
  if (extFamily !== null && extFamily !== mimeFamily) {
    return { ok: false, reason: "mismatch" };
  }
  return { ok: true, family: mimeFamily };
}
