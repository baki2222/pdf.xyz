/**
 * Grayscale PDF's "Black and white" choice (audit grayscale-pdf#3): a page's
 * luminance plane cut at one brightness into pure black and pure white, packed
 * eight pixels to a byte for a 1-bit DeviceGray image.
 *
 * WHY A FIXED CUT, AND WHY THIS ONE. The tool is chosen for printing text, and
 * the complaint was faint coloured text coming out light gray. A cut at the
 * middle (128) would turn a light-blue link (luminance about 145) white and
 * lose it; this one keeps it black, while a yellow highlighter band (about
 * 236) and pale page tints still fall to white. An adaptive cut (Otsu) was
 * not used: on a page of black text it lands near the middle, which is the
 * case above. `grayscale-bitonal.test.ts` pins both pixels through pdf.js.
 */
export const BW_THRESHOLD = 170;

/**
 * Pack a luminance plane into 1-bit rows: most significant bit first, a SET
 * bit white (DeviceGray's default Decode [0 1]: 0 is black), each row padded
 * to a whole byte as the PDF image format requires. A sample at or above
 * `threshold` is white.
 */
export function packBitonal(
  plane: Uint8Array,
  width: number,
  height: number,
  threshold = BW_THRESHOLD,
): Uint8Array {
  const rowBytes = (width + 7) >> 3;
  const out = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const base = y * rowBytes;
    for (let x = 0; x < width; x++) {
      if (plane[row + x]! >= threshold)
        out[base + (x >> 3)]! |= 0x80 >> (x & 7);
    }
  }
  return out;
}
