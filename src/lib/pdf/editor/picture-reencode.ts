/**
 * A WebP picture, made into a PNG the editor already takes (audit
 * edit-pdf#7, 2026-12-06). Phones and browsers now save WebP by default, and
 * Edit PDF's image picker refused it ("must be a PNG or JPG") while Sign
 * PDF's signature picker did not list it. A PDF cannot hold WebP as it is,
 * so the BROWSER decodes it (`createImageBitmap`) and a canvas writes it out
 * as PNG — lossless, and a transparent signature stays transparent. Every
 * other file is handed back untouched and is never decoded here.
 *
 * Both callers are lazy editor chunks (`wysiwyg-editor.tsx`'s image pick,
 * `signature-panel.tsx`'s upload); nothing here imports anything, so neither
 * chunk takes a dependency with it.
 */

/** "RIFF" ... "WEBP": the container AND the form type, so a WAVE is not one. */
export function isWebp(head: Uint8Array): boolean {
  return (
    head.length >= 12 &&
    head[0] === 0x52 &&
    head[1] === 0x49 &&
    head[2] === 0x46 &&
    head[3] === 0x46 &&
    head[8] === 0x57 &&
    head[9] === 0x45 &&
    head[10] === 0x42 &&
    head[11] === 0x50
  );
}

/**
 * `file` as a PNG when its bytes are a WebP, keeping its name (refusals
 * further on name the file the person picked); any other file as it is.
 */
export async function pngIfWebp(file: File): Promise<File> {
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (!isWebp(head)) return file;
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
    const png = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/png"),
    );
    if (!png) throw unreadable();
    return new File([png], file.name, { type: "image/png" });
  } finally {
    bitmap.close?.();
  }
}
