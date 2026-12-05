// @native-canvas
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFStream,
  degrees,
} from "pdf-lib";
import { describe, expect, it } from "vitest";
import { renderPdfPages, type RenderedPage } from "@/tests/pdf-render";
import { createFormFields } from "./create-forms";
import { embedDrawingFont } from "./unicode-font";

/**
 * Review findings 1 and 8 (lane w3, 2026-11-29): moving or resizing a field
 * the PDF already had (audit create-forms#6) wrote a new /Rect and kept the
 * old appearance. A reader fits the appearance's /BBox to the /Rect, so a
 * filled answer in a box made twice as wide was drawn twice as wide. Now a
 * field whose box changes size (or turns with a new page) is redrawn for its
 * new box, and one whose answer no shipped font can draw is refused in words
 * rather than shipped stretched.
 *
 * Read from the SAVED file: each widget's /AP /N /BBox against its /Rect, and
 * pdf.js's render of the page, where a stretched answer is wider than the
 * same answer in the input.
 */

const RENDER = { standardFonts: true } as const;
const PAGE = { width: 600, height: 800 };
const BOX = { x: 72, y: 700, width: 200, height: 24 };

/** A one-page form with a text field `name` already holding `value`. */
async function filledForm(
  value: string,
  options: { rotate?: number; secondPage?: number; y?: number } = {},
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([PAGE.width, PAGE.height]);
  if (options.secondPage !== undefined)
    doc
      .addPage([PAGE.width, PAGE.height])
      .setRotation(degrees(options.secondPage));
  const form = doc.getForm();
  const field = form.createTextField("name");
  field.addToPage(page, { ...BOX, y: options.y ?? BOX.y, borderWidth: 0 });
  field.setText(value);
  // A fixed size, so the answer's ink is a property of the font, not of the
  // box (an auto-sized answer grows with a taller box, legitimately).
  field.setFontSize(12);
  field.updateAppearances(await embedDrawingFont(doc, [value]));
  return doc.save({ updateFieldAppearances: false });
}

/** The first widget's /Rect size and its normal appearance's /BBox size. */
async function boxes(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  const widget = doc.getForm().getTextField("name").acroField.getWidgets()[0]!;
  const rect = widget.getRectangle();
  const ap = widget.dict.lookup(PDFName.of("AP"), PDFDict);
  const normal = ap.lookup(PDFName.of("N"));
  expect(normal).toBeInstanceOf(PDFStream);
  const bbox = (normal as PDFStream).dict
    .lookup(PDFName.of("BBox"), PDFArray)
    .asArray()
    .map((n) => (n as PDFNumber).asNumber());
  return {
    rect: { width: rect.width, height: rect.height },
    bbox: { width: bbox[2]! - bbox[0]!, height: bbox[3]! - bbox[1]! },
  };
}

/** Every widget's /Rect size, /AP /N /BBox size and /MK /R, in /Kids order. */
async function widgetBoxes(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  const widgets = doc.getForm().getTextField("name").acroField.getWidgets();
  expect(widgets.length).toBeGreaterThan(1);
  return widgets.map((widget) => {
    const rect = widget.getRectangle();
    const normal = widget.dict
      .lookup(PDFName.of("AP"), PDFDict)
      .lookup(PDFName.of("N"), PDFStream);
    const bbox = normal.dict
      .lookup(PDFName.of("BBox"), PDFArray)
      .asArray()
      .map((n) => (n as PDFNumber).asNumber());
    const mk = widget.dict.lookup(PDFName.of("MK"));
    const r = mk instanceof PDFDict ? mk.lookup(PDFName.of("R")) : undefined;
    return {
      rect: { width: rect.width, height: rect.height },
      bbox: { width: bbox[2]! - bbox[0]!, height: bbox[3]! - bbox[1]! },
      turn: r instanceof PDFNumber ? r.asNumber() : 0,
    };
  });
}

/** Columns that hold dark ink anywhere on the page: the answer's width. */
function inkWidth(page: RenderedPage): number {
  let min = Infinity;
  let max = -1;
  for (let y = 0; y < page.height; y++)
    for (let x = 0; x < page.width; x++) {
      const i = (y * page.width + x) * 4;
      if (page.data[i]! < 110 && page.data[i + 1]! < 110) {
        min = Math.min(min, x);
        max = Math.max(max, x);
      }
    }
  return max < 0 ? 0 : max - min + 1;
}

