// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PDFDocument,
  PDFName,
  PDFNumber,
  rgb,
  StandardFonts,
  TextAlignment,
  type PDFTextField,
} from "pdf-lib";
import * as lib from "pdf-lib";
import { readFileFields } from "@/lib/pdf/editor/fields";
import { repairFieldTree } from "@/lib/pdf/form-tree";
import { createStandardMeasure } from "@/lib/pdf/editor/text";
import { fillFileFields } from "@/lib/pdf/editor/fields";
import { FormFillLayer, type PlacedWidget } from "./form-fill-layer";

/**
 * The page's picture leaves out the answers that have a control over them
 * (editing-3), and a saved answer is drawn at the size, side and colour its
 * field states (forms-2). Between the two, the control is all that a person
 * sees before Apply, and it showed every answer in dark 12-point letters on
 * the left: a red answer on yellow was dark on blue, a long note stopped after
 * three lines, and on a phone the letters were three times the page's own
 * (seam of two lanes, 2026-12-28). What the control shows is held here to what
 * the file is given for the same field.
 */

afterEach(cleanup);

const BOX = { x: 40, y: 400, width: 200, height: 20, borderWidth: 1 };

type Make = (field: PDFTextField) => void;

async function layer(
  make: Make,
  {
    height = BOX.height,
    da = "0 g /Helv 0 Tf",
    look = {},
    scale = 1,
    hidden = 0,
  } = {},
) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([400, 600]);
  const field = doc.getForm().createTextField("answer");
  make(field);
  field.addToPage(page, { ...BOX, height, ...look });
  field.acroField.setDefaultAppearance(da);
  if (hidden)
    field.acroField
      .getWidgets()[0]!
      .dict.set(PDFName.of("F"), PDFNumber.of(hidden));
  const file = await doc.save({ updateFieldAppearances: false });
  const read = await PDFDocument.load(file);
  const [read0] = readFileFields(lib as never, read, repairFieldTree);
  const widgets: PlacedWidget[] = read0!.widgets.map((w, k) => ({
    key: String(k),
    field: read0!,
    look: w.look,
    rect: {
      x: w.rect.x0,
      y: 600 - w.rect.y1,
      width: w.rect.x1 - w.rect.x0,
      height: w.rect.y1 - w.rect.y0,
    },
  }));
  const standard = await createStandardMeasure();
  const onFill = vi.fn();
  render(
    <FormFillLayer
      widgets={widgets}
      fills={{}}
      scale={scale}
      widthOf={(face, text, size) => standard(face)(text, size)}
      onFill={onFill}
    />,
  );
  /** The size the same answer is written with, read from the saved look. */
  const written = async () => {
    const out = await PDFDocument.load(file);
    const face = await out.embedFont(StandardFonts.Helvetica);
    const text = field.getText() ?? "";
    fillFileFields(lib as never, out, { answer: text }, face, repairFieldTree);
    const w = out.getForm().getTextField("answer").acroField.getWidgets()[0]!;
    const stream = out.context.lookup(w.getAppearances()!.normal);
    const code = new TextDecoder("latin1").decode(
      lib
        .decodePDFRawStream(
          lib.PDFRawStream.of(
            (stream as lib.PDFRawStream).dict,
            (stream as lib.PDFRawStream).getContents(),
          ),
        )
        .decode(),
    );
    return Number([.../([\d.]+) Tf/g[Symbol.matchAll](code)].at(-1)![1]);
  };
  void font;
  return { control: screen.queryByLabelText("answer"), onFill, written };
}

const LONG = "The tenant has asked for the kitchen window to be repaired. ";

