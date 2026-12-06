// @native-canvas
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  addPageNumbers,
  numberingPlan,
  PAGE_NUMBER_TOKENS,
  pageNumberPlanProblem,
  previewPageNumber,
} from "./page-numbers";
import { PDFJS_DOCUMENT_DEFAULTS } from "./wasm-assets";

/**
 * Which pages get a number, typed as a list, and the file's real page count
 * as a token (audit page-numbers#5, 2026-11-06). Numbering was one run from
 * Start on page, and {total} is the last number printed, so "Page 3 of 12"
 * on chosen pages of a twelve-page file could not be made.
 *
 * Read at the consumer: pdf.js extracts each page's text from the SAVED
 * file, so a label on an unlisted page, or the wrong count, shows up here
 * whatever the engine believes it drew. The list grammar is the shared
 * page-list parser's (`ranges.ts`); only plain "3-10, 12" forms are used,
 * so a grammar change there cannot redden this file.
 */

async function blank(pages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1) doc.addPage([400, 600]);
  return doc.save();
}

/** Each page's extracted text, joined, trimmed. */
async function pageTexts(bytes: Uint8Array): Promise<string[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    ...PDFJS_DOCUMENT_DEFAULTS,
  });
  const doc = await task.promise;
  try {
    const out: string[] = [];
    for (let n = 1; n <= doc.numPages; n += 1) {
      const content = await (await doc.getPage(n)).getTextContent();
      out.push(
        content.items
          .map((i) => ("str" in i ? i.str : ""))
          .join("")
          .trim(),
      );
    }
    return out;
  } finally {
    await task.destroy();
  }
}

describe("page numbers on the pages you list, with the file's page count", () => {
  it("knows a {pagecount} token", () => {
    expect(PAGE_NUMBER_TOKENS).toContain("pagecount");
  });

  it("labels only the listed pages, and {pagecount} is the file's own count", async () => {
    const out = await addPageNumbers(await blank(12), {
      format: "Page {n} of {pagecount}",
      pageList: "3-10, 12",
    });
    const texts = await pageTexts(out);
    const want = Array.from({ length: 12 }, (_, i) =>
      [3, 4, 5, 6, 7, 8, 9, 10, 12].includes(i + 1)
        ? `Page ${i + 1} of 12`
        : "",
    );
    expect(texts).toEqual(want);
  });

  it("{pagecount} counts every page even when numbering starts later and skips the end", async () => {
    const out = await addPageNumbers(await blank(6), {
      format: "{n} / {total} ({pagecount})",
      startPage: 2,
      skipLast: 1,
    });
    expect(await pageTexts(out)).toEqual([
      "",
      "1 / 4 (6)",
      "2 / 4 (6)",
      "3 / 4 (6)",
      "4 / 4 (6)",
      "",
    ]);
  });

  it("{total} is still the last number printed on the listed pages", async () => {
    const plan = numberingPlan(12, { pages: [2, 3, 4] });
    expect(plan.stamps.map((s) => s.index)).toEqual([2, 3, 4]);
    expect(plan.stamps.map((s) => s.n)).toEqual([3, 4, 5]);
    expect(plan.total).toBe(5);
  });

  it("a list naming no real page is refused in the parser's words before the run", async () => {
    const problem = pageNumberPlanProblem(12, {
      format: "{n}",
      pageList: "15",
    });
    expect(problem).toBeTruthy();
    await expect(
      addPageNumbers(await blank(12), { format: "{n}", pageList: "15" }),
    ).rejects.toThrow(problem!);
  });

  it("positive control: without a list every page is numbered, as before", async () => {
    const out = await addPageNumbers(await blank(3), {
      format: "Page {n} of {total}",
    });
    expect(await pageTexts(out)).toEqual([
      "Page 1 of 3",
      "Page 2 of 3",
      "Page 3 of 3",
    ]);
  });

  it("the preview fills {pagecount} the way the run does", () => {
    expect(
      previewPageNumber("Page {n} of {pagecount}", 3, 10, "arabic", 12),
    ).toBe("Page 3 of 12");
  });
});
