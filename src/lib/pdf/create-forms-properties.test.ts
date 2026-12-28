// @native-canvas
import {
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFString,
} from "pdf-lib";
import { describe, expect, it } from "vitest";
import { createFormFields, type NewFormField } from "./create-forms";
import { propertyProblems } from "./field-properties-apply";
import {
  DATE_PATTERNS,
  FIELD_ALIGNMENTS,
  formatScripts,
  matchesDatePattern,
  quaddingOf,
} from "./field-properties";
import { PDFJS_DOCUMENT_DEFAULTS } from "./wasm-assets";

/**
 * Audit create-forms#5 (2026-11-06, re-measured 2026-11-29): every new field
 * came in one style — a name, a default, a max length, multiline. Now each
 * can be required or read-only, carry a tooltip, a font size or auto, an
 * alignment, comb boxes, and a date or number format.
 *
 * Read twice from the SAVED file: pdf-lib's view of the raw entries (Ff
 * bits, /TU, /DA, /Q, /MaxLen, /AA), and pdf.js's — what a reader that
 * opens the download is told (required, readOnly, comb, alternativeText,
 * textAlignment, the font size it would draw at, the format actions).
 */

const PAGE = [612, 792] as const;
const at = (i: number) => ({
  page: 1,
  x: 60,
  y: 700 - i * 60,
  width: 240,
  height: 24,
});

async function blank(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([...PAGE]);
  return doc.save();
}

/** pdf.js's annotations and field objects for page 1, by field name. */
async function readerView(bytes: Uint8Array) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useWorkerFetch: false,
    disableFontFace: true,
    ...PDFJS_DOCUMENT_DEFAULTS,
  });
  try {
    const doc = await task.promise;
    const annots = (await (await doc.getPage(1)).getAnnotations()) as Record<
      string,
      unknown
    >[];
    const objects = ((await doc.getFieldObjects()) ?? {}) as Record<
      string,
      Record<string, unknown>[]
    >;
    const byName = new Map<string, Record<string, unknown>>();
    for (const a of annots) byName.set(a.fieldName as string, a);
    return { byName, objects };
  } finally {
    await task.destroy();
  }
}

/** The text of a /TU or /JS entry, whichever string type was written. */
function text(value: unknown): string | undefined {
  if (value instanceof PDFHexString || value instanceof PDFString)
    return value.decodeText();
  return undefined;
}

const FF = { readOnly: 1, required: 2, comb: 1 << 24 };

