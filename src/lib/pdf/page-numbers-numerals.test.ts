// @native-canvas
/**
 * Roman and letter numbering, and a front-matter run before 1, 2, 3 (audit
 * page-numbers#1, 2026-11-29).
 *
 * Read back the way a reader receives it: pdf.js's text layer over the SAVED
 * file, page by page, never the template the engine was handed. Until this
 * change the engine could only print Arabic figures (`formatLabel` stringified
 * `n`), and a thesis whose front matter wants i, ii, iii had to be left blank.
 */
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { PdfEngineError } from "./engine";
import {
  addPageNumbers,
  formatNumeral,
  NUMERALS,
  pageNumberPlanProblem,
  previewPageNumber,
  validatePageNumberFormat,
} from "./page-numbers";
import { numberingPlan } from "./page-plan";
import {
  NUMERAL_MAX,
  NUMERAL_NO_PADDING,
  numeralRangeProblem,
} from "./numerals";
import { PDFJS_DOCUMENT_DEFAULTS } from "./wasm-assets";

async function blankPdf(pages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1) doc.addPage([400, 500]);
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

describe("number styles", () => {
  it("writes each style the way a reader expects", () => {
    const sample = (numeral: (typeof NUMERALS)[number]["value"]) =>
      [1, 2, 3, 4, 9, 14, 26, 27, 40].map((n) =>
        n > 78 && numeral.startsWith("alpha") ? "" : formatNumeral(n, numeral),
      );
    expect(sample("arabic")).toEqual([
      "1",
      "2",
      "3",
      "4",
      "9",
      "14",
      "26",
      "27",
      "40",
    ]);
    expect(sample("roman")).toEqual([
      "i",
      "ii",
      "iii",
      "iv",
      "ix",
      "xiv",
      "xxvi",
      "xxvii",
      "xl",
    ]);
    expect(formatNumeral(1994, "roman-upper")).toBe("MCMXCIV");
    // Letters run a..z, then aa..zz, as Word and PDF page labels write them.
    expect(sample("alpha")).toEqual([
      "a",
      "b",
      "c",
      "d",
      "i",
      "n",
      "z",
      "aa",
      "nn",
    ]);
    expect(formatNumeral(28, "alpha-upper")).toBe("BB");
  });

  it("numbers pages 1-3 i, ii, iii and page 4 as 1 (the thesis case), read from the saved file", async () => {
    const out = await addPageNumbers(await blankPdf(6), {
      format: "{n}",
      frontMatter: { pages: 3, numeral: "roman" },
    });
    expect(await pageTexts(out)).toEqual(["i", "ii", "iii", "1", "2", "3"]);
  });

  it("gives {total} each run's own last number, in its own style", async () => {
    const out = await addPageNumbers(await blankPdf(5), {
      format: "Page {n} of {total}",
      numeral: "roman-upper",
      frontMatter: { pages: 2, numeral: "alpha" },
    });
    expect(await pageTexts(out)).toEqual([
      "Page a of b",
      "Page b of b",
      "Page I of III",
      "Page II of III",
      "Page III of III",
    ]);
  });

  it("keeps a cover counted but blank inside the front matter", async () => {
    const out = await addPageNumbers(await blankPdf(4), {
      format: "{n}",
      skipCover: true,
      frontMatter: { pages: 2, numeral: "roman" },
    });
    expect(await pageTexts(out)).toEqual(["", "ii", "1", "2"]);
  });

  it("leaves a plain run exactly as it was (positive control on the old path)", async () => {
    const out = await addPageNumbers(await blankPdf(3), { format: "{n}" });
    expect(await pageTexts(out)).toEqual(["1", "2", "3"]);
    // No front matter: the plan is the one Header & Footer shares, unchanged.
    expect(numberingPlan(3, { startPage: 2 }).stamps).toEqual([
      { index: 1, n: 1 },
      { index: 2, n: 2 },
    ]);
  });

  it("refuses numbers a style cannot write, before the run", async () => {
    // Roman and letters have no zero.
    expect(
      pageNumberPlanProblem(3, { numeral: "roman", startAt: 0, format: "{n}" }),
    ).toMatch(/zero/i);
    await expect(
      addPageNumbers(await blankPdf(3), {
        format: "{n}",
        numeral: "roman",
        startAt: 0,
      }),
    ).rejects.toThrow(PdfEngineError);
    expect(
      pageNumberPlanProblem(2, {
        numeral: "roman",
        startAt: 3999,
        format: "{n}",
      }),
    ).toMatch(/3999/);
    // A padded width is a figure's idea, never a numeral's.
    expect(() => validatePageNumberFormat("{n:3}", "roman")).toThrow(
      PdfEngineError,
    );
    expect(() => validatePageNumberFormat("{n:3}", "arabic")).not.toThrow();
    // Positive control: a writable plan has no problem.
    expect(
      pageNumberPlanProblem(5, {
        numeral: "alpha",
        format: "{n}",
        frontMatter: { pages: 2, numeral: "roman" },
      }),
    ).toBeNull();
  });

  it("previews with the same formatter the run draws with", () => {
    expect(previewPageNumber("Page {n} of {total}", 4, 9, "roman")).toBe(
      "Page iv of ix",
    );
  });
});

describe("the front matter's style is checked as the main run's is (review of lane w2, 2026-11-29)", () => {
  // A mutant removing the front matter's format check survived: a padded
  // {n:6} with 1, 2, 3 main numbers and Roman front matter then printed the
  // front matter unpadded, with no refusal, while the FAQ says padding works
  // only with 1, 2, 3 and that the tool tells you before the run.
  it("refuses {n:6} when only the front matter is Roman, before the run and in the engine", async () => {
    const options = {
      format: "{n:6}",
      numeral: "arabic" as const,
      frontMatter: { pages: 2, numeral: "roman" as const },
    };
    expect(pageNumberPlanProblem(4, options)).toBe(NUMERAL_NO_PADDING);
    await expect(addPageNumbers(await blankPdf(4), options)).rejects.toThrow(
      NUMERAL_NO_PADDING,
    );
    // Control: the same front matter in 1, 2, 3 takes the padding.
    expect(
      pageNumberPlanProblem(4, {
        ...options,
        frontMatter: { pages: 2, numeral: "arabic" },
      }),
    ).toBeNull();
  });

  it("the FAQ's limits are the code's limits", async () => {
    const { getToolContent } = await import("@/lib/tools/content");
    const faq = getToolContent("page-numbers")!
      .faqs.map((f) => f.a)
      .join(" ");
    const romanStop = NUMERAL_MAX.roman;
    const letterStop = formatNumeral(NUMERAL_MAX.alpha, "alpha");
    // Health check: the limits are the readable ones the copy names.
    expect(letterStop).toBe("zzz");
    expect(faq).toContain(`Roman numerals stop at ${romanStop}`);
    expect(faq).toContain(`letters at ${letterStop}`);
    // Each limit is the last number its style writes: one past it is refused.
    for (const numeral of ["roman", "alpha"] as const) {
      expect(numeralRangeProblem(NUMERAL_MAX[numeral], numeral)).toBeNull();
      expect(
        numeralRangeProblem(NUMERAL_MAX[numeral] + 1, numeral),
      ).not.toBeNull();
    }
  });
});
