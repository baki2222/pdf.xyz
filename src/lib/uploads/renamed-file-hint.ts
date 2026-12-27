import { BatchSkip } from "@/lib/batch/outcome";
import { sniffFormat } from "@/lib/intent/sniff";
import type { FileFormat } from "@/lib/intent/formats";

/**
 * A file named `.pdf` whose bytes are something else (audit repair-pdf#6,
 * 2026-12-06): a photo, a Word document or a saved web page someone renamed,
 * or a download that kept the wrong extension. Repair PDF used to upload it
 * and show the server's "missing %PDF- header" refusal — true, and no help.
 * This reads the file's first and last bytes in the browser and names what it
 * really is, with the tool that turns it into a PDF, before any upload.
 *
 * In a batch of two or more (`skipIfRenamed`, review 2026-12-06) the same
 * check runs on each file before its upload, and a renamed file's row is
 * left out with the same sentence; the other files go on.
 *
 * Loaded on use: the panel imports it when a file is picked, so the byte
 * sniffer (`@/lib/intent/sniff`) stays out of the tool page's first load.
 * Server intake (`intake/evaluate.ts`) is unchanged; this only speaks first.
 */

/** How much of each end of the file is read: a ZIP's directory is at the end. */
export const RENAMED_SNIFF_BYTES = 64 * 1024;

/**
 * The tool that turns each format into a PDF, by slug and name. A copy of
 * `converterToPdf(format, TOOL_DIRECTORY)` (`@/lib/intent/formats`) kept
 * small for the browser — the directory itself is held out of tool pages —
 * and `renamed-file-hint.test.ts` holds it equal to that rule for EVERY
 * format, both ways, so a renamed or added converter fails there.
 */
export const RENAMED_CONVERTERS: Partial<
  Record<FileFormat, { slug: string; name: string }>
> = {
  DOC: { slug: "word-to-pdf", name: "Word to PDF" },
  DOCX: { slug: "word-to-pdf", name: "Word to PDF" },
  ODT: { slug: "word-to-pdf", name: "Word to PDF" },
  RTF: { slug: "word-to-pdf", name: "Word to PDF" },
  XLS: { slug: "excel-to-pdf", name: "Excel to PDF" },
  XLSX: { slug: "excel-to-pdf", name: "Excel to PDF" },
  CSV: { slug: "excel-to-pdf", name: "Excel to PDF" },
  ODS: { slug: "excel-to-pdf", name: "Excel to PDF" },
  PPT: { slug: "powerpoint-to-pdf", name: "PowerPoint to PDF" },
  PPTX: { slug: "powerpoint-to-pdf", name: "PowerPoint to PDF" },
  ODP: { slug: "powerpoint-to-pdf", name: "PowerPoint to PDF" },
  PPSX: { slug: "powerpoint-to-pdf", name: "PowerPoint to PDF" },
  POTX: { slug: "powerpoint-to-pdf", name: "PowerPoint to PDF" },
  PPS: { slug: "powerpoint-to-pdf", name: "PowerPoint to PDF" },
  POT: { slug: "powerpoint-to-pdf", name: "PowerPoint to PDF" },
  JPG: { slug: "jpg-to-pdf", name: "JPG to PDF" },
  PNG: { slug: "png-to-pdf", name: "PNG to PDF" },
  WEBP: { slug: "jpg-to-pdf", name: "JPG to PDF" },
  GIF: { slug: "jpg-to-pdf", name: "JPG to PDF" },
  BMP: { slug: "jpg-to-pdf", name: "JPG to PDF" },
  TIFF: { slug: "jpg-to-pdf", name: "JPG to PDF" },
  HTML: { slug: "html-to-pdf", name: "HTML to PDF" },
  EPUB: { slug: "epub-to-pdf", name: "EPUB to PDF" },
  SVG: { slug: "svg-to-pdf", name: "SVG to PDF" },
  MD: { slug: "markdown-to-pdf", name: "Markdown to PDF" },
  TXT: { slug: "text-to-pdf", name: "Text to PDF" },
};

/** Plain names for the formats a renamed file most often turns out to be. */
const PLAIN_NAME: Partial<Record<FileFormat, string>> = {
  JPG: "a JPG picture",
  PNG: "a PNG picture",
  WEBP: "a WebP picture",
  GIF: "a GIF picture",
  BMP: "a BMP picture",
  TIFF: "a TIFF picture",
  HEIC: "a HEIC photo",
  HEIF: "a HEIF photo",
  AVIF: "an AVIF picture",
  DOC: "a Word document",
  DOCX: "a Word document",
  ODT: "an OpenDocument text file",
  RTF: "a Rich Text document",
  XLS: "an Excel spreadsheet",
  XLSX: "an Excel spreadsheet",
  ODS: "an OpenDocument spreadsheet",
  PPT: "a PowerPoint presentation",
  PPTX: "a PowerPoint presentation",
  ODP: "an OpenDocument presentation",
  HTML: "a saved web page (HTML)",
  EPUB: "an EPUB e-book",
  ZIP: "a ZIP archive",
};

