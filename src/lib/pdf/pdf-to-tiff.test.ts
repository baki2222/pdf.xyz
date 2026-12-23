// @vitest-environment jsdom
// @native-canvas
/**
 * PDF to TIFF from the PDF to the file (audit catalogue-missing-tools#4 and
 * search-demand#9, 2026-12-23), through real pixels: pdf.js draws onto an
 * `@napi-rs/canvas`, the converter writes the TIFF, and a reader that shares
 * no code with it (`./tiff.ts`) reads the pixels back. They are compared with
 * a separate pdf.js render of the same page: every sample for colour and
 * grayscale, every bit for black and white.
 *
 * Shapes, not text, decide every assertion: pdf.js in Node draws an
 * un-embedded font with whatever the machine has.
 */
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PDFDocument, degrees, rgb } from "pdf-lib";
import { bitonalThreshold } from "./grayscale-bitonal";
import {
  assembleTiff,
  convertPdfToTiff,
  encodeTiffCanvas,
  type TiffRunOptions,
} from "./pdf-to-tiff";
import {
  TIFF_BW_CUT,
  TIFF_MAX_DEVICE_PX,
  tiffBlackNote,
  tiffShadeNote,
} from "./pdf-to-tiff-options";
import { capturePdfPages, luminancePlane } from "./render";
import { decodeTiffPage, readTiffPages } from "./tiff";

const requireHere = createRequire(import.meta.url);
const napi = createRequire(requireHere.resolve("pdfjs-dist/package.json"))(
  "@napi-rs/canvas",
) as { createCanvas(width: number, height: number): HTMLCanvasElement };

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
  ) =>
    tag.toLowerCase() === "canvas"
      ? napi.createCanvas(1, 1)
      : createElement(tag, options)) as typeof document.createElement);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/**
 * Four pages: shapes in black, grey and colour; the same turned a quarter; a
 * cropped page; and one of another size.
 */
async function mixedPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const draw = (page: ReturnType<typeof doc.addPage>) => {
    for (let i = 0; i < 12; i++) {
      page.drawRectangle({
        x: 10.3 + i * 11,
        y: 12.7 + i * 7,
        width: 9.4,
        height: 41,
        color: rgb((i % 3) / 2, (i % 4) / 3, (i % 5) / 4),
      });
      page.drawLine({
        start: { x: 5, y: 150 - i * 5 },
        end: { x: 190, y: 120 - i * 3 },
        thickness: 0.7,
        color: rgb(i / 14, i / 14, i / 14),
      });
    }
    page.drawCircle({ x: 150, y: 60, size: 24, color: rgb(0.9, 0.3, 0.2) });
  };
  draw(doc.addPage([200, 160]));
  const turned = doc.addPage([200, 160]);
  draw(turned);
  turned.setRotation(degrees(90));
  const cropped = doc.addPage([200, 160]);
  draw(cropped);
  cropped.setCropBox(20, 30, 120, 80);
  draw(doc.addPage([330, 190]));
  return doc.save();
}

/** The page pdf.js draws, straight off its canvas. */
const reference = (bytes: Uint8Array, dpi: number) =>
  capturePdfPages(bytes, {
    dpi,
    maxDevicePx: TIFF_MAX_DEVICE_PX,
    capture: (canvas) =>
      canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height)
        .data,
  });

async function convert(bytes: Uint8Array, options: Partial<TiffRunOptions>) {
  const run = await convertPdfToTiff(bytes, {
    mode: "color",
    dpi: 150,
    pages: [0, 1, 2, 3],
    ...options,
  });
  const tiff = new Uint8Array(await assembleTiff(run.pages).arrayBuffer());
  const pages = readTiffPages("out.tif", tiff);
  return {
    run,
    pages,
    rasters: await Promise.all(
      pages.map((p) => decodeTiffPage("out.tif", tiff, p)),
    ),
  };
}

const same = (a: Uint8Array, b: Uint8Array) =>
  Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

