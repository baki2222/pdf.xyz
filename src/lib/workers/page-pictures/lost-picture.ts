/**
 * Has a picture of the original gone from a copy of its page? Asked of two
 * small grey drawings of the page, one of each file.
 *
 * A lost picture is an area that is plain in the copy and was not plain in
 * the original. Compared with nothing but itself: each plain area of the copy
 * has its own usual grey in the original, so a colour turned to gray, a CMYK
 * colour read another way or a picture at a lower resolution moves that grey
 * and loses nothing.
 *
 * The limits are set on recordings of the worker image's Ghostscript over 62
 * files, three kinds each: no good file has one such pixel (16 at most when
 * specks count too, in a JPEG cut off half way), and the mildest loss has 319
 * (what is left of a damaged fax).
 */

export interface GreyPage {
  width: number;
  height: number;
  /** One byte a pixel, 0 = black. */
  pixels: Uint8Array;
}

/** The resolution both drawings are made at. */
export const DRAW_DPI = 36;
/** A copy's pixel is plain when no other within this many differs more than {@link PLAIN_LEVELS}. */
const PLAIN_RADIUS = 2;
const PLAIN_LEVELS = 8;
/** One plain area is of one grey, this far from its first pixel; a slow gradient is many. */
const SAME_GREY = 4;
/** The original's pixel shows something when it is this far from the area's usual grey. */
const SHOWS = 24;
/** … and this many of the eight around it do too, so that specks do not add up. */
const NEIGHBOURS = 3;
/** So many of them in one area are a lost picture: 16 by 16 points of a page. */
export const LOST_PIXELS = 64;
/** White in the copy; and a grey that no other reading of a colour makes white. */
const WHITE = 250;
const NOT_WHITE = 190;

/** A binary PGM with one byte a pixel, or null: what `pdftoppm -gray` writes. */
export function readPgm(bytes: Uint8Array): GreyPage | null {
  const head = Buffer.from(bytes.subarray(0, 64)).toString("latin1");
  const m = /^P5\s+(\d{1,6})\s+(\d{1,6})\s+255\s/.exec(head);
  if (!m) return null;
  const width = Number(m[1]);
  const height = Number(m[2]);
  const pixels = bytes.subarray(m[0].length, m[0].length + width * height);
  return width > 0 && height > 0 && pixels.length === width * height
    ? { width, height, pixels }
    : null;
}

/** The lowest and highest value within {@link PLAIN_RADIUS}, along one axis. */
function spread(
  low: Uint8Array,
  high: Uint8Array,
  lines: number,
  length: number,
  lineStep: number,
  step: number,
): [Uint8Array, Uint8Array] {
  const lo = new Uint8Array(low.length);
  const hi = new Uint8Array(high.length);
  for (let line = 0; line < lines; line += 1)
    for (let i = 0; i < length; i += 1) {
      let a = 255;
      let b = 0;
      const last = Math.min(length - 1, i + PLAIN_RADIUS);
      for (let k = Math.max(0, i - PLAIN_RADIUS); k <= last; k += 1) {
        const at = line * lineStep + k * step;
        if (low[at]! < a) a = low[at]!;
        if (high[at]! > b) b = high[at]!;
      }
      lo[line * lineStep + i * step] = a;
      hi[line * lineStep + i * step] = b;
    }
  return [lo, hi];
}

/** Which pixels are plain. */
function plainPixels({ width, height, pixels }: GreyPage): Uint8Array {
  const rows = spread(pixels, pixels, height, width, width, 1);
  const [lo, hi] = spread(rows[0], rows[1], width, height, 1, width);
  return lo.map((low, i) => (hi[i]! - low <= PLAIN_LEVELS ? 1 : 0));
}

/** The middle of the seventeen neighbouring greys that hold the most pixels. */
function usualGrey(count: Uint32Array): number {
  let best = 0;
  let most = -1;
  for (let grey = 0; grey < 256; grey += 1) {
    let sum = 0;
    for (let k = Math.max(0, grey - 8); k <= Math.min(255, grey + 8); k += 1)
      sum += count[k]!;
    if (sum > most) {
      most = sum;
      best = grey;
    }
  }
  return best;
}

/**
 * The most pixels any one plain area of `copy` has lost, or null when the two
 * drawings are not of one size and cannot be compared.
 */
export function lostPixels(original: GreyPage, copy: GreyPage): number | null {
  const { width, height } = copy;
  if (original.width !== width || original.height !== height) return null;
  const size = width * height;
  const before = original.pixels;
  const plain = plainPixels(copy);
  const taken = new Uint8Array(size);
  const area = new Int32Array(size);
  /** The area whose lost pixels these are, so that one mark serves them all. */
  const shows = new Int32Array(size);
  let worst = 0;
  for (let first = 0, id = 1; first < size; first += 1) {
    if (!plain[first] || taken[first]) continue;
    const grey = copy.pixels[first]!;
    let length = 1;
    area[0] = first;
    taken[first] = 1;
    const count = new Uint32Array(256);
    const visit = (at: number) => {
      if (
        taken[at] ||
        !plain[at] ||
        Math.abs(copy.pixels[at]! - grey) > SAME_GREY
      )
        return;
      taken[at] = 1;
      area[length] = at;
      length += 1;
    };
    for (let i = 0; i < length; i += 1) {
      const at = area[i]!;
      const x = at % width;
      count[before[at]!]! += 1;
      if (x > 0) visit(at - 1);
      if (x < width - 1) visit(at + 1);
      if (at >= width) visit(at - width);
      if (at < size - width) visit(at + width);
    }
    if (length < LOST_PIXELS) continue;
    const usual = usualGrey(count);
    if (grey >= WHITE && usual < NOT_WHITE) {
      worst = Math.max(worst, length);
      continue;
    }
    for (let i = 0; i < length; i += 1)
      if (Math.abs(before[area[i]!]! - usual) > SHOWS) shows[area[i]!] = id;
    let lost = 0;
    for (let i = 0; i < length; i += 1) {
      const at = area[i]!;
      if (shows[at] !== id) continue;
      const x = at % width;
      let beside = 0;
      for (const row of [at - width, at, at + width])
        for (const dx of [-1, 0, 1])
          if (
            (row !== at || dx !== 0) &&
            x + dx >= 0 &&
            x + dx < width &&
            shows[row + dx] === id
          )
            beside += 1;
      if (beside >= NEIGHBOURS) lost += 1;
    }
    worst = Math.max(worst, lost);
    id += 1;
  }
  return worst;
}
