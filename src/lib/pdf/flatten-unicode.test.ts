// @native-canvas
import {
  PDFBool,
  PDFDocument,
  PDFHexString,
  PDFName,
  type PDFForm,
} from "pdf-lib";
import { describe, expect, it } from "vitest";
import { renderPdfPages, type RenderedPage } from "@/tests/pdf-render";
import { PDFJS_DOCUMENT_DEFAULTS } from "./wasm-assets";
import { flattenPdf } from "./flatten";

/**
 * Audit flatten-pdf#5 (2026-11-06, re-measured 2026-11-29): on a form flagged
 * `/NeedAppearances true` (pdftk and many server fillers), one Bengali or
 * Chinese answer refused the WHOLE document — no file at all — because the
 * values were redrawn with the form's built-in Helvetica. Now each such field
 * is redrawn with the embedded Noto face that can draw it, and a value no
 * shipped face can draw leaves THAT field live and named, not the document.
 *
 * Every check reads the DOWNLOADED bytes: pdf.js's render of each field's
 * rectangle, and pdf.js's text layer (a flattened value is page content).
 */

const PAGE = { width: 400, height: 600 };
const rectOf = (i: number) => ({
  x: 40,
  y: 520 - i * 60,
  width: 300,
  height: 30,
});

const ANSWERS = {
  bengali: "ঢাকা",
  chinese: "王小明",
  greek: "Ελένη",
  latin: "Ada Lovelace",
} as const;
type Key = keyof typeof ANSWERS;
const KEYS = Object.keys(ANSWERS) as Key[];
const RENDER = { standardFonts: true } as const;

/**
 * Text fields with blank stored appearances, the answers only in /V, and the
 * form flagged /NeedAppearances — what a server filler hands over.
 */
async function flaggedForm(
  answers: Record<string, string>,
  extra?: (form: PDFForm, doc: PDFDocument) => void,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([PAGE.width, PAGE.height]);
  const form = doc.getForm();
  const names = Object.keys(answers);
  names.forEach((name, i) => {
    const field = form.createTextField(name);
    field.setText("");
    field.addToPage(page, { ...rectOf(i), borderWidth: 0 });
  });
  // An untouched blank field: its rectangle must render blank (the control).
  form
    .createTextField("blank")
    .addToPage(page, { ...rectOf(names.length), borderWidth: 0 });
  await doc.save(); // writes the blank appearances
  for (const name of names) {
    const field = form.getTextField(name);
    field.acroField.dict.set(
      PDFName.of("V"),
      PDFHexString.fromText(answers[name]!),
    );
    form.markFieldAsClean(field.ref);
  }
  extra?.(form, doc);
  form.acroForm.dict.set(PDFName.of("NeedAppearances"), PDFBool.True);
  return doc.save({ updateFieldAppearances: false });
}

function inkIn(
  page: RenderedPage,
  r: { x: number; y: number; width: number; height: number },
): number {
  const sx = page.width / PAGE.width;
  const sy = page.height / PAGE.height;
  let dark = 0;
  for (
    let y = Math.floor((PAGE.height - r.y - r.height) * sy);
    y < (PAGE.height - r.y) * sy;
    y++
  ) {
    for (let x = Math.floor(r.x * sx); x < (r.x + r.width) * sx; x++) {
      const i = (y * page.width + x) * 4;
      if (
        page.data[i]! < 140 &&
        page.data[i + 1]! < 140 &&
        page.data[i + 2]! < 140
      )
        dark++;
    }
  }
  return dark;
}

async function pageText(bytes: Uint8Array): Promise<string> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useWorkerFetch: false,
    disableFontFace: true,
    ...PDFJS_DOCUMENT_DEFAULTS,
  });
  try {
    const doc = await task.promise;
    const content = await (await doc.getPage(1)).getTextContent();
    return content.items
      .map((item) => ("str" in item ? item.str : ""))
      .join(" ");
  } finally {
    await task.destroy();
  }
}