describe("every pixel is the page pdf.js draws", () => {
  it("colour and grayscale, on straight, turned, cropped and larger pages", async () => {
    const bytes = await mixedPdf();
    const drawn = await reference(bytes, 150);
    const colour = await convert(bytes, { mode: "color" });
    const gray = await convert(bytes, { mode: "gray" });
    // The sizes a person sees: turned is upright, cropped is its crop.
    expect(colour.pages.map((p) => [p.width, p.height])).toEqual([
      [416, 333],
      [333, 416],
      [250, 166],
      [687, 395],
    ]);
    for (const [i, page] of drawn.entries()) {
      const rgbPixels = new Uint8Array(page.data.filter((_, n) => n % 4 !== 3));
      expect(same(colour.rasters[i]!.samples, rgbPixels), `colour ${i}`).toBe(
        true,
      );
      expect(
        same(gray.rasters[i]!.samples, luminancePlane(page.data)),
        `gray ${i}`,
      ).toBe(true);
      expect(
        new Set(rgbPixels).size,
        "a page with something on it",
      ).toBeGreaterThan(5);
    }
    expect(
      colour.pages.every(
        (p) => p.compression === 5 && p.dpi?.x === 150 && p.dpi.y === 150,
      ),
    ).toBe(true);
    // The size on paper, to within the pixel the renderer floors away.
    expect(colour.pages[3]!.widthPt).toBeCloseTo(330, 0);
  });

  it("black and white, bit for bit at the stated cut", async () => {
    const bytes = await mixedPdf();
    const drawn = await reference(bytes, 200);
    const { pages, rasters } = await convert(bytes, { mode: "bw", dpi: 200 });
    expect(pages.every((p) => p.compression === 4 && p.bits === 1)).toBe(true);
    for (const [i, page] of drawn.entries()) {
      const plane = luminancePlane(page.data);
      const cut = bitonalThreshold(plane, TIFF_BW_CUT);
      const { samples, width, height, invert } = rasters[i]!;
      const row = (width + 7) >> 3;
      let wrong = 0;
      let black = 0;
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          const bit = (samples[y * row + (x >> 3)]! >> (7 - (x & 7))) & 1;
          const isBlack = bit === (invert ? 1 : 0);
          if (isBlack) black++;
          if (isBlack !== plane[y * width + x]! < cut) wrong++;
        }
      expect(wrong, `page ${i}`).toBe(0);
      expect(black).toBeGreaterThan(100);
    }
  });
});

describe("the black-and-white cut", () => {
  it("keeps grey text to #BBBBBB, and drops a #BFBFBF shade and pale tints", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 60]);
    // In greys of 255: text greys, then Word's 25% shading, a yellow
    // highlight and a light table band.
    const fills = [
      rgb(0, 0, 0),
      rgb(0x88 / 255, 0x88 / 255, 0x88 / 255),
      rgb(0xaa / 255, 0xaa / 255, 0xaa / 255),
      rgb(0xbb / 255, 0xbb / 255, 0xbb / 255),
      rgb(0xbf / 255, 0xbf / 255, 0xbf / 255),
      rgb(1, 1, 0),
      rgb(0.9, 0.93, 0.97),
    ];
    fills.forEach((color, i) =>
      page.drawRectangle({
        x: 10 + i * 40,
        y: 20,
        width: 20,
        height: 20,
        color,
      }),
    );
    const { rasters } = await convert(await doc.save(), {
      mode: "bw",
      dpi: 144,
      pages: [0],
    });
    const { samples, width, invert } = rasters[0]!;
    const row = (width + 7) >> 3;
    const got = fills.map((_, i) => {
      const x = (20 + i * 40) * 2;
      const bit = (samples[60 * row + (x >> 3)]! >> (7 - (x & 7))) & 1;
      return bit === (invert ? 1 : 0) ? "black" : "white";
    });
    expect(got).toEqual([
      "black",
      "black",
      "black",
      "black",
      "white",
      "white",
      "white",
    ]);
  });
});