const widen = { page: 1, x: 72, y: 76, width: 400, height: 24 };

describe("a moved or resized existing field is redrawn for its new box", () => {
  it("fixture health: the input's appearance fits its box and has ink", async () => {
    const input = await filledForm("Ada Lovelace");
    const { rect, bbox } = await boxes(input);
    expect(bbox.width).toBeCloseTo(rect.width, 0);
    const [page] = await renderPdfPages(input, 800, RENDER);
    expect(inkWidth(page!)).toBeGreaterThan(40);
  });

  it("made twice as wide: the appearance is the new box, the answer is not stretched", async () => {
    const input = await filledForm("Ada Lovelace");
    const out = await createFormFields(
      input,
      [],
      [{ name: "name", move: widen }],
    );
    const { rect, bbox } = await boxes(out.bytes);
    expect(rect.width).toBeCloseTo(400, 0);
    expect(bbox.width).toBeCloseTo(rect.width, 0);
    expect(bbox.height).toBeCloseTo(rect.height, 0);
    const [before] = await renderPdfPages(input, 800, RENDER);
    const [after] = await renderPdfPages(out.bytes, 800, RENDER);
    const was = inkWidth(before!);
    // Stretched, it came out about twice as wide (review: x=74..178 became
    // 74..283). Redrawn at the same font size it is the same width.
    expect(Math.abs(inkWidth(after!) - was)).toBeLessThan(was * 0.15);
  });

  it("an answer in Bengali is redrawn with the face that draws it", async () => {
    const input = await filledForm("ঢাকা শহর");
    const out = await createFormFields(
      input,
      [],
      [{ name: "name", move: widen }],
    );
    const { rect, bbox } = await boxes(out.bytes);
    expect(bbox.width).toBeCloseTo(rect.width, 0);
    const [before] = await renderPdfPages(input, 800, RENDER);
    const [after] = await renderPdfPages(out.bytes, 800, RENDER);
    const was = inkWidth(before!);
    expect(was).toBeGreaterThan(20);
    expect(Math.abs(inkWidth(after!) - was)).toBeLessThan(was * 0.15);
  });

  it("moved onto a page turned 90°: the appearance turns with it", async () => {
    const input = await filledForm("Ada Lovelace", { secondPage: 90 });
    const out = await createFormFields(
      input,
      [],
      [
        {
          name: "name",
          move: { page: 2, x: 72, y: 72, width: 200, height: 24 },
        },
      ],
    );
    const { rect, bbox } = await boxes(out.bytes);
    // On a page turned 90° the box is stored turned (its /Rect is tall), and
    // the appearance is that box, its text turned inside it, as pdf-lib draws
    // a new field there. The kept one was 201 wide, squeezed into 25.
    expect(rect.height).toBeGreaterThan(rect.width);
    expect(bbox.width).toBeCloseTo(rect.width, 0);
    expect(bbox.height).toBeCloseTo(rect.height, 0);
    // As shown, the answer reads across the page at its own width: unturned,
    // it would run down the page; kept, it was smeared along it.
    const [before] = await renderPdfPages(input, 800, RENDER);
    const [, after] = await renderPdfPages(out.bytes, 800, RENDER);
    const was = inkWidth(before!);
    expect(Math.abs(inkWidth(after!) - was)).toBeLessThan(was * 0.15);
  });

  it("control: a move that keeps the size keeps the appearance it had", async () => {
    const input = await filledForm("ঢাকা শহর");
    const original = await PDFDocument.load(input);
    const stream = (doc: PDFDocument) =>
      doc
        .getForm()
        .getTextField("name")
        .acroField.getWidgets()[0]!
        .dict.lookup(PDFName.of("AP"), PDFDict)
        .lookup(PDFName.of("N"), PDFStream)
        .getContents();
    const out = await createFormFields(
      input,
      [],
      [{ name: "name", move: { ...widen, width: 200 } }],
    );
    expect(Buffer.from(stream(await PDFDocument.load(out.bytes)))).toEqual(
      Buffer.from(stream(original)),
    );
  });

  it("copied onto a page turned 90°: the copy turns with its page", async () => {
    // Verifier finding (lane w3, 2026-11-29): the copy took a new, turned
    // /Rect but kept the original's look and its /MK /R 0, so on page 2 the
    // answer was squeezed sideways (ink 47 px wide, against 72 in the input).
    // Low on page 1, so the same place fits on the turned page 2 (800 x 600).
    const input = await filledForm("Ada Lovelace", { secondPage: 90, y: 300 });
    const out = await createFormFields(
      input,
      [],
      [{ name: "name", copyTo: [2] }],
    );
    const [original, copy] = await widgetBoxes(out.bytes);
    expect(copy!.rect.height).toBeGreaterThan(copy!.rect.width);
    expect(copy!.bbox.width).toBeCloseTo(copy!.rect.width, 0);
    expect(copy!.bbox.height).toBeCloseTo(copy!.rect.height, 0);
    expect(copy!.turn).toBe(90);
    expect(original!.bbox.width).toBeCloseTo(original!.rect.width, 0);
    expect(original!.turn).toBe(0);
    const [before] = await renderPdfPages(input, 800, RENDER);
    const [first, second] = await renderPdfPages(out.bytes, 800, RENDER);
    const was = inkWidth(before!);
    expect(Math.abs(inkWidth(first!) - was)).toBeLessThan(was * 0.15);
    expect(Math.abs(inkWidth(second!) - was)).toBeLessThan(was * 0.15);
  });

  it("resized and copied onto a turned page in one run: both widgets keep their answer", async () => {
    // Verifier finding: the copy SHARED the original's /AP dict, so redrawing
    // the turned copy overwrote the original's look too, and page 1 showed no
    // answer at all.
    const input = await filledForm("Ada Lovelace", { secondPage: 90 });
    const out = await createFormFields(
      input,
      [],
      [
        {
          name: "name",
          move: { page: 1, x: 72, y: 76, width: 300, height: 24 },
          copyTo: [2],
        },
      ],
    );
    const [original, copy] = await widgetBoxes(out.bytes);
    expect(original!.rect.width).toBeCloseTo(300, 0);
    expect(original!.bbox.width).toBeCloseTo(original!.rect.width, 0);
    expect(original!.bbox.height).toBeCloseTo(original!.rect.height, 0);
    expect(copy!.rect.height).toBeGreaterThan(copy!.rect.width);
    expect(copy!.bbox.width).toBeCloseTo(copy!.rect.width, 0);
    expect(copy!.bbox.height).toBeCloseTo(copy!.rect.height, 0);
    const [before] = await renderPdfPages(input, 800, RENDER);
    const [first, second] = await renderPdfPages(out.bytes, 800, RENDER);
    const was = inkWidth(before!);
    expect(Math.abs(inkWidth(first!) - was)).toBeLessThan(was * 0.15);
    expect(Math.abs(inkWidth(second!) - was)).toBeLessThan(was * 0.15);
  });

  it("control: a copy onto a page turned the same way keeps the look it came with", async () => {
    const input = await filledForm("ঢাকা শহর", { secondPage: 0 });
    const out = await createFormFields(
      input,
      [],
      [{ name: "name", copyTo: [2] }],
    );
    const doc = await PDFDocument.load(out.bytes);
    const [a, b] = doc
      .getForm()
      .getTextField("name")
      .acroField.getWidgets()
      .map((w) =>
        Buffer.from(
          w.dict
            .lookup(PDFName.of("AP"), PDFDict)
            .lookup(PDFName.of("N"), PDFStream)
            .getContents(),
        ),
      );
    expect(b).toEqual(a);
    const [, second] = await renderPdfPages(out.bytes, 800, RENDER);
    expect(inkWidth(second!)).toBeGreaterThan(20);
  });

  it("an answer no shipped font can draw is refused in words, not stretched", async () => {
    const doc = await PDFDocument.load(await filledForm("x"));
    // Arabic in /V with a stored (blank) look: what a server filler leaves.
    doc.getForm().getTextField("name").setText("مرحبا");
    const input = await doc.save({ updateFieldAppearances: false });
    await expect(
      createFormFields(input, [], [{ name: "name", move: widen }]),
    ).rejects.toThrow(/“name”.*Arabic.*Keep its old size/s);
  });
});
