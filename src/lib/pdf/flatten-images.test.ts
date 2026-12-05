// @vitest-environment jsdom
// @native-canvas
/**
 * Audit flatten-pdf#4 (2026-11-06, re-measured 2026-11-29): Flatten PDF had
 * no way to turn pages into pictures, so text, fields and comments could
 * always be selected or edited in a full editor. "Flatten to images" draws
 * each page with pdf.js (the real rasterizer, painting onto `@napi-rs/canvas`
 * as `co02-redact-chain.test.ts` sets it up) and rebuilds the document from
 * the pictures alone.
 *
 * Every check reads the DOWNLOADED bytes: pdf-lib's view of each page's
 * resources (one image XObject, its pixel width = page width / 72 × DPI, no
 * font), the file's annotations and form (none), pdf.js's text layer
 * (empty), and a render of the field's rectangle (the answer is still seen).
 * The same checks run on the INPUT first, as the positive control.
 */
import { createRequire } from "node:module";
import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  StandardFonts,
} from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DYNAMIC_XFA_MESSAGE } from "./flatten";
import { flattenToImages } from "./flatten-images";
import { FLATTEN_IMAGE_DPIS } from "./flatten-images-options";
import { rasterizePdf } from "./render";
import { fontPack } from "./font-packs";
import { embedDrawingFont } from "./unicode-font";
import { PDFJS_DOCUMENT_DEFAULTS } from "./wasm-assets";

const requireHere = createRequire(import.meta.url);
const napi = createRequire(requireHere.resolve("pdfjs-dist/package.json"))(
  "@napi-rs/canvas",
) as {
  createCanvas(width: number, height: number): HTMLCanvasElement;
  loadImage(src: Buffer): Promise<{ width: number; height: number }>;
};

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
  ) => {
    if (tag.toLowerCase() !== "canvas") return createElement(tag, options);
    return napi.createCanvas(1, 1);
  }) as typeof document.createElement);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const FIELD = { x: 60, y: 600, width: 300, height: 30 };

/** Two pages of different sizes: page text, a filled field, a ticked box, a link. */
async function formPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const one = doc.addPage([612, 792]);
  one.drawText("Application form", { x: 60, y: 720, size: 18, font });
  const form = doc.getForm();
  const name = form.createTextField("applicant");
  name.setText("Ada Lovelace");
  name.addToPage(one, { ...FIELD, borderWidth: 0 });
  // The answer's look in an EMBEDDED face: pdf.js in Node draws a
  // non-embedded Helvetica only with a system font, which CI's Linux image
  // lacks, so the ink checks below read 0 there and >40 on Windows (CI run
  // 46281056168, 2026-11-29). Health-checked in the positive control.
  name.updateAppearances(
    (await embedDrawingFont(doc, ["Ada Lovelace"], "sans", fontPack("latin")))!,
  );
  const box = form.createCheckBox("agree");
  box.check();
  box.addToPage(one, { x: 60, y: 540, width: 20, height: 20 });
  const two = doc.addPage([300, 420]);
  two.drawText("Page two", { x: 40, y: 360, size: 14, font });
  const link = doc.context.obj({
    Type: "Annot",
    Subtype: "Link",
    Rect: [40, 300, 200, 330],
    Border: [0, 0, 0],
    A: { S: "URI", URI: "https://example.com/" },
  });
  two.node.set(
    PDFName.of("Annots"),
    doc.context.obj([doc.context.register(link)]),
  );
  doc.setTitle("Private title");
  return doc.save();
}

