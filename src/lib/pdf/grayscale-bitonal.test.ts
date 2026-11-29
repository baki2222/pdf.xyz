// @vitest-environment node
// @native-canvas
/**
 * Grayscale PDF's "Black and white" choice (audit grayscale-pdf#3): every
 * page becomes PURE black and white — a 1-bit DeviceGray image — not shades
 * of gray. The tagline promised "black & white" while the tool only made
 * gray, and faint coloured text (a light-blue link, a pale heading) came out
 * light gray, which prints badly.
 *
 * Read back the way a viewer does: the saved bytes are walked for every image
 * XObject (what the file DECLARES), and pdf.js decodes each page image (what
 * a reader SEES). The 8-bit builder run on the same plane is the positive
 * control: it must fail every bitonal assertion, so a reader that cannot tell
 * the two apart is caught here rather than certifying both.
 */
import { describe, expect, it } from "vitest";
import { PDFDocument, PDFName, PDFNumber, PDFRawStream } from "pdf-lib";
import {
  createGrayscaleBuilder,
  grayscaleOutputName,
  grayscaleTitle,
} from "./grayscale";
import {
  BW_THRESHOLD,
  bitonalThreshold,
  mostlyBlackPages,
  packBitonal,
} from "./grayscale-bitonal";
import { decodePageImages } from "@/tests/pdf-image-decode";

const W = 600;
const H = 400;
const info = { index: 0, width: W, height: H, pageWidth: 288, pageHeight: 192 };

/** Pale link text, as a light-blue (#6a9bd8) run renders to luminance. */
const FAINT = 145;
/** A yellow highlighter band under the text. */
const HIGHLIGHT = 236;

/**
 * A text page: black glyph strokes with anti-aliased gray edges, one line in
 * faint "link" colour and a yellow highlight band.
 */
function textPlane(): Uint8Array {
  const out = new Uint8Array(W * H).fill(255);
  for (let line = 40; line + 14 < H - 40; line += 30) {
    const ink = line === 100 ? FAINT : 0;
    for (let y = line; y < line + 14; y++) {
      for (let x = 30; x < W - 30; x++) {
        const i = y * W + x;
        if (line === 160) out[i] = HIGHLIGHT;
        const stroke = ((x * 7) ^ (y * 3) ^ line) % 5;
        if (stroke < 2) out[i] = ink;
        else if (stroke === 2 && ink === 0) out[i] = 200; // anti-aliasing
      }
    }
  }
  return out;
}

async function build(tone: "gray" | "bw"): Promise<Uint8Array> {
  const builder = await createGrayscaleBuilder({ tone });
  await builder.addPage(textPlane(), info);
  return builder.save("t");
}

async function imageDicts(pdf: Uint8Array) {
  const doc = await PDFDocument.load(pdf);
  const out: { bpc: number; cs: string; filter: string }[] = [];
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    if (obj.dict.get(PDFName.of("Subtype"))?.toString() !== "/Image") continue;
    const bpc = obj.dict.get(PDFName.of("BitsPerComponent"));
    out.push({
      bpc: bpc instanceof PDFNumber ? bpc.asNumber() : NaN,
      cs: String(obj.dict.get(PDFName.of("ColorSpace"))),
      filter: String(obj.dict.get(PDFName.of("Filter"))),
    });
  }
  return out;
}

describe("Grayscale PDF — Black and white (1-bit) pages", () => {
  it("declares every page image as a 1-bit DeviceGray Flate image", async () => {
    const dicts = await imageDicts(await build("bw"));
    expect(dicts).toEqual([
      { bpc: 1, cs: "/DeviceGray", filter: "/FlateDecode" },
    ]);
  });

  it("decodes, in pdf.js, to nothing but pure black and pure white", async () => {
    const [image, ...rest] = await decodePageImages(await build("bw"));
    expect(rest).toEqual([]);
    expect([image!.width, image!.height]).toEqual([W, H]);
    const values = new Set(image!.gray);
    expect([...values].sort((a, b) => a - b)).toEqual([0, 255]);
    // Faint link text prints black; the highlighter band drops to white.
    const plane = textPlane();
    let faint = 0;
    let highlight = 0;
    for (let i = 0; i < plane.length; i++) {
      if (plane[i] === FAINT) {
        faint++;
        expect(image!.gray[i]).toBe(0);
      }
      if (plane[i] === HIGHLIGHT) {
        highlight++;
        expect(image!.gray[i]).toBe(255);
      }
    }
    // Health check: the fixture really holds both kinds of pixel.
    expect(faint).toBeGreaterThan(1000);
    expect(highlight).toBeGreaterThan(1000);
  });

  it("is smaller than the grayscale output of the same text page", async () => {
    const bw = await build("bw");
    const gray = await build("gray");
    expect(bw.byteLength).toBeLessThan(gray.byteLength);
  });

  it("POSITIVE CONTROL: the default grayscale output fails every bitonal check", async () => {
    const pdf = await build("gray");
    const dicts = await imageDicts(pdf);
    expect(dicts.every((d) => d.bpc === 8)).toBe(true);
    const [image] = await decodePageImages(pdf);
    expect(new Set(image!.gray).size).toBeGreaterThan(2);
  });
});

