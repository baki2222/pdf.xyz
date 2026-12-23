/**
 * One small picture per codec a scanned or print PDF stores its images in,
 * for Extract Images' tests and its e2e. Real encoder output, written once
 * with Pillow 12.3 (openjpeg, libtiff) on 2026-12-23; the JBIG2 is the G4
 * data in JBIG2's own MMR mode, which is the same coding. Every picture has
 * known pixels, so a test can check colours and not only sizes: a decoder
 * that fails gives a blank picture, and a size check passes on a blank one.
 */
import {
  PDFDocument,
  PDFName,
  type PDFContext,
  type PDFObject,
  type PDFRawStream,
} from "pdf-lib";

const bytes = (b64: string) => Uint8Array.from(Buffer.from(b64, "base64"));

export const CODEC_W = 64;
export const CODEC_H = 48;

/** JPEG 2000 codestream, 8-bit RGB, 64 x 48: red | green over blue | (200,120,40). */
export const JPX_RGB = bytes(
  "/0//UQAvAAAAAABAAAAAMAAAAAAAAAAAAAAAQAAAADAAAAAAAAAAAAADBwEBBwEBBwEB/1IADAAAAAEABQQEAAH/XAATQEBISFBISFBISFBISFBISFD/ZAAlAAFDcmVhdGVkIGJ5IE9wZW5KUEVHIHZlcnNpb24gMi41LjT/kAAKAAAAAAKtAAH/k/8YMAUelzk0L9+AKAlA2vQZ34AwBkLysAwXz8AWfgBx+AIAAzu3j9UDpM0Lsrp/z8AaH1AcH1AYDSqk+FC/CkpfCfnfx9oLPwA4PqAwCw9y1QwGE4QJtq/PwCYfUGwfUEAR7vW/qYvrOc8MXRlKwoMTcXjOiFifEsDxS+mzcAfH2hMHziID5AwQEy6cqi4dpV8fgaW4tyyr8xHmuXNXH8faEQ+oLgfOHBNYzemG970fC2Spz12Al+hC8+cR7nrlwmLQz8BKfgKQ+0JAIgl1dyRQUh8TM0ieU6r1nhWrCcaS9sj5UZD/SRVmucJeF9Pq7q8jnqMefO9cKNvPwD4+0Ng+oHAhXYF/bO2vbz3NbjVQRtct0BFA5V5kMsD0mDB/IvbzW8anlcfaGT8BCD6ggCQnYodWzMVFtwnerwcWi1W5o4Xq+sm/LOvx4g8i8qEefO5F78/AYn4DcfgEADad8kZhw0WuSH69fk58UsluFB0gwpn/f2OLAY1d/wM6DEGC0/4n0YJMT90/D6Onfy8jrIKTXXvU49wfz8BSPtEIPqBgNfHwqG8e2EUS0bzlX/Y7/fwXi4SErwRdMY1rhRDHBPMJ0yGrgmhOT270x9ofPwGYfaDgg1SOgyTZjk4cqdHCfPgyYt7/RwEj7xJyPnNUarQmAp1wcetx2aGOnoJoW8KR1KfPwEp+AtD7QUBfpsbfdBAyopAvBhkbAXmLaM+utChTwF7erFCETOb1xYABgq5EC9Q/vrEJ/XvPwE4+0Rg+oEC+m2/eJ8Tc2LkGhrIfQ3xf0gPTwDaKa5hsJ4My800AYJuHwD++m4ADx9ojPwF4PqBQyClaxqByGFmYUx4F1RBRMn++m2IYc74D86fNNXqBFG1CKIAwXlJVEr6bikF//9k=",
);

