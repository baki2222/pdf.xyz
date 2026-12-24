// @native-canvas
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PDFBool,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFString,
  decodePDFRawStream,
} from "pdf-lib";
import { renderPdfPages, type RenderedPage } from "@/tests/pdf-render";
import { useNodeFontSource } from "@/tests/unicode-fonts";
import { createFormFields } from "./create-forms";
import { flattenPdf } from "./flatten";
import { applyFormValues } from "./forms";
import { embedDrawingFont } from "./unicode-font";

/**
 * A Bengali or Hindi answer that sizes itself keeps all of its ink.
 *
 * Flatten PDF drew such an answer with pdf-lib's own layout, which chooses the
 * size and the baseline by the font's height and leaves too little below the
 * line: the u sign and the foot of a stacked letter were cut by the field's
 * edge (seen 2026-12-23). Create Forms did the same when a filled field was
 * resized. The answer is compared with the same words drawn free on a page at
 * the size the field chose, by how much ink there is and how tall it is.
 */

let restore: () => void;
beforeAll(() => {
  restore = useNodeFontSource();
});
afterAll(() => restore());

const s = String.fromCodePoint;
const ANSWERS: [string, string][] = [
  [
    // Thakur, granthagar, Kushtia
    "Bengali",
    `${s(0x9a0, 0x9be, 0x995, 0x9c1, 0x9b0)}, ` +
      `${s(0x997, 0x9cd, 0x9b0, 0x9a8, 0x9cd, 0x9a5, 0x9be, 0x997, 0x9be, 0x9b0)}, ` +
      s(0x995, 0x9c1, 0x9b7, 0x9cd, 0x99f, 0x9bf, 0x9af, 0x9bc, 0x9be),
  ],
  [
    // A mark under a letter, and one over it.
    "Hindi",
    `${s(0x915, 0x943, 0x937, 0x94d, 0x923)} ${s(0x926, 0x941, 0x930, 0x94d, 0x917, 0x93e)}`,
  ],
];
const WIDTH = 440;
const HEIGHT = 140;
const BOX = { x: 20, y: 40, width: 400 };
const SCALE = 6;

type Size = "size 0" | "Helvetica's size";

async function fieldWith(
  text: string,
  height: number,
  flagged: boolean,
  size: Size,
  multiline = false,
) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([WIDTH, HEIGHT]);
  const form = doc.getForm();
  const field = form.createTextField("name");
  if (multiline) field.enableMultiline();
  field.addToPage(page, { ...BOX, height, borderWidth: 0 });
  await doc.save();
  // As saved, the field states the size at which HELVETICA fills its box.
  // Size 0 is "as large as fits", which is how a form's author asks for it.
  const auto = PDFString.of("/Helv 0 Tf 0 g");
  if (size === "size 0")
    for (const { dict } of [field.acroField, ...field.acroField.getWidgets()])
      dict.set(PDFName.of("DA"), auto);
  if (flagged) {
    field.acroField.dict.set(PDFName.of("V"), PDFHexString.fromText(text));
    form.markFieldAsClean(field.ref);
    form.acroForm.dict.set(PDFName.of("NeedAppearances"), PDFBool.True);
  }
  return doc.save({ updateFieldAppearances: false });
}

/** The size the downloaded font is set in, out of the file's own streams. */
async function sizeUsed(bytes: Uint8Array): Promise<number> {
  const doc = await PDFDocument.load(bytes);
  const sizes = doc.context.enumerateIndirectObjects().flatMap(([, object]) => {
    if (!(object instanceof PDFRawStream)) return [];
    const type = object.dict.lookup(PDFName.of("Subtype"));
    if (type !== PDFName.of("Form")) return [];
    const text = Buffer.from(decodePDFRawStream(object).decode());
    return [...text.toString("latin1").matchAll(/\/Noto\S* ([\d.]+) Tf/g)].map(
      (m) => Number(m[1]),
    );
  });
  expect(sizes.length).toBeGreaterThan(0);
  return sizes[sizes.length - 1]!;
}

const render = async (bytes: Uint8Array) =>
  (await renderPdfPages(bytes, WIDTH * SCALE))[0]!;

