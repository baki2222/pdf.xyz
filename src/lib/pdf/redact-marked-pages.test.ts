// @vitest-environment jsdom
// @native-canvas
/**
 * Audit redact-pdf#6 (2026-11-06, re-measured 2026-11-29): Flatten turned
 * EVERY page into a picture, so a 200-page contract with one boxed line lost
 * its selectable text on all 200. With "Only pages with boxes" ticked, the
 * boxed pages are flattened and the others are copied through as they are,
 * text still selectable — with their form answers and visible comments
 * drawn into the page, without links or page-level hidden data, and with none
 * of the document's own (properties, XMP, bookmarks, labels, attachments).
 *
 * CHANGED 2026-11-29 (review finding 3): the copied pages LOST their typed
 * answers — /Annots and /AcroForm were dropped whole, so "Visible answer 2"
 * was in no string or stream of the download, under copy that said "without
 * their form fields". The test that pinned that ("The copied page lost its
 * comment and its form field, as the copy says") is inverted below: the
 * answer is now drawn into its page, and only the field around it goes.
 *
 * CHANGED 2026-11-29 (review finding 9): the fixture had no bookmarks, page
 * labels, XMP or page-level data, so dropping the code that removes them left
 * every test green while page-copy.test.ts exempted this tool from its carrier
 * guard on the strength of this file. They are in the fixture now, with the
 * input as their positive control.
 *
 * Every check reads the DOWNLOADED bytes: pdf.js's text layer per page, the
 * fonts and images each page's resources name, and a scan of every string
 * and stream in the file for what must not be there. The real rasterizer
 * runs (pdf.js onto `@napi-rs/canvas`, as `co02-redact-chain.test.ts`).
 */
import { createRequire } from "node:module";
import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFString,
  StandardFonts,
  decodePDFRawStream,
  type PDFObject,
} from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REDACTED_PDF_TITLE, redactPdf } from "./redact";
import { PDFJS_DOCUMENT_DEFAULTS } from "./wasm-assets";

const requireHere = createRequire(import.meta.url);
const napi = createRequire(requireHere.resolve("pdfjs-dist/package.json"))(
  "@napi-rs/canvas",
) as { createCanvas(width: number, height: number): HTMLCanvasElement };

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

const SECRET = "Account 99-1234";
const COMMENT = "Reviewer note on page three";
const FIELD_VALUE = "Field answer kept private";
const AUTHOR = "Confidential Author";
const ATTACHED = "attached-notes-body";
const STAMP = "Visible stamp";
/** Document- and page-level data a subset copy could carry, by where it is. */
const HIDDEN = {
  xmp: "XMP-SECRET-1",
  outline: "OUTLINE-SECRET-2",
  label: "LABEL-SECRET-3",
  pieceInfo: "PIECE-SECRET-4",
  pageXmp: "PAGEXMP-SECRET-5",
} as const;

/** Three pages; page 2 holds the secret line, page 3 a comment and a field. */
async function contract(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const n of [1, 2, 3]) {
    const page = doc.addPage([595, 842]);
    page.drawText(`Clause ${n} text stays searchable`, {
      x: 56,
      y: 760,
      size: 12,
      font,
    });
    if (n === 2) page.drawText(SECRET, { x: 56, y: 700, size: 12, font });
  }
  const three = doc.getPage(2);
  const field = doc.getForm().createTextField("answer");
  field.setText(FIELD_VALUE);
  field.addToPage(three, { x: 56, y: 600, width: 300, height: 22 });
  three.node.set(
    PDFName.of("Annots"),
    doc.context.obj([
      ...(three.node.lookup(PDFName.of("Annots"), PDFArray)?.asArray() ?? []),
      doc.context.register(
        doc.context.obj({
          Type: "Annot",
          Subtype: "Text",
          Rect: [400, 500, 420, 520],
          Contents: PDFString.of(COMMENT),
        }),
      ),
    ]),
  );
  // A comment with a look of its own: drawn into the copied page.
  const stampLook = doc.context.register(
    doc.context.flateStream(`BT /F1 12 Tf 4 6 Td (${STAMP}) Tj ET`, {
      Type: "XObject",
      Subtype: "Form",
      BBox: [0, 0, 160, 24],
      Resources: { Font: { F1: font.ref } },
    }),
  );
  three.node.lookup(PDFName.of("Annots"), PDFArray).push(
    doc.context.register(
      doc.context.obj({
        Type: "Annot",
        Subtype: "FreeText",
        Rect: [56, 400, 216, 424],
        Contents: PDFString.of(STAMP),
        AP: { N: stampLook },
      }),
    ),
  );
  const ctx = doc.context;
  doc.catalog.set(
    PDFName.of("Metadata"),
    ctx.register(
      ctx.flateStream(`<x:xmpmeta>${HIDDEN.xmp}</x:xmpmeta>`, {
        Type: "Metadata",
        Subtype: "XML",
      }),
    ),
  );
  const outlines = ctx.register(ctx.obj({ Type: "Outlines" }));
  const item = ctx.register(
    ctx.obj({
      Title: PDFString.of(HIDDEN.outline),
      Parent: outlines,
      Dest: [doc.getPage(0).ref, PDFName.of("Fit")],
    }),
  );
  const outlineDict = ctx.lookup(outlines, PDFDict);
  outlineDict.set(PDFName.of("First"), item);
  outlineDict.set(PDFName.of("Last"), item);
  outlineDict.set(PDFName.of("Count"), ctx.obj(1));
  doc.catalog.set(PDFName.of("Outlines"), outlines);
  doc.catalog.set(
    PDFName.of("PageLabels"),
    ctx.obj({ Nums: [0, ctx.obj({ P: PDFString.of(HIDDEN.label) })] }),
  );
  const first = doc.getPage(0).node;
  first.set(
    PDFName.of("PieceInfo"),
    ctx.obj({ App: ctx.obj({ Private: PDFString.of(HIDDEN.pieceInfo) }) }),
  );
  first.set(
    PDFName.of("Metadata"),
    ctx.register(
      ctx.flateStream(HIDDEN.pageXmp, { Type: "Metadata", Subtype: "XML" }),
    ),
  );
  doc.setAuthor(AUTHOR);
  await doc.attach(
    Buffer.from(ATTACHED, "utf8").toString("base64"),
    "notes.txt",
    {
      mimeType: "text/plain",
    },
  );
  return doc.save();
}

