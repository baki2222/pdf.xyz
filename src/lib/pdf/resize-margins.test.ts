// @native-canvas
/**
 * Resize PDF's margins (audit resize-pdf#4, 2026-11-29) and its output
 * preview's plan (resize-pdf#6).
 *
 * Read back by pdf.js, never by resize.ts's own geometry: two marks drawn on
 * the source page at its bottom-left and top-right corners are located on the
 * page a reader sees (viewport, after /Rotate). The content between them must
 * stay at least the margin away from every edge of the new page. Until this
 * change the engine had no margin: fit always filled the target edge to edge
 * and canvas always centred.
 */
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { PDFDocument, StandardFonts, degrees } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { PdfEngineError } from "./engine";
import { visiblePageFrame } from "./page-frame";
import {
  resizePagePlan,
  resizePdf,
  resizePreviewPlan,
  type ResizeMargins,
} from "./resize";

const require = createRequire(import.meta.url);
type Pdfjs = typeof import("pdfjs-dist");
let pdfjsPromise: Promise<Pdfjs> | null = null;
function pdfjs(): Promise<Pdfjs> {
  pdfjsPromise ??= import(
    /* @vite-ignore */ pathToFileURL(
      require.resolve("pdfjs-dist/legacy/build/pdf.mjs"),
    ).href
  ) as Promise<Pdfjs>;
  return pdfjsPromise;
}

const A4 = { width: 595.28, height: 841.89 };

/**
 * "HI" sits at this share of the way to the top-right corner, inside the page
 * (pdf.js leaves out text drawn off the page): the corner is found by
 * stretching LO→HI by its inverse, which holds for any uniform scale and
 * quarter turn.
 */
const K = 0.95;

/** A page with "LO" at its bottom-left corner and "HI" toward its top-right. */
async function cornerPdf(
  width: number,
  height: number,
  rotate = 0,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([width, height]);
  page.drawText("LO", { x: 0, y: 0, size: 10, font });
  page.drawText("HI", { x: width * K, y: height * K, size: 10, font });
  if (rotate) page.setRotation(degrees(rotate));
  return doc.save();
}

/** The new page's displayed size, and where the two corners landed on it. */
async function corners(bytes: Uint8Array) {
  const lib = await pdfjs();
  const task = lib.getDocument({ data: bytes.slice(), verbosity: 0 });
  const doc = await task.promise;
  const page = await doc.getPage(1);
  const viewport = page.getViewport({ scale: 1 });
  const text = await page.getTextContent();
  const at = (s: string) => {
    const item = text.items.find((i) => "str" in i && i.str === s) as
      { transform: number[] } | undefined;
    if (!item) throw new Error(`no ${s} on the page`);
    return viewport.convertToViewportPoint(
      item.transform[4]!,
      item.transform[5]!,
    ) as [number, number];
  };
  const lo = at("LO");
  const near = at("HI");
  const hi: [number, number] = [
    lo[0] + (near[0] - lo[0]) / K,
    lo[1] + (near[1] - lo[1]) / K,
  ];
  await task.destroy();
  return {
    width: viewport.width,
    height: viewport.height,
    left: Math.min(lo[0], hi[0]),
    right: Math.max(lo[0], hi[0]),
    top: Math.min(lo[1], hi[1]),
    bottom: Math.max(lo[1], hi[1]),
  };
}

const EPS = 0.01;