function ink(page: RenderedPage) {
  let count = 0;
  let top = Infinity;
  let bottom = -Infinity;
  for (let i = 0; i < page.data.length; i += 4)
    if (page.data[i]! < 128) {
      const y = Math.floor(i / 4 / page.width);
      count++;
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  return { count, tall: bottom - top };
}

const TOOLS: [
  string,
  (text: string, height: number, size: Size) => Promise<Uint8Array>,
][] = [
  [
    "Flatten PDF, redrawing it",
    async (text, height, size) =>
      (await flattenPdf(await fieldWith(text, height, true, size))).bytes,
  ],
  [
    "Fill Forms",
    async (text, height, size) =>
      (
        await applyFormValues(await fieldWith(text, height, false, size), {
          name: text,
        })
      ).bytes,
  ],
  [
    "Create Forms, giving it a new box",
    async (text, height, size) =>
      (
        await createFormFields(
          // Filled first: under NeedAppearances a reader draws it anew itself.
          (
            await applyFormValues(
              await fieldWith(text, height + 1, false, size),
              {
                name: text,
              },
            )
          ).bytes,
          [],
          [
            {
              name: "name",
              move: { page: 1, ...BOX, y: HEIGHT - BOX.y - height, height },
            },
          ],
        )
      ).bytes,
  ],
];

describe.each(TOOLS)("%s", (_, make) => {
  it.each(
    ANSWERS.flatMap(([name, text]) =>
      [12, 20, 40, 70].flatMap((height) =>
        (["size 0", "Helvetica's size"] as const).map(
          (size) => [name, height, size, text] as const,
        ),
      ),
    ),
  )(
    "a %s answer in a field %i pt high at %s is not cut",
    async (_name, height, stated, text) => {
      const bytes = await make(text, height, stated);
      const got = ink(await render(bytes));
      const size = await sizeUsed(bytes);
      expect(size).toBeGreaterThan(height / 4);
      const free = await PDFDocument.create();
      const font = await embedDrawingFont(free, [text]);
      free
        .addPage([WIDTH, HEIGHT])
        .drawText(text, { x: 22, y: 60, size, font });
      const want = ink(await render(await free.save()));
      expect(want.count).toBeGreaterThan(500);
      expect(Math.abs(got.tall - want.tall)).toBeLessThanOrEqual(1);
      expect(Math.abs(got.count - want.count) / want.count).toBeLessThan(0.1);
    },
  );
});

/** The file with the clip taken out of every form it draws. */
async function unclipped(bytes: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes);
  let clips = 0;
  for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    if (object.dict.lookup(PDFName.of("Subtype")) !== PDFName.of("Form"))
      continue;
    const text = Buffer.from(decodePDFRawStream(object).decode()).toString(
      "latin1",
    );
    const open = text.replace(/\bW\s+n\b/g, () => {
      clips++;
      return "n";
    });
    const wide = doc.context.stream(Buffer.from(open, "latin1"));
    for (const [key, value] of object.dict.entries())
      if (!["/Filter", "/Length", "/BBox"].includes(key.toString()))
        wide.dict.set(key, value);
    wide.dict.set(PDFName.of("BBox"), doc.context.obj([-50, -50, 500, 500]));
    doc.context.assign(ref, wide);
  }
  expect(clips).toBeGreaterThan(0);
  return doc.save();
}

describe("an answer of several lines", () => {
  it.each(
    ANSWERS.flatMap(([name, text]) =>
      [34, 47, 61, 80].map((height) => [name, height, text] as const),
    ),
  )("a %s one in a box %i pt high is not cut", async (_, height, text) => {
    const field = await fieldWith(
      [text, text, text].join("\n"),
      height,
      true,
      "size 0",
      true,
    );
    const { bytes } = await flattenPdf(field);
    const got = ink(await render(bytes));
    expect(got.count).toBeGreaterThan(500);
    const open = ink(await render(await unclipped(bytes)));
    expect(got.tall).toBe(open.tall);
    // The first letter may lean a hair over the left edge.
    expect(open.count - got.count).toBeLessThan(open.count * 0.002);
  });
});