/** JP2 file, 16-bit gray, 64 x 48: 0x0000 | 0xABCD. */
export const JPX_GRAY16 = bytes(
  "AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAAAtanAyaAAAABZpaGRyAAAAMAAAAEAAAQ8HAAAAAAAPY29scgEAAAAAABEAAAEsanAyY/9P/1EAKQAAAAAAQAAAADAAAAAAAAAAAAAAAEAAAAAwAAAAAAAAAAAAAQ8BAf9SAAwAAAABAAUEBAAB/1wAE0CAiIiQiIiQiIiQiIiQiIiQ/2QAJQABQ3JlYXRlZCBieSBPcGVuSlBFRyB2ZXJzaW9uIDIuNS40/5AACgAAAAAAqwAB/5Pf+JBICU+TNazNxnadx/4YEgAIJH2GJDdhKdHH/hgcABAuhYjQDzAZ61UoXJz4x/4YLgAhbchCPhNdEUJCI680BBd8hDMbZR6ID8f+GFIANfI/4+DcqKDstSCBeESdGucQjgbiOjuY6RDFriMJ834MJ83+/oxXJM/H/hhAAF76xT86kdngGEXjiO6F8cvlyEvL2kAGEg60PhIQ068I/9k=",
);

/** JP2 file, 8-bit RGBA, 64 x 48: JPX_RGB with alpha 0 from x = 48. */
export const JPX_RGBA = bytes(
  "AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAABPanAyaAAAABZpaGRyAAAAMAAAAEAABAcHAAAAAAAPY29scgEAAAAAABAAAAAiY2RlZgAEAAAAAAABAAEAAAACAAIAAAADAAMAAQAAAAADeWpwMmP/T/9RADIAAAAAAEAAAAAwAAAAAAAAAAAAAABAAAAAMAAAAAAAAAAAAAQHAQEHAQEHAQEHAQH/UgAMAAAAAQAFBAQAAf9cABNAQEhIUEhIUEhIUEhIUEhIUP9kACUAAUNyZWF0ZWQgYnkgT3BlbkpQRUcgdmVyc2lvbiAyLjUuNP+QAAoAAAAAAu8AAf+T/xgwBR6XOTQv34AoCUDa9BnfgDAGQvKwDBfPtBQByR8Ix8/AFn4AcfgCAAM7t4/VA6TNC7K6f8/AGh9QHB9QGA0qpPhQvwpKXwn538faCz8AOD6gMAsPctUMBhOECbavz8AUDgmZpSfPwCYfUGwfUEAR7vW/qYvrOc8MXRlKwoMTcXjOiFifEsDxS+mzcAfH2hMHziID5AwQEy6cqi4dpV8fgaW4tyyr8xHmuXNXH8faEQ+oLgfOHBNYzemG970fC2Spz12Al+hC8+cR7nrlwmLQx9oQABVlWHIx9vMTz8BKfgKQ+0JAIgl1dyRQUh8TM0ieU6r1nhWrCcaS9sj5UZD/SRVmucJeF9Pq7q8jnqMefO9cKNvPwD4+0Ng+oHAhXYF/bO2vbz3NbjVQRtct0BFA5V5kMsD0mDB/IvbzW8anlcfaGT8BCD6ggCQnYodWzMVFtwnerwcWi1W5o4Xq+sm/LOvx4g8i8qEefO5F78/ALCxbkJaojLpgGSt/z8BifgNx+AQANp3yRmHDRa5Ifr1+TnxSyW4UHSDCmf9/Y4sBjV3/AzoMQYLT/ifRgkxP3T8Po6d/LyOsgpNde9Tj3B/PwFI+0Qg+oGA18fCobx7YRRLRvOVf9jv9/BeLhISvBF0xjWuFEMcE8wnTIauCaE5PbvTH2h8/AZh9oOCDVI6DJNmOThyp0cJ8+DJi3v9HASPvEnI+c1RqtCYCnXBx63HZoY6egmhbwpHUp8/AMEsiQVhq6RsfQYH/N8/ASn4C0PtBQF+mxt90EDKikC8GGRsBeYtoz660KFPAXt6sUIRM5vXFgAGCrkQL1D++sQn9e8/ATj7RGD6gQL6bb94nxNzYuQaGsh9DfF/SA9PANoprmGwngzLzTQBgm4fAP76bgAPH2iM/AXg+oFDIKVrGoHIYWZhTHgXVEFEyf76bYhhzvgPzp801eoEUbUIogDBeUlUSvpuKQX/PwBiC3THN69f/2Q==",
);

