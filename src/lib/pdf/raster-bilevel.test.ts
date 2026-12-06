// @vitest-environment jsdom
// @native-canvas
/**
 * PDF to JPG's and PDF to PNG's "Black & white" (audit pdf-to-jpg#7 and
 * pdf-to-png#3, 2026-12-06), through REAL pixels: pdf.js draws a page of
 * text onto an `@napi-rs/canvas`, and the bytes the tools would download
 * are decoded and read back — the JPEG by that library, the PNG by our own
 * reader (`png-probe`), its header by hand.
 *
 * What each output promises, and the bound that checks it:
 *  - PNG: a real 1-bit grey PNG (IHDR bit depth 1, colour type 0), whose
 *    pixels are EXACTLY the page's luminance cut at `bitonalThreshold` —
 *    compared pixel for pixel with a colour render of the same page, cut
 *    here — and much smaller than the Grayscale PNG.
 *  - JPEG: nearly every pixel near 0 or 255 (JPEG rings around edges, with
 *    a tolerance measured below). It is NOT smaller than the Grayscale JPEG
 *    — hard black edges cost JPEG more than soft grey ones — so the page
 *    says nothing about its size and sends a reader who wants a small file
 *    to PDF to PNG's 1-bit Black & white. The last test pins that.
 *
 * Stubbed on globals and restored after each test, no `vi.mock` (the suite
 * shares one module cache), as render-transparent.test.ts does.
 */
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { decodePng } from "@/lib/png-probe";
import { bitonalThreshold, BW_THRESHOLD } from "./grayscale-bitonal";
import { rasterizePdf } from "./render";
import { rasterizeBilevel, thresholdPlane } from "./raster-bilevel";
import { encodeBilevelPng, storedZlib } from "./png-bilevel";

const requireHere = createRequire(import.meta.url);
const napi = createRequire(requireHere.resolve("pdfjs-dist/package.json"))(
  "@napi-rs/canvas",
) as {
  createCanvas(width: number, height: number): HTMLCanvasElement;
  loadImage(src: Buffer): Promise<{ width: number; height: number }>;
};

beforeEach(async () => {
  await import("pdfjs-dist/legacy/build/pdf.mjs");
  const worker: unknown = await import(
    // @ts-expect-error -- pdfjs-dist ships no type declarations for its worker.
    "pdfjs-dist/legacy/build/pdf.worker.mjs"
  );
  vi.stubGlobal("pdfjsWorker", worker);
  const createElement = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation(((
    tag: string,
    options?: ElementCreationOptions,
  ) => {
    if (tag.toLowerCase() !== "canvas") return createElement(tag, options);
    return napi.createCanvas(1, 1);
  }) as typeof document.createElement);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A 400 x 300 pt page of black and light-blue text: a scanned letter's job. */
async function textPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 300]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let line = 0; line < 18; line++)
    page.drawText("The quick brown fox jumps over the lazy dog, 0123456789.", {
      x: 20,
      y: 280 - line * 15,
      size: 10,
      font,
      // Every fourth line is a light-blue link (luminance about 145):
      // the cut keeps it black, where a cut at the middle would lose it.
      color: line % 4 === 3 ? rgb(0.35, 0.55, 0.95) : rgb(0, 0, 0),
    });
  return doc.save();
}

/** Luminance plane of a decoded image, read through a napi canvas. */
async function lumaOf(bytes: Uint8Array) {
  const image = await napi.loadImage(Buffer.from(bytes));
  const canvas = napi.createCanvas(image.width, image.height);
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(image as never, 0, 0);
  const { data } = ctx.getImageData(0, 0, image.width, image.height);
  const plane = new Uint8Array(image.width * image.height);
  for (let p = 0; p < plane.length; p++)
    plane[p] = Math.round(
      data[p * 4]! * 0.299 +
        data[p * 4 + 1]! * 0.587 +
        data[p * 4 + 2]! * 0.114,
    );
  return { width: image.width, height: image.height, plane };
}

/** IHDR's bit depth and colour type, read from the bytes. */
function ihdr(png: Uint8Array): { bitDepth: number; colorType: number } {
  expect(String.fromCharCode(...png.subarray(12, 16))).toBe("IHDR");
  return { bitDepth: png[24]!, colorType: png[25]! };
}

/**
 * The share of pixels within `NEAR` of pure black or pure white — JPEG's
 * ringing is the rest. Measured 2026-12-06 on this page (napi canvas, pdf.js
 * legacy build): at 150 DPI, 1.0000 at quality 92 and 0.9996 at quality 75,
 * against 0.9394 and 0.9387 for the Grayscale JPEG of the same page (its
 * text is anti-aliased); at 300 DPI 1.0000 / 0.9998 against 0.9627 / 0.9621.
 * Asserted at 0.99, between the two, at both qualities.
 */
const NEAR = 32;
const NEAR_SHARE = 0.99;
function nearEnds(plane: Uint8Array): number {
  let n = 0;
  for (const v of plane) if (v <= NEAR || v >= 255 - NEAR) n++;
  return n / plane.length;
}

