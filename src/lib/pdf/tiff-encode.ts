/**
 * A TIFF writer for PDF to TIFF (audit catalogue-missing-tools#4 and
 * search-demand#9, 2026-12-23), with no package behind it.
 *
 * Two compressions, one per kind of page:
 *  - black and white: CCITT Group 4 (T.6), one strip a page, which is what
 *    fax and archive systems ask for;
 *  - colour and grayscale: LZW with horizontal differencing, 8 bits a
 *    sample. Every reader this was tried on also opened Deflate and PackBits,
 *    so what decided it is age, not a failure here: LZW is in the TIFF 6.0
 *    text of 1992, Deflate came with a 2002 supplement, and PackBits barely
 *    shrinks a page. Measured on one 300 DPI Letter page holding a noisy
 *    photo, 25.2 MB raw: LZW 10.0 MB, Deflate 7.1 MB, PackBits 25.3 MB; on
 *    a page of text and blocks, 3.1 MB raw: 46 KB, 28 KB and 319 KB.
 *
 * MEMORY. A page's compressed data is a Blob, which the browser may keep out
 * of the page's own memory, and only its numbers stay here. {@link
 * assembleTiff} writes the directories and points at those Blobs, so putting
 * a file together copies no page data, and the same encoded pages make either
 * one file of all of them or a file each.
 *
 * Pure: no DOM, no pdf.js. `tiff-encode.test.ts` reads the bytes back with a
 * reader that shares no code with this.
 */

/** How a page's pixels are stored. */
export type TiffPageMode = "color" | "gray" | "bw";

/** One page, compressed, with what its directory has to say. */
export interface EncodedTiffPage {
  mode: TiffPageMode;
  width: number;
  height: number;
  /** Written into the file as both resolutions, in dots per inch. */
  dpi: number;
  rowsPerStrip: number;
  /** Compressed bytes of each strip, in order; they lie end to end in `data`. */
  strips: number[];
  data: Blob;
}

/* ------------------------------------------------------------------ *
 *  Bits
 * ------------------------------------------------------------------ */

/** Bytes written most significant bit first, growing as they need to. */
class BitSink {
  private bytes: Uint8Array;
  private at = 0;
  private held = 0;
  private count = 0;
  constructor(size: number) {
    this.bytes = new Uint8Array(Math.max(64, size));
  }
  /** Append the low `length` bits of `code` (at most 16). */
  put(code: number, length: number): void {
    this.held = (this.held << length) | code;
    this.count += length;
    while (this.count >= 8) {
      this.count -= 8;
      if (this.at === this.bytes.length) {
        const grown = new Uint8Array(this.bytes.length * 2);
        grown.set(this.bytes);
        this.bytes = grown;
      }
      this.bytes[this.at++] = this.held >>> this.count;
    }
    this.held &= (1 << this.count) - 1;
  }
  /** The bytes, the last one padded with zero bits. */
  finish(): Uint8Array {
    if (this.count > 0) this.put(0, 8 - this.count);
    return this.bytes.slice(0, this.at);
  }
}

/* ------------------------------------------------------------------ *
 *  CCITT Group 4 (T.6)
 * ------------------------------------------------------------------ */

const table = (codes: string): [code: number, length: number][] =>
  codes
    .trim()
    .split(/\s+/)
    .map((bits) => [parseInt(bits, 2), bits.length]);

/** Runs of 0 to 63 pixels, then of 64 to 1728 in steps of 64. */
const WHITE = table(`
  00110101 000111 0111 1000 1011 1100 1110 1111 10011 10100 00111 01000 001000
  000011 110100 110101 101010 101011 0100111 0001100 0001000 0010111 0000011
  0000100 0101000 0101011 0010011 0100100 0011000 00000010 00000011 00011010
  00011011 00010010 00010011 00010100 00010101 00010110 00010111 00101000
  00101001 00101010 00101011 00101100 00101101 00000100 00000101 00001010
  00001011 01010010 01010011 01010100 01010101 00100100 00100101 01011000
  01011001 01011010 01011011 01001010 01001011 00110010 00110011 00110100
  11011 10010 010111 0110111 00110110 00110111 01100100 01100101 01101000
  01100111 011001100 011001101 011010010 011010011 011010100 011010101
  011010110 011010111 011011000 011011001 011011010 011011011 010011000
  010011001 010011010 011000 010011011`);
