import { formatBytes } from "@/lib/utils";
import { PdfEngineError } from "./engine";
import { baseName, MAX_PDF_BYTES, outputName } from "./files";
import {
  watermarkPdf,
  type WatermarkOptions,
  type WatermarkReport,
} from "./watermark";

/**
 * Add Watermark's one copy per name (audit watermark-pdf#3, 2026-11-29): the
 * name list, the bound on what one run may hold, and the run itself.
 *
 * A module of its own, imported only by the lazily loaded
 * `runner/watermark-recipients.tsx` (and the tests), so the editor's first
 * load does not carry it. Moved out of `watermark.ts` in review, when the
 * lane's first-load growth was measured.
 */

/** The most names one run makes copies for. */
export const WATERMARK_MAX_RECIPIENTS = 100;

/**
 * The most bytes of copies one run holds, before the ZIP is built (which
 * copies them once more). Every copy stays in memory until then, exactly as
 * a batch's outputs do, so it is the batch's own total
 * (`BATCH_LIMITS.clientMaxTotalBytes`, two of the largest PDF a browser tool
 * opens), never a number of its own. Written as `2 * MAX_PDF_BYTES`, not
 * imported: `@/lib/batch/` is one async chunk of its own (next.config.mjs),
 * and importing it made ticking One copy per name fetch the whole batch
 * (56 KB gz). watermark-tokens.test.ts holds the two equal. WHY (review of lane w2, 2026-11-29): the
 * only bound was 100 NAMES, and a 30 MB file with 100 names made 2.9 GB of
 * copies, then ran out of memory building the ZIP and gave the user nothing.
 */
export const WATERMARK_COPIES_MAX_BYTES = 2 * MAX_PDF_BYTES;

/** One name per line: blank lines and repeats are left out. */
export function recipientNames(list: string): string[] {
  const out: string[] = [];
  for (const line of list.split(/\r?\n/)) {
    const name = line.trim();
    if (name.length > 0 && !out.includes(name)) out.push(name);
  }
  return out;
}

/** The file one recipient's copy is saved as: report-Ann-watermarked.pdf. */
export function recipientOutputName(sourceName: string, name: string): string {
  return outputName(
    `${baseName(sourceName || "document")}-${name}.pdf`,
    "watermarked",
  );
}

/** How many copies of a file this size one run can hold. */
export function recipientsFor(inputBytes: number): number {
  return Math.min(
    WATERMARK_MAX_RECIPIENTS,
    Math.floor(WATERMARK_COPIES_MAX_BYTES / Math.max(1, inputBytes)),
  );
}

/**
 * Why this many names cannot be run on a file this size, or null. Each copy
 * is about the size of the file (the mark adds a little), so names × the
 * file's size is what the run holds. Checked before the run, by the editor
 * and again by {@link watermarkForRecipients}.
 */
export function recipientsProblem(
  count: number,
  inputBytes: number,
): string | null {
  if (count > WATERMARK_MAX_RECIPIENTS)
    return `One run makes up to ${WATERMARK_MAX_RECIPIENTS} copies, and this list has ${count} names. Split the list and run it in parts.`;
  if (count * inputBytes <= WATERMARK_COPIES_MAX_BYTES) return null;
  const most = recipientsFor(inputBytes);
  return most === 0
    ? `This file is too large to make copies of here: each copy would be ${formatBytes(inputBytes)}, and one run holds up to ${formatBytes(WATERMARK_COPIES_MAX_BYTES)} of copies. Type the name into the text and make one copy at a time.`
    : `Use fewer names: ${count} copies of a ${formatBytes(inputBytes)} file come to about ${formatBytes(count * inputBytes)}, more than the ${formatBytes(WATERMARK_COPIES_MAX_BYTES)} your browser can hold in one run. This file takes up to ${most} names at a time; run the rest in parts.`;
}

/**
 * One watermarked copy per name, each with `{name}` filled with its own name
 * and every other field as {@link watermarkPdf} fills it. The copies are made
 * one after another, but every finished copy is KEPT until the caller has
 * zipped them, so what this holds is names × the file's size — refused
 * before the first copy when it is over {@link WATERMARK_COPIES_MAX_BYTES}.
 */
export async function watermarkForRecipients(
  bytes: Uint8Array,
  text: string,
  names: readonly string[],
  options: WatermarkOptions & { sourceName: string },
): Promise<{ name: string; bytes: Uint8Array; report: WatermarkReport }[]> {
  if (names.length === 0)
    throw new PdfEngineError("Add at least one name, one per line.");
  const problem = recipientsProblem(names.length, bytes.byteLength);
  if (problem) throw new PdfEngineError(problem);
  if (!/\{name\}/i.test(text))
    throw new PdfEngineError(
      "Put {name} in the watermark text where each name should go, for example Prepared for {name}.",
    );
  const out = [];
  for (const name of names) {
    const report = await watermarkPdf(bytes, text, {
      ...options,
      fields: { ...options.fields, name },
    });
    out.push({
      name: recipientOutputName(options.sourceName, name),
      bytes: report.bytes,
      report,
    });
  }
  return out;
}
