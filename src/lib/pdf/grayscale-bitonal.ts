/**
 * Grayscale PDF's "Black and white" choice (audit grayscale-pdf#3): a page's
 * luminance plane cut at one brightness into pure black and pure white, packed
 * eight pixels to a byte for a 1-bit DeviceGray image.
 *
 * WHY THIS CUT ON WHITE PAPER. The tool is chosen for printing text, and
 * the complaint was faint coloured text coming out light gray. A cut at the
 * middle (128) would turn a light-blue link (luminance about 145) white and
 * lose it; this one keeps it black, while a yellow highlighter band (about
 * 236) and pale page tints still fall to white. An adaptive cut (Otsu) was
 * not used: on a page of black text it lands near the middle, which is the
 * case above. `grayscale-bitonal.test.ts` pins both pixels through pdf.js.
 *
 * WHY IT MOVES WITH THE PAPER. A fixed cut turned every page whose paper is
 * darker than it — a dim phone scan, a gray photocopy — solid black, text and
 * all (review of lane w1, 2026-11-29: black shares [1, 1, 0.038, 0.032] for
 * paper at gray 0.62, 0.66, 0.75 and 1.0, read from the downloaded file).
 * So the cut is scaled by each page's own paper brightness
 * ({@link bitonalThreshold}): on white paper it is exactly the cut above.
 */
export const BW_THRESHOLD = 170;

/**
 * The share of a page's pixels at or below which the paper is read: the 90th
 * percentile of brightness. A page of text is mostly paper, and a picture
 * covering up to nine tenths of the page still leaves paper above it.
 */
const PAPER_PERCENTILE = 0.9;

/**
 * Paper darker than this is not paper (a full-page photo, a dark slide): the
 * cut is not lowered for it, the page comes out mostly black, and the result
 * screen says so ({@link mostlyBlackPages}).
 */
const PAPER_MIN = 96;

/** A page more than half black is called out on the result screen. */
export const MOSTLY_BLACK = 0.5;

/**
 * The page's cut: `cut` ({@link BW_THRESHOLD}, or PDF to TIFF's own) scaled
 * by its paper brightness.
 */
export function bitonalThreshold(
  plane: Uint8Array,
  cut: number = BW_THRESHOLD,
): number {
  if (plane.length === 0) return cut;
  const counts = new Uint32Array(256);
  for (let i = 0; i < plane.length; i++) counts[plane[i]!]!++;
  const rank = Math.ceil(plane.length * PAPER_PERCENTILE);
  let seen = 0;
  let paper = 255;
  for (let v = 0; v < 256; v++) {
    seen += counts[v]!;
    if (seen >= rank) {
      paper = v;
      break;
    }
  }
  if (paper < PAPER_MIN) return cut;
  return Math.max(1, Math.round((cut * paper) / 255));
}

/** The share of pixels below `threshold` (black in the 1-bit page). */
export function blackShare(plane: Uint8Array, threshold: number): number {
  if (plane.length === 0) return 0;
  let black = 0;
  for (let i = 0; i < plane.length; i++) if (plane[i]! < threshold) black++;
  return black / plane.length;
}

/** The pages (1-based) that came out more than half black. */
export function mostlyBlackPages(
  pages: readonly { black?: number }[],
): number[] {
  return pages.flatMap((page, i) =>
    page.black !== undefined && page.black > MOSTLY_BLACK ? [i + 1] : [],
  );
}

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
