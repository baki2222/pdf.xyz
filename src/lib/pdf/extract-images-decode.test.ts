// @vitest-environment node
// @native-canvas
/**
 * Extract Images on the pictures scanned and print PDFs hold: JPEG 2000,
 * JBIG2, CCITT fax, CMYK (audit wave 2, extract-images#1). Every case goes
 * from PDF bytes to the PNG a user downloads, and reads that PNG's PIXELS
 * back: a decoder that is missing gives a blank picture of the right size.
 *
 * HISTORY: until 2026-12-23 `extract-images.test.ts` held "skips JPEG 2000
 * with a clear reason", "skips CCITT fax and JBIG2" and "skips CMYK images",
 * which pinned the gap as intended. They are inverted here, not deleted: the
 * same bytes that were skipped for their codec are skipped now only because
 * they are not a picture.
 */
import {
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  type PDFContext,
} from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  CODEC_H,
  CODEC_IMAGES,
  CODEC_W,
  G4,
  JBIG2_GLOBALS,
  JBIG2_TILED,
  JPX_CMYK,
  JPX_CMYK_JP2,
  JPX_GRAY16,
  JPX_RGB,
  JPX_RGBA,
  JPX_WIDE,
  codecPdf,
  codecStream,
  faxBlack,
  quadrant,
  samples,
  type CodecImage,
} from "@/tests/codec-image-fixtures";
import { nodeAssetOptions } from "@/tests/pdf-image-decode";
import { readPng } from "@/tests/read-png";
import { MAX_JPX_SAMPLES, readJpxHeader } from "./extract-images-decode";
import { extractPdfImages } from "./extract-images";
import { MAX_DECODED_PIXELS } from "./pixel-ceiling";

const assets = nodeAssetOptions();
const extract = async (...images: Parameters<typeof codecPdf>[0]) =>
  extractPdfImages(await codecPdf(images), { assets });

/** The one extracted image, decoded; fails with the skip reason. */
async function only(image: Parameters<typeof codecPdf>[0][number]) {
  const { images, skipped } = await extract(image);
  expect(skipped).toEqual([]);
  expect(images).toHaveLength(1);
  return { image: images[0]!, png: readPng(images[0]!.bytes) };
}
const reasonFor = async (image: CodecImage) => {
  const { images, skipped } = await extract(image);
  expect(images).toEqual([]);
  expect(skipped).toHaveLength(1);
  return skipped[0]!.reason;
};

/** Every pixel whose value is not what `want` says; [] is a match. */
function wrong(
  png: ReturnType<typeof readPng>,
  want: (x: number, y: number) => number[],
) {
  const out: string[] = [];
  for (let y = 0; y < png.height; y++)
    for (let x = 0; x < png.width; x++) {
      const got = png.at(x, y);
      if (got.join() !== want(x, y).join())
        out.push(`${x},${y}: ${got} not ${want(x, y)}`);
    }
  expect(png.width * png.height).toBeGreaterThan(0);
  return out.slice(0, 5);
}

const jpx = (
  data: Uint8Array,
  dict: Record<string, unknown> = {},
): CodecImage => ({
  data,
  filter: "JPXDecode",
  dict: { ColorSpace: "DeviceRGB", BitsPerComponent: 8, ...dict },
});
const noSpace = (data: Uint8Array): CodecImage => ({
  data,
  filter: "JPXDecode",
  dict: {},
});

