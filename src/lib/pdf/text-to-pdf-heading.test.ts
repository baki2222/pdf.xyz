// @native-canvas
/**
 * Text to PDF's `showTitle` (audit text-to-pdf#6, 2026-12-06), read back
 * through pdf.js — an independent reader — and through the fonts the PDF
 * asked for:
 *
 *  - off, no page's extractable text contains the heading; on (the positive
 *    control), every page's does;
 *  - either way the Info /Title is the heading given;
 *  - off, the heading is left out of the fonts' corpus: a Chinese heading
 *    over an English body downloads nothing and embeds nothing, where the
 *    same heading shown fetches a Chinese face (control).
 */
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { textToPdf } from "./text-to-pdf";
import { PDFJS_DOCUMENT_DEFAULTS } from "./wasm-assets";
import { FONT_PACKS, type FontPack } from "./font-packs";
import { readNotoTtf } from "./noto-source";
import { resetFontCache, setFontByteSource } from "./unicode-font";
import { embeddedFaces } from "@/tests/unicode-fonts";

/** Every page's extractable text, as pdf.js reads it from the saved bytes. */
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
        content.items.map((item) => ("str" in item ? item.str : "")).join(" "),
      );
    }
    return out;
  } finally {
    await task.destroy();
  }
}

async function recording<T>(
  run: () => Promise<T>,
): Promise<{ result: T; requested: FontPack[] }> {
  const requested: FontPack[] = [];
  const previous = setFontByteSource(async (pack) => {
    const known = FONT_PACKS.find((p) => p === pack);
    if (!known) throw new Error(`not a font pack: ${pack.id}`);
    requested.push(known);
    return readNotoTtf(pack);
  });
  resetFontCache();
  try {
    return { result: await run(), requested };
  } finally {
    setFontByteSource(previous);
    resetFontCache();
  }
}

const BODY = Array.from({ length: 80 }, (_, i) => `Line ${i + 1}`).join("\n");

describe("Text to PDF · showTitle", () => {
  it("off: pdf.js finds the heading on no page, and /Title is the heading", async () => {
    const bytes = await textToPdf(BODY, {
      title: "Quarterly memo",
      showTitle: false,
    });
    const texts = await pageTexts(bytes);
    expect(texts.length).toBeGreaterThan(1);
    for (const text of texts) {
      expect(text).not.toContain("Quarterly memo");
      // Health: pdf.js reads the body, so absence is not a blind reader.
      expect(text).toContain("Line");
    }
    expect((await PDFDocument.load(bytes)).getTitle()).toBe("Quarterly memo");
  }, 30_000);

  it("positive control, on (the default): pdf.js finds the heading on every page", async () => {
    const bytes = await textToPdf(BODY, { title: "Quarterly memo" });
    const texts = await pageTexts(bytes);
    expect(texts.length).toBeGreaterThan(1);
    for (const text of texts) expect(text).toContain("Quarterly memo");
    expect((await PDFDocument.load(bytes)).getTitle()).toBe("Quarterly memo");
  }, 30_000);

  it("off: a hidden Chinese heading downloads and embeds no face; shown, it fetches one (control)", async () => {
    const hidden = await recording(() =>
      textToPdf("Plain English notes", { title: "草稿", showTitle: false }),
    );
    expect(hidden.requested).toEqual([]);
    expect(await embeddedFaces(hidden.result)).toEqual([]);
    expect((await PDFDocument.load(hidden.result)).getTitle()).toBe("草稿");

    const shown = await recording(() =>
      textToPdf("Plain English notes", { title: "草稿" }),
    );
    expect(shown.requested.map((p) => p.id)).toContain("chinese");
  }, 60_000);
});