describe("a colour that turns black over its text", () => {
  /** One band of `fill` with marks as thin and as dense as 12 pt text. */
  function band(
    doc: PDFDocument,
    fill: [number, number, number] | null,
    ink: [number, number, number] = [0, 0, 0],
  ) {
    const page = doc.addPage([300, 200]);
    if (fill)
      page.drawRectangle({
        x: 20.3,
        y: 100.7,
        width: 120,
        height: 14,
        color: rgb(...(fill.map((v) => v / 255) as [number, number, number])),
      });
    for (let row = 0; row < (fill ? 1 : 12); row++)
      for (let i = 0; i < 26; i++)
        page.drawRectangle({
          x: 22 + i * 4.4,
          y: 103.2 + row * 7,
          width: 1.2,
          height: 8,
          color: rgb(...(ink.map((v) => v / 255) as [number, number, number])),
        });
    return page;
  }

  it("is named for the highlighters the cut blackens, and only for those", async () => {
    const doc = await PDFDocument.create();
    const black: [string, [number, number, number]][] = [
      ["turquoise", [0, 255, 255]],
      ["bright green", [0, 255, 0]],
      ["pink", [255, 105, 180]],
      ["orange", [255, 165, 0]],
      ["magenta", [255, 0, 255]],
      ["#BBBBBB", [187, 187, 187]],
    ];
    const white: [string, [number, number, number]][] = [
      ["yellow", [255, 255, 0]],
      ["light blue", [173, 216, 230]],
      ["#D9D9D9", [217, 217, 217]],
    ];
    for (const [, fill] of [...black, ...white]) band(doc, fill);
    // Grey text on white is kept, not lost: no note. Nor for a thin rule.
    band(doc, null, [136, 136, 136]);
    doc.addPage([300, 200]).drawLine({
      start: { x: 10, y: 90 },
      end: { x: 290, y: 90 },
      thickness: 2,
      color: rgb(0.6, 0.6, 0.6),
    });
    // Nor for heavy grey strokes with white between them, or for a dark blue
    // block, where black text was hard to read before the cut.
    const heavy = doc.addPage([300, 200]);
    for (let i = 0; i < 60; i++)
      heavy.drawRectangle({
        x: 20 + i * 4.4,
        y: 60,
        width: 3.2,
        height: 80,
        color: rgb(0.55, 0.55, 0.55),
      });
    band(doc, [20, 40, 110]);
    const bytes = await doc.save();
    for (const dpi of [150, 300]) {
      const { pages } = await convertPdfToTiff(bytes, {
        mode: "bw",
        dpi,
        pages: Array.from({ length: doc.getPageCount() }, (_, i) => i),
      });
      expect(pages, "every page was made").toHaveLength(13);
      const names = [...black, ...white].map(([name]) => name);
      expect(
        pages.flatMap((p) => (p.shaded ? [names[p.index] ?? p.index] : [])),
        `${dpi} DPI`,
      ).toEqual(black.map(([name]) => name));
      expect(tiffShadeNote(pages)).toMatch(/on pages 1–6 turned black/);
      expect(tiffShadeNote(pages.slice(6))).toBeNull();
    }
  });

  it("is not said twice: a page more than half black has its own note", () => {
    const pages = [{ index: 0, black: 0.8, shaded: true }];
    expect(tiffBlackNote(pages)).not.toBeNull();
    expect(tiffShadeNote(pages)).toBeNull();
  });
});

describe("a grey scan", () => {
  it("keeps its text on light grey paper, and turns black on very dark paper with a note", async () => {
    const doc = await PDFDocument.create();
    for (const paper of [0.7, 0.35]) {
      const page = doc.addPage([200, 100]);
      page.drawRectangle({
        x: 0,
        y: 0,
        width: 200,
        height: 100,
        color: rgb(paper, paper, paper),
      });
      page.drawRectangle({ x: 40, y: 40, width: 60, height: 3 });
    }
    const { pages } = await convertPdfToTiff(await doc.save(), {
      mode: "bw",
      dpi: 150,
      pages: [0, 1],
    });
    expect(pages[0]!.black).toBeGreaterThan(0.001);
    expect(pages[0]!.black).toBeLessThan(0.05);
    expect(pages[1]!.black).toBe(1);
    expect(tiffBlackNote(pages)).toMatch(/^Page 2 came out/);
  });
});

