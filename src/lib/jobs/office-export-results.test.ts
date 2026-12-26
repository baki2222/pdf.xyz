import { describe, expect, it } from "vitest";
import {
  LITTLE_TEXT_CHARS,
  MAX_LISTED_PAGES,
  measureOfficeExportPages,
  type OfficeExportResultMeta,
} from "./office-export-results";
import { sanitizeJobResults } from "./results";

describe("measureOfficeExportPages", () => {
  it("splits pages into none / little / enough text", () => {
    const enough = "x".repeat(LITTLE_TEXT_CHARS);
    const little = "x".repeat(LITTLE_TEXT_CHARS - 1);
    expect(
      measureOfficeExportPages(4, [
        { pageNumber: 1, text: enough },
        { pageNumber: 2, text: little },
        { pageNumber: 4, text: "  \n\t " },
      ]),
    ).toEqual({
      pageCount: 4,
      textPageCount: 2,
      pagesWithoutText: [3, 4],
      littleTextPageCount: 1,
      pagesWithLittleText: [2],
    });
  });

  it("does not let layout padding make a stamp look like a page of text", () => {
    const padded = `RECEIVED${" ".repeat(80)}BATES 000123`;
    expect(
      measureOfficeExportPages(1, [{ pageNumber: 1, text: padded }])
        .littleTextPageCount,
    ).toBe(1);
  });

  it("keeps the counts exact when the lists are capped", () => {
    const meta = measureOfficeExportPages(MAX_LISTED_PAGES + 25, []);
    expect(meta.textPageCount).toBe(0);
    expect(meta.pagesWithoutText).toHaveLength(MAX_LISTED_PAGES);
    expect(meta.pageCount - meta.textPageCount).toBe(MAX_LISTED_PAGES + 25);
  });
});

describe("sanitizeJobResults — the officeExport block", () => {
  it("carries a real block through to the job record", () => {
    const block = measureOfficeExportPages(3, [
      { pageNumber: 1, text: "a sentence that is comfortably long enough" },
    ]);
    expect(sanitizeJobResults({ officeExport: block })?.officeExport).toEqual(
      block,
    );
  });

  it("re-bounds a hostile block: counts clamped, impossible pages dropped", () => {
    const hostile = {
      pageCount: 3.7,
      textPageCount: 99,
      pagesWithoutText: [0, 2, 2, 7, -1, 1.5, "3"],
      littleTextPageCount: -4,
      pagesWithLittleText: "nope",
    } as unknown as OfficeExportResultMeta;
    expect(sanitizeJobResults({ officeExport: hostile })?.officeExport).toEqual(
      {
        pageCount: 3,
        textPageCount: 3,
        pagesWithoutText: [2],
        littleTextPageCount: 0,
        pagesWithLittleText: [],
      },
    );
  });

  it("drops a block that did not come from the contract", () => {
    expect(
      sanitizeJobResults({
        officeExport: { pagesWithoutText: [1] } as never,
      }),
    ).toBeUndefined();
  });
});

/*
 * 2026-10-11: PDF to PowerPoint rebuilds a PDF its page reader cannot read,
 * the way Repair PDF does, before converting it — and says so. The flag
 * travels only as `true`: anything else is no claim at all, and must not
 * turn into one on the way to the panel.
 */
describe("sanitizeJobResults — a PDF rebuilt before conversion", () => {
  const base = measureOfficeExportPages(1, [
    { pageNumber: 1, text: "a sentence that is comfortably long enough" },
  ]);

  it("carries `repairedBeforeConversion: true` to the job record", () => {
    expect(
      sanitizeJobResults({
        officeExport: { ...base, repairedBeforeConversion: true },
      })?.officeExport?.repairedBeforeConversion,
    ).toBe(true);
  });

  it("drops any other value, and adds nothing where the worker said nothing", () => {
    for (const value of [false, 1, "true", null])
      expect(
        sanitizeJobResults({
          officeExport: {
            ...base,
            repairedBeforeConversion: value,
          } as unknown as OfficeExportResultMeta,
        })?.officeExport,
        String(value),
      ).not.toHaveProperty("repairedBeforeConversion");
    expect(
      sanitizeJobResults({ officeExport: base })?.officeExport,
    ).not.toHaveProperty("repairedBeforeConversion");
  });
});

/*
 * The review of 2026-10-17: PDF to Word reports the pages its reader SAW to
 * be empty. The count is bounded by the pages without text, the list holds
 * only pages that exist, and a worker that did not report gets no claim.
 */
describe("sanitizeJobResults — Word's pages seen empty", () => {
  const base = measureOfficeExportPages(4, [
    { pageNumber: 1, text: "a sentence that is comfortably long enough" },
  ]);

  it("carries the count and the pages, re-bounded", () => {
    expect(
      sanitizeJobResults({
        officeExport: { ...base, emptyPageCount: 9, pagesEmpty: [4, 9, 4, 0] },
      })?.officeExport,
    ).toMatchObject({ emptyPageCount: 3, pagesEmpty: [4] });
  });

  it("adds nothing where the worker said nothing", () => {
    const kept = sanitizeJobResults({ officeExport: base })?.officeExport;
    expect(kept).not.toHaveProperty("emptyPageCount");
    expect(kept).not.toHaveProperty("pagesEmpty");
  });
});

/*
 * The review of 2026-10-17: PDF to Word counts the pictures it left out to
 * stay within what one conversion carries. The reasons partition the
 * not-carried count, so the panel cannot say more pictures were left out
 * for a reason than were left out at all.
 */
