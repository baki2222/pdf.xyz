import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  PDFBool,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFString,
  StandardFonts,
  decodePDFRawStream,
  type PDFFont,
  type PDFTextField,
} from "pdf-lib";
import { describe, expect, it } from "vitest";
import { MULTILINE_AUTO_SIZE } from "./auto-text";
import { createFormFields } from "./create-forms";
import { exportEditedPdf } from "./editor-export";
import type { FieldObject } from "./editor/model";
import { flattenPdf } from "./flatten";
import { applyFormValues } from "./forms";
import { DEFAULT_N_UP_OPTIONS, nUpPdf } from "./n-up";

/**
 * Wave 14, forms-2: a short answer in a box of several lines whose size is
 * automatic (0 in the /DA) was drawn as tall as the box, and that size was
 * then written over the 0, so a longer answer typed later showed two words.
 *
 * Every check reads the SAVED file: the operators of the drawing a reader
 * shows, and the /DA whoever fills the field next will follow. The
 * last check holds the list of tools to the source.
 */

const PAGE = { width: 500, height: 400 };
const BOX = { x: 40, y: 200, width: 400, height: 100 };
const LONG =
  "The lift is out of order until Friday, so please ring the bell twice and wait at the side door.";

interface Shape {
  size?: number | null;
  box?: Partial<typeof BOX>;
  make?: (field: PDFTextField) => void;
  finish?: (doc: PDFDocument, field: PDFTextField) => void;
}

/** One text field called "f", several lines and automatic unless told. */
async function form({
  size = 0,
  box = {},
  make = (f) => f.enableMultiline(),
  finish,
}: Shape = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([PAGE.width, PAGE.height]);
  const field = doc.getForm().createTextField("f");
  make(field);
  field.addToPage(page, { ...BOX, ...box, borderWidth: 1 });
  if (size === null) field.acroField.dict.delete(PDFName.of("DA"));
  else field.acroField.setDefaultAppearance(`/Helv ${size} Tf 0 g`);
  finish?.(doc, field);
  return doc.save({ updateFieldAppearances: false });
}

interface Line {
  text: string;
  size: number;
  x: number;
  y: number;
}

/** What each drawing in the file shows, line by line. */
async function drawings(bytes: Uint8Array): Promise<Line[][]> {
  const doc = await PDFDocument.load(bytes);
  return doc.context.enumerateIndirectObjects().flatMap(([, object]) => {
    if (!(object instanceof PDFRawStream)) return [];
    if (object.dict.lookup(PDFName.of("Subtype")) !== PDFName.of("Form"))
      return [];
    const ops = Buffer.from(decodePDFRawStream(object).decode()).toString(
      "latin1",
    );
    let size = 0;
    let [x, y] = [0, 0];
    const lines: Line[] = [];
    const TOKEN =
      /\/\S+\s+([\d.]+)\s+Tf|(\S+)\s+(\S+)\s+Tm\b|<([0-9A-Fa-f]*)>\s*Tj/g;
    for (const m of ops.matchAll(TOKEN)) {
      if (m[1] !== undefined) size = Number(m[1]);
      else if (m[2] !== undefined) [x, y] = [Number(m[2]), Number(m[3])];
      else if (m[4])
        lines.push({
          text: Buffer.from(m[4], "hex").toString("latin1"),
          size,
          x,
          y,
        });
    }
    return lines.length > 0 ? [lines] : [];
  });
}

/** The one drawing that shows `word`, wherever a tool has put it. */
async function drawingOf(bytes: Uint8Array, word: string): Promise<Line[]> {
  const found = (await drawings(bytes)).filter((lines) =>
    lines.some((line) => line.text.includes(word)),
  );
  expect(found.length, `drawings that show "${word}"`).toBeGreaterThan(0);
  return found.at(-1)!;
}

async function savedSize(bytes: Uint8Array, name = "f"): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  const da = doc.getForm().getTextField(name).acroField.getDefaultAppearance();
  return /([\d.]+)\s+Tf/.exec(da ?? "")?.[1] ?? "none";
}

const fill = async (bytes: Uint8Array, value: string, flatten = false) => {
  const out = await applyFormValues(bytes, { f: value }, { flatten });
  expect(out.outcomes).toEqual([
    { name: "f", type: "text", status: "applied" },
  ]);
  return out.bytes;
};

const helvetica = async (): Promise<PDFFont> =>
  (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);

/** All of `lines` inside a box, tails and line ends included. */
function expectInside(
  lines: Line[],
  font: PDFFont,
  box: { width: number; height: number },
) {
  for (const { text, size, x, y } of lines) {
    const tail =
      font.heightAtSize(size) - font.heightAtSize(size, { descender: false });
    expect(y - tail, text).toBeGreaterThanOrEqual(0);
    expect(y + font.heightAtSize(size, { descender: false })).toBeLessThan(
      box.height,
    );
    expect(x + font.widthOfTextAtSize(text, size), text).toBeLessThan(
      box.width,
    );
  }
}

