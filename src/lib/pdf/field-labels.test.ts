// @native-canvas
import { describe, expect, it } from "vitest";
import { PDFDocument, PDFHexString, PDFName, StandardFonts } from "pdf-lib";
import { inspectFormFields } from "./forms";
import {
  labelsNear,
  lastPart,
  rowLabels,
  type PrintedText,
} from "./field-labels";
import { readFieldPlaces } from "./field-places";

/**
 * What a row of Fill Forms is called (finding forms-3, 2026-12-28). It was
 * the name stored in the file, cut to one line, so on a form made by Adobe
 * LiveCycle every row read "topmostSubform[0].Page1[0].f1…" and nobody could
 * tell the first name from the postcode.
 */
const legacy = () => import("pdfjs-dist/legacy/build/pdf.mjs");

const text = (str: string, x: number, y: number, width = 60): PrintedText => ({
  str,
  x,
  y,
  width,
  size: 10,
});
const box = (
  name: string,
  kind: "text" | "checkbox" | "radio",
  x: number,
  y: number,
  width = 200,
  height = 20,
) => ({ name, kind, x, y, width, height });

describe("the label printed beside a box", () => {
  it("takes the words on the left of a text box, or right above it", () => {
    const labels = labelsNear(
      [box("a", "text", 120, 500), box("b", "text", 120, 440)],
      [text("Full name:", 50, 505), text("Home address", 120, 464)],
    );
    expect(labels).toEqual({ a: "Full name", b: "Home address" });
  });

  it("takes the words on the right of a tick box", () => {
    const labels = labelsNear(
      [
        box("yes", "checkbox", 50, 500, 12, 12),
        box("no", "checkbox", 140, 500, 12, 12),
      ],
      [text("Married", 66, 502, 40), text("Single", 156, 502, 40)],
    );
    expect(labels).toEqual({ yes: "Married", no: "Single" });
  });

  it("takes the words on the left of a tick box when those are the near ones", () => {
    const labels = labelsNear(
      [
        box("yes", "checkbox", 80, 500, 12, 12),
        box("no", "checkbox", 160, 500, 12, 12),
      ],
      [text("Married", 36, 502, 40), text("Single", 116, 502, 40)],
    );
    expect(labels).toEqual({ yes: "Married", no: "Single" });
  });

  it("says nothing when the words are as near to one side as to the other", () => {
    const labels = labelsNear(
      [box("a", "checkbox", 100, 500, 12, 12)],
      [text("Yes", 70, 502, 20), text("No", 122, 502, 20)],
    );
    expect(labels).toEqual({});
  });

  it("gives one label to one box, the nearest", () => {
    const labels = labelsNear(
      [box("day", "text", 120, 500, 30), box("month", "text", 160, 500, 30)],
      [text("Date of birth", 50, 505, 64)],
    );
    expect(labels).toEqual({ day: "Date of birth" });
  });

  it("words between a box on their line and a box under them name the one on their line", () => {
    const labels = labelsNear(
      [box("beside", "text", 120, 500), box("under", "text", 50, 480)],
      [text("Employer", 50, 505)],
    );
    expect(labels).toEqual({ beside: "Employer" });
  });

  it("never reads across another box, or takes a label far away", () => {
    const labels = labelsNear(
      [box("far", "text", 400, 500, 100), box("alone", "text", 50, 300)],
      [text("Name", 50, 505, 30), text("Part II", 50, 380, 30)],
    );
    expect(labels).toEqual({});
  });

  it("a caption printed under a line is not the name of the next line", () => {
    // Court and tax forms print the words under the line. Every row was one
    // off: the box for the street was called "Full name".
    const labels = labelsNear(
      [box("a", "text", 60, 550), box("b", "text", 60, 512)],
      [text("Full name", 60, 540, 45), text("Street address", 60, 502, 60)],
    );
    expect(labels).toEqual({});
    // Two lines of it, too.
    expect(
      labelsNear(
        [box("a", "text", 60, 550), box("b", "text", 60, 496)],
        [text("Full name of the", 60, 540, 80), text("applicant", 60, 528, 45)],
      ),
    ).toEqual({});
  });

  it("a label over its box stays its name when another box is close above", () => {
    const labels = labelsNear(
      [box("a", "text", 60, 550), box("b", "text", 60, 512)],
      [text("Full name", 60, 573, 45), text("Street address", 60, 535, 60)],
    );
    expect(labels).toEqual({ a: "Full name", b: "Street address" });
  });

  it("a unit printed after a box is not the name of the box after it", () => {
    const boxes = [
      box("weight", "text", 110, 500, 60),
      box("height", "text", 230, 500, 60),
    ];
    const weight = text("Weight:", 70, 505, 36);
    expect(labelsNear(boxes, [weight, text("kg", 174, 505, 10)])).toEqual({
      weight: "Weight",
    });
    // A colon says which box the words are for, however the line is spaced.
    expect(labelsNear(boxes, [weight, text("Height:", 174, 505, 34)])).toEqual({
      weight: "Weight",
      height: "Height",
    });
    // Words well clear of the first box are the second one's.
    expect(labelsNear(boxes, [weight, text("Height", 182, 505, 24)])).toEqual({
      weight: "Weight",
      height: "Height",
    });
  });

  it("joins the lines of a label printed above its box", () => {
    const labels = labelsNear(
      [box("a", "text", 50, 500)],
      [
        text("Home address (number", 50, 536, 110),
        text("and street)", 50, 524, 50),
      ],
    );
    expect(labels).toEqual({ a: "Home address (number and street)" });
  });
});

