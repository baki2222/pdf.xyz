import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  type PDFObject,
} from "pdf-lib";
import { describe, expect, it } from "vitest";
import { createFormFields, readFormContext } from "./create-forms";
import { listExistingFields, validateFieldEdits } from "./existing-fields";
import { applyFormValues, inspectFormFields } from "./forms";

/**
 * Audit create-forms#6 (2026-11-06, re-measured 2026-11-29): the fields a
 * PDF already had could not be fixed — only counted, their names reserved.
 * Now they are listed, and each can be renamed, moved, resized, deleted, or
 * copied onto other pages.
 *
 * Read from the SAVED file: the field tree, each widget's /Rect and /P, and
 * every page's /Annots (no widget left on a page whose field is gone, none
 * missing from the page it says it is on). Then Fill Forms opens the result
 * and fills a copied field.
 */

async function threeFieldForm(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 3; i++) doc.addPage([612, 792]);
  const form = doc.getForm();
  const page = doc.getPage(0);
  form
    .createTextField("name")
    .addToPage(page, { x: 72, y: 700, width: 200, height: 24 });
  form
    .createTextField("phone")
    .addToPage(page, { x: 72, y: 650, width: 200, height: 24 });
  form
    .createCheckBox("agree")
    .addToPage(page, { x: 72, y: 600, width: 16, height: 16 });
  return doc.save();
}

/**
 * Every widget annotation listed on each page, by its field's name — and
 * "dangling" for an entry that points at nothing. CHANGED 2026-11-29: this
 * skipped such entries, and so passed while pdf-lib's `removeField` left
 * the deleted field's widget reference on its page; the e2e reading the
 * download counted it. An orphan must be COUNTED to be caught.
 */
function widgetsByPage(doc: PDFDocument): string[][] {
  return doc.getPages().map((page) => {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) return [];
    return annots.asArray().flatMap((ref) => {
      const dict = doc.context.lookup(ref);
      if (!(dict instanceof PDFDict)) return ["dangling"];
      if (dict.lookup(PDFName.of("Subtype")) !== PDFName.of("Widget"))
        return [];
      let node: PDFObject | undefined = dict;
      while (node instanceof PDFDict && !node.get(PDFName.of("T")))
        node = node.lookup(PDFName.of("Parent"));
      const t = node instanceof PDFDict ? node.lookup(PDFName.of("T")) : null;
      return [
        t ? (t as unknown as { decodeText(): string }).decodeText() : "?",
      ];
    });
  });
}

describe("fields already in the PDF (audit create-forms#6)", () => {
  it("lists them with where each is drawn", async () => {
    const bytes = await threeFieldForm();
    const context = {
      ...(await readFormContext(bytes)),
      existingFields: await listExistingFields(bytes),
    };
    expect(context.existingFields.map((f) => [f.name, f.kind])).toEqual([
      ["name", "text"],
      ["phone", "text"],
      ["agree", "checkbox"],
    ]);
    // pdf-lib grows a widget by half its 1 pt border on each side.
    expect(context.existingFields[0]!.places).toEqual([
      { page: 1, x: 71.5, y: 699.5, width: 201, height: 25 },
    ]);
  });

  it("deletes one, moves and resizes one, copies one onto pages 2 and 3, renames one", async () => {
    const out = await createFormFields(
      await threeFieldForm(),
      [],
      [
        { name: "phone", delete: true },
        {
          name: "name",
          rename: "full_name",
          move: { page: 2, x: 100, y: 500, width: 300, height: 30 },
        },
        { name: "agree", copyTo: [2, 3] },
      ],
    );
    expect(out.fieldCount).toBe(0);
    expect(out.edited).toBe(3);
    const doc = await PDFDocument.load(out.bytes);
    const form = doc.getForm();
    // The field tree: phone is gone, name is full_name, agree has 3 widgets.
    expect(form.getFields().map((f) => f.getName())).toEqual([
      "full_name",
      "agree",
    ]);
    const moved = form.getTextField("full_name").acroField.getWidgets();
    expect(moved).toHaveLength(1);
    expect(moved[0]!.getRectangle()).toEqual({
      x: 100,
      y: 500,
      width: 300,
      height: 30,
    });
    expect(moved[0]!.dict.get(PDFName.of("P"))).toBe(doc.getPage(1).ref);
    const agree = form.getCheckBox("agree").acroField.getWidgets();
    expect(agree).toHaveLength(3);
    expect(agree.map((w) => w.dict.get(PDFName.of("P")))).toEqual(
      doc.getPages().map((p) => p.ref),
    );
    // Every page lists exactly the widgets on it — no orphan, none missing.
    expect(widgetsByPage(doc)).toEqual([
      ["agree"],
      ["full_name", "agree"],
      ["agree"],
    ]);
    // No object left over for the deleted field.
    const leftovers = doc.context
      .enumerateIndirectObjects()
      .filter(
        ([, o]) =>
          o instanceof PDFDict &&
          (
            o.lookup(PDFName.of("T")) as { decodeText?(): string } | undefined
          )?.decodeText?.() === "phone",
      );
    expect(leftovers).toEqual([]);
  });

  it("Fill Forms opens the result: ticking the copied box ticks it on every page", async () => {
    const out = await createFormFields(
      await threeFieldForm(),
      [],
      [{ name: "agree", copyTo: [2, 3] }],
    );
    const fields = await inspectFormFields(out.bytes);
    expect(fields.fields.map((f) => f.name)).toContain("agree");
    const filled = await applyFormValues(out.bytes, { agree: true });
    expect(filled.outcomes).toEqual([
      expect.objectContaining({ name: "agree", status: "applied" }),
    ]);
    const doc = await PDFDocument.load(filled.bytes);
    const states = doc
      .getForm()
      .getCheckBox("agree")
      .acroField.getWidgets()
      .map((w) => w.getOnValue() && w.dict.get(PDFName.of("AS"))?.toString());
    expect(states).toEqual(["/Yes", "/Yes", "/Yes"]);
  });

  it("refuses edits a reader could not follow, in words", async () => {
    const bytes = await threeFieldForm();
    const context = {
      ...(await readFormContext(bytes)),
      existingFields: await listExistingFields(bytes),
    };
    const problems = validateFieldEdits(
      context.existingFields,
      [
        { name: "name", rename: "phone" },
        {
          name: "agree",
          move: { page: 4, x: 0, y: 0, width: 10, height: 10 },
        },
        { name: "missing", delete: true },
      ],
      context.pageSizes,
    ).map((e) => e.message);
    expect(problems).toEqual([
      'A field named "phone" already exists — choose another name.',
      '"agree" would extend past page 4, or that page doesn\'t exist.',
      'There is no field named "missing" in this PDF.',
    ]);
  });

  it("control: with no edits the existing fields leave exactly as they came", async () => {
    const input = await threeFieldForm();
    const out = await createFormFields(input, [
      {
        type: "text",
        name: "extra",
        page: 1,
        x: 300,
        y: 100,
        width: 100,
        height: 20,
      },
    ]);
    const doc = await PDFDocument.load(out.bytes);
    expect(
      doc
        .getForm()
        .getFields()
        .map((f) => f.getName()),
    ).toEqual(["name", "phone", "agree", "extra"]);
    expect(out.edited).toBe(0);
    expect(widgetsByPage(doc)[0]).toEqual(["name", "phone", "agree", "extra"]);
  });
});
