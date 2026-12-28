/**
 * Writes the resolution a page image was drawn at into the finished file
 * (sweep finding pictures-1, 2026-12-28).
 *
 * A browser's canvas encoder states none, and our own grey encoders wrote
 * none either, so an A4 page drawn at 300 DPI had the right pixels and opened
 * at 72 or 96 DPI: about 34 by 49 inches in our own PNG to PDF under Fit to
 * image, and "too low" to an upload check that reads the header.
 *
 * Only the header changes; no pixel is encoded again:
 *   JPEG  the JFIF APP0's units and X/Y density (one is added when missing);
 *   PNG   a pHYs chunk straight after IHDR, in pixels per metre.
 *
 * `image-density.ts` is the reader of the same two fields.
 */

const M_PER_INCH = 0.0254;

/** CRC-32 of a few bytes (one small chunk, so no table). */
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k++)
      crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** `bytes` with `[from, to)` replaced by `insert`. */
function splice(
  bytes: Uint8Array,
  from: number,
  to: number,
  insert: Uint8Array,
): Uint8Array {
  const out = new Uint8Array(bytes.length - (to - from) + insert.length);
  out.set(bytes.subarray(0, from));
  out.set(insert, from);
  out.set(bytes.subarray(to), from + insert.length);
  return out;
}

function stampJpeg(bytes: Uint8Array, dpi: number): Uint8Array {
  const density = Math.min(0xffff, Math.max(1, Math.round(dpi)));
  const hasJfif =
    bytes[2] === 0xff &&
    bytes[3] === 0xe0 &&
    String.fromCharCode(...bytes.subarray(6, 11)) === "JFIF\0";
  const out = hasJfif
    ? bytes.slice()
    : splice(
        bytes,
        2,
        2,
        // APP0, 16 bytes long, "JFIF\0", version 1.1, density, no thumbnail.
        Uint8Array.of(
          ...[0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1],
          ...[0, 0, 0, 0, 0, 0, 0],
        ),
      );
  out[13] = 1; // dots per inch
  out[14] = out[16] = density >> 8;
  out[15] = out[17] = density & 0xff;
  return out;
}

/** Where IHDR ends: the signature (8), then length, type, 13 bytes, CRC. */
const AFTER_IHDR = 8 + 12 + 13;

function stampPng(bytes: Uint8Array, dpi: number): Uint8Array {
  const chunk = new Uint8Array(12 + 9);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, 9);
  chunk.set([0x70, 0x48, 0x59, 0x73], 4); // "pHYs"
  const perMetre = Math.max(1, Math.round(dpi / M_PER_INCH));
  view.setUint32(8, perMetre);
  view.setUint32(12, perMetre);
  chunk[16] = 1; // the unit is the metre
  view.setUint32(17, crc32(chunk.subarray(4, 17)));
  // An encoder that wrote its own pHYs loses it: a PNG may hold only one.
  const read = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = AFTER_IHDR;
  while (at + 12 <= bytes.length) {
    const type = read.getUint32(at + 4);
    if (type === 0x49444154) break; // "IDAT"
    const end = at + 12 + read.getUint32(at);
    if (type === 0x70485973) {
      bytes = splice(bytes, at, end, new Uint8Array(0));
      break;
    }
    at = end;
  }
  return splice(bytes, AFTER_IHDR, AFTER_IHDR, chunk);
}

/**
 * A copy of `bytes` (a JPEG or a PNG) that says it is `dpi` dots per inch;
 * null, a page that could not be encoded, stays null.
 */
export function stampImageDpi<T extends Uint8Array | null>(
  bytes: T,
  dpi: number,
): T | Uint8Array {
  if (!bytes) return bytes;
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return stampJpeg(bytes, dpi);
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return stampPng(bytes, dpi);
  return bytes;
}