describe("the control over an answer the file already has", () => {
  it.each<[string, Make, object]>([
    ["a stated size", (f) => f.setText("Leeds"), { da: "0 g /Helv 8 Tf" }],
    ["one line, automatic", (f) => f.setText("Leeds"), {}],
    [
      "a line too long for its box, automatic",
      (f) => f.setText(LONG),
      { height: 30 },
    ],
    [
      "a short note, automatic",
      (f) => {
        f.enableMultiline();
        f.setText("Yes");
      },
      { height: 60 },
    ],
    [
      "a long note, automatic",
      (f) => {
        f.enableMultiline();
        f.setText(LONG.repeat(7).trim());
      },
      { height: 60 },
    ],
    [
      "one letter to a box, automatic",
      (f) => {
        f.setMaxLength(8);
        f.enableCombing();
        f.setText("12122026");
      },
      {},
    ],
  ])("%s: as large as the file is given it", async (_, make, options) => {
    const { control, written } = await layer(make, options);
    const size = await written();
    expect(size).toBeGreaterThanOrEqual(4);
    expect(parseFloat(control!.style.fontSize)).toBeCloseTo(size, 0);
  });

  it("the cases above are not one size", async () => {
    // Else a control that is always 12 would pass them.
    const note: Make = (f) => {
      f.enableMultiline();
      f.setText(LONG.repeat(7).trim());
    };
    const { written } = await layer(note, { height: 60 });
    expect(await written()).toBeLessThan(9);
  });

  it("is as small as the page is drawn, and readable while it is typed in", async () => {
    const { control } = await layer((f) => f.setText("Leeds"), {
      da: "0 g /Helv 10 Tf",
      scale: 0.3,
    });
    expect(parseFloat(control!.style.fontSize)).toBeCloseTo(3);
    fireEvent.focus(control!);
    expect(parseFloat(control!.style.fontSize)).toBeGreaterThanOrEqual(8);
    fireEvent.blur(control!);
    expect(parseFloat(control!.style.fontSize)).toBeCloseTo(3);
  });

  it("has the colours and the side of the file", async () => {
    const { control } = await layer(
      (f) => {
        f.setText("Overdue");
        f.setAlignment(TextAlignment.Right);
      },
      {
        da: "0.8 0 0 rg /Helv 11 Tf",
        look: { backgroundColor: rgb(1, 1, 0.6) },
      },
    );
    expect(control!.style.color).toBe("rgb(204, 0, 0)");
    expect(control!.style.backgroundColor).toBe("rgb(255, 255, 153)");
    expect(control!.style.textAlign).toBe("right");
  });

  it("without a colour of its own is black, on the left, and tinted", async () => {
    // pdf-lib gives a box that is asked for no colour a white one.
    const { control } = await layer((f) => f.setText("Paid"), { da: "" });
    expect(control!.style.color).toBe("rgb(0, 0, 0)");
    expect(control!.style.backgroundColor).toBe("rgb(232, 237, 250)");
    expect(control!.style.textAlign).toBe("");
  });

  it("spreads one letter to each box of a number, and takes no more than fit", async () => {
    const { control } = await layer((f) => {
      f.setMaxLength(8);
      f.enableCombing();
      f.setText("1212");
    });
    // 201 points for eight boxes; a digit at the size drawn is narrower.
    expect(control!.style.letterSpacing).toBe("calc(25.125px - 1ch)");
    expect(control!.getAttribute("maxlength")).toBe("8");
  });

  it("control: a plain line is not spread, and has no limit", async () => {
    const { control } = await layer((f) => f.setText("1212"));
    expect(control!.style.letterSpacing).toBe("");
    expect(control!.getAttribute("maxlength")).toBeNull();
  });

  it("covers nothing of a field that is not filled here: its answer is in the picture", async () => {
    await layer(
      (f) => {
        f.setText("REF-2231");
        f.enableReadOnly();
      },
      { look: { backgroundColor: rgb(1, 1, 0.6) } },
    );
    const outline = document.querySelector<HTMLElement>("[data-file-field]")!;
    expect(outline.tagName).toBe("SPAN");
    expect(outline.style.width).toBe("201px");
    expect(outline.style.backgroundColor).toBe("");
  });

  it.each([2, 32])(
    "is not there for a field that no reader shows (flag %i)",
    async (hidden) => {
      const { control } = await layer((f) => f.setText("Leeds"), { hidden });
      expect(control).toBeNull();
    },
  );
});
