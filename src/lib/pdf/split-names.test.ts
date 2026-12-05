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

  /*
   * Review of lane w1 (2026-11-29), finding 12: the test above could not
   * fail. Titles are cut to SPLIT_TITLE_MAX_CHARS (60) before the pattern is
   * filled, so "{title}-{n}" never passed 62 characters, and removing the cap
   * stayed green. A long file name, or a pattern that repeats it, does pass
   * the cap — these hold it, and at the cap a repeat still gets its number.
   */
  it("caps a name built from a long file name, and numbers repeats at the cap", () => {
    const base = "b".repeat(300);
    const names = splitFileNames(
      base,
      [{ indices: [0] }, { indices: [1] }],
      "{name}-{name}",
    );
    expect(names.map((n) => n.length)).toEqual([
      SPLIT_NAME_MAX_CHARS + 4,
      SPLIT_NAME_MAX_CHARS + 4,
    ]);
    expect(names[0]).toBe(`${"b".repeat(SPLIT_NAME_MAX_CHARS)}.pdf`);
    expect(names[1]).toBe(`${"b".repeat(SPLIT_NAME_MAX_CHARS - 2)}-2.pdf`);
  });

  it("caps a long typed pattern", () => {
    const [name] = splitFileNames("r", [{ indices: [0] }], "x".repeat(400));
    expect(name).toBe(`${"x".repeat(SPLIT_NAME_MAX_CHARS)}.pdf`);
  });

  /*
   * Finding 6: the help says the builder "removes characters file systems
   * refuse", but it let through names a file system will not make or will
   * hide: Windows' reserved device names, a leading dot (hidden on macOS and
   * Linux), braces from a placeholder typed in capitals, and half an emoji
   * where the cap cut a surrogate pair.
   */
  it("gives a Windows reserved device name a suffix, in any case", () => {
    expect(
      splitFileNames("r", [{ indices: [0] }, { indices: [1] }], "CON"),
    ).toEqual(["CON-file.pdf", "CON-file-2.pdf"]);
    // Windows refuses the device name before ANY extension too.
    const RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
    // Positive control: the check sees the name that shipped.
    expect(RESERVED.test("CON.pdf")).toBe(true);
    for (const reserved of ["prn", "Aux", "NUL", "com1", "LPT9", "CON.backup"])
      expect(
        splitFileNames("r", [{ indices: [0] }], reserved)[0],
        reserved,
      ).not.toMatch(RESERVED);
    // Not reserved: a name that only starts with one.
    expect(splitFileNames("r", [{ indices: [0] }], "CONTRACT")).toEqual([
      "CONTRACT.pdf",
    ]);
  });

  it("strips leading dots, so no file comes out hidden", () => {
    expect(
      splitFileNames("r", [{ indices: [0] }, { indices: [1] }], "..{n}"),
    ).toEqual(["1.pdf", "2.pdf"]);
  });

  it("reads placeholders whatever their case", () => {
    expect(
      splitFileNames(
        "bills",
        [{ indices: [0] }, { indices: [2, 3] }],
        "{Name}-{N}-{PAGES}",
      ),
    ).toEqual(["bills-1-page-1.pdf", "bills-2-pages-3-4.pdf"]);
  });

  it("cuts on whole characters, never through an emoji", () => {
    const [name] = splitFileNames(
      "r",
      [{ indices: [0] }],
      `${"a".repeat(SPLIT_NAME_MAX_CHARS - 1)}😀😀`,
    );
    const stem = name!.slice(0, -".pdf".length);
    expect(stem).toBe(`${"a".repeat(SPLIT_NAME_MAX_CHARS - 1)}😀`);
    // No lone surrogate anywhere in the name.
    expect(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(
        name!,
      ),
    ).toBe(false);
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

/**
 * Titles are cut on whole characters too (review of audit wave 4, lane w1):
 * the title cuts once counted UTF-16 units, so an emoji across character 60
 * left half of itself in the file name, which a UTF-8 ZIP name cannot hold.
 * Checked through the whole chain (title, then the file name the user saves),
 * for By text and for By bookmarks.
 */
describe("titles never hold half an emoji", () => {
  const LONE_SURROGATE =
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  // "Invoice " is 8 characters; 51 more puts the first emoji's two halves at
  // UTF-16 units 59 and 60, across the 60-character cut.
  const line = `Invoice ${"x".repeat(51)}😀😀 tail`;

  it("positive control: the detector sees a lone half", () => {
    expect(LONE_SURROGATE.test(line.slice(0, 60))).toBe(true);
    expect(LONE_SURROGATE.test(line)).toBe(false);
  });

  it("By text: the title and its file name keep the emoji whole", () => {
    const title = matchedTextTitle(line, "Invoice", false);
    expect(title).toBe(`Invoice ${"x".repeat(51)}😀`);
    const [name] = splitFileNames("doc", [{ indices: [0], title }], "");
    expect(LONE_SURROGATE.test(name!)).toBe(false);
    expect(name).toContain("😀");
  });

  it("By bookmarks: the file name keeps the emoji whole", () => {
    const [part] = buildSplitParts("doc", [{ start: 0, end: 0 }], [line]);
    expect(LONE_SURROGATE.test(part!.name)).toBe(false);
    expect(part!.name).toBe(`doc-1-Invoice ${"x".repeat(51)}😀.pdf`);
  });
});