function ascii(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += String.fromCharCode(b);
  return out;
}

/**
 * An Office Open XML package by the part names its ZIP lists: the first
 * entries (head) or the central directory (tail) name `word/`, `xl/` or
 * `ppt/`. `sniffFormat` reads these by the file NAME, which here says `.pdf`.
 */
function officePackage(head: Uint8Array, tail: Uint8Array): FileFormat {
  const text = ascii(head) + ascii(tail);
  if (text.includes("word/document.xml")) return "DOCX";
  if (text.includes("xl/workbook.xml")) return "XLSX";
  if (text.includes("ppt/presentation.xml")) return "PPTX";
  return "ZIP";
}

/** A saved web page: optional BOM and whitespace, then an HTML start tag. */
function looksLikeHtml(head: Uint8Array): boolean {
  const start = ascii(head.subarray(0, 1024))
    .replace(/^ï»¿/, "")
    .trimStart()
    .toLowerCase();
  return /^<(?:!doctype html|html[\s>]|head[\s>]|meta[\s>]|!--)/.test(start);
}

/**
 * What a file named `.pdf` really is, from its bytes, or `null` when it is a
 * PDF — or when nothing in its bytes says otherwise (a damaged PDF has no
 * other signature, and is exactly what Repair PDF is for).
 */
export function renamedFormat(
  head: Uint8Array,
  tail: Uint8Array,
  name: string,
): FileFormat | null {
  const sniffed = sniffFormat(head, name);
  if (sniffed === "PDF") return null;
  if (sniffed === "ZIP") return officePackage(head, tail);
  if (sniffed !== null) return sniffed;
  return looksLikeHtml(head) ? "HTML" : null;
}

export interface RenamedFileHint {
  format: FileFormat;
  /** The sentence the panel shows, ending before the link. */
  sentence: string;
  /** Where to turn it into a PDF, when a tool here does. */
  converter: { slug: string; name: string } | null;
}

/** The hint for a picked file, or `null` when it is (or may be) a PDF. */
export function renamedFileHint(
  file: { name: string },
  head: Uint8Array,
  tail: Uint8Array,
  toolName: string,
): RenamedFileHint | null {
  const format = renamedFormat(head, tail, file.name);
  if (format === null) return null;
  const what = PLAIN_NAME[format] ?? `a ${format} file`;
  const converter = RENAMED_CONVERTERS[format] ?? null;
  const lead = `"${file.name}" is really ${what}, not a PDF, so ${toolName} cannot repair it.`;
  // A web page named .pdf is most often an error page a failed download
  // saved (review 2026-12-06): converting THAT makes a PDF of the error.
  const advice =
    format === "HTML" && converter
      ? ` It may be an error page saved by a download that failed: if so, download the PDF again. If it is a web page you meant to keep, turn it into a PDF with ${converter.name}.`
      : converter
        ? ` Turn it into a PDF with ${converter.name} first.`
        : "";
  return { format, sentence: lead + advice, converter };
}

/**
 * The batch's look at one file before its upload (`WorkerBatchRunner`'s
 * `preflight`): a file named .pdf that is really something else is left
 * out, never uploaded, with the sentence the single-file panel shows.
 */
export function skipIfRenamed(
  file: { name: string },
  bytes: Uint8Array,
  toolName: string,
): void {
  const hint = renamedFileHint(
    file,
    bytes.subarray(0, RENAMED_SNIFF_BYTES),
    bytes.subarray(Math.max(0, bytes.byteLength - RENAMED_SNIFF_BYTES)),
    toolName,
  );
  if (hint) throw new BatchSkip(hint.sentence);
}

/** Read both ends of a picked file and return its hint (see above). */
export async function readRenamedFileHint(
  file: Blob & { name: string },
  toolName: string,
): Promise<RenamedFileHint | null> {
  const [head, tail] = await Promise.all([
    file.slice(0, RENAMED_SNIFF_BYTES).arrayBuffer(),
    file.slice(Math.max(0, file.size - RENAMED_SNIFF_BYTES)).arrayBuffer(),
  ]);
  return renamedFileHint(
    file,
    new Uint8Array(head),
    new Uint8Array(tail),
    toolName,
  );
}
