// @vitest-environment jsdom
// @native-canvas
/**
 * The images PDF to JPG and PDF to PNG make say the DPI they were drawn at
 * (sweep finding pictures-1, 2026-12-28), read back from the finished bytes:
 * real pdf.js render, real encoders, all three colour modes. Before, a page
 * drawn at 300 DPI carried no resolution, so it opened about 34 by 49 inches
 * large.
 *
 * Harness as in render-transparent.test.ts: globals stubbed, no `vi.mock`.
 */
import { createRequire } from "node:module";
import { crc32 } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PDFDocument, rgb } from "pdf-lib";
import { storedImageDpi } from "./image-density";
import { stampImageDpi } from "./image-dpi-stamp";
import { imagesToPdf } from "./image-to-pdf";
import { rasterizePdf, rasterizePdfBilevel, type RasterPage } from "./render";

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

/** One page of `width` x `height` points with a bar on it. */
async function barPdf(width: number, height: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([width, height]).drawRectangle({
    x: width / 4,
    y: height / 4,
    width: width / 2,
    height: height / 8,
    color: rgb(0.1, 0.2, 0.6),
  });
  return doc.save();
}

const MODES = {
  colour: (pdf: Uint8Array, format: "jpg" | "png", dpi: number) =>
    rasterizePdf(pdf, { format, dpi }),
  grayscale: (pdf: Uint8Array, format: "jpg" | "png", dpi: number) =>
    rasterizePdf(pdf, { format, dpi, grayscale: true }),
  "black & white": (pdf: Uint8Array, format: "jpg" | "png", dpi: number) =>
    rasterizePdfBilevel(pdf, { format, dpi }),
};

/** The image still decodes to the size its record states. */
async function decodes(page: RasterPage) {
  const image = await napi.loadImage(Buffer.from(page.bytes));
  expect([image.width, image.height]).toEqual([page.width, page.height]);
}

describe("a page image states the DPI it was drawn at", () => {
  for (const format of ["jpg", "png"] as const)
    for (const [mode, make] of Object.entries(MODES))
      it(`${format}, ${mode}: 300 DPI`, async () => {
        const [page] = await make(await barPdf(144, 216), format, 300);
        expect(page!.width).toBe(600);
        expect(storedImageDpi(page!.bytes)).toBeCloseTo(300, 1);
        await decodes(page!);
      }, 60_000);

  it("a page held to the pixel ceiling states the lower DPI it got", async () => {
    // 5,000 px over 3,600 pt is 100 DPI, not the 300 asked for.
    const [page] = await rasterizePdf(await barPdf(3600, 72), {
      format: "png",
      dpi: 300,
    });
    expect(page!.dpiCapped).toBe(true);
    expect(page!.dpi).toBeCloseTo(100, 3);
    expect(storedImageDpi(page!.bytes)).toBeCloseTo(100, 1);
  }, 60_000);

  it("the record handed to onPage carries the same bytes", async () => {
    const seen: RasterPage[] = [];
    const [page] = await rasterizePdf(await barPdf(144, 216), {
      format: "jpg",
      dpi: 200,
      onPage: (p) => seen.push(p),
    });
    expect(seen).toHaveLength(1);
    expect(storedImageDpi(seen[0]!.bytes)).toBe(200);
    expect(seen[0]!.bytes).toBe(page!.bytes);
  }, 60_000);

  it("the round trip: our own Fit to image gives the page its size back", async () => {
    const [page] = await rasterizePdf(await barPdf(144, 216), {
      format: "png",
      dpi: 300,
    });
    const made = await imagesToPdf(
      "png",
      [{ name: "page.png", type: "image/png", bytes: page!.bytes }],
      { pageSize: "fit", orientation: "auto", margin: "none" },
    );
    const [back] = (await PDFDocument.load(made)).getPages();
    expect(back!.getWidth()).toBeCloseTo(144, 0);
    expect(back!.getHeight()).toBeCloseTo(216, 0);
  }, 60_000);
});

describe("stampImageDpi, on the bytes", () => {
  const u32 = (b: Uint8Array, at: number) => Buffer.from(b).readUInt32BE(at);
  const types = (png: Uint8Array) => {
    const out: string[] = [];
    for (let at = 8; at < png.length; at += 12 + u32(png, at))
      out.push(String.fromCharCode(...png.subarray(at + 4, at + 8)));
    return out;
  };
  const png = () =>
    new Uint8Array(
      (
        napi.createCanvas(3, 2) as unknown as {
          toBuffer(mime: string): Buffer;
        }
      ).toBuffer("image/png"),
    );

  it("PNG: one pHYs before the pixels, its CRC right by another reader", () => {
    const once = stampImageDpi(png(), 300);
    expect(types(once).filter((t) => t === "pHYs")).toHaveLength(1);
    expect(types(once).indexOf("pHYs")).toBeLessThan(
      types(once).indexOf("IDAT"),
    );
    expect(u32(once, 33 + 17)).toBe(crc32(once.subarray(33 + 4, 33 + 17)));
  });

  it("PNG: a pHYs that was there is replaced, not doubled", () => {
    const twice = stampImageDpi(stampImageDpi(png(), 300), 150);
    expect(types(twice).filter((t) => t === "pHYs")).toHaveLength(1);
    expect(storedImageDpi(twice)).toBeCloseTo(150, 1);
  });

  it("JPEG without a JFIF header gets one", () => {
    // SOI, then an end marker: no APP0.
    const bare = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9);
    expect(storedImageDpi(bare)).toBeUndefined();
    const stamped = stampImageDpi(bare, 600);
    expect(storedImageDpi(stamped)).toBe(600);
    expect([...stamped.subarray(-2)]).toEqual([0xff, 0xd9]);
  });

  it("other bytes are left alone", () => {
    const other = Uint8Array.of(1, 2, 3);
    expect(stampImageDpi(other, 300)).toBe(other);
  });
});