/** What a page of the saved file is made of, read from its resources. */
function pageParts(doc: PDFDocument, index: number) {
  const page = doc.getPage(index);
  const resources = page.node.Resources();
  const xobjects = resources?.lookup(PDFName.of("XObject"));
  const images: { width: number; height: number }[] = [];
  if (xobjects instanceof PDFDict) {
    for (const key of xobjects.keys()) {
      const stream = xobjects.lookup(key);
      if (!(stream instanceof PDFRawStream)) continue;
      if (stream.dict.lookup(PDFName.of("Subtype")) !== PDFName.of("Image"))
        continue;
      images.push({
        width: (
          stream.dict.lookup(PDFName.of("Width")) as PDFNumber
        ).asNumber(),
        height: (
          stream.dict.lookup(PDFName.of("Height")) as PDFNumber
        ).asNumber(),
      });
    }
  }
  const annots = page.node.lookup(PDFName.of("Annots"));
  return {
    images,
    xobjectCount: xobjects instanceof PDFDict ? xobjects.keys().length : 0,
    // pdf-lib gives every page an empty /Font dictionary; a NAMED font is
    // what would carry text.
    fonts: (() => {
      const fonts = resources?.lookup(PDFName.of("Font"));
      return fonts instanceof PDFDict && fonts.keys().length > 0;
    })(),
    annots: annots instanceof PDFArray ? annots.size() : 0,
    width: page.getWidth(),
    height: page.getHeight(),
  };
}

/** Font descriptors that carry an embedded font file. */
function embeddedFontFiles(doc: PDFDocument): number {
  return doc.context
    .enumerateIndirectObjects()
    .filter(
      ([, obj]) =>
        obj instanceof PDFDict &&
        obj.lookup(PDFName.of("Type")) === PDFName.of("FontDescriptor") &&
        ["FontFile", "FontFile2", "FontFile3"].some(
          (key) => obj.get(PDFName.of(key)) !== undefined,
        ),
    ).length;
}

/** Every Font dictionary anywhere in the file. */
function fontObjects(doc: PDFDocument): number {
  return doc.context
    .enumerateIndirectObjects()
    .filter(
      ([, obj]) =>
        obj instanceof PDFDict &&
        obj.lookup(PDFName.of("Type")) === PDFName.of("Font"),
    ).length;
}

async function pageTexts(bytes: Uint8Array): Promise<string[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useWorkerFetch: false,
    disableFontFace: true,
    ...PDFJS_DOCUMENT_DEFAULTS,
  });
  try {
    const doc = await task.promise;
    const out: string[] = [];
    for (let i = 1; i <= doc.numPages; i += 1) {
      const content = await (await doc.getPage(i)).getTextContent();
      out.push(content.items.map((it) => ("str" in it ? it.str : "")).join(""));
    }
    return out;
  } finally {
    await task.destroy();
  }
}

/** Dark pixels inside a page-space rect of page 1, rendered at 72 dpi. */
async function inkInField(bytes: Uint8Array): Promise<number> {
  const [page] = await rasterizePdf(bytes, { format: "png", dpi: 72 });
  const image = await napi.loadImage(Buffer.from(page!.bytes));
  const canvas = napi.createCanvas(image.width, image.height);
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(image as never, 0, 0);
  const { data } = ctx.getImageData(0, 0, image.width, image.height);
  let dark = 0;
  for (let y = 792 - FIELD.y - FIELD.height; y < 792 - FIELD.y; y++) {
    for (let x = FIELD.x; x < FIELD.x + FIELD.width; x++) {
      const i = (y * image.width + x) * 4;
      if (data[i]! < 120 && data[i + 1]! < 120 && data[i + 2]! < 120) dark++;
    }
  }
  return dark;
}