describe("what a row is called", () => {
  const f = (name: string, label?: string) => ({ name, label });

  it("the form's own words first, then the page's, then the end of the name", () => {
    expect(
      rowLabels(
        [
          f("top[0].Page1[0].f1_01[0]", "Last name"),
          f("top[0].Page1[0].f1_02[0]"),
          f("top[0].Page1[0].f1_03[0]"),
        ],
        { "top[0].Page1[0].f1_02[0]": "Email" },
      ),
    ).toEqual({
      "top[0].Page1[0].f1_01[0]": "Last name",
      "top[0].Page1[0].f1_02[0]": "Email",
      "top[0].Page1[0].f1_03[0]": "f1_03",
    });
  });

  it("two rows are never called the same", () => {
    const labels = rowLabels(
      [
        f("a.date", "Date"),
        f("b.when", "Date"),
        f("x.city"),
        f("y.city"),
        f("p.one", "Sum"),
        f("q.one", "Sum"),
      ],
      {},
    );
    expect(labels).toEqual({
      "a.date": "Date (date)",
      "b.when": "Date (when)",
      "x.city": "x.city",
      "y.city": "y.city",
      "p.one": "Sum (p.one)",
      "q.one": "Sum (q.one)",
    });
    expect(new Set(Object.values(labels)).size).toBe(6);
  });

  it("reads the last part of a name", () => {
    expect(lastPart("topmostSubform[0].Page1[0].f1_01[0]")).toBe("f1_01");
    expect(lastPart("Employee number")).toBe("Employee number");
    expect(lastPart("odd.")).toBe("odd.");
  });
});

async function form(rotate = 0) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([400, 500]);
  if (rotate) page.setRotation({ type: "degrees" as never, angle: rotate });
  page.drawText("Full name:", { x: 40, y: 426, size: 10, font });
  const pdf = doc.getForm();
  const a = pdf.createTextField("top[0].f1_01[0]");
  a.addToPage(page, { x: 110, y: 420, width: 200, height: 20 });
  const b = pdf.createTextField("top[0].f1_02[0]");
  b.acroField.dict.set(
    PDFName.of("TU"),
    PDFHexString.fromText("Social security number"),
  );
  b.addToPage(page, { x: 110, y: 380, width: 200, height: 20 });
  const second = doc.addPage([300, 300]);
  const c = pdf.createCheckBox("top[0].c1_03[0]");
  c.addToPage(second, { x: 30, y: 200, width: 14, height: 14 });
  second.drawText("I am married", { x: 50, y: 203, size: 10, font });
  return doc.save();
}

describe("from a real file", () => {
  it("the words the form holds for a field are read with it", async () => {
    const { fields } = await inspectFormFields(await form());
    expect(fields.map((x) => x.label)).toEqual([
      undefined,
      "Social security number",
      undefined,
    ]);
  });

  it("each box has its page and place, and the words printed beside it", async () => {
    const read = await readFieldPlaces(await form(), { loadReader: legacy });
    expect(read.sizes).toEqual([
      { width: 400, height: 500 },
      { width: 300, height: 300 },
    ]);
    expect(read.fields.map((x) => [x.name, x.places[0]!.page])).toEqual([
      ["top[0].f1_01[0]", 1],
      ["top[0].f1_02[0]", 1],
      ["top[0].c1_03[0]", 2],
    ]);
    expect(await read.printed()).toEqual({
      "top[0].f1_01[0]": "Full name",
      "top[0].c1_03[0]": "I am married",
    });
  });

  it("words the reader sees turned are not taken for a label", async () => {
    const read = await readFieldPlaces(await form(90), { loadReader: legacy });
    expect(await read.printed()).toEqual({
      "top[0].c1_03[0]": "I am married",
    });
  });
});
