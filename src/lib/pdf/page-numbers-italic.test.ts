// @native-canvas
import { PDFDocument } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useNodeFontSource } from "@/tests/unicode-fonts";
import { addPageNumbers, type PageNumberOptions } from "./page-numbers";
import { pageNumberPreview } from "./page-numbers-preview";
import { PDFJS_DOCUMENT_DEFAULTS } from "./wasm-assets";

/**
 * Italic page numbers (audit page-numbers#7, 2026-12-23), read back from the
 * SAVED file by pdf.js: the font each label is set in, its text and where it
 * starts, against what the preview said it would draw. Italic is a face, not
 * a wish: a Bengali label's font has no italic, so both the file and the
 * preview stay upright.
 */

async function blank(pages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1) doc.addPage([400, 600]);
  return doc.save();
}

async function read(bytes: Uint8Array) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    ...PDFJS_DOCUMENT_DEFAULTS,
  });
  const doc = await task.promise;
  try {
    const out: { text: string; x: number; baseline: number; font: string }[] =
      [];
    for (let n = 1; n <= doc.numPages; n += 1) {
      const page = await doc.getPage(n);
      const ops = await page.getOperatorList();
      const at = ops.fnArray.indexOf(pdfjs.OPS.setFont);
      const id = (ops.argsArray[at] as [string])[0];
      const items = (await page.getTextContent()).items.flatMap((i) =>
        "str" in i ? [i] : [],
      );
      out.push({
        text: items.map((i) => i.str).join(""),
        x: items[0]!.transform[4] as number,
        baseline: 600 - (items[0]!.transform[5] as number),
        font: (page.commonObjs.get(id) as { name: string }).name,
      });
    }
    return out;
  } finally {
    await task.destroy();
  }
}

describe("italic page numbers", () => {
  let restore: () => void;
  beforeEach(() => {
    restore = useNodeFontSource();
  });
  afterEach(() => restore());

  it.each([
    ["helvetica", "regular", "Helvetica-Oblique"],
    ["helvetica", "bold", "Helvetica-BoldOblique"],
    ["times", "regular", "Times-Italic"],
    ["times", "bold", "Times-BoldItalic"],
    ["courier", "regular", "Courier-Oblique"],
    ["courier", "bold", "Courier-BoldOblique"],
  ] as const)(
    "%s %s is saved in %s, and the preview draws it so",
    async (font, weight, face) => {
      const bytes = await blank(3);
      const options: PageNumberOptions = {
        font,
        weight,
        italic: true,
        position: "bottom-right",
      };
      const saved = await read(await addPageNumbers(bytes, options));
      expect(saved.map((p) => p.text)).toEqual([
        "Page 1 of 3",
        "Page 2 of 3",
        "Page 3 of 3",
      ]);
      expect(saved.map((p) => p.font)).toEqual([face, face, face]);
      const { label } = await pageNumberPreview(bytes, 0, options);
      expect(label).toMatchObject({
        text: saved[0]!.text,
        italic: true,
        bold: weight === "bold",
        family: font,
      });
      expect(label!.x).toBeCloseTo(saved[0]!.x, 1);
      expect(label!.baseline).toBeCloseTo(saved[0]!.baseline, 1);
    },
  );

  it("a label its fonts cannot slant stays upright in the file and the preview", async () => {
    const bytes = await blank(1);
    const options: PageNumberOptions = {
      format: "\u09aa\u09c3\u09b7\u09cd\u09a0\u09be {n}",
      italic: true,
    };
    const [saved] = await read(await addPageNumbers(bytes, options));
    expect(saved!.font).toMatch(/Bengali/);
    expect(saved!.font).not.toMatch(/italic|oblique/i);
    const { label } = await pageNumberPreview(bytes, 0, options);
    expect(label).toMatchObject({ italic: false, family: "other" });
  });

  it("off, the label is upright (control)", async () => {
    const [saved] = await read(await addPageNumbers(await blank(1)));
    expect(saved!.font).toBe("Helvetica");
  });

  it("{total} is the whole sequence's last number when the run says so", async () => {
    const saved = await read(
      await addPageNumbers(await blank(2), { startAt: 4, sequenceTotal: 9 }),
    );
    expect(saved.map((p) => p.text)).toEqual(["Page 4 of 9", "Page 5 of 9"]);
  });
});