describe("resize margins", () => {
  it("keeps fitted content at least the margin from every edge (same on all sides)", async () => {
    const margins: ResizeMargins = { top: 36, right: 36, bottom: 36, left: 36 };
    const out = await resizePdf(await cornerPdf(612, 792), {
      ...A4,
      orientation: "match",
      mode: "fit",
      margins,
    });
    const c = await corners(out.bytes);
    expect(c.width).toBeCloseTo(A4.width, 1);
    expect(c.left).toBeGreaterThanOrEqual(36 - EPS);
    expect(c.width - c.right).toBeGreaterThanOrEqual(36 - EPS);
    expect(c.top).toBeGreaterThanOrEqual(36 - EPS);
    expect(c.height - c.bottom).toBeGreaterThanOrEqual(36 - EPS);
    // Fit still fills the room it has on the tighter axis: width here.
    expect(c.right - c.left).toBeCloseTo(A4.width - 72, 1);
  });

  it("honours a different margin per side, on the page as a reader sees it (/Rotate 90)", async () => {
    const margins: ResizeMargins = { top: 0, right: 0, bottom: 0, left: 90 };
    const out = await resizePdf(await cornerPdf(792, 612, 90), {
      ...A4,
      orientation: "match",
      mode: "fit",
      margins,
    });
    const c = await corners(out.bytes);
    // Displayed portrait (612 wide shown as 792 tall... turned): A4 portrait.
    expect(c.width).toBeCloseTo(A4.width, 1);
    expect(c.left).toBeGreaterThanOrEqual(90 - EPS);
    expect(c.left).toBeLessThan(90 + 1);
  });

  it("offsets the canvas so the content sits inside the margins", async () => {
    const out = await resizePdf(await cornerPdf(300, 300), {
      width: 500,
      height: 500,
      orientation: "portrait",
      mode: "canvas",
      margins: { top: 0, right: 0, bottom: 0, left: 100 },
    });
    const c = await corners(out.bytes);
    // Content 300 wide, inner room 400 from x=100: centred there, at 150.
    expect(c.left).toBeCloseTo(150, 1);
    expect(c.right - c.left).toBeCloseTo(300, 1);
  });

  it("without margins draws exactly what it drew before (positive control)", async () => {
    const plain = await resizePdf(await cornerPdf(612, 792), {
      ...A4,
      orientation: "match",
      mode: "fit",
    });
    const c = await corners(plain.bytes);
    expect(c.left).toBeCloseTo(0, 1);
    expect(c.right).toBeCloseTo(A4.width, 1);
  });

  it("refuses margins that leave no room", async () => {
    await expect(
      resizePdf(await cornerPdf(612, 792), {
        ...A4,
        orientation: "match",
        mode: "fit",
        margins: { top: 0, right: 300, bottom: 0, left: 300 },
      }),
    ).rejects.toThrow(PdfEngineError);
  });
});

describe("the preview's plan is the engine's plan", () => {
  it("places the page where the saved file puts it", async () => {
    for (const [mode, margins, rotate] of [
      ["fit", { top: 10, right: 20, bottom: 30, left: 40 }, 0],
      ["fit", { top: 10, right: 20, bottom: 30, left: 40 }, 90],
      ["canvas", { top: 0, right: 0, bottom: 0, left: 50 }, 270],
      ["canvas", undefined, 0],
    ] as const) {
      const source = await cornerPdf(612, 792, rotate);
      // Canvas on a sheet bigger than the page, so both corners stay on it.
      const options = {
        ...(mode === "canvas" ? { width: 1000, height: 1100 } : A4),
        orientation: "match" as const,
        mode,
        ...(margins ? { margins } : {}),
      };
      const plan = await resizePreviewPlan(source, 0, options);
      const c = await corners((await resizePdf(source, options)).bytes);
      const label = `${mode} ${rotate}`;
      expect(plan.sheet.width, label).toBeCloseTo(c.width, 1);
      expect(plan.sheet.height, label).toBeCloseTo(c.height, 1);
      // The previewed page rectangle's corners are where pdf.js finds the
      // source page's corners.
      expect(plan.page.x, label).toBeCloseTo(c.left, 1);
      expect(plan.page.y, label).toBeCloseTo(c.top, 1);
      expect(plan.page.x + plan.page.width, label).toBeCloseTo(c.right, 1);
      expect(plan.page.y + plan.page.height, label).toBeCloseTo(c.bottom, 1);
    }
  });

  it("is one function: the plan the preview reads is resizePagePlan's", async () => {
    const doc = await PDFDocument.load(await cornerPdf(612, 792));
    const frame = visiblePageFrame(doc.getPage(0));
    const options = {
      ...A4,
      orientation: "match" as const,
      mode: "fit" as const,
    };
    expect(
      await resizePreviewPlan(await cornerPdf(612, 792), 0, options),
    ).toEqual(resizePagePlan(frame, options));
  });
});

