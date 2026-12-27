// @vitest-environment node
/** PDF to SVG's options and result block: what is refused, and what is kept. */
import { describe, expect, it } from "vitest";
import { MAX_SVG_PAGES_TEXT, parsePdfToSvgOptions } from "./pdf-to-svg-options";
import {
  MAX_LEFT_OUT_LISTED,
  MAX_SVG_PAGES,
  type PdfToSvgResultMeta,
} from "./pdf-to-svg-results";
import { sanitizeJobResults } from "./results";

const parsed = (options: Record<string, unknown>) => {
  const result = parsePdfToSvgOptions(options);
  return result.ok ? result.value : result.error.body.error.message;
};

describe("the options", () => {
  it("nothing chosen is every page, letters as shapes", () => {
    const all = { letters: "shapes", pages: null };
    expect(parsed({})).toEqual(all);
    expect(parsed({ letters: "shapes", pages: "  " })).toEqual(all);
    // A sealed password beside them is another parser's.
    expect(parsed({ password: "x" })).toEqual(all);
  });

  it("the pages stay as they were typed", () => {
    expect(parsed({ letters: "text", pages: " 1-3, 8- " })).toEqual({
      letters: "text",
      pages: "1-3, 8-",
    });
  });

  it.each([
    [{ letters: "outlines" }, /must be one of: shapes, text/],
    [{ letters: ["text"] }, /must be one of/],
    [{ pages: "all" }, /numbers and ranges/],
    [{ pages: 3 }, /numbers and ranges/],
    [{ pages: ["1"] }, /numbers and ranges/],
    [{ pages: "1 -o x" }, /numbers and ranges/],
    [{ pages: "1,".repeat(MAX_SVG_PAGES_TEXT) }, /numbers and ranges/],
  ])("refuses %j", (options, said) => {
    expect(parsed(options)).toMatch(said);
  });
});

describe("the result block", () => {
  const good: PdfToSvgResultMeta = {
    pageCount: 5,
    letters: "text",
    made: [1, 2, 4],
    pictureOnly: [4],
    leftOut: { tooLarge: [3], unreadable: [], notReached: [5] },
  };
  const kept = (svg: unknown) => sanitizeJobResults({ svg } as never)?.svg;

  it("a true one passes unchanged", () => {
    expect(kept(good)).toEqual(good);
  });

  it("print colours are one of two words, or not there", () => {
    for (const printColours of ["kept", "unchecked"] as const)
      expect(kept({ ...good, printColours })).toEqual({
        ...good,
        printColours,
      });
    for (const printColours of ["salary", 1, null, ["kept"]])
      expect(kept({ ...good, printColours })).toEqual(good);
  });

  it("empty pages are pages of the download, or not there", () => {
    expect(kept({ ...good, empty: [2, 1, 2] })).toEqual({
      ...good,
      empty: [1, 2],
    });
    // Page 3 is not in the download, and page 4 is a picture.
    for (const empty of [[3], [4], [], "1", null, [0, 9]])
      expect(kept({ ...good, empty })).toEqual(good);
  });

  it("pages to compare are pages of the download, or not there", () => {
    // One that is only a picture may be among them.
    expect(kept({ ...good, compare: [4, 1, 1, 3, 9] })).toEqual({
      ...good,
      compare: [1, 4],
    });
    for (const compare of [[3], [], "1", null])
      expect(kept({ ...good, compare })).toEqual(good);
  });

  it("a block that is not one is dropped", () => {
    for (const bad of [null, "x", {}, { pageCount: 3 }, { made: [1] }])
      expect(kept(bad)).toBeUndefined();
  });

  it("keeps pages that exist, once each, and no word", () => {
    expect(
      kept({
        ...good,
        letters: "<b>",
        made: [4, 4, 2, 9, 0, -1, 1.5, "1"],
        pictureOnly: [2, 3, "2"],
        leftOut: { tooLarge: [2, 3], unreadable: "3", extra: [1] },
        name: "salary.pdf",
      }),
    ).toEqual({
      pageCount: 5,
      letters: "shapes",
      made: [2, 4],
      pictureOnly: [2],
      leftOut: { tooLarge: [3], unreadable: [], notReached: [] },
    });
  });

  it("is bounded", () => {
    const every = Array.from({ length: 9_000 }, (_, n) => n + 1);
    const block = kept({
      ...good,
      pageCount: 9_000,
      made: every,
      leftOut: { ...good.leftOut, notReached: every },
    })!;
    expect(block.made).toHaveLength(MAX_SVG_PAGES);
    expect(block.leftOut.notReached.length).toBeLessThanOrEqual(
      MAX_LEFT_OUT_LISTED,
    );
    expect(block.leftOut.notReached[0]).toBe(MAX_SVG_PAGES + 1);
  });
});