const words = (lines: Line[]) =>
  lines
    .map((l) => l.text.trim())
    .join(" ")
    .trim();

describe("an automatic size in a box of several lines (wave 14, forms-2)", () => {
  it("draws a short answer in an ordinary size, and stays automatic", async () => {
    const once = await fill(await form(), "None");
    expect((await drawingOf(once, "None"))[0]!.size).toBe(MULTILINE_AUTO_SIZE);
    expect(await savedSize(once)).toBe("0");
    // The correction that used to show "The lift" and no more.
    const twice = await fill(once, LONG);
    const lines = await drawingOf(twice, "lift");
    expect(words(lines)).toBe(LONG);
    expectInside(lines, await helvetica(), BOX);
    expect(await savedSize(twice)).toBe("0");
  });

  it("goes smaller only for an answer that needs it, and keeps all of it inside", async () => {
    const font = await helvetica();
    const sizes: number[] = [];
    for (const repeat of [1, 4, 9, 14, 20]) {
      const text = Array.from({ length: repeat }, () => LONG).join(" ");
      const lines = await drawingOf(await fill(await form(), text), "lift");
      expect(words(lines)).toBe(text);
      expectInside(lines, font, BOX);
      sizes.push(lines[0]!.size);
    }
    expect(sizes[0]).toBe(MULTILINE_AUTO_SIZE);
    expect(sizes.at(-1)).toBeLessThan(MULTILINE_AUTO_SIZE);
    expect(sizes).toEqual([...sizes].sort((a, b) => b - a));
  });

  it("shrinks one long word to the width of the box", async () => {
    const link = `https://example.org/${"a-long-address-".repeat(5)}`;
    const lines = await drawingOf(await fill(await form(), link), "https");
    expect(lines).toHaveLength(1);
    expect(lines[0]!.size).toBeLessThan(MULTILINE_AUTO_SIZE);
    expectInside(lines, await helvetica(), BOX);
  });

  it("control: a size the author chose is kept, however large", async () => {
    const out = await fill(await form({ size: 30 }), "None");
    expect((await drawingOf(out, "None"))[0]!.size).toBe(30);
    expect(await savedSize(out)).toBe("30");
  });

  it("a size the whole form hands down is followed; none at all is automatic", async () => {
    const formDa = (da: string) => (doc: PDFDocument) =>
      doc.getForm().acroForm.dict.set(PDFName.of("DA"), PDFString.of(da));
    const given = await fill(
      await form({ size: null, finish: formDa("/Helv 9 Tf 0 g") }),
      "None",
    );
    expect((await drawingOf(given, "None"))[0]!.size).toBe(9);
    const none = await fill(await form({ size: null }), "None");
    expect((await drawingOf(none, "None"))[0]!.size).toBe(MULTILINE_AUTO_SIZE);
    expect(await savedSize(none)).toBe("0");
  });

  it("fits each box of a field that is on the page twice, by its own /DA", async () => {
    const bytes = await form({
      finish: (doc, field) => {
        field.addToPage(doc.getPage(0), {
          x: 40,
          y: 60,
          width: 400,
          height: 14,
          borderWidth: 1,
        });
        field.acroField.setDefaultAppearance("/Helv 0 Tf 0 g");
        const [, second] = field.acroField.getWidgets();
        second!.dict.set(PDFName.of("DA"), PDFString.of("/Helv 0 Tf 1 0 0 rg"));
      },
    });
    const out = await fill(bytes, "None");
    const shown = (await drawings(out)).filter((l) => l[0]!.text === "None");
    const sizes = shown.map((l) => l[0]!.size).sort((a, b) => a - b);
    expect(sizes[1]).toBe(MULTILINE_AUTO_SIZE);
    expect(sizes[0]).toBeLessThan(MULTILINE_AUTO_SIZE);
    const doc = await PDFDocument.load(out);
    const field = doc.getForm().getTextField("f");
    const das = field.acroField
      .getWidgets()
      .map((w) => w.getDefaultAppearance());
    expect(das[0]).toBeUndefined();
    expect(das[1]).toMatch(/^1 0 0 rg\s+\/\S+ 0 Tf$/);
    expect(await savedSize(out)).toBe("0");
  });

  it("leaves a single line filling its box, and leaves it automatic", async () => {
    const line = { make: () => undefined, box: { height: 24 } };
    const out = await fill(await form(line), "None");
    // The control for the limit: it is for several lines only.
    expect((await drawingOf(out, "None"))[0]!.size).toBeGreaterThan(
      MULTILINE_AUTO_SIZE,
    );
    expect(await savedSize(out)).toBe("0");
  });

  it("keeps comb digits off the rules of their boxes", async () => {
    const height = 20;
    const out = await fill(
      await form({
        box: { width: 240, height },
        make: (f) => {
          f.setMaxLength(6);
          f.enableCombing();
        },
      }),
      "704512",
    );
    const digits = await drawingOf(out, "7");
    expect(digits.map((d) => d.text).join("")).toBe("704512");
    const tall = (await helvetica()).heightAtSize(digits[0]!.size, {
      descender: false,
    });
    // The border is 1 pt, half of it outside the box that was asked for; at
    // least another point is left on both sides.
    expect(digits[0]!.y).toBeGreaterThanOrEqual(2);
    expect(digits[0]!.y + tall).toBeLessThanOrEqual(height + 1 - 2);
    expect(await savedSize(out)).toBe("0");
  });

  it("a flattened fill draws an untouched answer that had no drawing the same way", async () => {
    const bytes = await form({
      finish: (doc, field) => {
        field.setText("None");
        for (const w of field.acroField.getWidgets())
          w.dict.delete(PDFName.of("AP"));
        doc
          .getForm()
          .createTextField("other")
          .addToPage(doc.getPage(0), { x: 40, y: 40, width: 90, height: 20 });
      },
    });
    const out = await applyFormValues(bytes, { other: "x" }, { flatten: true });
    expect(out.flattened).toBe(true);
    expect((await drawingOf(out.bytes, "None"))[0]!.size).toBe(
      MULTILINE_AUTO_SIZE,
    );
  });
});

