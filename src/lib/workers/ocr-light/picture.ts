/**
 * A JPG or PNG sent on its own, read in even light.
 *
 * Tesseract puts the picture it READS into the PDF it writes. So a photo with
 * a shadow cannot be evened and handed over: the person would get our gray
 * copy back. Instead, and only when `even_light.py` finds uneven light,
 *   1. Tesseract reads the evened copy and writes a page with the words and no
 *      picture (`textonly_pdf`), the text file and the confidence figures;
 *   2. the picture that was sent goes on that page ({@link onPagePicture}):
 *      a JPEG's own bytes, a PNG's own compressed pixels, so nothing is
 *      encoded again and the file is as large as it was before this step.
 * The other road was a PDF page and OCRmyPDF. It gives no confidence figure,
 * and Ghostscript would draw the photo again before it is read.
 *
 * A picture in even light is read exactly as before: same file, same command.
 * So is every picture this cannot do, and every one where a step fails; the
 * caller (`../ocr-native`) sees to that. Not done: a CMYK or 12 bit JPEG, and
 * a picture of over 89 million pixels.
 */
import {
  PDFArray,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRef,
  type PDFObject,
} from "pdf-lib";

/** A picture as a PDF holds it, its own bytes untouched. */
export interface PagePicture {
  width: number;
  height: number;
  /** What the file says of itself, as Tesseract takes it; 0 for nothing. */
  dpi: number;
  /** Null for a PNG that must be drawn plain first ({@link needsPlain}). */
  image: { entries: Record<string, unknown>; data: Uint8Array } | null;
}

/** See-through or interlaced: a PDF cannot hold these pixels as they are. */
export const needsPlain = (picture: PagePicture) => picture.image === null;

const u16 = (b: Uint8Array, at: number) => (b[at]! << 8) | b[at + 1]!;
const u32 = (b: Uint8Array, at: number) =>
  ((b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!) >>> 0;
const ascii = (b: Uint8Array, at: number, n: number) =>
  String.fromCharCode(...b.subarray(at, at + n));

function readJpeg(b: Uint8Array): PagePicture | null {
  let dpi = 0;
  for (let at = 2; at + 4 <= b.length && b[at] === 0xff;) {
    const marker = b[at + 1]!;
    const length = u16(b, at + 2);
    if (length < 2 || marker === 0xda || marker === 0xd9) return null;
    if (marker === 0xe0 && length >= 16 && ascii(b, at + 4, 4) === "JFIF") {
      const [units, down] = [b[at + 11], u16(b, at + 14)];
      dpi = units === 1 ? down : units === 2 ? Math.round(down * 2.54) : 0;
    }
    // A frame header: SOF0 to SOF15 without DHT, JPG and DAC.
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      ![0xc4, 0xc8, 0xcc].includes(marker)
    ) {
      const [bits, height, width, parts] = [
        b[at + 4],
        u16(b, at + 5),
        u16(b, at + 7),
        b[at + 9],
      ];
      if (bits !== 8 || !width || !height || (parts !== 1 && parts !== 3))
        return null;
      const entries = {
        ColorSpace: parts === 1 ? "DeviceGray" : "DeviceRGB",
        BitsPerComponent: 8,
        Filter: "DCTDecode",
      };
      return { width, height, dpi, image: { entries, data: b } };
    }
    at += 2 + length;
  }
  return null;
}

