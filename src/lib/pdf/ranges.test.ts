import { describe, expect, it } from "vitest";
import {
  formatPageNumbers,
  formatRange,
  PageRangeError,
  parsePageList,
  parseRanges,
  rangesEveryN,
  rangesPerPage,
  rangeToIndices,
} from "./ranges";
import {
  buildSplitParts,
  oddEvenParts,
  SPLIT_TITLE_MAX_CHARS,
} from "./split-parts";

describe("parsePageList", () => {
  it("parses single pages into 0-based indices", () => {
    expect(parsePageList("1", 5)).toEqual([0]);
    expect(parsePageList("3", 5)).toEqual([2]);
  });

  it("parses ranges and expands them", () => {
    expect(parsePageList("1-3", 5)).toEqual([0, 1, 2]);
  });

  it("parses mixed lists, de-duplicates, and sorts", () => {
    expect(parsePageList("3, 1-2, 3", 5)).toEqual([0, 1, 2]);
  });

  it("supports open-ended ranges (N- and -M)", () => {
    expect(parsePageList("3-", 5)).toEqual([2, 3, 4]);
    expect(parsePageList("-2", 5)).toEqual([0, 1]);
  });

  it("ignores whitespace and newlines between tokens", () => {
    expect(parsePageList(" 1 , 2 \n 4 ", 5)).toEqual([0, 1, 3]);
  });

  it("throws on empty input", () => {
    expect(() => parsePageList("   ", 5)).toThrow(PageRangeError);
  });

  it("throws on non-numeric tokens", () => {
    expect(() => parsePageList("abc", 5)).toThrow(PageRangeError);
    expect(() => parsePageList("1-x", 5)).toThrow(PageRangeError);
  });

  it("throws when a page is out of range", () => {
    expect(() => parsePageList("6", 5)).toThrow(/out of range/);
    expect(() => parsePageList("0", 5)).toThrow(/start at 1/);
  });

  it("throws on backwards ranges", () => {
    expect(() => parsePageList("4-2", 5)).toThrow(/backwards/);
  });
});

describe("parseRanges", () => {
  it("keeps each token as its own inclusive 0-based range", () => {
    expect(parseRanges("1-3, 5", 8)).toEqual([
      { start: 0, end: 2 },
      { start: 4, end: 4 },
    ]);
  });

  it("throws on empty input", () => {
    expect(() => parseRanges("", 8)).toThrow(PageRangeError);
  });
});

describe("rangesEveryN", () => {
  it("chunks pages into fixed sizes, clamping the last chunk", () => {
    expect(rangesEveryN(7, 3)).toEqual([
      { start: 0, end: 2 },
      { start: 3, end: 5 },
      { start: 6, end: 6 },
    ]);
  });

  it("returns one chunk when size exceeds the page count", () => {
    expect(rangesEveryN(3, 10)).toEqual([{ start: 0, end: 2 }]);
  });

  it("throws on a non-positive size", () => {
    expect(() => rangesEveryN(5, 0)).toThrow(PageRangeError);
  });
});

describe("rangesPerPage", () => {
  it("returns one single-page range per page", () => {
    expect(rangesPerPage(3)).toEqual([
      { start: 0, end: 0 },
      { start: 1, end: 1 },
      { start: 2, end: 2 },
    ]);
  });
});

describe("rangeToIndices / formatRange", () => {
  it("expands an inclusive range into indices", () => {
    expect(rangeToIndices({ start: 2, end: 5 })).toEqual([2, 3, 4, 5]);
  });

  it("formats single pages and ranges (1-based)", () => {
    expect(formatRange({ start: 0, end: 0 })).toBe("1");
    expect(formatRange({ start: 2, end: 4 })).toBe("3–5");
  });
});

