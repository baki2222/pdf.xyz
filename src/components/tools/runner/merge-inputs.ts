import { isEmbeddableImage } from "@/lib/pdf/image-to-pdf";
import { MAX_PDF_BYTES, isLikelyPdf, type FileLike } from "@/lib/pdf/files";

/**
 * What Merge PDF's list takes (audit merge-pdf#4, 2026-11-29): PDFs, and JPG
 * and PNG photos, each of which becomes a one-page PDF in the browser
 * (`./merge-images`, loaded when the first photo arrives) before it joins the
 * list. Until this date the list took PDFs only, so a CV plus a photographed
 * certificate needed Image to PDF first.
 *
 * The image half of the gate is Image to PDF's own JPG/PNG check
 * (`isEmbeddableImage`, an export it already had), so the two tools cannot
 * disagree about what a JPG is. `merge-images.test.ts` holds the picker's
 * `accept` to this gate in both directions; the catalogue's `accept` row is
 * held to this gate by `handoff/capability.test.ts`.
 *
 * ONE ceiling here, the in-browser PDF one, for every file: a tool states one
 * file ceiling (`file-ceilings.ts`, whose guard reads this gate). A photo
 * also meets Image to PDF's own per-image limit when it is turned into a
 * page (`validateImagePdfInputs`), which refuses a larger photo by name with
 * that figure; the tool page says photos have a lower limit without a second
 * number.
 */

/** "PDF, JPG or PNG", as the refusal and the copy say it. */
export const MERGE_FORMAT_LIST = "PDF, JPG or PNG";

/** The file picker's `accept`: every entry is one the gate takes. */
export const MERGE_ACCEPT =
  "application/pdf,.pdf,image/jpeg,.jpg,.jpeg,image/png,.png";

const MAX_MB = Math.round(MAX_PDF_BYTES / (1024 * 1024));

/** One file the list takes, and how it is read. */
export interface MergeInput<T extends FileLike> {
  file: T;
  kind: "pdf" | "image";
}

/**
 * Split dropped files into the ones Merge PDF takes and the ones it refuses,
 * each refusal with a reason that names the file.
 */
export function partitionMergeFiles<T extends FileLike>(
  files: readonly T[],
): {
  accepted: MergeInput<T>[];
  rejected: { file: T; reason: string }[];
} {
  const accepted: MergeInput<T>[] = [];
  const rejected: { file: T; reason: string }[] = [];
  for (const file of files) {
    const kind = isLikelyPdf(file)
      ? "pdf"
      : isEmbeddableImage(file)
        ? "image"
        : null;
    if (kind === null)
      rejected.push({
        file,
        reason: `"${file.name}" can't be merged — choose ${MERGE_FORMAT_LIST} files.`,
      });
    else if (file.size <= 0)
      rejected.push({ file, reason: `"${file.name}" is empty (0 bytes).` });
    else if (file.size > MAX_PDF_BYTES)
      rejected.push({
        file,
        reason: `"${file.name}" is too large for in-browser processing (max ${MAX_MB} MB).`,
      });
    else accepted.push({ file, kind });
  }
  return { accepted, rejected };
}