describe("each margin lands on its own side, exactly (review of lane w2, 2026-11-29)", () => {
  // Every case above had equal top and bottom margins, and one-sided `>=`
  // checks: a mutant that printed the Top margin at the bottom passed 10/10,
  // and one adding 5 pt to the top on a /Rotate 90 page passed too. Here top
  // and bottom differ, left and right differ, the positions are exact, and
  // every quarter turn is read as the reader sees the page.
  const margins: ResizeMargins = { top: 150, right: 30, bottom: 10, left: 20 };
  for (const rotate of [0, 90, 180, 270]) {
    it(`fit, /Rotate ${rotate}`, async () => {
      // A square page: the same shape as viewed at every turn.
      const out = await resizePdf(await cornerPdf(600, 600, rotate), {
        ...A4,
        orientation: "portrait",
        mode: "fit",
        margins,
      });
      const c = await corners(out.bytes);
      // Room inside the margins: 545.28 wide, 681.89 tall. The square fills
      // the width and is centred in the height.
      const roomW = A4.width - 20 - 30;
      const roomH = A4.height - 150 - 10;
      expect(c.left).toBeCloseTo(20, 1);
      expect(c.right).toBeCloseTo(20 + roomW, 1);
      expect(c.top).toBeCloseTo(150 + (roomH - roomW) / 2, 1);
      expect(c.bottom).toBeCloseTo(150 + (roomH + roomW) / 2, 1);
    });

    it(`canvas, /Rotate ${rotate}`, async () => {
      const out = await resizePdf(await cornerPdf(300, 300, rotate), {
        width: 500,
        height: 500,
        orientation: "portrait",
        mode: "canvas",
        margins,
      });
      const c = await corners(out.bytes);
      // Room inside the margins: 450 wide (x 20..470), 340 tall (y 150..490).
      expect(c.left).toBeCloseTo(20 + (450 - 300) / 2, 1);
      expect(c.top).toBeCloseTo(150 + (340 - 300) / 2, 1);
      expect(c.right - c.left).toBeCloseTo(300, 1);
      expect(c.bottom - c.top).toBeCloseTo(300, 1);
    });
  }

  it("canvas: content larger than the room runs past the margins to the edge, as the copy says", async () => {
    // A 600 pt page on a 500 pt canvas with 50 pt margins: centred in the
    // 400 pt room, it starts at 50 + (400 - 600) / 2 = -50, past the edge.
    // pdf.js leaves out text drawn off the page, so the place is read from
    // the plan, which "places the page where the saved file puts it" above
    // holds to the saved file.
    const plan = await resizePreviewPlan(await cornerPdf(600, 600), 0, {
      width: 500,
      height: 500,
      orientation: "portrait",
      mode: "canvas",
      margins: { top: 50, right: 50, bottom: 50, left: 50 },
    });
    expect(plan.page.x).toBeCloseTo(-50, 1);
    expect(plan.page.y).toBeCloseTo(-50, 1);
    const { getToolContent } = await import("@/lib/tools/content");
    const copy = getToolContent("resize-pdf")!;
    const said = [...copy.intro, ...copy.useCases.map((u) => u.body)].filter(
      (t) => /margin/i.test(t) && /Change canvas only/.test(t),
    );
    // Health check: the intro and the use case both speak of canvas margins.
    expect(said.length).toBeGreaterThanOrEqual(2);
    for (const text of said) expect(text).toMatch(/runs past/);
  });
});