describe("per-field properties (audit create-forms#5)", () => {
  const specs: NewFormField[] = [
    {
      type: "text",
      name: "id_number",
      ...at(0),
      required: true,
      tooltip: "Your 6-digit ID",
      maxLength: 6,
      comb: true,
      fontSize: 14,
      alignment: "center",
    },
    {
      type: "text",
      name: "birth_date",
      ...at(1),
      format: { kind: "date", pattern: "dd/mm/yyyy" },
      fontSize: 0,
    },
    {
      type: "text",
      name: "amount",
      ...at(2),
      format: { kind: "number", decimals: 2 },
      alignment: "right",
      readOnly: true,
      defaultValue: "12.50",
    },
    {
      type: "dropdown",
      name: "country",
      ...at(3),
      options: ["UK", "BD"],
      required: true,
      fontSize: 10,
    },
    {
      type: "checkbox",
      name: "agree",
      ...at(4),
      width: 16,
      height: 16,
      required: true,
      tooltip: "Tick to agree",
    },
  ];

  it("writes each property into the saved field, as pdf-lib decodes it", async () => {
    const out = await createFormFields(await blank(), specs);
    const doc = await PDFDocument.load(out.bytes);
    const form = doc.getForm();
    const dict = (name: string) => form.getField(name).acroField.dict;
    const flags = (name: string) =>
      (
        dict(name).lookup(PDFName.of("Ff")) as PDFNumber | undefined
      )?.asNumber() ?? 0;

    // id_number: required, comb with MaxLen, /TU, 14 pt, centred.
    expect(flags("id_number") & FF.required).toBe(FF.required);
    expect(flags("id_number") & FF.readOnly).toBe(0);
    expect(flags("id_number") & FF.comb).toBe(FF.comb);
    expect(
      (dict("id_number").lookup(PDFName.of("MaxLen")) as PDFNumber).asNumber(),
    ).toBe(6);
    expect(text(dict("id_number").lookup(PDFName.of("TU")))).toBe(
      "Your 6-digit ID",
    );
    expect(
      form.getTextField("id_number").acroField.getDefaultAppearance(),
    ).toMatch(/\s14 Tf/);
    expect(
      (dict("id_number").lookup(PDFName.of("Q")) as PDFNumber).asNumber(),
    ).toBe(1);

    // birth_date: auto size is recorded as 0, and the date format's scripts.
    expect(
      form.getTextField("birth_date").acroField.getDefaultAppearance(),
    ).toMatch(/\s0 Tf/);
    const aa = dict("birth_date").lookup(PDFName.of("AA"), PDFDict);
    const js = (key: string) =>
      text(aa.lookup(PDFName.of(key), PDFDict).lookup(PDFName.of("JS")));
    expect(js("F")).toBe('AFDate_FormatEx("dd/mm/yyyy");');
    expect(js("K")).toBe('AFDate_KeystrokeEx("dd/mm/yyyy");');

    // amount: read-only, right-aligned, number format, default kept.
    expect(flags("amount") & FF.readOnly).toBe(FF.readOnly);
    expect(
      (dict("amount").lookup(PDFName.of("Q")) as PDFNumber).asNumber(),
    ).toBe(2);
    const numAa = dict("amount").lookup(PDFName.of("AA"), PDFDict);
    expect(
      text(numAa.lookup(PDFName.of("F"), PDFDict).lookup(PDFName.of("JS"))),
    ).toMatch(/^AFNumber_Format\(2,/);
    expect(form.getTextField("amount").getText()).toBe("12.50");

    // country: required dropdown at 10 pt; agree: required checkbox with /TU.
    expect(flags("country") & FF.required).toBe(FF.required);
    expect(
      form.getDropdown("country").acroField.getDefaultAppearance(),
    ).toMatch(/\s10 Tf/);
    expect(flags("agree") & FF.required).toBe(FF.required);
    expect(text(dict("agree").lookup(PDFName.of("TU")))).toBe("Tick to agree");
  });

  it("a reader opening the download sees the same properties (pdf.js)", async () => {
    const out = await createFormFields(await blank(), specs);
    const { byName, objects } = await readerView(out.bytes);
    const id = byName.get("id_number")!;
    expect(id).toMatchObject({
      required: true,
      readOnly: false,
      comb: true,
      maxLen: 6,
      textAlignment: 1,
      alternativeText: "Your 6-digit ID",
    });
    expect((id.defaultAppearanceData as { fontSize: number }).fontSize).toBe(
      14,
    );
    expect(byName.get("amount")).toMatchObject({
      readOnly: true,
      textAlignment: 2,
    });
    expect(byName.get("agree")).toMatchObject({
      required: true,
      alternativeText: "Tick to agree",
    });
    const actions = objects["birth_date"]![0]!.actions as Record<
      string,
      string[]
    >;
    expect(actions.Format).toEqual(['AFDate_FormatEx("dd/mm/yyyy");']);
    expect(actions.Keystroke).toEqual(['AFDate_KeystrokeEx("dd/mm/yyyy");']);
  });

  it("control: a field with no properties set carries none of them", async () => {
    const out = await createFormFields(await blank(), [
      { type: "text", name: "plain", ...at(0) },
    ]);
    const doc = await PDFDocument.load(out.bytes);
    const d = doc.getForm().getField("plain").acroField.dict;
    expect(
      (d.lookup(PDFName.of("Ff")) as PDFNumber | undefined)?.asNumber() ?? 0,
    ).toBe(0);
    expect(d.get(PDFName.of("TU"))).toBeUndefined();
    expect(d.get(PDFName.of("AA"))).toBeUndefined();
    expect(d.get(PDFName.of("Q"))).toBeUndefined();
  });

  it("a size nobody touched is saved as automatic, like one set to Auto", async () => {
    // Audit wave 14, forms-1: the card shows an untouched size as "Auto (fit
    // the box)", and the file said "/Helvetica 78 Tf" for a notes box: the
    // size pdf-lib worked out for the EMPTY box. Every answer was then drawn
    // that large, and only its first words were left on the page.
    const notes = { ...at(1), y: 400, width: 380, height: 90 };
    const out = await createFormFields(await blank(), [
      { type: "text", name: "notes", ...notes, multiline: true },
      { type: "text", name: "line", ...at(0) },
      { type: "dropdown", name: "pick", ...at(2), options: ["A", "B"] },
      { type: "optionlist", name: "list", ...at(3), options: ["A", "B"] },
      // The controls: Auto picked by hand, and a size that WAS chosen.
      { type: "text", name: "auto", ...at(6), fontSize: 0 },
      { type: "text", name: "fixed", ...at(7), fontSize: 14 },
    ]);
    const { byName } = await readerView(out.bytes);
    const sizes = Object.fromEntries(
      [...byName].map(([name, a]) => [
        name,
        (a.defaultAppearanceData as { fontSize: number }).fontSize,
      ]),
    );
    expect(sizes).toEqual({
      notes: 0,
      line: 0,
      pick: 0,
      list: 0,
      auto: 0,
      fixed: 14,
    });
  });

  it("refuses combinations a reader cannot honour, in words", () => {
    // The engine refuses these too (createFormFields runs the same check).
    const problems = (spec: NewFormField) => propertyProblems(spec);
    expect(problems({ type: "text", name: "a", ...at(0), comb: true })).toEqual(
      ["Comb boxes need a max length: one box for each character."],
    );
    expect(
      problems({
        type: "text",
        name: "a",
        ...at(0),
        comb: true,
        maxLength: 4,
        multiline: true,
      }),
    ).toEqual(["Comb boxes can't be used with multiple lines."]);
    expect(
      problems({ type: "text", name: "a", ...at(0), fontSize: 3 }),
    ).toEqual(["Font size must be Auto, or from 6 to 72 pt."]);
    expect(
      problems({
        type: "text",
        name: "a",
        ...at(0),
        format: { kind: "number", decimals: 0 },
        defaultValue: "abc",
      }),
    ).toEqual(['Default text "abc" is not a number.']);
    expect(
      problems({
        type: "text",
        name: "a",
        ...at(0),
        format: { kind: "date", pattern: "yyyy-mm-dd" },
        defaultValue: "2026-02-30",
      }),
    ).toEqual(['Default text "2026-02-30" is not a date in yyyy-mm-dd.']);
  });

  it("the engine refuses them too, before writing anything (the composed chain)", async () => {
    await expect(
      createFormFields(await blank(), [
        { type: "text", name: "a", ...at(0), comb: true },
      ]),
    ).rejects.toThrow(/Comb boxes need a max length/);
  });

  it("the leaf's lists and builders agree with each other", () => {
    expect(FIELD_ALIGNMENTS.map((a) => quaddingOf(a.id))).toEqual([0, 1, 2]);
    for (const pattern of DATE_PATTERNS) {
      const { F, K } = formatScripts({ kind: "date", pattern });
      expect(F).toContain(pattern);
      expect(K).toContain(pattern);
    }
    expect(matchesDatePattern("31/12/2026", "dd/mm/yyyy")).toBe(true);
    expect(matchesDatePattern("12/31/2026", "dd/mm/yyyy")).toBe(false);
    expect(matchesDatePattern("12/31/2026", "mm/dd/yyyy")).toBe(true);
  });
});