describe("Black & white PNG — a true 1-bit PNG of the cut page", () => {
  it("IHDR says 1-bit grey, and every pixel is the page's luminance cut at its threshold", async () => {
    const pdf = await textPdf();
    const [bw] = await rasterizeBilevel(pdf, { format: "png", dpi: 150 });
    expect(ihdr(bw!.bytes)).toEqual({ bitDepth: 1, colorType: 0 });

    // The same page in colour, cut here: an independent route to the plane.
    const [colour] = await rasterizePdf(pdf, { format: "png", dpi: 150 });
    const ref = decodePng(colour!.bytes);
    const plane = new Uint8Array(ref.width * ref.height);
    for (let p = 0; p < plane.length; p++)
      plane[p] = Math.round(
        ref.data[p * 4]! * 0.299 +
          ref.data[p * 4 + 1]! * 0.587 +
          ref.data[p * 4 + 2]! * 0.114,
      );
    const threshold = bitonalThreshold(plane);
    // Health: white paper, so the cut is Grayscale PDF's on white.
    expect(threshold).toBe(BW_THRESHOLD);
    const want = thresholdPlane(plane, threshold);

    const got = decodePng(bw!.bytes);
    expect([got.width, got.height]).toEqual([ref.width, ref.height]);
    let differ = 0;
    let black = 0;
    for (let p = 0; p < want.length; p++) {
      if (got.data[p * 4] !== want[p]) differ++;
      if (got.data[p * 4] === 0) black++;
    }
    expect(differ).toBe(0);
    // Health: the page has ink, so equality is not two white pages.
    expect(black / want.length).toBeGreaterThan(0.02);
  });

  it("the light-blue link lines stay black (the cut, not a middle cut)", async () => {
    const pdf = await textPdf();
    const [bw] = await rasterizeBilevel(pdf, { format: "png", dpi: 150 });
    const got = decodePng(bw!.bytes);
    // Line 3 (0-based) is blue: its baseline sits at y = 280 - 45 pt.
    const scale = 150 / 72;
    const y0 = Math.round((300 - (280 - 45) - 8) * scale);
    const y1 = Math.round((300 - (280 - 45)) * scale);
    let black = 0;
    for (let y = y0; y < y1; y++)
      for (let x = 0; x < got.width; x++)
        if (got.data[(y * got.width + x) * 4] === 0) black++;
    expect(black).toBeGreaterThan(200);
  });

  it("is much smaller than the Grayscale PNG of the same page", async () => {
    const pdf = await textPdf();
    const [bw] = await rasterizeBilevel(pdf, { format: "png", dpi: 150 });
    const [gray] = await rasterizePdf(pdf, {
      format: "png",
      dpi: 150,
      grayscale: true,
    });
    // Measured 2026-12-06: 1,537 against 100,512 bytes at 150 DPI (65x),
    // 6,885 against 198,039 at 300 DPI (29x). Asserted at a tenth.
    expect(bw!.bytes.length).toBeLessThan(gray!.bytes.length / 10);
  });

  it("positive control: Colour and Grayscale PNGs are 8-bit RGB(A), not 1-bit", async () => {
    const pdf = await textPdf();
    for (const grayscale of [false, true]) {
      const [page] = await rasterizePdf(pdf, {
        format: "png",
        dpi: 72,
        grayscale,
      });
      const { bitDepth, colorType } = ihdr(page!.bytes);
      expect(bitDepth).toBe(8);
      expect([2, 6]).toContain(colorType);
    }
  });

  it("the writer's stored fallback (no CompressionStream) is a PNG with the same pixels", async () => {
    const packed = Uint8Array.of(0b10100000, 0b01011111);
    const native = decodePng(await encodeBilevelPng(packed, 3, 2));
    vi.stubGlobal("CompressionStream", undefined);
    const stored = await encodeBilevelPng(packed, 3, 2);
    expect(decodePng(stored).data).toEqual(native.data);
    // White, black, white / black, white, black — a set bit is white.
    expect([...native.data].filter((_, i) => i % 4 === 0)).toEqual([
      255, 0, 255, 0, 255, 0,
    ]);
    // A long input spans several stored blocks and still inflates.
    const big = new Uint8Array(200_000).fill(7);
    const { inflateSync } = await import("node:zlib");
    expect(inflateSync(storedZlib(big))).toEqual(Buffer.from(big));
  });
});

describe("Black & white JPEG — the cut page through the one-component encoder", () => {
  it("nearly every pixel is near black or white; Grayscale's are not (control)", async () => {
    const pdf = await textPdf();
    for (const quality of [0.92, 0.75]) {
      const [bw] = await rasterizeBilevel(pdf, {
        format: "jpg",
        dpi: 150,
        quality,
      });
      const [gray] = await rasterizePdf(pdf, {
        format: "jpg",
        dpi: 150,
        grayscale: true,
        quality,
      });
      const b = await lumaOf(bw!.bytes);
      const g = await lumaOf(gray!.bytes);
      expect(nearEnds(b.plane), `quality ${quality}`).toBeGreaterThan(
        NEAR_SHARE,
      );
      expect(nearEnds(g.plane), `quality ${quality}`).toBeLessThan(NEAR_SHARE);
    }
    const [bw] = await rasterizeBilevel(pdf, { format: "jpg", dpi: 150 });
    const b = await lumaOf(bw!.bytes);
    // Health: ink is there.
    expect(
      b.plane.filter((v) => v < 64).length / b.plane.length,
    ).toBeGreaterThan(0.02);
  });

  /**
   * The audit asked for proof that it is SMALLER than Grayscale; measured,
   * it is not (126,852 against 113,778 bytes at 150 DPI, quality 92; 283,436
   * against 252,554 at 300 DPI). So the page makes no size claim for it.
   * If an encoder change ever makes it smaller, this goes red: then the
   * copy may say so, and this test is inverted, not deleted.
   */
  it("is NOT smaller than the Grayscale JPEG, which is why the page claims no size", async () => {
    const pdf = await textPdf();
    const [bw] = await rasterizeBilevel(pdf, { format: "jpg", dpi: 150 });
    const [gray] = await rasterizePdf(pdf, {
      format: "jpg",
      dpi: 150,
      grayscale: true,
    });
    expect(bw!.bytes.length).toBeGreaterThanOrEqual(gray!.bytes.length);
  });
});