const BOX = { page: 2, x: 50, y: 690, width: 200, height: 26 };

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
    for (let i = 1; i <= doc.numPages; i++) {
      const c = await (await doc.getPage(i)).getTextContent();
      out.push(c.items.map((it) => ("str" in it ? it.str : "")).join(""));
    }
    return out;
  } finally {
    await task.destroy();
  }
}

/** What each page's resources name: fonts, and images. */
function parts(doc: PDFDocument, i: number) {
  const res = doc.getPage(i).node.Resources();
  const count = (key: string, subtype?: string) => {
    const d = res?.lookup(PDFName.of(key));
    if (!(d instanceof PDFDict)) return 0;
    return d
      .keys()
      .filter(
        (k) =>
          !subtype ||
          (d.lookup(k) as PDFRawStream).dict.get(PDFName.of("Subtype")) ===
            PDFName.of(subtype),
      ).length;
  };
  return {
    fonts: count("Font"),
    images: count("XObject", "Image"),
    annots: doc.getPage(i).node.get(PDFName.of("Annots")) ? 1 : 0,
  };
}

async function occurrences(bytes: Uint8Array, needle: string): Promise<number> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  let hits = 0;
  const seen = new Set<PDFObject>();
  const walk = (o: PDFObject | undefined): void => {
    if (!o || seen.has(o)) return;
    seen.add(o);
    if (o instanceof PDFString || o instanceof PDFHexString) {
      if (o.decodeText().includes(needle)) hits++;
    } else if (o instanceof PDFDict) {
      for (const [, v] of o.entries()) walk(v);
    } else if (o instanceof PDFArray) {
      for (const v of o.asArray()) walk(v);
    } else if (o instanceof PDFRawStream) {
      walk(o.dict);
      let data: Uint8Array;
      try {
        data = decodePDFRawStream(o).decode();
      } catch {
        data = o.contents;
      }
      if (Buffer.from(data).toString("latin1").includes(needle)) hits++;
    }
  };
  for (const [, obj] of doc.context.enumerateIndirectObjects()) walk(obj);
  walk(doc.context.trailerInfo.Info);
  return hits;
}

