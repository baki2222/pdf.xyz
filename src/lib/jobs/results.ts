/**
 * The client-facing **result metadata** a completed job may attach to its record.
 *
 * This is the safe, bounded seam Phase 26 threads from a processor's success all
 * the way onto the {@link import("./types").Job} record and out through the job
 * status API. It is the job-level home for the structural facts a tool observed
 * about what it produced — today only OCR — kept deliberately separate from the
 * per-download {@link import("./types").JobArtifact} (bytes + signed URL) so a job
 * can describe its output ("3 pages, English, a 1,240-character sidecar") without
 * the description ever becoming a second copy of the output or a leak vector.
 *
 * Honesty and privacy rules (enforced by {@link sanitizeJobResults}):
 *  - every field is a hard structural fact or a bounded COUNT — never recognized
 *    text, an input filename, an object key, a signed URL, a temp path, a binary
 *    path, an env value, or a scanner detail;
 *  - metadata is namespaced by tool family, so a job only ever carries the block
 *    for the work it actually did — a compression job never grows an `ocr` block;
 *  - the shape is schema-stable and is re-bounded at the persistence boundary, so
 *    a buggy or hostile runner can never write an unsafe value into a job record;
 *  - absent/empty is always acceptable and is normalized to *no* `results` field —
 *    metadata is never fabricated to fill a gap.
 */

import {
  buildPdfAResultMeta,
  isPdfAResultMeta,
  type PdfAResultMeta,
} from "./pdfa-results";
import {
  buildCompressionResultBlock,
  isCompressionResultBlock,
  type CompressionResultBlock,
} from "./compression-results";
import {
  buildRepairResultMeta,
  isRepairResultMeta,
  type RepairResultMeta,
} from "./repair-results";
import {
  buildOfficeExportResultMeta,
  isOfficeExportResultMeta,
  type OfficeExportResultMeta,
} from "./office-export-results";
import {
  buildTableExtractResultMeta,
  isTableExtractResultMeta,
  type TableExtractResultMeta,
} from "./table-extract-results";
import {
  buildPdfToSvgResultMeta,
  isPdfToSvgResultMeta,
  type PdfToSvgResultMeta,
} from "./pdf-to-svg-results";
import {
  buildSvgToPdfResultMeta,
  isSvgToPdfResultMeta,
  type SvgToPdfResultMeta,
} from "./svg-to-pdf-results";
import {
  buildEpubResultMeta,
  isEpubResultMeta,
  type EpubResultMeta,
} from "./epub-results";
import {
  buildAiResultMeta,
  isAiWindowMeta,
  type AiResultMeta,
} from "./ai-results";
import {
  buildOcrResultMeta,
  isOcrOutputMode,
  normalizeOcrEngineFamily,
  type OcrResultMeta,
} from "./ocr";

/**
 * Namespaced, content-free result metadata attached to a completed {@link Job}.
 * Each key is a tool family; a block is present ONLY when that tool ran and
 * produced the described output. Extend it alongside a processor that genuinely
 * reports safe metadata — never speculatively.
 */
export interface JobResults {
  /**
   * Safe OCR result metadata (engine family, validated languages, produced
   * artifact kinds, page/character counts). Present only on a completed OCR job.
   */
  ocr?: OcrResultMeta;
  /**
   * What an AI tool's model actually saw of the document — the truncation
   * window. Present on a completed summarize / ai-extract / chat-with-pdf job.
   * Counts only; the sentence the user reads is composed from them on the
   * client. See {@link AiResultMeta}.
   */
  ai?: AiResultMeta;
  /**
   * What qpdf had to fix. Present on a completed `repair-pdf` or
   * `optimize-web` job (both run qpdf's parser, and both can meet a damaged
   * file) — including a clean one, so a missing block means "this worker did
   * not report", not "nothing was wrong". See {@link RepairResultMeta}.
   */
  repair?: RepairResultMeta;
  /**
   * Whether a deep-compression run's size figure is a COMPRESSION figure.
   * Present on a completed compress job. See {@link CompressionResultBlock}.
   */
  compression?: CompressionResultBlock;
  /**
   * What a PDF/A conversion removed. Present on a completed `pdf-to-pdfa`
   * job — including a silent one, so a missing block means "this worker did
   * not report", not "nothing was removed". See {@link PdfAResultMeta}.
   */
  pdfa?: PdfAResultMeta;
  /**
   * Which pages of a PDF to Word / Excel / PowerPoint export had text to
   * export. Present on every completed export — including one where every
   * page did, so a missing block means "this worker did not report", not
   * "nothing was left out". See {@link OfficeExportResultMeta}.
   */
  officeExport?: OfficeExportResultMeta;
  /**
   * How many tables Extract Tables found and the pages they came from.
   * Present on a completed `extract-tables` job from a worker that reports
   * it (since 2026-11-08); a missing block means "this worker did not
   * report", not "nothing was found". See {@link TableExtractResultMeta}.
   */
  tables?: TableExtractResultMeta;
  /**
   * What an EPUB to PDF job printed beyond the reading order, and which of
   * the book's obfuscated fonts it could use. Present on a completed
   * `epub-to-pdf` job from a worker that reports it (since 2026-11-22); a
   * missing block means "this worker did not report". See
   * {@link EpubResultMeta}.
   */
  epub?: EpubResultMeta;
  /**
   * Which pages PDF to SVG made, which of them hold only a picture, and which
   * chosen pages are not in the download. Present on every completed
   * `pdf-to-svg` job. See {@link PdfToSvgResultMeta}.
   */
  svg?: PdfToSvgResultMeta;
  /**
   * The page of each drawing in an SVG to PDF job, and what of the drawing is
   * not on it. Present on every completed `svg-to-pdf` job.
   */
  drawings?: SvgToPdfResultMeta;
  /**
   * An HTML or Webpage to PDF job whose page was too long to print with the
   * tags a screen reader uses. Absent when the PDF has them, and from a worker
   * older than 2026-12-28, whose PDFs all do.
   */
  print?: { untagged: true };
}

