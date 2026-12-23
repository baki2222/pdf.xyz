/**
 * The TIFF encoder (`./tiff-encode`) read back by a reader that shares no code
 * with it: `./tiff.ts`, the reader JPG to PDF uses, whose Group 4 decoder is
 * the `utif` package's and whose LZW decoder was written against files libtiff
 * made. Every assertion compares PIXELS, over random rows as well as shapes
 * chosen for each branch of the coder.
 *
 * Other readers (libtiff through Pillow, Windows' GDI+ and WIC, ffmpeg) were
 * run over the same encoder's files by hand on 2026-12-23; they are not on
 * the CI runner, so the record is in the pull request, not here.
 */
import { describe, expect, it } from "vitest";
import {
  LZW_STRIP_BYTES,
  assembleTiff,
  encodeLzw,
  encodeTiffBilevel,
  lzwRowsPerStrip,
  predictRow,
  tiffBytesFor,
  type EncodedTiffPage,
} from "./tiff-encode";
import { decodeTiffPage, readTiffPages } from "./tiff";

const rng = (seed: number) => () =>
  (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff;

const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

/** A bilevel page as {@link encodeTiffBilevel} makes it from a grey plane. */
function bilevel(plane: Uint8Array, width: number, height: number) {
  return {
    mode: "bw",
    width,
    height,
    dpi: 300,
    rowsPerStrip: height,
    strips: [encodeTiffBilevel(plane, width, height, 128).byteLength],
    data: new Blob([encodeTiffBilevel(plane, width, height, 128) as BlobPart]),
  } satisfies EncodedTiffPage;
}

/** A continuous-tone page, encoded strip by strip as the driver does. */
function toned(
  samples: Uint8Array,
  width: number,
  height: number,
  mode: "color" | "gray",
  dpi = 150,
): EncodedTiffPage {
  const spp = mode === "color" ? 3 : 1;
  const rowBytes = width * spp;
  const rowsPerStrip = lzwRowsPerStrip(rowBytes);
  const strips: Uint8Array[] = [];
  for (let y = 0; y < height; y += rowsPerStrip) {
    const rows = Math.min(rowsPerStrip, height - y);
    const strip = samples.slice(y * rowBytes, (y + rows) * rowBytes);
    for (let r = 0; r < rows; r++)
      predictRow(strip, r * rowBytes, rowBytes, spp);
    strips.push(encodeLzw(strip));
  }
  return {
    mode,
    width,
    height,
    dpi,
    rowsPerStrip,
    strips: strips.map((s) => s.byteLength),
    data: new Blob(strips as BlobPart[]),
  };
}

async function read(pages: EncodedTiffPage[]) {
  const bytes = await bytesOf(assembleTiff(pages));
  const list = readTiffPages("out.tif", bytes);
  return {
    bytes,
    list,
    rasters: await Promise.all(
      list.map((p) => decodeTiffPage("out.tif", bytes, p)),
    ),
  };
}

/** Black pixels (1) of a decoded 1-bit page, whichever way it stores them. */
function blackOf(raster: Awaited<ReturnType<typeof read>>["rasters"][number]) {
  expect(raster.bitsPerComponent).toBe(1);
  const row = (raster.width + 7) >> 3;
  const out = new Uint8Array(raster.width * raster.height);
  for (let y = 0; y < raster.height; y++)
    for (let x = 0; x < raster.width; x++)
      out[y * raster.width + x] =
        ((raster.samples[y * row + (x >> 3)]! >> (7 - (x & 7))) & 1) ^
        (raster.invert ? 0 : 1);
  return out;
}

describe("Group 4", () => {
  const cases: [string, number, number, (x: number, y: number) => boolean][] = [
    ["all white", 40, 9, () => false],
    ["all black", 41, 9, () => true],
    ["black first pixel", 17, 4, (x) => x === 0],
    ["black last pixel", 17, 4, (x) => x === 16],
    ["one pixel wide", 1, 5, (_, y) => y % 2 === 0],
    ["checkerboard", 33, 12, (x, y) => (x + y) % 2 === 0],
    ["diagonal (vertical modes)", 64, 64, (x, y) => Math.abs(x - y) < 3],
    ["steep diagonal", 200, 40, (x, y) => Math.abs(x - y * 5) < 6],
    ["pass mode", 60, 6, (x, y) => y % 2 === 0 && x > 10 && x < 30],
    // Runs past the 1728 make-up code, past 2560, and past two of them.
    ["runs over 5120", 7016, 4, (x, y) => y > 1 && x > 100 && x < 6900],
    ["white run over 2560", 7016, 3, (x, y) => y === 1 && x === 3000],
  ];
  it.each(cases)("%s", async (_name, w, h, black) => {
    const plane = new Uint8Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) plane[y * w + x] = black(x, y) ? 0 : 255;
    const { rasters } = await read([bilevel(plane, w, h)]);
    expect(rasters[0]!.width).toBe(w);
    expect(blackOf(rasters[0]!)).toEqual(plane.map((v) => (v < 128 ? 1 : 0)));
  });

  it("every run length from 1 to 2700, black and white, reads back", async () => {
    // Row n holds a run of n: every terminating and make-up code is used.
    const w = 2703;
    const h = 2700;
    for (const inverse of [false, true]) {
      const plane = new Uint8Array(w * h).fill(inverse ? 0 : 255);
      for (let y = 0; y < h; y++)
        plane.fill(inverse ? 255 : 0, y * w + 1, y * w + 2 + y);
      const { rasters } = await read([bilevel(plane, w, h)]);
      const got = blackOf(rasters[0]!);
      let wrong = 0;
      for (let i = 0; i < got.length; i++)
        if (got[i] !== (plane[i]! < 128 ? 1 : 0)) wrong++;
      expect(wrong).toBe(0);
    }
  });

  it("random rows of every density read back", async () => {
    const next = rng(9);
    for (let n = 0; n < 40; n++) {
      const w = 1 + Math.floor(next() * 300);
      const h = 1 + Math.floor(next() * 40);
      const stay = 0.5 + next() * 0.49;
      const plane = new Uint8Array(w * h);
      let on = false;
      for (let i = 0; i < plane.length; i++) {
        if (next() > stay) on = !on;
        plane[i] = on ? 0 : 255;
      }
      const { rasters } = await read([bilevel(plane, w, h)]);
      expect(blackOf(rasters[0]!), `${w}x${h}`).toEqual(
        plane.map((v) => (v < 128 ? 1 : 0)),
      );
    }
  });

  it("cuts at the threshold it is given: below is black, at it is white", async () => {
    const plane = Uint8Array.of(127, 128, 0, 255);
    const { rasters } = await read([bilevel(plane, 4, 1)]);
    expect([...blackOf(rasters[0]!)]).toEqual([1, 0, 1, 0]);
  });
});