const BLACK = table(`
  0000110111 010 11 10 011 0011 0010 00011 000101 000100 0000100 0000101
  0000111 00000100 00000111 000011000 0000010111 0000011000 0000001000
  00001100111 00001101000 00001101100 00000110111 00000101000 00000010111
  00000011000 000011001010 000011001011 000011001100 000011001101 000001101000
  000001101001 000001101010 000001101011 000011010010 000011010011
  000011010100 000011010101 000011010110 000011010111 000001101100
  000001101101 000011011010 000011011011 000001010100 000001010101
  000001010110 000001010111 000001100100 000001100101 000001010010
  000001010011 000000100100 000000110111 000000111000 000000100111
  000000101000 000001011000 000001011001 000000101011 000000101100
  000001011010 000001100110 000001100111
  0000001111 000011001000 000011001001 000001011011 000000110011 000000110100
  000000110101 0000001101100 0000001101101 0000001001010 0000001001011
  0000001001100 0000001001101 0000001110010 0000001110011 0000001110100
  0000001110101 0000001110110 0000001110111 0000001010010 0000001010011
  0000001010100 0000001010101 0000001011010 0000001011011 0000001100100
  0000001100101`);
/** Runs of 1792 to 2560 in steps of 64, the same for both colours. */
const LONG = table(`
  00000001000 00000001100 00000001101 000000010010 000000010011 000000010100
  000000010101 000000010110 000000010111 000000011100 000000011101
  000000011110 000000011111`);
/** Vertical modes, by a1 - b1 + 3. */
const VERTICAL = table(`0000010 000010 010 1 011 000011 0000011`);

function putRun(sink: BitSink, run: number, black: number): void {
  const codes = black ? BLACK : WHITE;
  while (run >= 2624) {
    sink.put(...LONG[12]!);
    run -= 2560;
  }
  if (run >= 1792) {
    sink.put(...LONG[(run - 1792) >> 6]!);
    run &= 63;
  } else if (run >= 64) {
    sink.put(...codes[63 + (run >> 6)]!);
    run &= 63;
  }
  sink.put(...codes[run]!);
}

/**
 * A page's brightness plane, cut at `threshold` (below it is black) and coded
 * as one Group 4 strip. A row is kept as the columns where its colour
 * changes, which is all T.6 looks at.
 */
export function encodeTiffBilevel(
  plane: Uint8Array,
  width: number,
  height: number,
  threshold: number,
): Uint8Array {
  if (plane.length !== width * height)
    throw new TypeError("encodeTiffBilevel: plane length mismatch");
  const sink = new BitSink((width * height) >> 6);
  // Room for a change at every column, then three marks past the end.
  let above = new Int32Array(width + 4).fill(width);
  let row = new Int32Array(width + 4);
  for (let y = 0, p = 0; y < height; y++) {
    let n = 0;
    let colour = 0;
    for (let x = 0; x < width; x++, p++) {
      const black = plane[p]! < threshold ? 1 : 0;
      if (black !== colour) {
        row[n++] = x;
        colour = black;
      }
    }
    row[n] = row[n + 1] = row[n + 2] = width;

    let a0 = -1;
    let black = 0; // colour of the run being coded
    let a = 0; // row[a] is a1
    let b = 0; // above[b] is b1 once settled below
    while (a0 < width) {
      // b1: the first change above, right of a0, INTO the other colour.
      // Changes alternate, so an even entry turns black and an odd one white.
      if ((b & 1) !== black) b += b > 0 ? -1 : 1;
      while (b > 1 && above[b - 2]! > a0) b -= 2;
      while (above[b]! <= a0 && above[b]! < width) b += 2;
      const b1 = above[b]!;
      const b2 = b1 < width ? above[b + 1]! : width;
      const a1 = row[a]!;
      if (b2 < a1) {
        sink.put(1, 4); // pass
        a0 = b2;
      } else if (Math.abs(a1 - b1) <= 3) {
        sink.put(...VERTICAL[a1 - b1 + 3]!);
        a0 = a1;
        black ^= 1;
        a++;
      } else {
        const a2 = row[a + 1]!;
        sink.put(1, 3); // horizontal
        putRun(sink, a1 - Math.max(a0, 0), black);
        putRun(sink, a2 - a1, black ^ 1);
        a0 = a2;
        a += 2;
      }
    }
    [above, row] = [row, above];
  }
  sink.put(1, 12); // end of block: the end-of-line code, twice
  sink.put(1, 12);
  return sink.finish();
}

