// @native-canvas
/**
 * Watermark text with fields, and one copy per recipient (audit
 * watermark-pdf#3, 2026-11-29).
 *
 * Read the way a reader receives it: pdf.js's text layer over each SAVED
 * page, and for the recipients the ZIP the runner hands over, unpacked again.
 * Until this change `watermarkPdf` drew one fixed string on every page, so
 * "Page {page} of {total}" printed its braces, and "Prepared for <name>" had
 * to be typed and run once per person.
 */
import JSZip from "jszip";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { PdfEngineError } from "./engine";
import {
  fillWatermarkText,
  recipientNames,
  recipientOutputName,
  validateWatermarkText,
  WATERMARK_TOKENS,
  watermarkForRecipients,
  watermarkPdf,
} from "./watermark";
import { buildZip } from "./zip-archive";
import { PDFJS_DOCUMENT_DEFAULTS } from "./wasm-assets";

async function blankPdf(pages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1) doc.addPage([595, 842]);
  return doc.save();
}

async function pageTexts(bytes: Uint8Array): Promise<string[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useWorkerFetch: false,
    disableFontFace: true,
    ...PDFJS_DOCUMENT_DEFAULTS,
  });
  try {
    const doc = await task.promise;
    const out: string[] = [];
    for (let i = 1; i <= doc.numPages; i += 1) {
      const content = await (await doc.getPage(i)).getTextContent();
      out.push(
        content.items
          .map((item) => ("str" in item ? item.str : ""))
          .join("")
          .trim(),
      );
    }
    return out;
  } finally {
    await task.destroy();
  }
}

describe("watermark fields", () => {
  it("fills {page}, {total}, {date} and {file} on each page, read from the saved file", async () => {
    const report = await watermarkPdf(
      await blankPdf(5),
      "{file} {date} p{page}/{total}",
      { fields: { date: "2026-11-29", file: "report" } },
    );
    const texts = await pageTexts(report.bytes);
    expect(texts[2]).toBe("report 2026-11-29 p3/5");
    expect(texts.map((t) => t.split(" p")[1])).toEqual([
      "1/5",
      "2/5",
      "3/5",
      "4/5",
      "5/5",
    ]);
  });

  it("refuses a word in braces it cannot fill, naming the ones it can", () => {
    expect(() => validateWatermarkText("Copy {foo}")).toThrow(PdfEngineError);
    expect(() => validateWatermarkText("Copy {foo}")).toThrow(/\{page\}/);
    // {name} is only fillable when there are names to fill it with.
    expect(() => validateWatermarkText("For {name}")).toThrow(/names/i);
    expect(() =>
      validateWatermarkText("For {name}", { names: true }),
    ).not.toThrow();
    // Positive controls: every token listed, any case, and literal braces.
    for (const token of WATERMARK_TOKENS.filter((t) => t !== "name"))
      expect(() =>
        validateWatermarkText(`x {${token.toUpperCase()}}`),
      ).not.toThrow();
    expect(() => validateWatermarkText("Draft {1} { }")).not.toThrow();
  });

  it("leaves plain text exactly as typed (the old path)", async () => {
    expect(fillWatermarkText("CONFIDENTIAL", { page: 2, total: 9 })).toBe(
      "CONFIDENTIAL",
    );
    const report = await watermarkPdf(await blankPdf(2), "CONFIDENTIAL");
    expect(await pageTexts(report.bytes)).toEqual([
      "CONFIDENTIAL",
      "CONFIDENTIAL",
    ]);
    expect(report.placements).toBe(2);
  });
});

describe("one copy per recipient", () => {
  it("reads one name per line, skipping blanks and repeats", () => {
    expect(recipientNames("Ann\n\n  Bob  \r\nAnn\nCy\n")).toEqual([
      "Ann",
      "Bob",
      "Cy",
    ]);
  });

  it("makes one PDF per name, each carrying its own name, and the ZIP holds them all", async () => {
    const names = ["Ann Lee", "Bob", "Cy"];
    const outputs = await watermarkForRecipients(
      await blankPdf(3),
      "Prepared for {name} - {page}",
      names,
      { sourceName: "deal.pdf" },
    );
    expect(outputs.map((o) => o.name)).toEqual(
      names.map((n) => recipientOutputName("deal.pdf", n)),
    );
    const zip = await JSZip.loadAsync(
      await (await buildZip(outputs, "DEFLATE")).arrayBuffer(),
    );
    const entries = Object.keys(zip.files).sort();
    expect(entries).toHaveLength(names.length);
    for (const [i, name] of names.entries()) {
      const entry = recipientOutputName("deal.pdf", name);
      const bytes = await zip.file(entry)!.async("uint8array");
      const texts = await pageTexts(bytes);
      expect(texts).toEqual(
        [1, 2, 3].map((p) => `Prepared for ${name} - ${p}`),
      );
      // Nobody else's name in this copy.
      for (const other of names.filter((_, j) => j !== i))
        expect(texts.join(" ")).not.toContain(other);
    }
  });

  it("refuses names when the text has nowhere to put them", async () => {
    await expect(
      watermarkForRecipients(await blankPdf(1), "CONFIDENTIAL", ["Ann"], {
        sourceName: "a.pdf",
      }),
    ).rejects.toThrow(/\{name\}/);
  });
});
