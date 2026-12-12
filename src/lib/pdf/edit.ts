import { outputName } from "./files";

/**
 * What Edit PDF still reads from this module: the picture size limit, the
 * picture sniff and check the editor's intake runs, and the download name.
 * Edit PDF's editor is `components/tools/runner/editor/`, and its engine is
 * `./editor-export.ts`.
 *
 * HISTORY. This file was the coordinate form's engine (`editPdf`,
 * `validateEditOps`, `getEditPageSizes`, `checkEditTextFit`): text, boxes,
 * lines and pictures placed by typed numbers. The Edit PDF page stopped
 * mounting that form on 2026-10-24, and nothing a reader did reached the
 * engine after that. It was deleted on 2026-12-12. The guard tests that used
 * it as a probe (hostile content isolation and page geometry, the page-tree
 * matrix, the legit corpus, the offline-promise control, image byte offsets,
 * edit placement) were repointed to `exportEditedPdf` and
 * `readExportFrames`, not deleted. One property did not survive the move:
 * the engine refused text that would be clipped at a page edge, and the
 * export does not. `edit-placement.test.ts` states it as an open `it.fails`.
 */

/** Largest inserted image we embed in-browser, to keep the output sane (10 MB). */
export const MAX_EDIT_IMAGE_BYTES = 10 * 1024 * 1024;

/** The two raster image formats pdf-lib can embed. */
export type EditImageFormat = "png" | "jpg";

/** A download name for an edited document, derived from the source file. */
export function editedOutputName(sourceName: string): string {
  return outputName(sourceName || "document", "edited");
}

/**
 * Identify a raster image by its magic bytes. Returns `"png"`, `"jpg"`, or
 * `null` for anything we can't embed — enough to reject a mislabeled or
 * unsupported file (GIF, WebP, BMP, …) before it reaches pdf-lib's decoder.
 */
export function sniffImageFormat(bytes: Uint8Array): EditImageFormat | null {
  if (!bytes || bytes.byteLength < 4) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "png";
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpg";
  }
  return null;
}

/**
 * Validate that image bytes are a non-empty, in-budget PNG/JPG whose contents
 * match the declared `format`. Returns a specific issue code or `null` when the
 * image is embeddable. The editor's picture intake reads it
 * (`editor/picture-reencode.ts`).
 */
export function checkEditImage(
  format: EditImageFormat,
  bytes: Uint8Array,
): "image-missing" | "image-type" | null {
  if (!bytes || bytes.byteLength === 0) return "image-missing";
  if (bytes.byteLength > MAX_EDIT_IMAGE_BYTES) return "image-type";
  const sniffed = sniffImageFormat(bytes);
  if (sniffed === null) return "image-type";
  if (sniffed !== format) return "image-type";
  return null;
}