describe("LZW", () => {
  it.each(["color", "gray"] as const)(
    "%s pages read back sample for sample, across code widths and table resets",
    async (mode) => {
      const next = rng(4);
      const spp = mode === "color" ? 3 : 1;
      // Noise fills the 4,094-entry table many times; the flat band after it
      // makes long matches.
      const w = 400;
      const h = mode === "color" ? 900 : 2700;
      const samples = new Uint8Array(w * h * spp);
      for (let i = 0; i < samples.length; i++)
        samples[i] = i < samples.length / 2 ? next() * 256 : (i >> 9) & 255;
      const page = toned(samples, w, h, mode);
      expect(page.strips.length).toBeGreaterThan(1);
      const { rasters } = await read([page]);
      expect(rasters[0]!.colorSpace).toBe(mode === "color" ? "rgb" : "gray");
      expect(
        Buffer.compare(Buffer.from(rasters[0]!.samples), Buffer.from(samples)),
      ).toBe(0);
    },
  );

  it("inputs of every short length read back (the last code's width)", async () => {
    const next = rng(77);
    for (const w of [
      1, 2, 3, 255, 256, 257, 511, 512, 1023, 2047, 4093, 4094, 4095, 4096,
    ]) {
      const samples = new Uint8Array(w).map(() => next() * 256);
      const { rasters } = await read([toned(samples, w, 1, "gray")]);
      expect(
        Buffer.compare(Buffer.from(rasters[0]!.samples), Buffer.from(samples)),
        String(w),
      ).toBe(0);
    }
  });

  it("a strip stays near its target size and is never empty", () => {
    expect(lzwRowsPerStrip(LZW_STRIP_BYTES * 3)).toBe(1);
    expect(lzwRowsPerStrip(7440)).toBe(Math.floor(LZW_STRIP_BYTES / 7440));
  });
});

describe("the file", () => {
  const white = (w: number, h: number) => new Uint8Array(w * h).fill(255);

  it("holds pages of different sizes, depths and resolutions, in order", async () => {
    const pages = [
      bilevel(white(16, 8), 16, 8),
      { ...toned(new Uint8Array(30 * 5 * 3), 30, 5, "color"), dpi: 213.75 },
      toned(new Uint8Array(9 * 4), 9, 4, "gray", 72),
    ];
    const { list, bytes } = await read(pages);
    expect(list.map((p) => [p.width, p.height])).toEqual([
      [16, 8],
      [30, 5],
      [9, 4],
    ]);
    expect(list.map((p) => p.dpi?.x)).toEqual([300, 213.75, 72]);
    expect(bytes.byteLength).toBe(tiffBytesFor(pages));
    // Little-endian classic TIFF, and every directory on a word boundary.
    expect([...bytes.subarray(0, 4)]).toEqual([0x49, 0x49, 42, 0]);
  });

  it("numbers each page out of the pages the file holds, and links them to the end", async () => {
    const pages = [1, 2, 3].map(() => bilevel(white(8, 2), 8, 2));
    const { bytes } = await read(pages);
    const view = new DataView(bytes.buffer);
    const numbers: number[][] = [];
    const subtypes: number[] = [];
    let at = view.getUint32(4, true);
    while (at !== 0) {
      expect(at % 2).toBe(0);
      const count = view.getUint16(at, true);
      let last = 0;
      for (let i = 0; i < count; i++) {
        const entry = at + 2 + i * 12;
        const tag = view.getUint16(entry, true);
        expect(tag, "tags ascend").toBeGreaterThan(last);
        last = tag;
        if (tag === 254) subtypes.push(view.getUint32(entry + 8, true));
        if (tag === 297)
          numbers.push([
            view.getUint16(entry + 8, true),
            view.getUint16(entry + 10, true),
          ]);
      }
      at = view.getUint32(at + 2 + count * 12, true);
    }
    expect(numbers).toEqual([
      [0, 3],
      [1, 3],
      [2, 3],
    ]);
    expect(subtypes).toEqual([2, 2, 2]);
  });
});