/** A form filled elsewhere, whose reader is asked to draw the answers. */
const asksForDrawing = (value: string) =>
  form({
    finish: (doc, field) => {
      field.acroField.dict.set(PDFName.of("V"), PDFHexString.fromText(value));
      doc
        .getForm()
        .acroForm.dict.set(PDFName.of("NeedAppearances"), PDFBool.True);
    },
  });

const newField: FieldObject = {
  id: "n",
  kind: "field",
  page: 0,
  x: 40,
  y: 40,
  width: 300,
  height: 90,
  fieldType: "text",
  name: "notes",
  options: [],
  value: "None",
  checked: false,
  multiline: true,
} as FieldObject;

const TOOLS: Record<string, () => Promise<Uint8Array>> = {
  "Flatten PDF": async () =>
    (await flattenPdf(await asksForDrawing("None"))).bytes,
  "Pages per sheet": async () =>
    (
      await nUpPdf(await asksForDrawing("None"), {
        ...DEFAULT_N_UP_OPTIONS,
      })
    ).bytes,
  "Edit PDF, a field of the file": async () =>
    (
      await exportEditedPdf(await form(), [], undefined, {
        fills: { f: "None" },
      })
    ).bytes,
  "Edit PDF, a new field": async () =>
    (await exportEditedPdf(await form(), [newField])).bytes,
  "Create Fillable Forms, a new field": async () =>
    (
      await createFormFields(await form(), [
        {
          type: "text",
          name: "notes",
          page: 1,
          x: 40,
          y: 40,
          width: 300,
          height: 90,
          multiline: true,
          defaultValue: "None",
        },
      ])
    ).bytes,
  "Create Fillable Forms, a resized field": async () =>
    (
      await createFormFields(
        await fill(await form(), "None"),
        [],
        [
          {
            name: "f",
            move: { page: 1, x: 40, y: 150, width: 300, height: 180 },
          },
        ],
      )
    ).bytes,
};

describe("every tool that draws a field's answer", () => {
  it.each(Object.entries(TOOLS))("%s", async (_, run) => {
    const bytes = await run();
    for (const lines of (await drawings(bytes)).filter((l) =>
      l.some((line) => line.text === "None"),
    ))
      expect(lines[0]!.size).toBe(MULTILINE_AUTO_SIZE);
    await drawingOf(bytes, "None");
    // The field, where the tool leaves one, is still automatic.
    const fields = (await PDFDocument.load(bytes)).getForm().getFields();
    for (const field of fields)
      expect(field.acroField.getDefaultAppearance()).toMatch(/\s0 Tf/);
  });
});

/** Every module of the product, read from the tree. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const at = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(at);
    return /\.tsx?$/.test(entry.name) && !entry.name.includes(".test.")
      ? [at]
      : [];
  });
}

it("no module hands a font to pdf-lib's own redraw, which fills the box", () => {
  const files = sources(path.join(process.cwd(), "src")).map((file) => ({
    file: path.basename(file),
    code: readFileSync(file, "utf8"),
  }));
  const calling = (pattern: RegExp) =>
    files.filter(({ code }) => pattern.test(code)).map(({ file }) => file);
  // A checkbox or a radio button takes no font and has no text to size.
  expect(calling(/\.defaultUpdateAppearances\b(?!\(\))/)).toEqual([
    "auto-text.ts",
  ]);
  // The control: the modules that redraw a field are in the set just read.
  expect(calling(/\bdrawFieldIn\(/)).toEqual(
    expect.arrayContaining([
      "auto-text.ts",
      "existing-fields.ts",
      "fields.ts",
      "flatten.ts",
      "forms.ts",
    ]),
  );
});
