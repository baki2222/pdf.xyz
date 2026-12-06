// @native-canvas
import { afterEach, describe, expect, it, vi } from "vitest";
import { PDFDocument, rgb } from "pdf-lib";
import { appliedMargins } from "./auto-crop";
import { cropPdf } from "./crop";
import { loadPdfjs } from "./pdfjs";

/**
 * Auto-crop with Selected pages (audit crop-pdf#5, 2026-11-06). "Same box on
 * every page" took, per edge, the smallest margin of EVERY inked page in the
 * file, and every page was scanned, so one wide page outside the selection
 * loosened the box on the pages that were chosen. Now only the chosen pages
 * are scanned and the shared box is theirs.
 *
 * The fixture: pages 1 and 3 have a small block of ink in the middle; page
 * 2, NOT chosen, is inked almost edge to edge. Read at the consumer: the
 * CropBox of each page in the SAVED file. The scan is measured by counting
 * page renders, never by timing them.
 */

async function fixture(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const black = rgb(0, 0, 0);
  for (const wide of [false, true, false]) {
    const page = doc.addPage([400, 600]);
    if (wide)
      page.drawRectangle({
        x: 10,
        y: 10,
        width: 380,
        height: 580,
        color: black,
      });
    else
      page.drawRectangle({
        x: 150,
        y: 250,
        width: 100,
        height: 100,
        color: black,
      });
  }
  return doc.save();
}

/** Each page's CropBox in the saved file, as [x, y, width, height]. */
async function cropBoxes(bytes: Uint8Array): Promise<number[][]> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((p) => {
    const b = p.getCropBox();
    return [b.x, b.y, b.width, b.height].map((v) => Math.round(v));
  });
}

/** Count page renders across every pdf.js page object made from here on. */
async function countRenders(): Promise<{ count: () => number }> {
  const pdfjs = await loadPdfjs();
  const one = await PDFDocument.create();
  one.addPage([10, 10]);
  const task = pdfjs.getDocument({ data: await one.save() });
  const doc = await task.promise;
  const proto = Object.getPrototypeOf(await doc.getPage(1)) as {
    render: (...args: unknown[]) => unknown;
  };
  await task.destroy();
  const spy = vi.spyOn(proto, "render");
  return { count: () => spy.mock.calls.length };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Auto-crop's Same box on every page, with Selected pages", () => {
  it("scans only the chosen pages, and their box is tight; the other page is untouched", async () => {
    const bytes = await fixture();
    const renders = await countRenders();
    const { detectAutoCrop } = await import("./auto-crop-render");
    const progress: number[] = [];
    const plan = await detectAutoCrop(bytes, {
      pages: [0, 2],
      onProgress: ({ total }) => progress.push(total),
    });
    expect(renders.count()).toBe(2);
    expect(new Set(progress)).toEqual(new Set([2]));
    expect(plan.perPage[1]).toBeNull();
    expect(plan.blank).toEqual([]);
    expect(plan.unread).toEqual([]);

    const out = await cropPdf(bytes, {
      margins: { top: 0, right: 0, bottom: 0, left: 0 },
      pages: [0, 2],
      perPage: appliedMargins(plan, "uniform"),
    });
    const [one, two, three] = await cropBoxes(out);
    // The chosen pages keep the block plus a small border: far narrower
    // than the page, which a box widened by page 2 would have been.
    for (const box of [one!, three!]) {
      expect(box[2]!).toBeLessThan(130);
      expect(box[3]!).toBeLessThan(130);
    }
    expect(two).toEqual([0, 0, 400, 600]);
  });

  it("control: with every page scanned, page 2 widens the shared box", async () => {
    const bytes = await fixture();
    const renders = await countRenders();
    const { detectAutoCrop } = await import("./auto-crop-render");
    const plan = await detectAutoCrop(bytes);
    expect(renders.count()).toBe(3);
    const out = await cropPdf(bytes, {
      margins: { top: 0, right: 0, bottom: 0, left: 0 },
      pages: [0, 2],
      perPage: appliedMargins(plan, "uniform"),
    });
    const [one] = await cropBoxes(out);
    expect(one![2]!).toBeGreaterThan(350);
  });
});
