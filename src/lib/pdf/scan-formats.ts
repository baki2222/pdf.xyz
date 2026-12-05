import {
  DECODED_IMAGE_LABELS,
  imagePickerAccept,
  isImageAllowedForKind,
  sniffImageFormat,
  type ImageFormat,
} from "./image-to-pdf";

/**
 * Scan to PDF's photo gate (audit scan-to-pdf#3, 2026-11-29): JPG and PNG,
 * and WebP, GIF and BMP — every format the scan path can decode, because it
 * decodes each photo with the browser (`createImageBitmap`, `./scan-browser`)
 * and re-encodes the pixels itself. Until this date the gate took JPG and PNG
 * only, while the camera's picker (`accept="image/*"`) offered the rest and
 * the tool then refused them.
 *
 * DERIVED, not typed: every list here is Image to PDF's own format table
 * (`./image-to-pdf`, through exports it already had) less TIFF, which no
 * browser but Safari decodes — Image to PDF reads TIFF with its own decoder,
 * which the scan path does not use. So a format Image to PDF learns to decode
 * through the browser arrives here too, and `scan-formats.test.ts` holds the
 * picker, the name gate and the byte gate to one another.
 */

/** The formats a scan photo may be, by the name the sniffers give them. */
export type ScanPhotoFormat = Exclude<ImageFormat, "tiff">;

/** The file picker's `accept`: Image to PDF's, without TIFF. */
export const SCAN_ACCEPT = imagePickerAccept("jpg")
  .split(",")
  .filter((entry) => !/tiff?$/i.test(entry))
  .join(",");

/** The same list as MIME types only: the camera input's `accept`. */
export const SCAN_CAMERA_ACCEPT = SCAN_ACCEPT.split(",")
  .filter((entry) => entry.startsWith("image/"))
  .join(",");

/** "JPG, PNG, WebP, GIF or BMP", as the refusal and the copy say it. */
export const SCAN_FORMAT_LIST = (() => {
  const labels = ["JPG", "PNG", ...DECODED_IMAGE_LABELS];
  return `${labels.slice(0, -1).join(", ")} or ${labels.at(-1)}`;
})();

/** The refusal for a file that is not one of those photos. */
export const SCAN_FORMAT_REFUSAL = `Choose ${SCAN_FORMAT_LIST} photos.`;

const ACCEPTED = SCAN_ACCEPT.split(",");

/**
 * Is this file, by its name or type, a photo Scan to PDF takes? Either is
 * enough, as in Image to PDF (a `.jpg` the system labels `image/tiff` is
 * still read; its bytes decide, `sniffScanPhoto`). Narrower than
 * `isImageAllowedForKind` by exactly TIFF: the picker's list is the gate.
 */
export function isScanPhotoFile(file: { name: string; type: string }): boolean {
  const name = file.name.toLowerCase();
  return (
    isImageAllowedForKind("jpg", file) &&
    ACCEPTED.some((entry) =>
      entry.startsWith(".") ? name.endsWith(entry) : entry === file.type,
    )
  );
}

/** The photo format the bytes hold, or `null` when it is none the scan takes. */
export function sniffScanPhoto(bytes: Uint8Array): ScanPhotoFormat | null {
  const format = sniffImageFormat(bytes);
  return format === null || format === "tiff" ? null : format;
}
