// @native-canvas
/**
 * Header & Footer's page preview (audit header-footer#6, 2026-11-29): the
 * lines are drawn on page 1 where the run will print them, and existing text
 * under a band is warned about before the run.
 *
 * The preview's numbers are held to the SAVED file read by pdf.js, never to
 * header-footer.ts's own geometry: each previewed slot's left edge and
 * baseline must be where pdf.js finds that text on the page a reader sees
 * (viewport, after /Rotate and the CropBox). Until this change the preview
 * was a text chip, and the FAQ said text already in that spot "will overlap
 * it" with nothing on screen to show where.
 */
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { PDFDocument, StandardFonts, degrees } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  addHeaderFooter,
  headerFooterPreview,
  type HeaderFooterOptions,
} from "./header-footer";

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

/** Where pdf.js finds `text` on page 1: its start and baseline, top-left origin. */
async function located(bytes: Uint8Array, text: string) {
  const lib = await pdfjs();
  const task = lib.getDocument({ data: bytes.slice(), verbosity: 0 });
  const doc = await task.promise;
  const page = await doc.getPage(1);
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const item = content.items.find((i) => "str" in i && i.str === text) as
    { transform: number[] } | undefined;
  const at = item
    ? (viewport.convertToViewportPoint(
        item.transform[4]!,
        item.transform[5]!,
      ) as [number, number])
    : null;
  await task.destroy();
  return at;
}

async function page(
  options: { rotate?: number; crop?: boolean; text?: [number, number] } = {},
) {
  const doc = await PDFDocument.create();
  const p = doc.addPage([600, 800]);
  if (options.text) {
    const font = await doc.embedFont(StandardFonts.Helvetica);
    p.drawText("Existing letterhead line", {
      x: options.text[0],
      y: options.text[1],
      size: 12,
      font,
    });
  }
  if (options.crop) p.setCropBox(50, 40, 500, 700);
  if (options.rotate) p.setRotation(degrees(options.rotate));
  return doc.save();
}

const OPTIONS: HeaderFooterOptions = {
  header: { left: "Acme Ltd", right: "Draft" },
  footer: { center: "Page {n} of {total}" },
  fontSize: 10,
  margin: 32,
};

describe("the preview draws each line where the saved file prints it", () => {
  for (const [label, shape] of [
    ["plain", {}],
    ["cropped", { crop: true }],
    ["/Rotate 90", { rotate: 90 }],
    ["/Rotate 270, cropped", { rotate: 270, crop: true }],
  ] as const) {
    it(label, async () => {
      const bytes = await page(shape);
      const preview = await headerFooterPreview(bytes, 0, OPTIONS);
      expect(preview.slots.map((s) => s.text).sort()).toEqual(
        ["Acme Ltd", "Draft", "Page 1 of 1"].sort(),
      );
      const out = await addHeaderFooter(bytes, OPTIONS);
      for (const slot of preview.slots) {
        const at = await located(out, slot.text);
        expect(at, slot.text).not.toBeNull();
        expect(slot.x, `${label} ${slot.text} x`).toBeCloseTo(at![0], 1);
        expect(slot.baseline, `${label} ${slot.text} baseline`).toBeCloseTo(
          at![1],
          1,
        );
      }
      // The sheet is the page as read.
      const swapped = "rotate" in shape;
      const w = "crop" in shape ? 500 : 600;
      const h = "crop" in shape ? 700 : 800;
      expect(preview.sheet).toEqual(
        swapped ? { width: h, height: w } : { width: w, height: h },
      );
    });
  }
});

describe("existing text under a band is found before the run", () => {
  it("warns about text at the top edge, under the header", async () => {
    // 600×800, header at 32 pt from the top: text with its baseline 40 pt
    // down runs through the header line.
    const preview = await headerFooterPreview(
      await page({ text: [40, 800 - 40] }),
      0,
      OPTIONS,
    );
    expect(preview.overlaps).toEqual(["header"]);
  });

  it("says nothing on a clean page, or with text in the middle (positive control)", async () => {
    expect(
      (await headerFooterPreview(await page(), 0, OPTIONS)).overlaps,
    ).toEqual([]);
    expect(
      (await headerFooterPreview(await page({ text: [40, 400] }), 0, OPTIONS))
        .overlaps,
    ).toEqual([]);
  });

  it("warns about the footer too", async () => {
    // The footer is centred: text across the middle of the bottom edge.
    const preview = await headerFooterPreview(
      await page({ text: [230, 34] }),
      0,
      OPTIONS,
    );
    expect(preview.overlaps).toEqual(["footer"]);
  });
});