describe("Flatten to images (audit flatten-pdf#4)", () => {
  it("positive control: the INPUT has fonts, text, a form and annotations", async () => {
    const input = await formPdf();
    const doc = await PDFDocument.load(input);
    expect(fontObjects(doc)).toBeGreaterThan(0);
    expect(doc.getForm().getFields()).toHaveLength(2);
    expect(pageParts(doc, 0).annots).toBe(2);
    expect(pageParts(doc, 1).annots).toBe(1);
    // The page-level detectors see what they are asked about.
    expect(pageParts(doc, 0).fonts).toBe(true);
    expect(pageParts(doc, 0).images).toEqual([]);
    expect((await pageTexts(input)).join(" ")).toContain("Application form");
    // Health: the field's look draws with an embedded font file, so the ink
    // below does not depend on what fonts the machine has.
    expect(embeddedFontFiles(doc)).toBeGreaterThan(0);
    expect(await inkInField(input)).toBeGreaterThan(40);
  }, 60_000);

  it.each(FLATTEN_IMAGE_DPIS.map((dpi) => [dpi]))(
    "at %i DPI each page is one picture of the right pixel width, and nothing else is left",
    async (dpi) => {
      const result = await flattenToImages(await formPdf(), { dpi });
      expect(result.pageCount).toBe(2);
      expect(result.cappedPages).toEqual([]);
      const out = await PDFDocument.load(result.bytes);
      expect(out.getPageCount()).toBe(2);
      for (const [index, size] of [
        [0, { width: 612, height: 792 }],
        [1, { width: 300, height: 420 }],
      ] as const) {
        const parts = pageParts(out, index);
        expect([parts.width, parts.height]).toEqual([size.width, size.height]);
        expect(parts.xobjectCount, `page ${index + 1}`).toBe(1);
        // Within one pixel: the shared rasterizer floors the scaled size, so
        // 612 / 72 x 220 = 1870 lands on 1869 when the float is 1869.99.
        expect(parts.images).toHaveLength(1);
        const [image] = parts.images;
        expect(
          Math.abs(image!.width - (size.width / 72) * dpi),
        ).toBeLessThanOrEqual(1);
        expect(
          Math.abs(image!.height - (size.height / 72) * dpi),
        ).toBeLessThanOrEqual(1);
        expect(parts.fonts, `page ${index + 1}`).toBe(false);
        expect(parts.annots, `page ${index + 1}`).toBe(0);
      }
      expect(fontObjects(out)).toBe(0);
      expect(out.catalog.get(PDFName.of("AcroForm"))).toBeUndefined();
      expect(out.getTitle()).toBeUndefined();
      expect(await pageTexts(result.bytes)).toEqual(["", ""]);
    },
    60_000,
  );

  it("the answer is still SEEN: the field's rectangle carries ink in the picture", async () => {
    const result = await flattenToImages(await formPdf(), { dpi: 100 });
    expect(await inkInField(result.bytes)).toBeGreaterThan(40);
  }, 60_000);

  // Review finding 11 (2026-11-29): the dynamic-XFA refusal had no test, so
  // removing it left everything green — and the user would have been handed
  // pictures of the "Please wait" placeholder page instead of the form.
  it("refuses a dynamic XFA form before drawing its placeholder page", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([600, 800]);
    page.drawText("Please wait... your viewer may not display this document.", {
      x: 50,
      y: 700,
      size: 12,
    });
    const ctx = doc.context;
    const xfa = ctx.register(
      ctx.stream('<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"></xdp:xdp>'),
    );
    doc.catalog.set(PDFName.of("AcroForm"), ctx.obj({ Fields: [], XFA: xfa }));
    doc.catalog.set(PDFName.of("NeedsRendering"), PDFBool.True);
    const input = await doc.save();
    const drawn: number[] = [];
    await expect(
      flattenToImages(input, { dpi: 100 }, async (pdf, opts) => {
        drawn.push(opts.dpi ?? 0);
        return rasterizePdf(pdf, opts);
      }),
    ).rejects.toThrow(DYNAMIC_XFA_MESSAGE);
    expect(drawn).toEqual([]);
    // Control: the same seam draws a plain form, so "nothing drawn" above is
    // the refusal, not a seam that is never called.
    await flattenToImages(await formPdf(), { dpi: 72 }, async (pdf, opts) => {
      drawn.push(opts.dpi ?? 0);
      return rasterizePdf(pdf, opts);
    });
    expect(drawn).toEqual([72]);
  }, 60_000);

  it("refuses a resolution that is not a number", async () => {
    await expect(
      flattenToImages(await formPdf(), { dpi: Number.NaN }),
    ).rejects.toThrow(/resolution/);
  });
});