/** True when a {@link JobResults} carries at least one populated block. */
export function hasJobResults(results: JobResults | null | undefined): boolean {
  return !!results && Object.values(results).some((block) => block != null);
}

/**
 * Normalize untrusted {@link JobResults} into a bounded, client-safe value for
 * persistence — the single redaction boundary every write path funnels through.
 *
 * It re-runs each block through its canonical builder ({@link buildOcrResultMeta}
 * for OCR), which sanitizes the engine token, filters languages to the allowlist,
 * clamps counts to bounded non-negative integers, and keeps a confidence only when
 * it is a real number in range — so even a malformed or hostile block cannot carry
 * a path, key, secret, or recognized text onto a job record. A block with an
 * unrecognized output mode (a sign the value did not come from the real contract)
 * is dropped whole rather than coerced. Returns `undefined` when nothing safe and
 * populated survives, so an empty result is simply *no* `results` field — never a
 * misleading empty object.
 */
export function sanitizeJobResults(
  results: JobResults | null | undefined,
): JobResults | undefined {
  if (!results || typeof results !== "object") return undefined;

  const clean: JobResults = {};

  const ocr = results.ocr;
  // Only accept an OCR block that plausibly came from the real contract: a valid
  // output mode is the discriminant. Everything else is re-bounded by the builder,
  // and the engine is collapsed to the closed client-facing family set so it can
  // only ever read `ocrmypdf`, `tesseract`, or `unknown`.
  if (ocr && typeof ocr === "object" && isOcrOutputMode(ocr.outputMode)) {
    const built = buildOcrResultMeta(ocr);
    clean.ocr = { ...built, engine: normalizeOcrEngineFamily(built.engine) };
  }

  // Same rule for the AI window: a `truncated` boolean is the discriminant that
  // says this plausibly came from the real contract; the builder re-clamps the
  // counts and enforces the internal consistency that lets a UI render the block
  // as one sentence rather than six independent fields.
  const ai = results.ai;
  if (ai && typeof ai === "object" && isAiWindowMeta(ai.truncation)) {
    clean.ai = buildAiResultMeta(ai);
  }

  // Same discriminant rule: a boolean that only the real contract sets. The
  // builder re-bounds the lines and drops any that still carry a path.
  const repair = results.repair;
  if (isRepairResultMeta(repair)) {
    clean.repair = buildRepairResultMeta(repair);
  }

  const compression = results.compression;
  if (isCompressionResultBlock(compression)) {
    clean.compression = buildCompressionResultBlock(compression);
  }

  const pdfa = results.pdfa;
  if (isPdfAResultMeta(pdfa)) {
    clean.pdfa = buildPdfAResultMeta(pdfa);
  }

  const officeExport = results.officeExport;
  if (isOfficeExportResultMeta(officeExport)) {
    clean.officeExport = buildOfficeExportResultMeta(officeExport);
  }

  const tables = results.tables;
  if (isTableExtractResultMeta(tables)) {
    clean.tables = buildTableExtractResultMeta(tables);
  }

  const epub = results.epub;
  if (isEpubResultMeta(epub)) {
    clean.epub = buildEpubResultMeta(epub);
  }

  const svg = results.svg;
  if (isPdfToSvgResultMeta(svg)) {
    clean.svg = buildPdfToSvgResultMeta(svg);
  }

  const drawings = results.drawings;
  if (isSvgToPdfResultMeta(drawings)) {
    clean.drawings = buildSvgToPdfResultMeta(drawings);
  }

  if (results.print?.untagged === true) clean.print = { untagged: true };

  return hasJobResults(clean) ? clean : undefined;
}