describe("buildSplitParts", () => {
  it("names parts with zero-padded sequence and page labels", () => {
    const parts = buildSplitParts("report", [
      { start: 0, end: 2 },
      { start: 3, end: 3 },
    ]);
    expect(parts).toEqual([
      { name: "report-1-pages-1-3.pdf", indices: [0, 1, 2] },
      { name: "report-2-page-4.pdf", indices: [3] },
    ]);
  });

  it("zero-pads the sequence when there are 10+ parts", () => {
    const parts = buildSplitParts("doc", rangesPerPage(10));
    expect(parts[0]!.name).toBe("doc-01-page-1.pdf");
    expect(parts[9]!.name).toBe("doc-10-page-10.pdf");
  });

  it("falls back to a default base name when blank", () => {
    const parts = buildSplitParts("  ", [{ start: 0, end: 0 }]);
    expect(parts[0]!.name).toBe("document-1-page-1.pdf");
  });
});

describe("formatPageNumbers", () => {
  it("compresses runs into en-dash ranges", () => {
    expect(formatPageNumbers([2, 7, 8, 9])).toBe("2, 7–9");
    expect(formatPageNumbers([1])).toBe("1");
    expect(formatPageNumbers([3, 4])).toBe("3–4");
    expect(formatPageNumbers([])).toBe("");
  });

  it("sorts and de-duplicates its input", () => {
    expect(formatPageNumbers([9, 2, 8, 7, 8])).toBe("2, 7–9");
  });

  it("round-trips through the parser users type ranges into", () => {
    // The label must name the same pages the reader could type back in.
    const pageCount = 40;
    const sets = [[2], [1, 2, 3], [2, 7, 8, 9], [1, 3, 5, 6, 7, 40], [40]];
    for (const pages of sets) {
      const typed = formatPageNumbers(pages).replace(/–/g, "-");
      expect(parsePageList(typed, pageCount).map((i) => i + 1)).toEqual(pages);
    }
  });
});

describe("oddEvenParts (audit split-pdf#6)", () => {
  it("puts pages 1, 3, 5 … in one part and 2, 4, 6 … in the other", () => {
    expect(oddEvenParts("scan", 5)).toEqual([
      { name: "scan-odd-pages.pdf", indices: [0, 2, 4] },
      { name: "scan-even-pages.pdf", indices: [1, 3] },
    ]);
  });
  it("every page lands in exactly one part", () => {
    const parts = oddEvenParts("x", 8);
    expect(parts.flatMap((p) => p.indices).sort((a, b) => a - b)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7,
    ]);
  });
  it("a one-page document has no even part", () => {
    expect(oddEvenParts("one", 1)).toEqual([
      { name: "one-odd-pages.pdf", indices: [0] },
    ]);
  });
  it("sanitises the base like every other part name", () => {
    expect(oddEvenParts("Q3: plan?", 2)[0]!.name).toBe("Q3 plan-odd-pages.pdf");
  });
});

describe("buildSplitParts with titles (audit split-pdf#5)", () => {
  const ranges = [
    { start: 0, end: 0 },
    { start: 1, end: 2 },
    { start: 3, end: 4 },
  ];
  it("names a part after its title, keeping the sequence number first", () => {
    expect(
      buildSplitParts("book", ranges, [
        undefined,
        "Chapter 2",
        "Chapter 3",
      ]).map((p) => p.name),
    ).toEqual([
      "book-1-page-1.pdf",
      "book-2-Chapter 2.pdf",
      "book-3-Chapter 3.pdf",
    ]);
  });
  it("a title is made safe for every file system, and a blank one keeps the page span", () => {
    const names = buildSplitParts("book", ranges, [
      "  ",
      'Q3: "plan"? / notes.',
      "x".repeat(200),
    ]).map((p) => p.name);
    expect(names[0]).toBe("book-1-page-1.pdf");
    expect(names[1]).toBe("book-2-Q3 plan notes.pdf");
    expect(names[2]!.length).toBeLessThanOrEqual(
      "book-3-".length + SPLIT_TITLE_MAX_CHARS + ".pdf".length,
    );
  });
  it("without titles the names are what they always were", () => {
    expect(buildSplitParts("book", ranges).map((p) => p.name)).toEqual([
      "book-1-page-1.pdf",
      "book-2-pages-2-3.pdf",
      "book-3-pages-4-5.pdf",
    ]);
  });
});

