/**
 * A true 1-bit PNG (IHDR bit depth 1, colour type 0) from packed rows, in the
 * browser, with no package: PDF to PNG's "Black & white" (audit
 * pdf-to-png#3, 2026-12-06). The canvas encoder only writes 8-bit RGB(A)
 * PNGs, so a black-and-white page made that way still spends 24 or 32 bits
 * on every pixel.
 *
 * The rows are those `packBitonal` makes (`./grayscale-bitonal`): most
 * significant bit first, a SET bit white, each row padded to a whole byte —
 * which is also PNG's own layout for a 1-bit grey image, where 1 is white.
 * They are deflated by the platform (`CompressionStream("deflate")`, zlib
 * format, which is what IDAT holds); where there is none, they are stored
 * in uncompressed deflate blocks, still a valid 1-bit PNG.
 */
import { deflateNatively } from "./gray-deflate";

const SIGNATURE = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++)
    crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** Adler-32 of `bytes`, the zlib trailer. */
function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]!) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/** A zlib stream of stored (uncompressed) deflate blocks. */
export function storedZlib(bytes: Uint8Array): Uint8Array {
  const blocks = Math.max(1, Math.ceil(bytes.length / 65535));
  const out = new Uint8Array(2 + bytes.length + blocks * 5 + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let at = 2;
  for (let i = 0; i < blocks; i++) {
    const start = i * 65535;
    const len = Math.min(65535, bytes.length - start);
    out[at] = i === blocks - 1 ? 1 : 0;
    out[at + 1] = len & 0xff;
    out[at + 2] = len >> 8;
    out[at + 3] = ~len & 0xff;
    out[at + 4] = (~len >> 8) & 0xff;
    out.set(bytes.subarray(start, start + len), at + 5);
    at += 5 + len;
  }
  new DataView(out.buffer).setUint32(at, adler32(bytes));
  return out;
}

/**
 * Encode `packed` (rows of `ceil(width / 8)` bytes, a set bit white) as a
 * 1-bit grayscale PNG of `width` x `height` pixels.
 */
export async function encodeBilevelPng(
  packed: Uint8Array,
  width: number,
  height: number,
): Promise<Uint8Array> {
  const rowBytes = (width + 7) >> 3;
  if (packed.length !== rowBytes * height)
    throw new TypeError("encodeBilevelPng: packed length mismatch");
  // Each row is prefixed with filter type 0 ("None").
  const stride = rowBytes + 1;
  const scanlines = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++)
    scanlines.set(
      packed.subarray(y * rowBytes, (y + 1) * rowBytes),
      y * stride + 1,
    );
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = 1; // bit depth
  ihdr[9] = 0; // colour type: grayscale
  const idat = (await deflateNatively(scanlines)) ?? storedZlib(scanlines);
  const parts = [
    SIGNATURE,
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
