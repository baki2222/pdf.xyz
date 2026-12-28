// @vitest-environment node
import { describe, expect, it } from "vitest";
import { PDFDocument, PDFHexString, PDFName } from "pdf-lib";
import { exportEditedPdf, readEditorDocument } from "../editor-export";

/**
 * The page's picture no longer has the stored answers in it (2026-12-28,
 * `live-fields.native.test.ts`), so the control over a field is the one place
 * where its answer is seen. A list shows only what is among its options: an
 * answer of the visitor's own, a second choice, or a stored code in place of
 * the words would be seen as no answer at all.
 */

const LOOK = { x: 20, width: 100, height: 20 };

async function form(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  const f = doc.getForm();
  const own = f.createDropdown("own");
  own.setOptions(["Red", "Blue"]);
  own.enableEditing();
  own.select("Turquoise");
  own.addToPage(page, { ...LOOK, y: 250 });
  const many = f.createOptionList("many");
  many.setOptions(["Alpha", "Beta", "Gamma"]);
  many.enableMultiselect();
  many.select(["Alpha", "Gamma"]);
  many.addToPage(page, { ...LOOK, y: 180, height: 60 });
  const code = f.createDropdown("code");
  code.setOptions(["-"]);
  code.select("-");
  code.addToPage(page, { ...LOOK, y: 120 });
  const text = PDFHexString.fromText;
  code.acroField.setOptions([
    { value: text("BD"), display: text("Bangladesh") },
    { value: text("US"), display: text("United States") },
  ]);
  code.acroField.dict.set(PDFName.of("V"), text("US"));
  const plain = f.createDropdown("plain");
  plain.setOptions(["Leeds", "York"]);
  plain.select("York");
  plain.addToPage(page, { ...LOOK, y: 80 });
  const none = f.createDropdown("none");
  none.setOptions(["Leeds", "York"]);
  none.addToPage(page, { ...LOOK, y: 40 });
  return doc.save({ updateFieldAppearances: false });
}

describe("the answer of a list field", () => {
  it("is always one of the options its control offers, in the words of the page", async () => {
    const { fields } = await readEditorDocument(await form());
    const read = Object.fromEntries(
      fields.map((f) => [f.name, { value: f.value, options: f.options }]),
    );
    expect(read).toEqual({
      own: { value: "Turquoise", options: ["Turquoise", "Red", "Blue"] },
      many: {
        value: "Alpha, Gamma",
        options: ["Alpha, Gamma", "Alpha", "Beta", "Gamma"],
      },
      code: {
        value: "United States",
        options: ["Bangladesh", "United States"],
      },
      plain: { value: "York", options: ["Leeds", "York"] },
      none: { value: "", options: ["Leeds", "York"] },
    });
  });

  it("one that is not touched is saved as it was, beside one that is", async () => {
    const out = await exportEditedPdf(await form(), [], undefined, {
      fills: { plain: "Leeds" },
    });
    const saved = (await PDFDocument.load(out.bytes)).getForm();
    expect(saved.getDropdown("plain").getSelected()).toEqual(["Leeds"]);
    expect(saved.getDropdown("own").getSelected()).toEqual(["Turquoise"]);
    expect(saved.getOptionList("many").getSelected()).toEqual([
      "Alpha",
      "Gamma",
    ]);
    expect(saved.getDropdown("code").getSelected()).toEqual(["US"]);
  });
});