/* ------------------------------------------------------------------ *
 *  LZW with horizontal differencing
 * ------------------------------------------------------------------ */

/** About how many bytes of samples go in one LZW strip. */
export const LZW_STRIP_BYTES = 256 * 1024;

/** Rows in each strip of a page whose rows are `rowBytes` long; at least 1. */
export function lzwRowsPerStrip(rowBytes: number): number {
  return Math.max(1, Math.floor(LZW_STRIP_BYTES / rowBytes));
}

/**
 * TIFF predictor 2, in place: each sample becomes its difference from the
 * same component of the pixel on its left.
 */
export function predictRow(
  samples: Uint8Array,
  start: number,
  length: number,
  perPixel: number,
): void {
  for (let i = start + length - 1; i >= start + perPixel; i--)
    samples[i] = samples[i]! - samples[i - perPixel]!;
}

const CLEAR = 256;
const END = 257;
const SLOTS = 1 << 14;
// (prefix, byte) pairs and the code each became. A key carries the number of
// the table it belongs to, so starting a new table clears nothing.
const keys = new Int32Array(SLOTS);
const codes = new Uint16Array(SLOTS);
let generation = 0;

function newTable(): number {
  generation++;
  if (generation === 1 << 11) {
    keys.fill(0);
    generation = 1;
  }
  return generation << 20;
}

/** TIFF's LZW: most significant bit first, each code width one code early. */
export function encodeLzw(bytes: Uint8Array): Uint8Array {
  const sink = new BitSink(bytes.length >> 1);
  let bits = 9;
  let next = END + 1;
  let owner = newTable();
  sink.put(CLEAR, bits);
  if (bytes.length > 0) {
    let prefix = bytes[0]!;
    /** After each code: a full table is cleared, a full width widened. */
    const grow = () => {
      next++;
      if (next === 4094) {
        sink.put(CLEAR, bits);
        bits = 9;
        next = END + 1;
        owner = newTable();
      } else if (next === 1 << bits) bits++;
    };
    for (let i = 1; i < bytes.length; i++) {
      const byte = bytes[i]!;
      const key = owner | (prefix << 8) | byte;
      let slot = Math.imul(key, 0x9e3779b1) >>> 18;
      while (keys[slot] !== key && keys[slot]! >>> 20 === owner >>> 20)
        slot = (slot + 1) & (SLOTS - 1);
      if (keys[slot] === key) {
        prefix = codes[slot]!;
        continue;
      }
      sink.put(prefix, bits);
      keys[slot] = key;
      codes[slot] = next;
      prefix = byte;
      grow();
    }
    sink.put(prefix, bits);
    grow();
  }
  sink.put(END, bits);
  return sink.finish();
}

/* ------------------------------------------------------------------ *
 *  The file
 * ------------------------------------------------------------------ */

const SHORT = 3;
const LONG_TYPE = 4;
const RATIONAL = 5;
const ASCII = 2;
type Field = [tag: number, type: number, values: number[]];

const SOFTWARE = "pdf.xyz";
const HEADER_BYTES = 8;
const TYPE_BYTES: Record<number, number> = { 2: 1, 3: 2, 4: 4, 5: 8 };

