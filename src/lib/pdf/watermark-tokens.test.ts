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
  validateWatermarkText,
  WATERMARK_TOKENS,
  watermarkPdf,
} from "./watermark";
import {
  recipientNames,
  recipientOutputName,
  recipientsFor,
  recipientsProblem,
  WATERMARK_COPIES_MAX_BYTES,
  WATERMARK_MAX_RECIPIENTS,
  watermarkForRecipients,
} from "./watermark-recipients";
import { BATCH_LIMITS } from "@/lib/batch/limits";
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

/**
 * The text items pdf.js finds on one saved page, with where each starts and
 * how wide it is in user space.
 */
async function pageItems(
  bytes: Uint8Array,
  page: number,
): Promise<{ str: string; x: number; width: number }[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useWorkerFetch: false,
    disableFontFace: true,
    ...PDFJS_DOCUMENT_DEFAULTS,
  });
  try {
    const doc = await task.promise;
    const content = await (await doc.getPage(page)).getTextContent();
    return content.items
      .filter((item) => "str" in item && item.str.trim().length > 0)
      .map((item) => {
        const t = item as { str: string; transform: number[]; width: number };
        return { str: t.str, x: t.transform[4]!, width: t.width };
      });
  } finally {
    await task.destroy();
  }
}

describe("the face and the width come from the FILLED text", () => {
  // Review of lane w2 (2026-11-29): two mutants survived — the font chosen
  // from the template instead of the filled strings, and the width measured
  // on the template. Both are real defects: a Bengali name then threw
  // "WinAnsi cannot encode", and a long {file} was centred and shrunk by the
  // width of the six letters "{file}".
  it("embeds a face that can draw a non-Latin name, and keeps each copy's own name", async () => {
    const outputs = await watermarkForRecipients(
      await blankPdf(1),
      "For {name}",
      ["রহিম", "Ann"],
      { sourceName: "deal.pdf" },
    );
    expect(outputs).toHaveLength(2);
    const texts = await pageTexts(outputs[1]!.bytes);
    expect(texts[0]).toBe("For Ann");
    expect((await pageTexts(outputs[0]!.bytes))[0]).toMatch(/^For /);
  });

  it("centres and shrinks a long filled {file} by its own width", async () => {
    const long = "quarterly-report-final-version-for-the-board-2026";
    const report = await watermarkPdf(await blankPdf(1), "{file}", {
      rotation: 0,
      position: "middle-center",
      fontSize: 48,
      fields: { file: long },
    });
    // The filled string is far wider than a 595 pt page at 48 pt: shrunk.
    expect(report.shrunkPages).toBe(1);
    const [item] = await pageItems(report.bytes, 1);
    expect(item!.str).toBe(long);
    // Centred on the page by the width actually drawn, and inside it.
    expect(Math.abs(item!.x + item!.width / 2 - 595 / 2)).toBeLessThan(2);
    expect(item!.x).toBeGreaterThanOrEqual(0);
    expect(item!.x + item!.width).toBeLessThanOrEqual(595);
    // Positive control: a short filled value is not shrunk, and is centred.
    const short = await watermarkPdf(await blankPdf(1), "{file}", {
      rotation: 0,
      position: "middle-center",
      fontSize: 48,
      fields: { file: "a" },
    });
    expect(short.shrunkPages).toBe(0);
    const [one] = await pageItems(short.bytes, 1);
    expect(Math.abs(one!.x + one!.width / 2 - 595 / 2)).toBeLessThan(2);
  });
});

describe("one copy per name is bounded by what the copies weigh", () => {
  // Review of lane w2 (2026-11-29): 100 names on a 30 MB file made 2.9 GB of
  // copies and then ran out of memory building the ZIP. The only bound was
  // the number of names.
  it("derives its bound from the batch's, which holds outputs the same way", () => {
    expect(WATERMARK_COPIES_MAX_BYTES).toBe(BATCH_LIMITS.clientMaxTotalBytes);
  });

  it("refuses names × size over the bound in words that say fewer names, and lets the boundary through", () => {
    const size = 30 * 1024 * 1024;
    const most = recipientsFor(size);
    expect(most).toBe(Math.floor(WATERMARK_COPIES_MAX_BYTES / size));
    expect(most).toBeGreaterThan(0);
    expect(recipientsProblem(most, size)).toBeNull();
    const over = recipientsProblem(most + 1, size);
    expect(over).toMatch(/^Use fewer names/);
    expect(over).toContain(`up to ${most} names`);
    // The reviewer's case.
    expect(recipientsProblem(100, size)).toMatch(/fewer names/);
    // A small file is bound by the count of names, not the bytes.
    expect(recipientsFor(10_000)).toBe(WATERMARK_MAX_RECIPIENTS);
    expect(recipientsProblem(WATERMARK_MAX_RECIPIENTS, 10_000)).toBeNull();
    expect(recipientsProblem(WATERMARK_MAX_RECIPIENTS + 1, 10_000)).toMatch(
      /up to 100 copies/,
    );
    // A file over the bound on its own takes no names at all.
    expect(recipientsProblem(1, WATERMARK_COPIES_MAX_BYTES + 1)).toMatch(
      /one copy at a time/,
    );
  });

  it("the engine refuses before making the first copy", async () => {
    const small = await blankPdf(1);
    // A file as large as the bound allows for two names, plus one byte:
    // padded after %%EOF, which every reader ignores.
    const padded = new Uint8Array(
      Math.floor(WATERMARK_COPIES_MAX_BYTES / 2) + 1,
    );
    padded.set(small);
    await expect(
      watermarkForRecipients(padded, "For {name}", ["Ann", "Bob"], {
        sourceName: "big.pdf",
      }),
    ).rejects.toThrow(/^Use fewer names/);
  });
});
