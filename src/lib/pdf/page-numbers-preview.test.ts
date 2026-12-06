// @native-canvas
import { createHash } from "node:crypto";
import {
  PDFDocument,
  PDFRawStream,
  decodePDFRawStream,
  degrees,
} from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  addPageNumbers,
  numberingPlan,
  type PageNumberOptions,
} from "./page-numbers";
import {
  pageNumberPreview,
  pageNumberPreviewPages,
} from "./page-numbers-preview";
import { PDFJS_DOCUMENT_DEFAULTS } from "./wasm-assets";

/**
 * Add Page Numbers' page preview and Bold (audit page-numbers#7,
 * 2026-11-06). The editor showed only a text pill; the engine always drew
 * the regular face.
 *
 * Held at the consumer: the label pdf.js finds in the SAVED file (where it
 * starts and its baseline, in the page as read, and the font it is set in)
 * against what the preview says it will draw, on the first page and on an
 * even page mirrored for facing pages, upright and /Rotate 90.
 *
 * And the default output is PINNED: a run with no weight writes exactly the
 * content streams it wrote before this change (hash recorded from
 * origin/main 7ebb795b's page-numbers.ts on 2026-12-06).
 */

async function blank(pages: number, rotate = 0): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1)
    doc.addPage([400, 600]).setRotation(degrees(rotate));
  return doc.save();
}

interface Found {
  text: string;
  /** Start and baseline, in points from the top-left of the page as read. */
  x: number;
  baseline: number;
  font: string;
}

/** Each page's first text run in the saved file, read by pdf.js. */
async function found(bytes: Uint8Array): Promise<(Found | null)[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    ...PDFJS_DOCUMENT_DEFAULTS,
  });
  const doc = await task.promise;
  try {
    const out: (Found | null)[] = [];
    for (let n = 1; n <= doc.numPages; n += 1) {
      const page = await doc.getPage(n);
      const viewport = page.getViewport({ scale: 1 });
      const ops = await page.getOperatorList();
      const fontAt = ops.fnArray.indexOf(pdfjs.OPS.setFont);
      const fontId =
        fontAt >= 0 ? (ops.argsArray[fontAt] as [string])[0] : null;
      const font = fontId
        ? (page.commonObjs.get(fontId) as { name: string }).name
        : "";
      const content = await page.getTextContent();
      const item = content.items.find((i) => "str" in i && i.str.trim()) as
        { str: string; transform: number[] } | undefined;
      if (!item) {
        out.push(null);
        continue;
      }
      const [x, y] = viewport.convertToViewportPoint(
        item.transform[4]!,
        item.transform[5]!,
      );
      out.push({ text: item.str, x: x!, baseline: y!, font });
    }
    return out;
  } finally {
    await task.destroy();
  }
}

/** sha256 of every page's decoded content streams, in order. */
async function contentHash(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  const hash = createHash("sha256");
  for (const page of doc.getPages()) {
    const contents = page.node.Contents();
    const refs =
      contents && "asArray" in contents
        ? (contents as unknown as { asArray(): unknown[] }).asArray()
        : [contents];
    for (const ref of refs) {
      const stream = doc.context.lookup(ref as never) as PDFRawStream;
      hash.update(decodePDFRawStream(stream).decode());
    }
  }
  return hash.digest("hex");
}

const OPTIONS: PageNumberOptions = {
  format: "Page {n} of {total}",
  position: "bottom-right",
  facing: true,
  weight: "bold",
  fontSize: 14,
};

describe("Add Page Numbers' preview matches the saved file", () => {
  for (const rotate of [0, 90]) {
    it(`first page and a mirrored even page, /Rotate ${rotate}`, async () => {
      const bytes = await blank(4, rotate);
      const plan = numberingPlan(4, {});
      const shown = pageNumberPreviewPages(plan);
      expect(shown).toEqual([0, 1]);
      const saved = await found(await addPageNumbers(bytes, OPTIONS));
      for (const index of shown) {
        const preview = await pageNumberPreview(bytes, index, OPTIONS);
        const got = saved[index]!;
        expect(preview.label!.text).toBe(got.text);
        expect(preview.label!.x).toBeCloseTo(got.x, 1);
        expect(preview.label!.baseline).toBeCloseTo(got.baseline, 1);
        expect(preview.mirrored).toBe(index === 1);
      }
      // The even page's number sits at the LEFT edge, the first at the right.
      expect(saved[1]!.x).toBeLessThan(100);
      expect(saved[0]!.x).toBeGreaterThan(200);
    });
  }

  it("Bold sets the label in Helvetica-Bold; the default stays Helvetica", async () => {
    const bytes = await blank(2);
    const bold = await found(await addPageNumbers(bytes, { weight: "bold" }));
    expect(bold[0]!.font).toBe("Helvetica-Bold");
    const plain = await found(await addPageNumbers(bytes, {}));
    expect(plain[0]!.font).toBe("Helvetica");
  });

  it("a page that gets no number previews no label", async () => {
    const bytes = await blank(3);
    const preview = await pageNumberPreview(bytes, 0, { skipCover: true });
    expect(preview.label).toBeNull();
    expect(preview.sheet).toEqual({ width: 400, height: 600 });
  });

  it("a file of one page previews one page; odd pages only, no even page", () => {
    expect(pageNumberPreviewPages(numberingPlan(1, {}))).toEqual([0]);
    expect(
      pageNumberPreviewPages(numberingPlan(5, { pages: [0, 2, 4] })),
    ).toEqual([0]);
  });

  it("the default output is unchanged: content streams as before Bold existed", async () => {
    const bytes = await blank(3, 90);
    const plain = await addPageNumbers(bytes, {
      position: "bottom-right",
      facing: true,
      background: { opacity: 0.5 },
    });
    expect(await contentHash(plain)).toBe(RECORDED_DEFAULT_HASH);
  });
});

/** Recorded from origin/main 7ebb795b's engine (no weight option). */
const RECORDED_DEFAULT_HASH =
  "af2e32d5d0ec4f1587d45659416e8bb1cef1f0da29629940affe6b1d58311eb7";