/** JP2 file, 8-bit RGB, 4096 x 32, one colour (10,200,30). */
export const JPX_WIDE = bytes(
  "AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAAAtanAyaAAAABZpaGRyAAAAIAAAEAAAAwcHAAAAAAAPY29scgEAAAAAABAAAAEganAyY/9P/1EALwAAAAAQAAAAACAAAAAAAAAAAAAAEAAAAAAgAAAAAAAAAAAAAwcBAQcBAQcBAf9SAAwAAAABAAUEBAAB/1wAE0BASEhQSEhQSEhQSEhQSEhQ/2QAJQABQ3JlYXRlZCBieSBPcGVuSlBFRyB2ZXJzaW9uIDIuNS40/5AACgAAAAAAmQAB/5Pn7Rb9osAJZ0H3tIAAGEhGqFDCQl4aOgABhIR/CWdB97SAABhIRqhQwkJeGjoAAYSEf+ftD/2h4AKwB5jsAAAYSEaoUMJCXwKwB5jsAAAYSEaoUMJCX+ftEP2iAAlnSXL6QAAAAYSEWYQMJCUJZ0ly+kAAAAGEhFmEDCQlgICAgICAgICAgICAgICA/9k=",
);

/** JPEG 2000 codestream, 8-bit CMYK, 64 x 48, all (0,255,255,0): red. */
export const JPX_CMYK = bytes(
  "/0//UQAyAAAAAABAAAAAMAAAAAAAAAAAAAAAQAAAADAAAAAAAAAAAAAEBwEBBwEBBwEBBwEB/1IADAAAAAEABQQEAAH/XAATQEBISFBISFBISFBISFBISFD/ZAAlAAFDcmVhdGVkIGJ5IE9wZW5KUEVHIHZlcnNpb24gMi41LjT/kAAKAAAAAAA4AAH/k9+AEAiQz7QMAcq/z7QMAcq/34AQCJCAgICAgICAgICAgICAgICAgICAgP/Z",
);

/** The same CMYK picture as a JP2 file, whose header names CMYK (EnumCS 12). */
export const JPX_CMYK_JP2 = bytes(
  "AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAAAtanAyaAAAABZpaGRyAAAAMAAAAEAABAcHAAAAAAAPY29scgEAAAAAAAwAAADCanAyY/9P/1EAMgAAAAAAQAAAADAAAAAAAAAAAAAAAEAAAAAwAAAAAAAAAAAABAcBAQcBAQcBAQcBAf9SAAwAAAABAAUEBAAB/1wAE0BASEhQSEhQSEhQSEhQSEhQ/2QAJQABQ3JlYXRlZCBieSBPcGVuSlBFRyB2ZXJzaW9uIDIuNS40/5AACgAAAAAAOAAB/5PfgBAIkM+0DAHKv8+0DAHKv9+AEAiQgICAgICAgICAgICAgICAgICAgID/2Q==",
);

/** CCITT Group 4 data, 64 x 48: black at 8<=x<24, 8<=y<40 and at x = 60, on white. */
export const G4 = bytes("KWv///MwX//////////////////////////x////ABAB");

/** JBIG2 segments (page info, one MMR generic region) around the G4 picture. */
export const JBIG2 = bytes(
  "AAAAADAAAQAAABMAAABAAAAAMAAAAAAAAAAAAAAAAAAAAScAAQAAADMAAABAAAAAMAAAAAAAAAAAAAEpa///8zBf//////////////////////////H///8AEAE=",
);

/**
 * A JBIG2 picture split as scanners split one: the shared part (here two
 * 8 x 8 tiles, white and black) in a globals stream, and the page in the
 * image. Black where (x >> 3) + (y >> 3) is odd. Without the globals there
 * are no tiles to draw it with.
 */
export const JBIG2_GLOBALS = bytes("AAAAABAAAAAAAA4BCAgAAAABMxf/8AEAEA==");
export const JBIG2_TILED = bytes(
  "AAAAATAAAQAAABMAAABAAAAAMAAAAAAAAAAAAAAAAAAAAhcgAAEAAAA9AAAAQAAAADAAAAAAAAAAAAABAAAACAAAAAYAAAAAAAAAAAgAAAAjojoEEqSSSVpJJUkkkrSSSpJJJQAQAQ==",
);

