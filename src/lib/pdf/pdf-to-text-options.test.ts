// @native-canvas
/**
 * Audit wave 2, pdf-to-text#3 and #6: PDF to Text's reading, as the runner
 * calls it, over real bytes and pdf.js's legacy build.
 *
 *  - #3: a page pdf.js cannot open becomes a marked line in the TXT, and the
 *    other pages are kept (before, it threw and lost every page read); a
 *    count is reported after each page; a cancelled read stops.
 *  - #6: a page range reads only those pages, and page markers appear only
 *    when asked. With neither, the TXT is byte-identical to `extractPdfText`.
 */
import { describe, expect, it } from "vitest";
import { PDFDocument, PDFString, StandardFonts } from "pdf-lib";
import { extractPdfText } from "./text";
import {
  extractTextWithOptions,
  pageMarker,
  unreadablePageMarker,
  windowsText,
} from "./pdf-to-text-options";
import { brokenFixtureWords, brokenPagePdf } from "@/tests/broken-page-pdf";

const legacy = async () =>
  (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as Pick<
    typeof import("pdfjs-dist"),
    "getDocument"
  >;

/** Four pages; page 3 is blank. */
async function plainPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 4; i += 1) {
    const page = doc.addPage([300, 300]);
    if (i !== 3) {
      page.drawText(`alpha ${i} first line`, { x: 20, y: 200, size: 12, font });
      page.drawText(`alpha ${i} second line`, {
        x: 20,
        y: 180,
        size: 12,
        font,
      });
    }
  }
  return doc.save();
}

describe("pdf-to-text#3: one unreadable page does not cost the others", () => {
  it("health: the fixture's page 2 really fails extractPdfText as it was", async () => {
    await expect(
      extractPdfText(await brokenPagePdf(), legacy),
    ).rejects.toThrow();
  });

  it("keeps pages 1, 3 and 4 and marks page 2 where it was", async () => {
    const result = await extractTextWithOptions(
      await brokenPagePdf(),
      {},
      legacy,
    );
    expect(result.unreadable).toEqual([2]);
    expect(result.text).toBe(
      [
        brokenFixtureWords(1),
        unreadablePageMarker(2),
        brokenFixtureWords(3),
        brokenFixtureWords(4),
      ].join("\n\n"),
    );
  });

  it("reports a count after each page", async () => {
    const counts: string[] = [];
    await extractTextWithOptions(
      await plainPdf(),
      { onPage: (done, total) => counts.push(`${done}/${total}`) },
      legacy,
    );
    expect(counts).toEqual(["1/4", "2/4", "3/4", "4/4"]);
  });

  it("stops when cancelled between pages, with an AbortError", async () => {
    const controller = new AbortController();
    const seen: number[] = [];
    await expect(
      extractTextWithOptions(
        await plainPdf(),
        {
          signal: controller.signal,
          onPage: (done) => {
            seen.push(done);
            if (done === 1) controller.abort();
          },
        },
        legacy,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(seen).toEqual([1]);
  });
});

describe("pdf-to-text#6: a page range, and markers only when asked", () => {
  it("DEFAULT: with no options the text is byte-identical to extractPdfText", async () => {
    const bytes = await plainPdf();
    const before = await extractPdfText(bytes, legacy);
    const now = await extractTextWithOptions(bytes, {}, legacy);
    expect(now.text).toBe(before.text);
    expect(now.text).not.toContain("--- Page");
  });

  it("a range reads only the chosen pages", async () => {
    const result = await extractTextWithOptions(
      await plainPdf(),
      { pages: [2, 4] },
      legacy,
    );
    expect(result.text).toContain("alpha 2 first line");
    expect(result.text).toContain("alpha 4 second line");
    expect(result.text).not.toContain("alpha 1");
    expect(result.pages.map((p) => p.pageNumber)).toEqual([2, 4]);
  });

  it("markers: a line before every chosen page, blank ones included", async () => {
    const result = await extractTextWithOptions(
      await plainPdf(),
      { pages: [2, 3, 4], markers: true },
      legacy,
    );
    expect(result.text).toBe(
      [
        `${pageMarker(2)}\nalpha 2 first line\nalpha 2 second line`,
        pageMarker(3),
        `${pageMarker(4)}\nalpha 4 first line\nalpha 4 second line`,
      ].join("\n\n"),
    );
    // The markers say nothing about whether the PDF has text.
    expect(result.hasText).toBe(true);
  });
});

describe("pdf-to-text#7: comments, and the file for Excel and older Windows", () => {
  it("leaves out a sticky note's words and a text box annotation's", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([300, 300]);
    page.drawText("printed words", { x: 20, y: 200, size: 12, font });
    const annotation = (
      Subtype: string,
      words: string,
      more: Record<string, string> = {},
    ) => {
      // Drawn as an editor saves it: the words are in its appearance too.
      const look = doc.context.stream(`BT /F 12 Tf (${words}) Tj ET`, {
        Type: "XObject",
        Subtype: "Form",
        BBox: [0, 0, 100, 20],
        Resources: { Font: { F: font.ref } },
      });
      return doc.context.register(
        doc.context.obj({
          Type: "Annot",
          Subtype,
          Rect: [20, 100, 120, 120],
          Contents: PDFString.of(words),
          AP: { N: doc.context.register(look) },
          ...Object.fromEntries(
            Object.entries(more).map(([k, v]) => [k, PDFString.of(v)]),
          ),
        }),
      );
    };
    page.node.addAnnot(annotation("Text", "stickywords"));
    page.node.addAnnot(
      annotation("FreeText", "boxwords", { DA: "/Helv 12 Tf 0 g" }),
    );
    const bytes = await doc.save({ useObjectStreams: false });
    // Health check: the file does carry both.
    const raw = Buffer.from(bytes).toString("latin1");
    expect(raw).toContain("(stickywords)");
    expect(raw).toContain("(boxwords)");

    const { text } = await extractTextWithOptions(bytes, {}, legacy);
    expect(text).toBe("printed words");
  });

  it("marks the text as UTF-8 and ends every line as Windows does, once", () => {
    const mark = String.fromCharCode(0xfeff);
    expect(windowsText("a\nb\n\nc")).toBe(`${mark}a\r\nb\r\n\r\nc`);
    expect(windowsText("a\r\nb")).toBe(`${mark}a\r\nb`);
  });
});