/** The page's fields, tags ascending, its strips starting at `dataAt`. */
function fieldsOf(
  page: EncodedTiffPage,
  index: number,
  total: number,
  dataAt: number,
): Field[] {
  const bw = page.mode === "bw";
  const colour = page.mode === "color";
  let at = dataAt;
  const offsets = page.strips.map((length) => {
    const start = at;
    at += length;
    return start;
  });
  // A resolution is a ratio of whole numbers: thousandths of a dot.
  const dpi = [Math.round(page.dpi * 1000), 1000];
  const many = total > 1;
  return [
    [254, LONG_TYPE, [many ? 2 : 0]],
    [256, LONG_TYPE, [page.width]],
    [257, LONG_TYPE, [page.height]],
    [258, SHORT, bw ? [1] : colour ? [8, 8, 8] : [8]],
    [259, SHORT, [bw ? 4 : 5]],
    // Black and white stores 1 for black, as fax does; grey 0 for black.
    [262, SHORT, [bw ? 0 : colour ? 2 : 1]],
    [273, LONG_TYPE, offsets],
    [274, SHORT, [1]],
    [277, SHORT, [colour ? 3 : 1]],
    [278, LONG_TYPE, [page.rowsPerStrip]],
    [279, LONG_TYPE, page.strips],
    [282, RATIONAL, dpi],
    [283, RATIONAL, dpi],
    [284, SHORT, [1]],
    ...(bw ? ([[293, LONG_TYPE, [0]]] as Field[]) : []),
    [296, SHORT, [2]],
    ...(many ? ([[297, SHORT, [index, total]]] as Field[]) : []),
    [305, ASCII, [...SOFTWARE].map((c) => c.charCodeAt(0)).concat(0)],
    ...(bw ? [] : ([[317, SHORT, [2]]] as Field[])),
  ];
}

const even = (n: number) => n + (n & 1);
const fieldBytes = ([, type, values]: Field) =>
  type === RATIONAL
    ? (values.length / 2) * 8
    : values.length * TYPE_BYTES[type]!;

/** Bytes a page's directory takes, with the values that do not fit in it. */
function directoryBytes(fields: Field[]): number {
  return fields.reduce(
    (sum, field) => {
      const size = fieldBytes(field);
      return sum + (size > 4 ? even(size) : 0);
    },
    2 + fields.length * 12 + 4,
  );
}

const dataBytes = (page: EncodedTiffPage) =>
  page.strips.reduce((sum, n) => sum + n, 0);

/** How large {@link assembleTiff}'s file of these pages will be. */
export function tiffBytesFor(pages: readonly EncodedTiffPage[]): number {
  return pages.reduce(
    (sum, page, i) =>
      sum +
      directoryBytes(fieldsOf(page, i, pages.length, 0)) +
      even(dataBytes(page)),
    HEADER_BYTES,
  );
}

/** Write one directory at `at` in the file; `next` is the one after it. */
function directory(fields: Field[], at: number, next: number): Uint8Array {
  const out = new Uint8Array(directoryBytes(fields));
  const view = new DataView(out.buffer);
  view.setUint16(0, fields.length, true);
  let extra = 2 + fields.length * 12 + 4;
  view.setUint32(extra - 4, next, true);
  fields.forEach((field, i) => {
    const [tag, type, values] = field;
    const entry = 2 + i * 12;
    const size = fieldBytes(field);
    view.setUint16(entry, tag, true);
    view.setUint16(entry + 2, type, true);
    view.setUint32(entry + 4, size / TYPE_BYTES[type]!, true);
    let to = entry + 8;
    if (size > 4) {
      view.setUint32(to, at + extra, true);
      to = extra;
      extra += even(size);
    }
    for (const value of values) {
      if (type === ASCII) view.setUint8(to++, value);
      else if (type === SHORT) {
        view.setUint16(to, value, true);
        to += 2;
      } else {
        view.setUint32(to, value, true);
        to += 4;
      }
    }
  });
  return out;
}

/** One TIFF of these pages, in this order. */
export function assembleTiff(pages: readonly EncodedTiffPage[]): Blob {
  if (pages.length === 0) throw new TypeError("assembleTiff: no pages");
  const header = Uint8Array.of(0x49, 0x49, 42, 0, HEADER_BYTES, 0, 0, 0);
  const parts: BlobPart[] = [header];
  let at = HEADER_BYTES;
  pages.forEach((page, i) => {
    const size = directoryBytes(fieldsOf(page, i, pages.length, 0));
    const data = dataBytes(page);
    const end = at + size + even(data);
    const next = i === pages.length - 1 ? 0 : end;
    parts.push(
      directory(
        fieldsOf(page, i, pages.length, at + size),
        at,
        next,
      ) as BlobPart,
      page.data,
    );
    if (data & 1) parts.push(new Uint8Array(1));
    at = end;
  });
  return new Blob(parts, { type: "image/tiff" });
}
