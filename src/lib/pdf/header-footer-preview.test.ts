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
// Here and not in the test that reads them: they are the whole catalogue, and
// on a busy machine loading it took more than the 5 s a test is given.
import { guides } from "@/lib/guides/catalog";
import { getToolContent } from "@/lib/tools/content";
import {
  addHeaderFooter,
  headerFooterPreview,
  type HeaderFooterOptions,
} from "./header-footer";
import { cellsOf, indicFile } from "@/tests/indic-lines";
import { pageTextBoxes } from "./page-text-boxes";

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

  it("knows the place of every letter of a page in Telugu", async () => {
    const bytes = indicFile("word-telugu");
    const boxes = await pageTextBoxes(bytes, 0);
    const cells = await cellsOf(bytes);
    expect(cells.length).toBeGreaterThan(100);
    const bare = cells.filter(
      ({ x0, x1, y0, y1 }) =>
        !boxes.some(
          (b) =>
            x0 >= b.x - 0.1 &&
            x1 <= b.x + b.width + 0.1 &&
            792 - y1 >= b.y - 0.1 &&
            792 - y0 <= b.y + b.height + 0.1,
        ),
    );
    expect(bare).toEqual([]);
    // A header between the first word and the end of the line runs into it.
    const { overlaps } = await headerFooterPreview(bytes, 0, {
      header: { left: "A" },
      fontSize: 6,
      margin: 74,
    });
    expect(overlaps).toEqual(["header"]);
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

describe("the overlap check's own boundaries (review of lane w2, 2026-11-29)", () => {
  // Two mutants survived the cases above: the line's top taken as its
  // baseline (the letterhead overlapped by so much that the top was never
  // tested), and the page's text read without its /Rotate. These pin both.
  it("counts text that reaches only into the line's ascent, and not text just above it", async () => {
    const { pageTextBoxes } = await import("./page-text-boxes");
    const clean = await headerFooterPreview(await page(), 0, OPTIONS);
    const slot = clean.slots.find((s) => s.text === "Acme Ltd")!;
    const top = slot.baseline - slot.ascent;
    // Find where a 12 pt line's box falls for a given baseline, then place
    // one whose box ends halfway down the header's ascent.
    const probe = await page({ text: [slot.x, 400] });
    const [box] = await pageTextBoxes(probe, 0);
    const belowBaseline = box!.y + box!.height - 400; // box bottom − baseline
    const into = top + slot.ascent / 2 - belowBaseline;
    const bytes = await page({ text: [slot.x, 800 - into] });
    const [placed] = await pageTextBoxes(bytes, 0);
    // Health check of the fixture: the box ends inside the ascent, above the
    // baseline — the region only the ascent covers.
    expect(placed!.y + placed!.height).toBeGreaterThan(top);
    expect(placed!.y + placed!.height).toBeLessThan(slot.baseline);
    expect((await headerFooterPreview(bytes, 0, OPTIONS)).overlaps).toEqual([
      "header",
    ]);
    // Control: the same text moved up so its box ends 1 pt above the line.
    const clear = top - 1 - belowBaseline;
    expect(
      (
        await headerFooterPreview(
          await page({ text: [slot.x, 800 - clear] }),
          0,
          OPTIONS,
        )
      ).overlaps,
    ).toEqual([]);
  });

  async function rotatedWithText(at: number) {
    // A /Rotate 90 page whose text is drawn turned, so it reads level as
    // viewed: its baseline `at` points from the top edge a reader sees.
    const doc = await PDFDocument.create();
    const p = doc.addPage([600, 800]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    p.drawText("Existing letterhead line", {
      x: at,
      y: 40,
      size: 12,
      font,
      rotate: degrees(90),
    });
    p.setRotation(degrees(90));
    return doc.save();
  }

  it("finds text under the header on a /Rotate 90 page, read as viewed", async () => {
    // Health check: pdf.js reads the line where we meant it, near the top
    // left of the page as viewed (800 wide, 600 tall).
    const { pageTextBoxes } = await import("./page-text-boxes");
    const [box] = await pageTextBoxes(await rotatedWithText(40), 0);
    expect(box!.y).toBeLessThan(40);
    expect(box!.y + box!.height).toBeGreaterThan(30);
    expect(box!.width).toBeGreaterThan(box!.height);
    expect(
      (await headerFooterPreview(await rotatedWithText(40), 0, OPTIONS))
        .overlaps,
    ).toEqual(["header"]);
    // Control: the same line in the middle of the page warns about nothing.
    expect(
      (await headerFooterPreview(await rotatedWithText(300), 0, OPTIONS))
        .overlaps,
    ).toEqual([]);
  });
});

describe("what the warning cannot see is said where the warning is promised", () => {
  // Review of lane w2 (2026-11-29): a page that is one scanned picture had
  // its letterhead overprinted with no warning, while the FAQ and the guide
  // promised one "when text already on that page sits under" a line.
  it("a picture of text warns about nothing, and every promise of the warning names that limit", async () => {
    const doc = await PDFDocument.create();
    const p = doc.addPage([600, 800]);
    // Ink across the top edge, drawn as shapes: no text layer at all.
    p.drawRectangle({ x: 20, y: 740, width: 560, height: 40 });
    const preview = await headerFooterPreview(await doc.save(), 0, OPTIONS);
    expect(preview.overlaps).toEqual([]);

    // Verify of lane w2 (2026-11-29): this guard first read only the FAQ
    // answers and matched only "(warns|says so) when", so the intro's
    // "warning you when text already on that page sits under a line" shipped
    // the old over-claim past it. The set is now DISCOVERED: every string in
    // the tool's content (intro, use cases, FAQ, anything added later) and
    // every string of the guide, walked, not named.
    const strings = (value: unknown): string[] =>
      typeof value === "string"
        ? [value]
        : Array.isArray(value)
          ? value.flatMap(strings)
          : value && typeof value === "object"
            ? Object.values(value).flatMap(strings)
            : [];
    const corpus = [
      ...strings(getToolContent("header-footer")),
      ...strings(
        guides.filter(
          (g) => g.slug === "how-to-add-a-header-and-footer-to-a-pdf",
        ),
      ),
    ];
    // Health check on the walk itself: a collapsed walk passes everything.
    expect(corpus.length).toBeGreaterThan(20);

    // A promise is any paragraph that speaks of the Preview warning (any
    // spelling of warn, or "says so") about text that sits under a line.
    const PROMISE = /\b(warn\w*|says so)\b[^.]*\bunder\b/i;
    // Corpus in both directions: every spelling the product has shipped is
    // caught, and the pattern catches something shipped.
    for (const shipped of [
      "warning you when text already on that page sits under a line",
      "says so when text the PDF stores as text sits under the header",
      "warns when text the PDF stores as text sits under one",
    ])
      expect(shipped).toMatch(PROMISE);
    const promises = corpus.filter((t) => PROMISE.test(t));
    // Health check: the intro, the FAQ and the guide all promise it.
    expect(promises.length).toBeGreaterThanOrEqual(3);
    for (const text of promises) expect(text).toMatch(/picture/i);
  });
});