describe("sanitizeJobResults — pictures left out over budget", () => {
  const base = measureOfficeExportPages(2, [
    { pageNumber: 1, text: "a sentence that is comfortably long enough" },
  ]);

  it("carries the count, bounded by the pictures not carried, and too-large by what is left", () => {
    expect(
      sanitizeJobResults({
        officeExport: {
          ...base,
          picturesNotCarried: 5,
          picturesOverBudget: 4,
          picturesTooLarge: 5,
          pagesMissingPictures: [2],
        },
      })?.officeExport,
    ).toMatchObject({
      picturesNotCarried: 5,
      picturesOverBudget: 4,
      picturesTooLarge: 1,
    });
    expect(
      sanitizeJobResults({
        officeExport: {
          ...base,
          picturesNotCarried: 2,
          picturesOverBudget: 9,
          pagesMissingPictures: [2],
        },
      })?.officeExport,
    ).toMatchObject({ picturesOverBudget: 2, picturesTooLarge: 0 });
  });

  it("adds nothing where the worker said nothing", () => {
    expect(
      sanitizeJobResults({
        officeExport: { ...base, picturesNotCarried: 1, picturesTooLarge: 1 },
      })?.officeExport,
    ).not.toHaveProperty("picturesOverBudget");
  });
});

describe("sanitizeJobResults — pages without their formatting (2026-11-15)", () => {
  const base = measureOfficeExportPages(3, [
    { pageNumber: 1, text: "a sentence that is comfortably long enough" },
    { pageNumber: 2, text: "another sentence that is long enough too" },
  ]);

  it("carries the count bounded by the pages with text, the pages that exist, and the word count", () => {
    expect(
      sanitizeJobResults({
        officeExport: {
          ...base,
          formattingMissingPageCount: 9,
          pagesWithoutFormatting: [2, 2, 7, 1.5, -1, 1],
          unmatchedWords: 12.7,
        },
      })?.officeExport,
    ).toMatchObject({
      formattingMissingPageCount: 2,
      pagesWithoutFormatting: [1, 2],
      unmatchedWords: 12,
    });
  });

  it("caps the list and keeps the count exact", () => {
    const many = measureOfficeExportPages(
      MAX_LISTED_PAGES + 10,
      Array.from({ length: MAX_LISTED_PAGES + 10 }, (_, i) => ({
        pageNumber: i + 1,
        text: "a sentence that is comfortably long enough",
      })),
    );
    const out = sanitizeJobResults({
      officeExport: {
        ...many,
        formattingMissingPageCount: MAX_LISTED_PAGES + 10,
        pagesWithoutFormatting: Array.from(
          { length: MAX_LISTED_PAGES + 10 },
          (_, i) => i + 1,
        ),
      },
    })?.officeExport;
    expect(out?.formattingMissingPageCount).toBe(MAX_LISTED_PAGES + 10);
    expect(out?.pagesWithoutFormatting).toHaveLength(MAX_LISTED_PAGES);
  });

  it("adds nothing where the worker said nothing", () => {
    const out = sanitizeJobResults({ officeExport: base })?.officeExport;
    expect(out).not.toHaveProperty("formattingMissingPageCount");
    expect(out).not.toHaveProperty("pagesWithoutFormatting");
    expect(out).not.toHaveProperty("unmatchedWords");
  });
});

/*
 * #28 slice 4 (2026-11-15): PDF to Word's size fallback left every word's
 * font name out. Like `repairedBeforeConversion`, it travels only as
 * `true`, so the panel's note cannot appear from anything else.
 */
describe("sanitizeJobResults — fonts left out for size", () => {
  const base = measureOfficeExportPages(1, [
    { pageNumber: 1, text: "a sentence that is comfortably long enough" },
  ]);

  it("carries `typefacesDroppedForSize: true` to the job record", () => {
    expect(
      sanitizeJobResults({
        officeExport: { ...base, typefacesDroppedForSize: true },
      })?.officeExport?.typefacesDroppedForSize,
    ).toBe(true);
  });

  it("drops any other value, and adds nothing where the worker said nothing", () => {
    for (const value of [false, 1, "true", null])
      expect(
        sanitizeJobResults({
          officeExport: {
            ...base,
            typefacesDroppedForSize: value,
          } as unknown as OfficeExportResultMeta,
        })?.officeExport,
        String(value),
      ).not.toHaveProperty("typefacesDroppedForSize");
    expect(
      sanitizeJobResults({ officeExport: base })?.officeExport,
    ).not.toHaveProperty("typefacesDroppedForSize");
  });
});

describe("sanitizeJobResults — paragraphs' places left out for size (2026-12-26)", () => {
  const base = measureOfficeExportPages(1, [
    { pageNumber: 1, text: "a sentence that is comfortably long enough" },
  ]);

  it("carries `placementDroppedForSize: true` to the job record", () => {
    expect(
      sanitizeJobResults({
        officeExport: { ...base, placementDroppedForSize: true },
      })?.officeExport?.placementDroppedForSize,
    ).toBe(true);
  });

  it("drops any other value, and adds nothing where the worker said nothing", () => {
    for (const value of [false, 1, "true", null])
      expect(
        sanitizeJobResults({
          officeExport: {
            ...base,
            placementDroppedForSize: value,
          } as unknown as OfficeExportResultMeta,
        })?.officeExport,
        String(value),
      ).not.toHaveProperty("placementDroppedForSize");
    expect(
      sanitizeJobResults({ officeExport: base })?.officeExport,
    ).not.toHaveProperty("placementDroppedForSize");
  });
});