describe("Flatten only the pages with boxes (audit redact-pdf#6)", () => {
  it("positive control: the input holds the secret, the comment, the field value, the author and the attachment", async () => {
    const input = await contract();
    // Page text is drawn as glyph codes, which no string scan reads: the
    // secret line is checked through pdf.js below instead.
    for (const needle of [
      COMMENT,
      FIELD_VALUE,
      AUTHOR,
      ATTACHED,
      ...Object.values(HIDDEN),
    ])
      expect(await occurrences(input, needle), needle).toBeGreaterThan(0);
    const texts = await pageTexts(input);
    expect(texts[1]).toContain(SECRET);
    // The answer and the stamp are annotations: no page text holds them yet.
    expect(texts[2]).not.toContain(FIELD_VALUE);
    expect(texts[2]).not.toContain(STAMP);
  });

  it("the boxed page is one picture; the others keep their text and fonts", async () => {
    const out = await redactPdf(await contract(), {
      rects: [BOX],
      dpi: 72,
      onlyMarkedPages: true,
    });
    expect(out.pageCount).toBe(3);
    expect(out.flattenedPages).toEqual([2]);
    const texts = await pageTexts(out.bytes);
    expect(texts[0]).toContain("Clause 1 text stays searchable");
    expect(texts[1]).toBe("");
    expect(texts[2]).toContain("Clause 3 text stays searchable");
    const doc = await PDFDocument.load(out.bytes);
    expect(parts(doc, 0)).toEqual({ fonts: 1, images: 0, annots: 0 });
    expect(parts(doc, 1)).toMatchObject({ fonts: 0, images: 1 });
    // The copied page keeps no live comment or field: they are drawn in.
    expect(parts(doc, 2)).toMatchObject({ fonts: 1, images: 0, annots: 0 });
    expect(doc.catalog.get(PDFName.of("AcroForm"))).toBeUndefined();
    expect(doc.getTitle()).toBe(REDACTED_PDF_TITLE);
  }, 60_000);

  it("a copied page keeps its typed answer and visible comment, drawn into the page", async () => {
    const out = await redactPdf(await contract(), {
      rects: [BOX],
      dpi: 72,
      onlyMarkedPages: true,
    });
    const texts = await pageTexts(out.bytes);
    expect(texts[2]).toContain(FIELD_VALUE);
    expect(texts[2]).toContain(STAMP);
    const doc = await PDFDocument.load(out.bytes);
    expect(doc.getForm().getFields()).toEqual([]);
  }, 60_000);

  it("nothing hidden survives: the secret, the comment, the field value, the author, the attachment", async () => {
    const out = await redactPdf(await contract(), {
      rects: [BOX],
      dpi: 72,
      onlyMarkedPages: true,
    });
    // Page text is drawn as glyph codes, which no string scan reads: the
    // secret line is checked through pdf.js below instead.
    // FIELD_VALUE: the answer is drawn (above), but it is no longer a value
    // in the file — no string holds it.
    for (const needle of [
      COMMENT,
      FIELD_VALUE,
      AUTHOR,
      ATTACHED,
      ...Object.values(HIDDEN),
    ])
      expect(await occurrences(out.bytes, needle), needle).toBe(0);
    expect((await pageTexts(out.bytes)).join(" ")).not.toContain(SECRET);
  }, 60_000);

  it("control: without the option every page is a picture, as before", async () => {
    const out = await redactPdf(await contract(), { rects: [BOX], dpi: 72 });
    expect(out.flattenedPages).toEqual([1, 2, 3]);
    expect(await pageTexts(out.bytes)).toEqual(["", "", ""]);
    expect(out.notDrawn ?? []).toEqual([]);
  }, 60_000);

  /*
   * Verifier finding (lane w3, 2026-11-29): what could not be drawn into a
   * page without a box (a field with no look, a sticky note with no look)
   * was removed with /AcroForm and /Annots and the reader was told nothing,
   * while Flatten PDF names each one. The result now lists them, read from
   * what is actually left on the copied pages when they are dropped.
   */
  it("what can't be drawn into a page without a box is named, not silently removed", async () => {
    const doc = await PDFDocument.load(await contract());
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const form = doc.getForm();
    // On page 1 (copied) and page 2 (boxed): an Arabic answer that must be
    // drawn afresh (/NeedAppearances), which no shipped face draws.
    for (const [name, at] of [
      ["unseen", 0],
      ["boxed", 1],
    ] as const) {
      const field = form.createTextField(name);
      field.addToPage(doc.getPage(at), {
        x: 56,
        y: 300,
        width: 200,
        height: 22,
      });
      field.updateAppearances(font);
      field.acroField.dict.set(PDFName.of("V"), PDFHexString.fromText("مرحبا"));
      form.markFieldAsClean(field.ref);
    }
    form.acroForm.dict.set(PDFName.of("NeedAppearances"), PDFBool.True);
    const input = await doc.save({ updateFieldAppearances: false });
    const out = await redactPdf(input, {
      rects: [BOX],
      dpi: 72,
      onlyMarkedPages: true,
    });
    // The contract's sticky note on page 3 has no look either. Page 2 is a
    // picture, so nothing on it is listed.
    expect(out.notDrawn).toEqual([
      "the field “unseen” on page 1",
      "a sticky note on page 3",
    ]);
    // Positive control: the listed things are really gone from the download.
    const saved = await PDFDocument.load(out.bytes);
    expect(saved.getForm().getFields()).toEqual([]);
    for (const i of [0, 2]) expect(parts(saved, i).annots).toBe(0);
  }, 60_000);
});
