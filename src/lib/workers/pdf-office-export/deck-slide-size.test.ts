// @native-canvas
/**
 * Audit wave 2 pdf-to-powerpoint#3 (2026-11-29): the deck's slide size.
 *
 * Until now every slide took page 1's size, so a deck that opens on a
 * portrait cover and continues on 16:9 pages came out as a portrait deck in
 * which every real slide was a small band (about 64% of the width, measured
 * in the audit). The deck now takes the size MOST pages share, and a tie
 * goes to the size of the earliest page among the tied ones, so page 1
 * still wins whenever it is not outnumbered.
 *
 * Read at the point of consumption: the .pptx is unzipped and
 * `ppt/presentation.xml`'s `p:sldSz` and slide 2's first text box are read
 * here with plain regexes, independently of the writer.
 */
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { deckSlidePage } from "./deck-from-scan";
import { PDF_TO_POWERPOINT_TOOL, runPdfOfficeExport } from "./engine";
import { scanPdfPages } from "./page-scan";
import {
  PPTX_SLIDE_SIZE_PROBE,
  pptxSlideSizeProbePdf,
  pptxSlideSizeProblem,
  provesPptxCommonSlideSize,
} from "./capability";

const EMU = 12_700;

/** A PDF of `sizes` pages, each with a line of text at (50, 60 from top). */
async function pdfOf(sizes: Array<[number, number]>): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  sizes.forEach(([w, h], k) => {
    const page = doc.addPage([w, h]);
    page.drawText(`Page ${k + 1} text`, { x: 50, y: h - 60, size: 14, font });
  });
  return doc.save();
}

function extractionOf(pageCount: number) {
  const pages = Array.from({ length: pageCount }, (_, k) => {
    const text = `Page ${k + 1} text`;
    return { pageNumber: k + 1, text, characterCount: text.length };
  });
  const text = pages.map((p) => p.text).join("\n\n");
  return {
    pageCount,
    pages,
    text,
    characterCount: text.length,
    hasText: true,
  };
}

async function deckOf(sizes: Array<[number, number]>) {
  const pdf = await pdfOf(sizes);
  const out = await runPdfOfficeExport(PDF_TO_POWERPOINT_TOOL, pdf, {
    extract: async () => extractionOf(sizes.length),
    scanPages: scanPdfPages,
  });
  if (!out.ok) throw new Error(`${out.kind}: ${out.message}`);
  const zip = await JSZip.loadAsync(out.output);
  const presentation = await zip.file("ppt/presentation.xml")!.async("string");
  const m = /<p:sldSz cx="(\d+)" cy="(\d+)"\/>/.exec(presentation);
  if (!m) throw new Error("no sldSz");
  const slide = async (n: number) =>
    zip.file(`ppt/slides/slide${n}.xml`)!.async("string");
  return { cx: Number(m[1]), cy: Number(m[2]), slide };
}

/** The first text shape's offset and extent on a slide, in EMU. */
function firstTextBox(xml: string) {
  const sp = /<p:sp>[\s\S]*?<\/p:sp>/.exec(xml)?.[0] ?? "";
  const off = /<a:off x="(-?\d+)" y="(-?\d+)"\/>/.exec(sp);
  const ext = /<a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(sp);
  if (!off || !ext) throw new Error("no text box");
  return {
    x: Number(off[1]),
    y: Number(off[2]),
    cx: Number(ext[1]),
    cy: Number(ext[2]),
  };
}

describe("deckSlidePage: which page sets the slide size", () => {
  const page = (pageNumber: number, width: number, height: number) => ({
    pageNumber,
    width,
    height,
  });

  it("the size most pages share wins over page 1", () => {
    const pages = [
      page(1, 612, 792),
      page(2, 960, 540),
      page(3, 960, 540),
      page(4, 960, 540),
    ];
    expect(deckSlidePage(pages)?.pageNumber).toBe(2);
  });

  it("a tie goes to the earliest page among the tied sizes", () => {
    expect(
      deckSlidePage([
        page(1, 612, 792),
        page(2, 960, 540),
        page(3, 612, 792),
        page(4, 960, 540),
      ])?.pageNumber,
    ).toBe(1);
    expect(
      deckSlidePage([page(1, 300, 300), page(2, 960, 540), page(3, 612, 792)])
        ?.pageNumber,
    ).toBe(1);
  });

  it("sizes within half a point of each other count as one size", () => {
    expect(
      deckSlidePage([
        page(1, 612, 792),
        page(2, 960.2, 540),
        page(3, 959.9, 540.1),
      ])?.pageNumber,
    ).toBe(2);
  });

  it("no pages, no page", () => {
    expect(deckSlidePage([])).toBeUndefined();
  });
});

describe("PDF to PowerPoint: a portrait cover before landscape pages (the downloaded .pptx)", () => {
  it("sldSz is the landscape pages' size, and slide 2's text sits at its place at scale 1", async () => {
    const deck = await deckOf([
      [612, 792],
      [960, 540],
      [960, 540],
      [960, 540],
      [960, 540],
    ]);
    expect({ cx: deck.cx, cy: deck.cy }).toEqual({
      cx: 960 * EMU,
      cy: 540 * EMU,
    });
    // Page 2's text was drawn at x = 50 pt: at scale 1 it lands at 50 pt,
    // not at the 31.9 pt the audit measured inside a portrait slide.
    const box = firstTextBox(await deck.slide(2));
    expect(Math.abs(box.x - 50 * EMU)).toBeLessThan(EMU);
    // The cover is the one fitted inside: centred, so it starts right of 0.
    const cover = firstTextBox(await deck.slide(1));
    expect(cover.x).toBeGreaterThan(50 * EMU);
  });

  it("a deck of one size is unchanged (positive control: page 1 still wins when nothing outnumbers it)", async () => {
    const deck = await deckOf([
      [612, 792],
      [612, 792],
    ]);
    expect({ cx: deck.cx, cy: deck.cy }).toEqual({
      cx: 612 * EMU,
      cy: 792 * EMU,
    });
  });
});

describe("provesPptxCommonSlideSize (heartbeat pptxCommonSlideSize)", () => {
  const deps = {
    extract: async () => extractionOf(PPTX_SLIDE_SIZE_PROBE.pages.length),
    scanPages: scanPdfPages,
  };

  it("is true for the engine in this tree", async () => {
    await expect(provesPptxCommonSlideSize(deps)).resolves.toBe(true);
  });

  it("NEGATIVE: a deck sized from page 1 (the engine before the fix) fails on the size", async () => {
    // The page reader reports every page at page 1's size AFTER the first,
    // which is what sizing from page 1 amounts to for the deck.
    const pdf = await pptxSlideSizeProbePdf();
    const firstPageSized = await runPdfOfficeExport(
      PDF_TO_POWERPOINT_TOOL,
      pdf,
      {
        ...deps,
        scanPages: async (bytes, options) => {
          const scan = await scanPdfPages(bytes, options);
          const [first] = scan.pages;
          return {
            ...scan,
            pages: scan.pages.map((p) => ({
              ...p,
              width: first!.width,
              height: first!.height,
            })),
          };
        },
      },
    );
    if (!firstPageSized.ok) throw new Error(firstPageSized.message);
    await expect(pptxSlideSizeProblem(firstPageSized.output)).resolves.toBe(
      "size",
    );
  });

  it("NEGATIVE: no page reader answers false", async () => {
    await expect(
      provesPptxCommonSlideSize({ ...deps, scanPages: undefined }),
    ).resolves.toBe(false);
  });
});
