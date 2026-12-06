/**
 * A WebP picture, made into one a PDF can hold (audit edit-pdf#7,
 * 2026-12-06). Phones and browsers now save WebP by default, and Edit PDF's
 * image picker refused it ("must be a PNG or JPG"). A PDF cannot hold WebP
 * as it is, so the BROWSER decodes it (`createImageBitmap`) and a canvas
 * writes it out again:
 *
 *  - as a JPEG when the WebP has no transparency. A WebP photo is a lossy
 *    picture already, and a lossless PNG of it was about eight times the
 *    size (review 2026-12-06: a 525 KB WebP photo made a 3.98 MB PDF where
 *    the same picture as a JPEG made 484 KB), and a phone-size WebP photo
 *    went over the 10 MB picture limit only because it had become a PNG;
 *  - as a PNG when it has transparency, which a JPEG cannot keep.
 *
 * Whether a WebP has transparency is read from its own header, the flag its
 * encoder wrote ({@link webpHasAlpha}), so a large photo is never scanned
 * pixel by pixel. Every other file is handed back untouched and is never
 * decoded here.
 *
 * {@link readEditPicture} is Edit PDF's whole picture pick: the size limit
 * on the file as picked, the WebP step, and the PNG/JPG check, each with
 * its own plain refusal. Its one caller is the lazy editor chunk
 * (`wysiwyg-editor.tsx`), which already imports `@/lib/pdf/edit`.
 */
import {
  MAX_EDIT_IMAGE_BYTES,
  checkEditImage,
  sniffImageFormat,
  type EditImageFormat,
} from "@/lib/pdf/edit";

/** How much of a WebP's start the header checks read. */
const WEBP_HEAD_BYTES = 30;
/** The JPEG quality a WebP photo is written at: a phone camera's own range. */
export const WEBP_JPEG_QUALITY = 0.9;

const ascii = (bytes: Uint8Array, at: number, text: string) =>
  [...text].every((ch, i) => bytes[at + i] === ch.charCodeAt(0));

/** "RIFF" ... "WEBP": the container AND the form type, so a WAVE is not one. */
export function isWebp(head: Uint8Array): boolean {
  return head.length >= 12 && ascii(head, 0, "RIFF") && ascii(head, 8, "WEBP");
}

/**
 * Whether a WebP says it has transparency, read from its first chunk:
 *  - `VP8 ` (simple lossy) has none;
 *  - `VP8L` (lossless) carries an alpha-is-used bit in its header;
 *  - `VP8X` (extended) carries an alpha flag.
 * Anything this does not recognise counts as transparent, so the lossless
 * PNG is the fallback: never a JPEG that would paint transparency black.
 */
export function webpHasAlpha(head: Uint8Array): boolean {
  if (!isWebp(head) || head.length < 21) return true;
  if (ascii(head, 12, "VP8 ")) return false;
  if (ascii(head, 12, "VP8X")) return (head[20]! & 0x10) !== 0;
  if (ascii(head, 12, "VP8L") && head.length >= 25 && head[20] === 0x2f) {
    // 14 bits width-1, 14 bits height-1, then the alpha-is-used bit.
    return (head[24]! & 0x10) !== 0;
  }
  return true;
}

/**
 * `file` re-encoded for a PDF when its bytes are a WebP (a JPEG when it has
 * no transparency, a PNG when it has), keeping its name (refusals further on
 * name the file the person picked); any other file as it is.
 */
export async function pdfPictureIfWebp(file: File): Promise<File> {
  const head = new Uint8Array(
    await file.slice(0, WEBP_HEAD_BYTES).arrayBuffer(),
  );
  if (!isWebp(head)) return file;
  const type = webpHasAlpha(head) ? "image/png" : "image/jpeg";
  const unreadable = () =>
    new Error(`"${file.name}" could not be read as a WebP picture.`);
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw unreadable();
  }
  try {
    const { width, height } = bitmap;
    if (!width || !height) throw unreadable();
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw unreadable();
    ctx.drawImage(bitmap, 0, 0);
    const out = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, type, WEBP_JPEG_QUALITY),
    );
    if (!out) throw unreadable();
    return new File([out], file.name, { type });
  } finally {
    bitmap.close?.();
  }
}

/**
 * Edit PDF's picture pick: the bytes and format to place, or a refusal that
 * says what is wrong with THIS file.
 */
export async function readEditPicture(
  file: File,
): Promise<{ format: EditImageFormat; bytes: Uint8Array }> {
  const mb = Math.round(MAX_EDIT_IMAGE_BYTES / (1024 * 1024));
  if (file.size > MAX_EDIT_IMAGE_BYTES) {
    throw new Error(`"${file.name}" is over ${mb} MB. Pick a smaller picture.`);
  }
  const ready = await pdfPictureIfWebp(file);
  const bytes = new Uint8Array(await ready.arrayBuffer());
  const format = sniffImageFormat(bytes);
  if (ready !== file && bytes.byteLength > MAX_EDIT_IMAGE_BYTES) {
    // The file as picked was under the limit; the PDF-ready copy is not.
    throw new Error(
      `"${file.name}" is a WebP under ${mb} MB, but turned into a picture a PDF can hold it is over ${mb} MB. Pick a smaller picture.`,
    );
  }
  if (!format || checkEditImage(format, bytes)) {
    throw new Error(
      `"${file.name}" must be a PNG, JPG or WebP picture under ${mb} MB.`,
    );
  }
  return { format, bytes };
}
