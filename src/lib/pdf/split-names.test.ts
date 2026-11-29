import { describe, expect, it } from "vitest";
import {
  SPLIT_NAME_MAX_CHARS,
  matchedTextTitle,
  splitFileNames,
  splitSpan,
} from "./split-names";
import { buildSplitParts } from "./split-parts";

/**
 * Split PDF's file names (audit split-pdf#5): a name pattern in every mode,
 * and By text files named after the text they matched.
 */
describe("splitFileNames", () => {
  const parts = [{ indices: [0, 1, 2] }, { indices: [3] }, { indices: [4, 5] }];

  it("fills {name}, {n} and {pages} for every part", () => {
    expect(splitFileNames("report", parts, "{name}-part-{n}")).toEqual([
      "report-part-1.pdf",
      "report-part-2.pdf",
      "report-part-3.pdf",
    ]);
    expect(splitFileNames("report", parts, "{pages} of {name}")).toEqual([
      "pages-1-3 of report.pdf",
      "page-4 of report.pdf",
      "pages-5-6 of report.pdf",
    ]);
  });

  it("pads {n} so a folder sorts in page order", () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ indices: [i] }));
    const names = splitFileNames("a", many, "{n}");
    expect(names[0]).toBe("01.pdf");
    expect(names[11]).toBe("12.pdf");
  });

  it("uses the title where there is one, the page span where there is not", () => {
    const titled = [
      { indices: [0], title: "Chapter 1: Intro?" },
      { indices: [1, 2] },
    ];
    expect(splitFileNames("book", titled, "{title}")).toEqual([
      "Chapter 1 Intro.pdf",
      "pages-2-3.pdf",
    ]);
  });

  it("removes characters no file system takes, from the pattern and the values", () => {
    const names = splitFileNames(
      "Q3: plan?",
      [{ indices: [0], title: 'a/b\\c*d|e"f<g>h\u0001' }],
      "{name} / {title} : x",
    );
    expect(names).toEqual(["Q3 plan abcdefgh x.pdf"]);
    for (const name of names) expect(name).not.toMatch(/[/\\?%*:|"<>]/);
  });

  it("gives a repeated name a number, so no file overwrites another", () => {
    expect(splitFileNames("r", parts, "invoice")).toEqual([
      "invoice.pdf",
      "invoice-2.pdf",
      "invoice-3.pdf",
    ]);
    // Case-insensitively, as Windows and macOS compare names.
    expect(
      splitFileNames(
        "r",
        [
          { indices: [0], title: "Acme" },
          { indices: [1], title: "ACME" },
        ],
        "{title}",
      ),
    ).toEqual(["Acme.pdf", "ACME-2.pdf"]);
  });

  it("caps the name's length, keeping the .pdf ending", () => {
    const [name] = splitFileNames(
      "r",
      [{ indices: [0], title: "x".repeat(500) }],
      "{title}-{n}",
    );
    expect(name!.endsWith(".pdf")).toBe(true);
    expect(name!.length).toBeLessThanOrEqual(SPLIT_NAME_MAX_CHARS + 4);
  });

  it("falls back to the part's default name when the pattern leaves nothing", () => {
    expect(splitFileNames("r", parts.slice(0, 1), " ?*: ")).toEqual([
      "r-1.pdf",
    ]);
  });

  it("with no pattern, names parts exactly as before", () => {
    const ranges = [
      { start: 0, end: 2 },
      { start: 3, end: 3 },
    ];
    const before = buildSplitParts("report", ranges).map((p) => p.name);
    expect(
      splitFileNames(
        "report",
        ranges.map((r) => ({
          indices: Array.from(
            { length: r.end - r.start + 1 },
            (_, i) => r.start + i,
          ),
        })),
        "",
      ),
    ).toEqual(before);
  });
});

describe("splitSpan", () => {
  it("names runs, single pages, odd and even pages", () => {
    expect(splitSpan([4, 5, 6])).toBe("pages-5-7");
    expect(splitSpan([2])).toBe("page-3");
    expect(splitSpan([0, 2, 4])).toBe("odd-pages");
    expect(splitSpan([1, 3, 5])).toBe("even-pages");
    expect(splitSpan([0, 5, 2])).toBe("3-pages");
  });
});

describe("matchedTextTitle", () => {
  const page =
    "ACME Ltd\nInvoice number INV-0042   Date 2026-11-01\nTotal 10.00";

  it("is the matched text and the rest of its line", () => {
    expect(matchedTextTitle(page, "invoice number", false)).toBe(
      "Invoice number INV-0042 Date 2026-11-01",
    );
  });

  it("matches across a line break as the split does", () => {
    expect(
      matchedTextTitle("Order\nnumber 77 here\nnext", "order number", false),
    ).toBe("Order number 77 here");
  });

  it("honours Match case", () => {
    expect(matchedTextTitle(page, "invoice number", true)).toBeUndefined();
  });

  it("is undefined on a page without the text", () => {
    expect(matchedTextTitle(page, "receipt", false)).toBeUndefined();
  });
});
