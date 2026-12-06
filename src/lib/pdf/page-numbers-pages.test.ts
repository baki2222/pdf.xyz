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

/**
 * Review of fix/audit-w5-w5b (2026-12-06). Two {pagecount} paths had no
 * test: a mutant returning {total} for a padded or roman {pagecount}, and
 * one dropping the file's page count from the roman ceiling check, both
 * stayed green. The copy names {pagecount} beside "padded like {n:6}", so
 * the padded form is a claim too.
 *
 * And the help line under Pages to number says a listed page shows the
 * number it would have had (it once said "page 5 still shows 5", true only
 * from Start on page 1 at First number 1): the labels of a list are the
 * labels of the same settings without a list, on the listed pages.
 */
describe("{pagecount} padded and in numerals, and a listed page's number", () => {
  it("{pagecount:3} pads the file's count, not the last number printed", () => {
    expect(previewPageNumber("{n} of {pagecount:3}", 3, 10, "arabic", 12)).toBe(
      "3 of 012",
    );
  });

  it("{pagecount} in roman numerals is the file's count", () => {
    expect(previewPageNumber("{n} of {pagecount}", 3, 10, "roman", 12)).toBe(
      "iii of xii",
    );
  });

  it("the roman ceiling counts {pagecount}: 5,000 pages are refused with it, allowed without", () => {
    const options = {
      numeral: "roman" as const,
      pageList: "1-3",
    };
    expect(
      pageNumberPlanProblem(5000, { ...options, format: "{n} of {pagecount}" }),
    ).toBeTruthy();
    // Control: the same run printing only {n} and {total} (3 at most).
    expect(
      pageNumberPlanProblem(5000, { ...options, format: "{n} of {total}" }),
    ).toBeNull();
  });

  for (const settings of [
    { startPage: 1, startAt: 1 },
    { startPage: 5, startAt: 1 },
    { startPage: 2, startAt: 40 },
  ]) {
    it(`a listed page shows the number it would have had (${JSON.stringify(settings)})`, async () => {
      const bytes = await blank(12);
      const listed = [3, 4, 5, 6, 7, 8, 9, 10, 12];
      const withList = await pageTexts(
        await addPageNumbers(bytes, {
          format: "{n}",
          ...settings,
          pageList: "3-10, 12",
        }),
      );
      const without = await pageTexts(
        await addPageNumbers(bytes, { format: "{n}", ...settings }),
      );
      // Health: the list leaves pages blank and numbers some.
      expect(withList.filter((t) => t !== "").length).toBeGreaterThan(3);
      expect(withList.some((t, i) => t === "" && without[i] !== "")).toBe(true);
      for (let i = 0; i < 12; i += 1)
        expect(withList[i], `page ${i + 1}`).toBe(
          listed.includes(i + 1) ? without[i] : "",
        );
    });
  }
});