describe("JPEG 2000", () => {
  it("comes out as a PNG with the stored pixels, at its own size", async () => {
    const { image, png } = await only(CODEC_IMAGES.jpx);
    expect(image).toMatchObject({
      name: "page-001-image-001.png",
      format: "png",
      width: CODEC_W,
      height: CODEC_H,
      colorSpace: "DeviceRGB (JPEG 2000)",
    });
    expect(image.note).toBeUndefined();
    expect(png).toMatchObject({ width: 64, height: 48, bitDepth: 8 });
    expect(wrong(png, quadrant)).toEqual([]);
  });

  it("is decoded behind a preceding stream filter", async () => {
    const { png } = await only((ctx) => {
      const stream = codecStream(ctx, { data: JPX_RGB, dict: {} });
      stream.dict.set(PDFName.of("ColorSpace"), PDFName.of("DeviceRGB"));
      stream.dict.set(
        PDFName.of("Filter"),
        ctx.obj(["FlateDecode", "JPXDecode"]),
      );
      return stream;
    });
    expect(wrong(png, quadrant)).toEqual([]);
  });

  it("says a 16-bit one was cut to 8 bits, and writes gray as gray", async () => {
    const { image, png } = await only(noSpace(JPX_GRAY16));
    expect(png).toMatchObject({ bitDepth: 8, channels: 1 });
    expect(wrong(png, (x) => [x < 32 ? 0 : 0xab])).toEqual([]);
    expect(image.note).toBe("Saved at 8 bits per channel; the PDF stores 16");
  });

  it("keeps its own alpha channel only when the PDF says to use it", async () => {
    const used = await only(jpx(JPX_RGBA, { SMaskInData: 1 }));
    expect(
      wrong(used.png, (x, y) => [...quadrant(x, y), x < 48 ? 255 : 0]),
    ).toEqual([]);
    const unused = await only(jpx(JPX_RGBA));
    expect(wrong(unused.png, quadrant)).toEqual([]);
  });

  it("reads four channels as CMYK or as RGB by what the file says, and never guesses", async () => {
    for (const image of [
      jpx(JPX_CMYK, { ColorSpace: "DeviceCMYK" }),
      noSpace(JPX_CMYK_JP2),
    ]) {
      const { image: out, png } = await only(image);
      const [r, g, b] = png.at(5, 5);
      expect(r).toBeGreaterThan(200);
      expect(g).toBeLessThan(80);
      expect(b).toBeLessThan(80);
      expect(out.note).toMatch(/^Converted from CMYK to RGB/);
    }
    expect(wrong((await only(noSpace(JPX_RGBA))).png, quadrant)).toEqual([]);
    expect(await reasonFor(noSpace(JPX_CMYK))).toBe(
      "JPEG 2000 image with four channels and no colour space",
    );
  });

  it("says so when the browser can only decode it at a smaller size", async () => {
    // Node has no OffscreenCanvas, so pdf.js halves anything over 2,048 px.
    const { image, png } = await only(
      jpx(JPX_WIDE, { Width: 4096, Height: 32 }),
    );
    expect([image.width, image.height]).toEqual([2048, 16]);
    expect([png.width, png.height]).toEqual([2048, 16]);
    expect(image.note).toMatch(/Saved at 2048×16, not its full 4096×32/);
  });

  it("is held to the pixel ceiling by its OWN header, before any decode", async () => {
    const huge = JPX_RGB.slice();
    const siz = huge.indexOf(0x51);
    new DataView(huge.buffer).setUint32(siz + 5, 20_000); // Xsiz
    new DataView(huge.buffer).setUint32(siz + 9, 20_000); // Ysiz
    expect(readJpxHeader(huge)).toMatchObject({ width: 20_000 });
    expect(await reasonFor(jpx(huge))).toBe(
      "Image too large to process (20000×20000)",
    );
    // Few pixels, very many channels: the same memory.
    const deep = JPX_RGB.slice();
    new DataView(deep.buffer).setUint32(siz + 5, 9_000);
    new DataView(deep.buffer).setUint32(siz + 9, 9_000);
    new DataView(deep.buffer).setUint16(siz + 37, 5);
    const header = readJpxHeader(deep)!;
    expect(header.components).toBe(5);
    expect(header.width * header.height).toBeLessThan(MAX_DECODED_PIXELS);
    expect(9_000 * 9_000 * 5).toBeGreaterThan(MAX_JPX_SAMPLES);
    expect(await reasonFor(jpx(deep))).toMatch(/too large/);
  });
});

