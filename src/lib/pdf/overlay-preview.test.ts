// @native-canvas
/**
 * Overlay PDF's placement preview (audit overlay-pdf#6, 2026-11-29): before
 * the run, the base page with the overlay's rectangle at the place it will
 * be drawn.
 *
 * The previewed rectangle is held to the SAVED file read by pdf.js, never to
 * overlay.ts's geometry: the overlay page carries "LO" at its bottom-left
 * corner and "HI" most of the way to its top-right, and pdf.js locates both
 * on the output page as a reader sees it (viewport, after /Rotate). The
 * corners they span are where the preview must draw the rectangle. Until this
 * change nothing showed placement before the run.
 */
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { PDFDocument, StandardFonts, degrees } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  overlayPdf,
  overlayPreviewPlan,
  placeOverlay,
  type OverlayFit,
} from "./overlay";
import { visibleBox } from "./stamp";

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

const K = 0.9;

async function basePdf(rotate = 0, pages = 1): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1) {
    const p = doc.addPage([600, 800]);
    if (rotate) p.setRotation(degrees(rotate));
  }
  return doc.save();
}

async function overlayDoc(
  width: number,
  height: number,
  rotate = 0,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([width, height]);
  page.drawText("LO", { x: 0, y: 0, size: 8, font });
  page.drawText("HI", { x: width * K, y: height * K, size: 8, font });
  if (rotate) page.setRotation(degrees(rotate));
  return doc.save();
}

/** The overlay's corners on page 1 of the output, as read (top-left origin). */
async function overlayCorners(bytes: Uint8Array) {
  const lib = await pdfjs();
  const task = lib.getDocument({ data: bytes.slice(), verbosity: 0 });
  const doc = await task.promise;
  const page = await doc.getPage(1);
  const viewport = page.getViewport({ scale: 1 });
  const text = await page.getTextContent();
  const at = (s: string) => {
    const item = text.items.find((i) => "str" in i && i.str === s) as
      { transform: number[] } | undefined;
    if (!item) throw new Error(`no ${s}`);
    return viewport.convertToViewportPoint(
      item.transform[4]!,
      item.transform[5]!,
    ) as [number, number];
  };
  const lo = at("LO");
  const near = at("HI");
  const hi = [lo[0] + (near[0] - lo[0]) / K, lo[1] + (near[1] - lo[1]) / K];
  await task.destroy();
  return {
    x: Math.min(lo[0], hi[0]!),
    y: Math.min(lo[1], hi[1]!),
    width: Math.abs(hi[0]! - lo[0]),
    height: Math.abs(hi[1]! - lo[1]),
    sheet: { width: viewport.width, height: viewport.height },
  };
}

describe("the previewed rectangle is where the saved file draws the overlay", () => {
  for (const [label, baseRotate, ovW, ovH, ovRotate, fit] of [
    ["fit, a wide stamp", 0, 300, 100, 0, "fit"],
    ["actual size", 0, 200, 150, 0, "actual"],
    ["stretch", 0, 200, 150, 0, "stretch"],
    ["fit on a /Rotate 90 page", 90, 300, 100, 0, "fit"],
    ["a /Rotate 270 overlay on a /Rotate 180 page", 180, 300, 100, 270, "fit"],
  ] as const) {
    it(label, async () => {
      const base = await basePdf(baseRotate);
      const overlay = await overlayDoc(ovW, ovH, ovRotate);
      const options = { fit: fit as OverlayFit };
      const plan = await overlayPreviewPlan(base, overlay, 0, options);
      const out = (await overlayPdf(base, overlay, options)).bytes;
      const drawn = await overlayCorners(out);
      expect(plan.sheet.width, label).toBeCloseTo(drawn.sheet.width, 1);
      expect(plan.sheet.height, label).toBeCloseTo(drawn.sheet.height, 1);
      expect(plan.rect!.x, label).toBeCloseTo(drawn.x, 0);
      expect(plan.rect!.y, label).toBeCloseTo(drawn.y, 0);
      expect(plan.rect!.width, label).toBeCloseTo(drawn.width, 0);
      expect(plan.rect!.height, label).toBeCloseTo(drawn.height, 0);
    });
  }

  it("takes the overlay page the paging gives that base page, or none", async () => {
    const base = await basePdf(0, 3);
    const doc = await PDFDocument.create();
    doc.addPage([100, 100]).drawText("1");
    doc.addPage([300, 100]).drawText("2");
    const overlay = await doc.save();
    const second = await overlayPreviewPlan(base, overlay, 1, {
      paging: "cycle",
    });
    expect(second.overlayIndex).toBe(1);
    const third = await overlayPreviewPlan(base, overlay, 2, {
      paging: "once",
    });
    expect(third.overlayIndex).toBe(-1);
    expect(third.rect).toBeNull();
    // A page the scope leaves out gets nothing.
    const skipped = await overlayPreviewPlan(base, overlay, 0, {
      pages: [1, 2],
    });
    expect(skipped.rect).toBeNull();
  });

  it("is placeOverlay's own rectangle (one function, not a copy)", async () => {
    const base = await basePdf(90);
    const overlay = await overlayDoc(300, 100);
    const plan = await overlayPreviewPlan(base, overlay, 0, { fit: "fit" });
    const page = (await PDFDocument.load(base)).getPage(0);
    const place = placeOverlay({
      pageBox: visibleBox(page),
      pageRotation: 90,
      formWidth: 300,
      formHeight: 100,
      overlayRotation: 0,
      fit: "fit",
    });
    expect(plan.placement).toEqual(place);
  });
});