/** The colour of the JPX_RGB picture (and the RGB / CMYK ones below) at x, y. */
export function quadrant(x: number, y: number): [number, number, number] {
  if (y < CODEC_H / 2) return x < CODEC_W / 2 ? [255, 0, 0] : [0, 255, 0];
  return x < CODEC_W / 2 ? [0, 0, 255] : [200, 120, 40];
}

/** Whether the G4 / JBIG2 picture is black at x, y. */
export function faxBlack(x: number, y: number): boolean {
  return (x >= 8 && x < 24 && y >= 8 && y < 40) || x === 60;
}

/** Interleaved samples, one value per channel, big-endian at 16 bits. */
export function samples(
  bits: 8 | 16,
  at: (x: number, y: number) => number[],
): Uint8Array {
  const out: number[] = [];
  for (let y = 0; y < CODEC_H; y++)
    for (let x = 0; x < CODEC_W; x++)
      for (const v of at(x, y))
        if (bits === 16) out.push(v >> 8, v & 0xff);
        else out.push(v);
  return Uint8Array.from(out);
}

export interface CodecImage {
  data: Uint8Array;
  /** The stream's filter; absent, the data is stored Flate-coded. */
  filter?: string;
  dict: Record<string, unknown>;
}

/** An image XObject of the fixtures' size, unless `dict` says otherwise. */
export function codecStream(
  ctx: PDFContext,
  { data, filter, dict }: CodecImage,
): PDFRawStream {
  const entries = {
    Type: "XObject",
    Subtype: "Image",
    Width: CODEC_W,
    Height: CODEC_H,
    ...dict,
  } as Record<string, PDFObject | string | number>;
  return filter
    ? ctx.stream(data, { ...entries, Filter: filter })
    : ctx.flateStream(data, entries);
}

/** A PDF with one page per image, each drawn to fill its page. */
export async function codecPdf(
  images: (CodecImage | ((ctx: PDFContext) => PDFRawStream))[],
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const image of images) {
    const page = doc.addPage([200, 150]);
    const stream =
      typeof image === "function"
        ? image(doc.context)
        : codecStream(doc.context, image);
    page.node.setXObject(PDFName.of("Im0"), doc.context.register(stream));
    page.node.set(
      PDFName.of("Contents"),
      doc.context.register(
        doc.context.stream("q 200 0 0 150 0 0 cm /Im0 Do Q"),
      ),
    );
  }
  return doc.save();
}

const G4_PARMS = { K: -1, Columns: CODEC_W, Rows: CODEC_H };

/** One of each kind, as writers store them. */
export const CODEC_IMAGES = {
  jpx: {
    data: JPX_RGB,
    filter: "JPXDecode",
    dict: { ColorSpace: "DeviceRGB", BitsPerComponent: 8 },
  },
  jbig2: {
    data: JBIG2,
    filter: "JBIG2Decode",
    dict: { ColorSpace: "DeviceGray", BitsPerComponent: 1 },
  },
  g4: {
    data: G4,
    filter: "CCITTFaxDecode",
    dict: {
      ColorSpace: "DeviceGray",
      BitsPerComponent: 1,
      DecodeParms: G4_PARMS,
    },
  },
  /** Red, green, blue and black, in ink. */
  cmyk: {
    data: samples(8, (x, y) =>
      y < CODEC_H / 2
        ? x < CODEC_W / 2
          ? [0, 255, 255, 0]
          : [255, 0, 255, 0]
        : x < CODEC_W / 2
          ? [255, 255, 0, 0]
          : [0, 0, 0, 255],
    ),
    dict: { ColorSpace: "DeviceCMYK", BitsPerComponent: 8 },
  },
  rgb16: {
    data: samples(16, (x, y) => quadrant(x, y).map((v) => v * 256 + (255 - v))),
    dict: { ColorSpace: "DeviceRGB", BitsPerComponent: 16 },
  },
} satisfies Record<string, CodecImage>;
