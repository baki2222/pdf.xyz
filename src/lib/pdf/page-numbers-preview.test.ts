// @native-canvas
import { createHash } from "node:crypto";
import {
  PDFDocument,
  PDFRawStream,
  decodePDFRawStream,
  degrees,
} from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useNodeFontSource } from "@/tests/unicode-fonts";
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

/**
 * Bold is a face, not a wish (review of fix/audit-w5-w5b, 2026-12-06). Only
 * the Helvetica, Times and Courier families have a bold face; a label in a
 * script they cannot draw (Bengali here) is set in its regular Noto face,
 * Bold ticked or not. The preview drew canvas bold from the CHECKBOX, so it
 * showed bold numbers the file did not have. The preview now says bold only
 * when the face the run picks is bold: held to the font pdf.js reads from
 * the saved file, both ways.
 */
describe("the preview's Bold is the face the file is set in", () => {
  let restore: () => void;
  beforeEach(() => {
    restore = useNodeFontSource();
  });
  afterEach(() => restore());

  for (const [name, format, savedBold] of [
    ["Latin", "Page {n}", true],
    ["Bengali", "\u09aa\u09c3\u09b7\u09cd\u09a0\u09be {n}", false],
  ] as const) {
    it(`${name} with Bold ticked: preview bold = ${savedBold}, as the saved file`, async () => {
      const bytes = await blank(2);
      const options: PageNumberOptions = { format, weight: "bold" };
      const saved = (await found(await addPageNumbers(bytes, options)))[0]!;
      // Health: the saved face is the one this case is about.
      expect(saved.font).toMatch(name === "Latin" ? /Helvetica/ : /Bengali/);
      expect(/bold/i.test(saved.font)).toBe(savedBold);
      const preview = await pageNumberPreview(bytes, 0, options);
      expect(preview.label!.bold).toBe(savedBold);
    });
  }

  it("Bold left off previews regular", async () => {
    const preview = await pageNumberPreview(await blank(1), 0, {});
    expect(preview.label!.bold).toBe(false);
  });
});

/**
 * The preview's size and margin are the run's at every setting, not only
 * the defaults (review of fix/audit-w5-w5b, 2026-12-06: the preview copies
 * addPageNumbers' clamps, and the first test above checks one size). Sizes
 * and margins at, inside and past both clamps, each read back from the
 * saved file.
 */
describe("the preview follows the run's size and margin clamps", () => {
  for (const [fontSize, margin] of [
    [2, 0],
    [6, 10],
    [30, 120],
    [96, 240],
    [200, 600],
  ] as const) {
    it(`font size ${fontSize}, margin ${margin}`, async () => {
      const bytes = await blank(1);
      const options: PageNumberOptions = {
        format: "{n}",
        position: "top-left",
        fontSize,
        margin,
      };
      const saved = (await found(await addPageNumbers(bytes, options)))[0]!;
      const preview = await pageNumberPreview(bytes, 0, options);
      expect(preview.label!.x).toBeCloseTo(saved.x, 1);
      expect(preview.label!.baseline).toBeCloseTo(saved.baseline, 1);
    });
  }
});