function readPng(b: Uint8Array): PagePicture | null {
  if (b.length < 33 || ascii(b, 12, 4) !== "IHDR") return null;
  const [width, height] = [u32(b, 16), u32(b, 20)];
  const [bits, colour, interlaced] = [b[24]!, b[25]!, b[28] !== 0];
  let dpi = 0;
  let palette: Uint8Array | null = null;
  let clear = colour === 4 || colour === 6;
  const parts: Uint8Array[] = [];
  for (let at = 8; at + 12 <= b.length;) {
    const length = u32(b, at);
    const type = ascii(b, at + 4, 4);
    const data = b.subarray(at + 8, at + 8 + length);
    if (data.length !== length || type === "IEND") break;
    if (type === "pHYs" && length === 9 && data[8] === 1)
      dpi = Math.round(u32(data, 4) / 39.37);
    if (type === "PLTE") palette = data;
    if (type === "tRNS") clear = true;
    if (type === "IDAT") parts.push(data);
    at += 12 + length;
  }
  if (!width || !height || parts.length === 0) return null;
  if (clear || interlaced) return { width, height, dpi, image: null };
  const colours = colour === 2 ? 3 : 1;
  if (colour === 3 && !palette) return null;
  const entries = {
    ColorSpace:
      colour === 3
        ? [
            "Indexed",
            "DeviceRGB",
            Math.floor(palette!.length / 3) - 1,
            PDFHexString.of(Buffer.from(palette!).toString("hex")),
          ]
        : colour === 2
          ? "DeviceRGB"
          : "DeviceGray",
    BitsPerComponent: bits,
    Filter: "FlateDecode",
    // The PNG's own compression, which a PDF reader undoes line by line.
    DecodeParms: {
      Predictor: 15,
      Colors: colours,
      BitsPerComponent: bits,
      Columns: width,
    },
  };
  return {
    width,
    height,
    dpi,
    image: { entries, data: new Uint8Array(Buffer.concat(parts)) },
  };
}

/** The picture in a JPG or PNG file, or null for one this does not do. */
export function readPagePicture(bytes: Uint8Array): PagePicture | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return readJpeg(bytes);
  if (bytes[0] === 0x89 && ascii(bytes, 1, 3) === "PNG") return readPng(bytes);
  return null;
}

/**
 * How long this many pixels are on Tesseract's page. The page's size is
 * written there to two decimals, and the picture at the whole number of dots
 * an inch it was read with, to six figures (5.3.0: a page 836.72 wide, its
 * picture 836.716). Drawn at the page's size instead, a photo came out a hair
 * apart from Tesseract's own page at 200 dpi, in one pixel of eight.
 */
function drawnLength(pixels: number, page: number): number {
  const exact = (pixels * 72) / Math.round((pixels * 72) / page);
  return Math.abs(exact - page) <= 0.0051 ? Number(exact.toPrecision(6)) : page;
}

/**
 * Tesseract's page of words with the picture under them, over the whole page
 * as Tesseract itself draws it. Throws when the page is not the picture's
 * shape, or anything else is not as Tesseract writes it. The daemon runs it in
 * a child ({@link pictureUnderWords}): it opens a PDF.
 */
export async function onPagePicture(
  words: Uint8Array,
  picture: PagePicture,
): Promise<Uint8Array> {
  if (!picture.image) throw new Error("this picture has no pixels for a PDF");
  const doc = await PDFDocument.load(words, { updateMetadata: false });
  const [page, ...more] = doc.getPages();
  if (!page || more.length > 0) throw new Error("not one page of words");
  const { width, height } = page.getSize();
  const apart = (width * picture.height) / (height * picture.width);
  if (!(Math.abs(apart - 1) < 0.01))
    throw new Error("the page of words has another shape");
  const { context } = doc;
  const { node } = page;
  const image = context.register(
    context.stream(picture.image.data, {
      Type: "XObject",
      Subtype: "Image",
      Width: picture.width,
      Height: picture.height,
      ...(picture.image.entries as Record<string, string>),
    }),
  );
  const Contents = PDFName.of("Contents");
  const own = node.get(Contents);
  const written: PDFObject[] =
    own instanceof PDFRef
      ? [own]
      : own instanceof PDFArray
        ? own.asArray()
        : [];
  if (written.length === 0) throw new Error("the page has no words on it");
  const name = node.newXObject("Picture", image);
  const [across, up] = [
    drawnLength(picture.width, width),
    drawnLength(picture.height, height),
  ];
  const drawn = context.register(
    context.stream(`q ${across} 0 0 ${up} 0 0 cm ${name} Do Q\n`),
  );
  node.set(Contents, context.obj([drawn, ...written]));
  return doc.save({ useObjectStreams: false, addDefaultPage: false });
}

/** The same from the picture's file. */
export async function pictureUnderWords(
  words: Uint8Array,
  file: Uint8Array,
): Promise<Uint8Array> {
  const picture = readPagePicture(file);
  if (!picture) throw new Error("not a picture for a PDF");
  return onPagePicture(words, picture);
}