describe("a long or heavy run", () => {
  it("keeps one page in memory: a page's pixels are gone before the next is drawn", async () => {
    const live: HTMLCanvasElement[] = [];
    vi.mocked(document.createElement).mockImplementation(((tag: string) => {
      if (tag !== "canvas") throw new Error(tag);
      const canvas = napi.createCanvas(1, 1);
      live.push(canvas);
      return canvas;
    }) as typeof document.createElement);
    // This canvas library answers `width = 0` with its default, 350.
    const held: number[] = [];
    const { pages } = await convertPdfToTiff(await mixedPdf(), {
      mode: "color",
      dpi: 150,
      pages: [0, 1, 3],
      onProgress: () => held.push(live.filter((c) => c.width !== 350).length),
    });
    expect(pages).toHaveLength(3);
    // Read as each page finishes: no page canvas and no preview canvas is
    // still holding pixels when the next page starts.
    expect(live.length, "a canvas and a preview a page").toBeGreaterThanOrEqual(
      6,
    );
    expect(held).toEqual([0, 0, 0, 0]);
    for (const page of pages) expect(page.data).toBeInstanceOf(Blob);
  });

  it("stops at the size limit, keeps the pages it has and says so", async () => {
    const run = await convertPdfToTiff(await mixedPdf(), {
      mode: "color",
      dpi: 150,
      pages: [0, 1, 2, 3],
      maxBytes: 1,
    });
    expect(run.full).toBe(true);
    expect(run.pages.map((p) => p.index)).toEqual([0]);
  });

  it("a last page that reaches the limit is not a run cut short", async () => {
    const run = await convertPdfToTiff(await mixedPdf(), {
      mode: "color",
      dpi: 150,
      pages: [2],
      maxBytes: 1,
    });
    expect(run.full).toBe(false);
    expect(run.pages).toHaveLength(1);
  });

  it("a page over the pixel limit is drawn lower, and the file states the DPI it got", async () => {
    const doc = await PDFDocument.create();
    doc
      .addPage([72 * 40, 72])
      .drawRectangle({ x: 9, y: 9, width: 400, height: 40 });
    const { run, pages } = await convert(await doc.save(), {
      mode: "bw",
      dpi: 300,
      pages: [0],
    });
    expect(run.pages[0]!.dpiCapped).toBe(true);
    expect(pages[0]!.width).toBe(TIFF_MAX_DEVICE_PX);
    expect(pages[0]!.dpi?.x).toBeCloseTo(TIFF_MAX_DEVICE_PX / 40, 2);
  });

  it("a canvas the browser gave no pixels to is refused, not saved as solid black", async () => {
    const blank = napi.createCanvas(40, 40); // transparent: nothing painted
    for (const mode of ["bw", "gray", "color"] as const)
      expect(await encodeTiffCanvas(blank, mode)).toBeNull();
    const ctx = blank.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 40, 40);
    expect(await encodeTiffCanvas(blank, "bw")).not.toBeNull();
  });

  it("names the pages that came out mostly black", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([100, 100]);
    doc
      .addPage([100, 100])
      .drawRectangle({ x: 0, y: 0, width: 100, height: 100 });
    const { pages } = await convertPdfToTiff(await doc.save(), {
      mode: "bw",
      dpi: 72,
      pages: [0, 1],
    });
    expect(tiffBlackNote(pages)).toMatch(/^Page 2 came out/);
    expect(tiffBlackNote(pages.slice(0, 1))).toBeNull();
  });
});