describe("fax pictures: CCITT and JBIG2", () => {
  const fax = (x: number, y: number) => [faxBlack(x, y) ? 0 : 1];

  it.each(["g4", "jbig2"] as const)(
    "%s comes out as a 1-bit PNG with every pixel right",
    async (kind) => {
      const { image, png } = await only(CODEC_IMAGES[kind]);
      expect(png).toMatchObject({ bitDepth: 1, channels: 1 });
      expect(wrong(png, fax)).toEqual([]);
      expect(image.note).toBeUndefined();
    },
  );

  it.each(["g4", "jbig2"] as const)(
    "%s honours an inverting /Decode, as scanners write",
    async (kind) => {
      const base = CODEC_IMAGES[kind];
      const { png } = await only({
        ...base,
        dict: { ...base.dict, Decode: [1, 0] },
      });
      expect(wrong(png, (x, y) => [1 - fax(x, y)[0]!])).toEqual([]);
    },
  );

  it("reads /DecodeParms from the codec's own place in the array", async () => {
    const { png } = await only((ctx) => {
      const stream = codecStream(ctx, {
        data: G4,
        dict: { ColorSpace: "DeviceGray", BitsPerComponent: 1 },
      });
      stream.dict.set(
        PDFName.of("Filter"),
        ctx.obj(["FlateDecode", "CCITTFaxDecode"]),
      );
      stream.dict.set(
        PDFName.of("DecodeParms"),
        ctx.obj([null, { K: -1, Columns: 64, BlackIs1: true }]),
      );
      return stream;
    });
    expect(wrong(png, (x, y) => [1 - fax(x, y)[0]!])).toEqual([]);
  });

  it("reads a JBIG2 image's globals stream", async () => {
    const tiled = (globals: Uint8Array | null) => (ctx: PDFContext) => {
      const stream = codecStream(ctx, {
        data: JBIG2_TILED,
        filter: "JBIG2Decode",
        dict: { ColorSpace: "DeviceGray", BitsPerComponent: 1 },
      });
      if (globals)
        stream.dict.set(
          PDFName.of("DecodeParms"),
          ctx.obj({ JBIG2Globals: ctx.register(ctx.flateStream(globals)) }),
        );
      return stream;
    };
    const { png } = await only(tiled(JBIG2_GLOBALS));
    expect(wrong(png, (x, y) => [((x >> 3) + (y >> 3)) % 2 ? 0 : 1])).toEqual(
      [],
    );
    // Control: the picture cannot be drawn without them.
    const { images, skipped } = await extract(tiled(null));
    expect(images).toEqual([]);
    expect(skipped[0]!.reason).toBe("JBIG2 image could not be decoded");
  });

  it("takes a soft mask as the PNG's alpha", async () => {
    const { png } = await only((ctx) => {
      const stream = codecStream(ctx, CODEC_IMAGES.g4);
      const mask = codecStream(ctx, {
        data: samples(8, (x) => [x * 4]),
        dict: { ColorSpace: "DeviceGray", BitsPerComponent: 8 },
      });
      stream.dict.set(PDFName.of("SMask"), ctx.register(mask));
      return stream;
    });
    expect(wrong(png, (x, y) => [faxBlack(x, y) ? 0 : 255, x * 4])).toEqual([]);
  });

  it("notes a colour-key mask it cannot apply", async () => {
    const { image } = await only({
      ...CODEC_IMAGES.g4,
      dict: { ...CODEC_IMAGES.g4.dict, Mask: [1, 1] },
    });
    expect(image.note).toMatch(/colour-key mask isn't applied to a CCITT fax/);
  });
});

describe("CMYK samples", () => {
  /** Red, green, blue, black: near enough that no two can be confused. */
  const near = (png: ReturnType<typeof readPng>) => {
    const name = (x: number, y: number) =>
      png
        .at(x, y)
        .map((v) => (v > 127 ? 1 : 0))
        .join("");
    return [name(5, 5), name(40, 5), name(5, 30), name(40, 30)];
  };

  it("comes out as an RGB PNG that says it was converted", async () => {
    const { image, png } = await only(CODEC_IMAGES.cmyk);
    expect(near(png)).toEqual(["100", "010", "001", "000"]);
    expect(image.colorSpace).toBe("DeviceCMYK");
    expect(image.note).toMatch(/^Converted from CMYK to RGB/);
  });

  it("honours an inverting /Decode, as Photoshop writes", async () => {
    const base = CODEC_IMAGES.cmyk;
    const { png } = await only({
      data: base.data.map((v) => 255 - v),
      dict: { ...base.dict, Decode: [1, 0, 1, 0, 1, 0, 1, 0] },
    });
    expect(near(png)).toEqual(["100", "010", "001", "000"]);
  });

  it("reverses a predictor first, and says 16 bits became 8", async () => {
    const { image, png } = await only((ctx) => {
      const eight = CODEC_IMAGES.cmyk.data;
      const row = CODEC_W * 8;
      const rows = new Uint8Array((row + 1) * CODEC_H);
      for (let y = 0; y < CODEC_H; y++) {
        rows[y * (row + 1)] = 1; // PNG "Sub": 8 bytes back at 16-bit CMYK
        for (let i = 0; i < row; i++) {
          const at = (k: number) => eight[(y * row + k) >> 1]!;
          rows[y * (row + 1) + 1 + i] = at(i) - (i >= 8 ? at(i - 8) : 0);
        }
      }
      return codecStream(ctx, {
        data: rows,
        dict: {
          ColorSpace: "DeviceCMYK",
          BitsPerComponent: 16,
          DecodeParms: {
            Predictor: 15,
            Colors: 4,
            Columns: CODEC_W,
            BitsPerComponent: 16,
          },
        },
      });
    });
    expect(near(png)).toEqual(["100", "010", "001", "000"]);
    expect(image.note).toMatch(/; Saved at 8 bits per channel; .* stores 16$/);
  });
});

describe("a picture that cannot be decoded is never handed over as one", () => {
  it.each(["JPXDecode", "JBIG2Decode", "CCITTFaxDecode"])(
    "%s data that is empty or not a picture is skipped",
    async (filter) => {
      const dict = { ColorSpace: "DeviceGray", BitsPerComponent: 1 };
      expect(
        await reasonFor({ data: new Uint8Array(0), filter, dict }),
      ).toMatch(/could not be decoded$/);
      if (filter === "CCITTFaxDecode") return;
      expect(
        await reasonFor({ data: new Uint8Array(40), filter, dict }),
      ).toMatch(/could not be decoded$/);
    },
  );

  it("damaged fax data, which decodes to plain white, carries a note", async () => {
    const { image } = await only({
      ...CODEC_IMAGES.g4,
      data: new Uint8Array(40),
    });
    expect(image.note).toMatch(/^Every pixel came out the same colour/);
  });
});

it("one PDF of every kind, in page order, the JPEG byte for byte", async () => {
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9, 1, 2, 3]);
  const pdf = await codecPdf([
    CODEC_IMAGES.jpx,
    { data: jpeg, filter: "DCTDecode", dict: { ColorSpace: "DeviceRGB" } },
    CODEC_IMAGES.jbig2,
    CODEC_IMAGES.g4,
    CODEC_IMAGES.cmyk,
    CODEC_IMAGES.rgb16,
  ]);
  const before = pdf.slice();
  const { images, skipped } = await extractPdfImages(pdf, { assets });
  expect(skipped).toEqual([]);
  expect(images.map((i) => i.name)).toEqual(
    [1, 2, 3, 4, 5, 6].map(
      (n) => `page-00${n}-image-001.${n === 2 ? "jpg" : "png"}`,
    ),
  );
  expect(images[1]!.bytes).toEqual(jpeg);
  expect(pdf).toEqual(before);
});

it("the scratch PDF takes the image, not the document around it", async () => {
  // A /ColorSpace may hold a profile stream; it is copied with the image.
  const { png } = await only((ctx) => {
    const stream = codecStream(ctx, CODEC_IMAGES.jpx);
    const profile = ctx.register(
      ctx.flateStream(new Uint8Array(128), { N: 3, Alternate: "DeviceRGB" }),
    );
    stream.dict.set(PDFName.of("ColorSpace"), ctx.obj(["ICCBased", profile]));
    return stream;
  });
  expect(wrong(png, quadrant)).toEqual([]);
  // Positive control on the fixture: it holds what the test says it holds.
  const doc = await PDFDocument.load(await codecPdf([CODEC_IMAGES.jpx]));
  const image = doc
    .getPage(0)
    .node.Resources()!
    .lookup(PDFName.of("XObject"), PDFDict)
    .lookup(PDFName.of("Im0"));
  expect((image as PDFRawStream).contents).toEqual(JPX_RGB);
});
