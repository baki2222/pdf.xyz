// @vitest-environment node
// @native-canvas
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PDFDocument, rgb } from "pdf-lib";
import { readEditorDocument } from "../editor-export";
import { fillableFileField } from "./fields";
import { editorPdfjs, openEditorPdf } from "./page-render";

/**
 * A form that already has answers, opened in Edit PDF (found by using it,
 * 2026-12-28, editing-3): the page's picture had each answer in it, under the
 * control that shows the same answer. So it was seen twice, and it stayed there
 * after it was changed or cleared. The picture now leaves out the fields that
 * are controls, and nothing else.
 *
 * What a field stores as its look is a green box here, and the page's own
 * ground under it is blue: no letters, so no font of the machine is needed.
 */

const requireHere = createRequire(import.meta.url);
const napi = createRequire(requireHere.resolve("pdfjs-dist/package.json"))(
  "@napi-rs/canvas",
) as { createCanvas(width: number, height: number): HTMLCanvasElement };

const GREEN = rgb(0, 1, 0);
const LOOK = { width: 100, height: 20, backgroundColor: GREEN, borderWidth: 0 };

async function form(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  page.drawRectangle({
    x: 0,
    y: 0,
    width: 300,
    height: 300,
    color: rgb(0, 0, 1),
  });
  const f = doc.getForm();
  const text = f.createTextField("name");
  text.setText("Anna Keller");
  text.addToPage(page, { x: 20, y: 250, ...LOOK });
  const choice = f.createDropdown("city");
  choice.setOptions(["Leeds", "York"]);
  choice.select("Leeds");
  choice.addToPage(page, { x: 20, y: 200, ...LOOK });
  const tick = f.createCheckBox("agree");
  tick.addToPage(page, { x: 20, y: 150, ...LOOK });
  tick.check();
  const radio = f.createRadioGroup("size");
  radio.addOptionToPage("S", page, { x: 20, y: 100, ...LOOK });
  radio.select("S");
  const fixed = f.createTextField("number");
  fixed.setText("INV-7");
  fixed.enableReadOnly();
  fixed.addToPage(page, { x: 20, y: 50, ...LOOK });
  return doc.save();
}

/** Where each field is, in viewer points. */
const PLACES = { name: 40, city: 90, agree: 140, size: 190, number: 240 };

beforeEach(async () => {
  vi.stubGlobal(
    "pdfjsWorker",
    // @ts-expect-error -- pdfjs-dist ships no type declarations for its worker.
    await import("pdfjs-dist/legacy/build/pdf.worker.mjs"),
  );
  vi.stubGlobal("document", { createElement: () => napi.createCanvas(1, 1) });
});
afterEach(() => vi.unstubAllGlobals());

describe("the page's picture and the fields that are controls", () => {
  async function drawn(live: (bytes: Uint8Array) => Promise<string[]>) {
    const bytes = await form();
    const real = editorPdfjs.load;
    editorPdfjs.load = (() =>
      import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as typeof real;
    try {
      const doc = await openEditorPdf(bytes);
      const ids = await live(bytes);
      const canvas = await doc.render(0, 1, 1, undefined, 0, ids);
      const ctx = canvas!.getContext("2d")!;
      const out = Object.fromEntries(
        Object.entries(PLACES).map(([name, y]) => {
          // Beside the letters and the ticks: the ground of the box, or of the
          // round button in the middle of it.
          const x = name === "size" ? 72 : 117;
          const [r, g, b] = ctx.getImageData(x, y - 7, 1, 1).data;
          return [name, `${r},${g},${b}`];
        }),
      );
      await doc.destroy();
      return { out, ids };
    } finally {
      editorPdfjs.load = real;
    }
  }
  const FIELD = "0,255,0";
  const PAGE = "0,0,255";

  it("control: asked for nothing else, every stored look is in the picture", async () => {
    const { out } = await drawn(async () => []);
    expect(out).toEqual({
      name: FIELD,
      city: FIELD,
      agree: FIELD,
      size: FIELD,
      number: FIELD,
    });
  });

  it("the fields that are controls are not in it; the page under them and a read-only field are", async () => {
    const { out, ids } = await drawn(async (bytes) => {
      const { fields } = await readEditorDocument(bytes);
      return fields
        .filter(fillableFileField)
        .flatMap((f) => f.widgets.flatMap((w) => w.id ?? []));
    });
    expect(ids).toHaveLength(4);
    expect(out).toEqual({
      name: PAGE,
      city: PAGE,
      agree: PAGE,
      size: PAGE,
      number: FIELD,
    });
  });
});