describe("Flatten PDF draws non-Latin answers with an embedded font (audit flatten-pdf#5)", () => {
  it("fixture health: before flattening the answers live only in /V, so nothing is on the page", async () => {
    const input = await flaggedForm({ ...ANSWERS });
    expect(await pageText(input)).toBe("");
    const doc = await PDFDocument.load(input);
    expect(doc.getForm().getTextField("bengali").getText()).toBe("ঢাকা");
  });

  it("flattens Bengali, Chinese and Greek answers into the page with ink in each field", async () => {
    const result = await flattenPdf(await flaggedForm({ ...ANSWERS }));
    expect(result.skipped).toEqual([]);
    expect(result.flattenedFields).toBe(KEYS.length + 1);
    const out = await PDFDocument.load(result.bytes);
    expect(out.getForm().getFields()).toEqual([]);

    const [page] = await renderPdfPages(result.bytes, 800, RENDER);
    for (const [i, key] of KEYS.entries()) {
      expect(inkIn(page!, rectOf(i)), key).toBeGreaterThan(40);
    }
    // Control: the blank field's rectangle stays blank, so the ink is the answer.
    expect(inkIn(page!, rectOf(KEYS.length))).toBe(0);

    const text = await pageText(result.bytes);
    for (const key of ["chinese", "greek", "latin"] as const) {
      expect(text, key).toContain(ANSWERS[key]);
    }
    // Bengali: the shaped glyphs map back to the letters typed.
    expect(text.replace(/\s+/g, "")).toContain("ঢাকা");
  });

  it("a choice field whose options are Bengali is drawn too, not refused", async () => {
    const input = await flaggedForm({ name: "Rahim" }, (form, doc) => {
      const page = doc.getPage(0);
      const choice = form.createDropdown("district");
      choice.addOptions(["Dhaka"]);
      choice.select("Dhaka");
      choice.addToPage(page, { ...rectOf(3), borderWidth: 0 });
      choice.acroField.dict.set(
        PDFName.of("Opt"),
        doc.context.obj([PDFHexString.fromText("ঢাকা")]),
      );
      choice.acroField.dict.set(PDFName.of("V"), PDFHexString.fromText("ঢাকা"));
      form.markFieldAsClean(choice.ref);
    });
    const result = await flattenPdf(input);
    expect(result.skipped).toEqual([]);
    const [page] = await renderPdfPages(result.bytes, 800, RENDER);
    expect(inkIn(page!, rectOf(3))).toBeGreaterThan(40);
  });

  it("an answer no shipped font can draw leaves only THAT field live, named, with its value", async () => {
    const result = await flattenPdf(
      await flaggedForm({ chinese: ANSWERS.chinese, arabic: "مرحبا" }),
    );
    expect(result.skipped.map((s) => s.name)).toEqual(["arabic"]);
    expect(result.skipped[0]!.reason).toMatch(/Arabic/);
    // The document was NOT stopped, so the reason must not say it was.
    expect(result.skipped[0]!.reason).not.toMatch(/this stops|\?”/);
    expect(result.flattenedFields).toBe(2);
    const out = await PDFDocument.load(result.bytes);
    expect(
      out
        .getForm()
        .getFields()
        .map((f) => f.getName()),
    ).toEqual(["arabic"]);
    expect(out.getForm().getTextField("arabic").getText()).toBe("مرحبا");
    const [page] = await renderPdfPages(result.bytes, 800, RENDER);
    expect(inkIn(page!, rectOf(0))).toBeGreaterThan(40);
  });

  // Review finding 5 (2026-11-29): the mixed-script reason was the font
  // module's message passed through, ending "Split them into separate runs."
  // A Flatten user cannot split anything, and "runs" is jargon. The reason
  // now tells them what they CAN do, in words.
  it("an answer mixing two scripts is listed with something its owner can do", async () => {
    const result = await flattenPdf(
      await flaggedForm({ mix: "Hello 你好 আমি", latin: ANSWERS.latin }),
    );
    expect(result.skipped.map((s) => s.name)).toEqual(["mix"]);
    const reason = result.skipped[0]!.reason;
    // Positive control: it is the mixed-script refusal, naming both scripts as
    // typed, and not the "Hello", which every font has.
    expect(reason).toMatch(/mixes Chinese and Bengali\./);
    expect(reason).not.toMatch(/\bruns?\b|this stops|\?”/);
    expect(reason).toMatch(/retype the answer in one script/i);
  });
});