describe("black-and-white names", () => {
  it("names the file and its title after the tone, gray staying the default", () => {
    expect(grayscaleOutputName("report.pdf", "bw")).toBe(
      "report-black-and-white.pdf",
    );
    expect(grayscaleOutputName("report.pdf")).toBe("report-grayscale.pdf");
    expect(grayscaleTitle("Annual report", "report.pdf", "bw")).toBe(
      "Annual report (black and white)",
    );
    expect(grayscaleTitle(null, "", "bw")).toBe("Black-and-white PDF");
    expect(grayscaleTitle("Annual report", "report.pdf")).toBe(
      "Annual report (grayscale)",
    );
  });
});

/*
 * Review of lane w1 (2026-11-29), finding 1: the cut was a fixed brightness
 * of 170, so a page whose paper is darker than that — a dim phone scan, a
 * gray photocopy — came out 100% black, its text lost. Measured on the
 * downloaded file: black shares [1, 1, 0.038, 0.032] for paper at gray 0.62,
 * 0.66, 0.75 and 1.0. The cut now follows each page's own paper; a white
 * page keeps the old cut, so pale link text still prints black.
 */
describe("the cut follows each page's paper", () => {
  /** Black text lines on paper of luminance `paper`. */
  function scanPlane(paper: number): Uint8Array {
    const out = new Uint8Array(W * H).fill(paper);
    for (let line = 40; line + 14 < H - 40; line += 30)
      for (let y = line; y < line + 14; y++)
        for (let x = 30; x < W - 30; x++)
          if (((x * 7) ^ (y * 3)) % 5 < 2) out[y * W + x] = 20;
    return out;
  }
  const blackShare = (plane: Uint8Array) => {
    const t = bitonalThreshold(plane);
    let black = 0;
    for (const v of plane) if (v < t) black++;
    return black / plane.length;
  };

  it("keeps a dim or gray page's paper white and its text black", async () => {
    for (const gray of [0.62, 0.66, 0.75, 1.0]) {
      const paper = Math.round(gray * 255);
      const plane = scanPlane(paper);
      const share = blackShare(plane);
      // The text is about a fifth of the text band; paper must not be black.
      expect(share, `paper ${gray}`).toBeGreaterThan(0.05);
      expect(share, `paper ${gray}`).toBeLessThan(0.3);
      // The decoded page agrees: the text is still black in the file.
      const builder = await createGrayscaleBuilder({ tone: "bw" });
      const record = await builder.addPage(plane, info);
      expect(record.black, `paper ${gray}`).toBeCloseTo(share, 5);
    }
  });

  it("keeps the old cut on white paper, so pale link text stays black", () => {
    expect(bitonalThreshold(textPlane())).toBe(BW_THRESHOLD);
  });

  it("a page with no light paper keeps the old cut and reads as mostly black", async () => {
    const dark = new Uint8Array(W * H).fill(40);
    expect(bitonalThreshold(dark)).toBe(BW_THRESHOLD);
    const builder = await createGrayscaleBuilder({ tone: "bw" });
    await builder.addPage(textPlane(), info);
    await builder.addPage(dark, { ...info, index: 1 });
    expect(mostlyBlackPages(builder.pages)).toEqual([2]);
  });

  it("control: shades-of-gray pages carry no black share and are never flagged", async () => {
    const builder = await createGrayscaleBuilder({ tone: "gray" });
    const record = await builder.addPage(new Uint8Array(W * H).fill(40), info);
    expect(record.black).toBeUndefined();
    expect(mostlyBlackPages(builder.pages)).toEqual([]);
  });
});

describe("packBitonal", () => {
  it("packs MSB first, a set bit white, rows padded to a whole byte", () => {
    // 10 px wide: two bytes per row, the last 6 bits of each row padding.
    const plane = Uint8Array.from([
      0, 255, 0, 255, 0, 255, 0, 255, 0, 255, 255, 255, 255, 255, 255, 255, 255,
      255, 255, 0,
    ]);
    expect([...packBitonal(plane, 10, 2)]).toEqual([
      0b01010101, 0b01000000, 0b11111111, 0b10000000,
    ]);
  });

  it("puts the threshold itself on the white side", () => {
    const plane = Uint8Array.from([BW_THRESHOLD - 1, BW_THRESHOLD]);
    expect([...packBitonal(plane, 2, 1)]).toEqual([0b01000000]);
  });
});
