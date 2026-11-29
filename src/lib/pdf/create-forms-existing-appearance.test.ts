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
  options: { rotate?: number; secondPage?: number } = {},
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([PAGE.width, PAGE.height]);
  if (options.secondPage !== undefined)
    doc
      .addPage([PAGE.width, PAGE.height])
      .setRotation(degrees(options.secondPage));
  const form = doc.getForm();
  const field = form.createTextField("name");
  field.addToPage(page, { ...BOX, borderWidth: 0 });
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