/**
 * Audit remove-pages#4 (2026-12-06): what people paste. A list copied from a
 * word processor or a web page writes its ranges with an en dash ("1–3"), a
 * minus sign or an em dash, and a list typed by hand is often spaced ("1 3
 * 5") or semicolon-separated ("1;3"). Each was refused as "isn't a valid
 * page or range". The corpus runs BOTH ways: every accepted form must parse
 * to the pages beside it, and every refused form must still be refused, so a
 * grammar that grew too loose fails as surely as one that stayed too tight.
 * The dashes are built from char codes so no look-alike character hides in
 * this file.
 */
describe("pasted page lists (audit remove-pages#4)", () => {
  const EN = String.fromCharCode(0x2013);
  const EM = String.fromCharCode(0x2014);
  const MINUS = String.fromCharCode(0x2212);
  const ACCEPTED: readonly [string, number[]][] = [
    [`1${EN}3`, [0, 1, 2]],
    [`1${EM}3`, [0, 1, 2]],
    [`1${MINUS}3`, [0, 1, 2]],
    [`1 ${EN} 3`, [0, 1, 2]],
    ["1 - 3", [0, 1, 2]],
    ["1 -3", [0, 1, 2]],
    ["1- 3", [0, 1, 2]],
    ["1 3 5", [0, 2, 4]],
    ["1  3\t5", [0, 2, 4]],
    ["1;3", [0, 2]],
    ["1; 3;5", [0, 2, 4]],
    [`2${EN}`, [1, 2, 3, 4, 5]],
    [`${EN}2`, [0, 1]],
    ["4 -", [3, 4, 5]],
    ["- 2", [0, 1]],
    [`1${EN}2 5`, [0, 1, 4]],
    [`1, 3${EN}4; 6`, [0, 2, 3, 5]],
    // What it always accepted still reads the same.
    ["1-3, 5", [0, 1, 2, 4]],
    [" 1 , 2 \n 4 ", [0, 1, 3]],
  ];
  const REFUSED: readonly string[] = [
    "1..3",
    "1.3",
    "1 to 3",
    "1~3",
    "1--3",
    `1${EN}${EN}3`,
    "1-2-3",
    "a",
    "1/3",
    "#3",
    "3-1",
  ];

  for (const [text, pages] of ACCEPTED) {
    it(`accepts ${JSON.stringify(text)}`, () => {
      expect(parsePageList(text, 6)).toEqual(pages);
    });
  }
  for (const text of REFUSED) {
    it(`still refuses ${JSON.stringify(text)}`, () => {
      expect(() => parsePageList(text, 6)).toThrow(PageRangeError);
    });
  }

  it("a pasted range is one range for Split, not one file per page", () => {
    expect(parseRanges(`1${EN}3 4${EM}6`, 6)).toEqual([
      { start: 0, end: 2 },
      { start: 3, end: 5 },
    ]);
    // Positive control: the same text with commas, as it always parsed.
    expect(parseRanges("1-3, 4-6", 6)).toEqual(
      parseRanges(`1${EN}3 4${EM}6`, 6),
    );
  });

  it("what reaches a worker job is the canonical spans, whatever was pasted", async () => {
    const { typedPageSpans } = await import("./typed-page-spans");
    for (const text of [`1${EN}3`, "1 - 3", `1${MINUS}3`]) {
      expect(typedPageSpans(text, 10)).toEqual({ ok: true, spans: [[1, 3]] });
    }
    expect(typedPageSpans("1 3;5", 10)).toEqual({
      ok: true,
      spans: [
        [1, 1],
        [3, 3],
        [5, 5],
      ],
    });
    // Health: a refused form is refused on the wire path too.
    expect(typedPageSpans("1..3", 10).ok).toBe(false);
  });

  it("an error names the token as the person typed it", () => {
    expect(() => parsePageList("1..3", 6)).toThrow(`"1..3"`);
  });
});
