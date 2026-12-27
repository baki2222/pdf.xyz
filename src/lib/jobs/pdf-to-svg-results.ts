/**
 * Client-facing result metadata for `pdf-to-svg`: which pages became an SVG,
 * which of them are only a picture or blank, and which were left out and why.
 * Page numbers only, never a word of the document.
 *
 * Imported by `./results` (the sanitizer) and by the panel; the sentences built
 * from it live beside the panel.
 */
import { SVG_LETTERS, type SvgLetters } from "./pdf-to-svg-options";

/** One job makes at most this many pages; the rest is named, not hidden. */
export const MAX_SVG_PAGES = 200;

/** The most page numbers a list of left-out pages holds. */
export const MAX_LEFT_OUT_LISTED = 2000;

export const LEFT_OUT_REASONS = [
  /** Its SVG would be too large, or it asked for too much work. */
  "tooLarge",
  /** The converter could not draw it, or lost a picture of it. */
  "unreadable",
  /** Past the pages, the size or the time of one job. */
  "notReached",
] as const;
export type LeftOutReason = (typeof LEFT_OUT_REASONS)[number];

export const PRINT_COLOURS = [
  /** Found, and not turned into screen colours. */
  "kept",
  /** The file could not be read far enough to say whether it has any. */
  "unchecked",
] as const;
export type PrintColours = (typeof PRINT_COLOURS)[number];

export interface PdfToSvgResultMeta {
  /** Pages in the PDF. */
  pageCount: number;
  letters: SvgLetters;
  /** The 1-based pages in the download, ascending. */
  made: number[];
  /** Those of them that hold a picture and no line, area or letter. */
  pictureOnly: number[];
  /**
   * Those with nothing to see on them, in the PDF too; absent when there are
   * none.
   */
  empty?: number[];
  /**
   * Those with a repeating pattern or an outlined letter that may have come out
   * wrong: the step that puts it right could not run, did not find the letter,
   * or could not tell a stretched page from stretched letters. Absent when
   * there are none.
   */
  compare?: number[];
  /** Chosen pages that are not in the download. */
  leftOut: Record<LeftOutReason, number[]>;
  /** Colours made for print that may look wrong; absent when there are none. */
  printColours?: PrintColours;
}

export function isPdfToSvgResultMeta(
  value: unknown,
): value is PdfToSvgResultMeta {
  const raw = value as PdfToSvgResultMeta | null;
  return (
    !!raw &&
    typeof raw === "object" &&
    typeof raw.pageCount === "number" &&
    Array.isArray(raw.made)
  );
}

/** Re-bound an untrusted block: pages that exist, once each, in order. */
export function buildPdfToSvgResultMeta(
  raw: PdfToSvgResultMeta,
): PdfToSvgResultMeta {
  const pageCount =
    Number.isSafeInteger(raw.pageCount) && raw.pageCount > 0
      ? raw.pageCount
      : 0;
  const pages = (value: unknown, most: number): number[] =>
    [
      ...new Set(
        (Array.isArray(value) ? (value as unknown[]) : []).filter(
          (n): n is number =>
            Number.isSafeInteger(n) &&
            (n as number) >= 1 &&
            (n as number) <= pageCount,
        ),
      ),
    ]
      .sort((a, b) => a - b)
      .slice(0, most);
  const made = pages(raw.made, MAX_SVG_PAGES);
  const left = (raw.leftOut ?? {}) as Partial<Record<LeftOutReason, unknown>>;
  const leftOut = (reason: LeftOutReason) =>
    pages(left[reason], MAX_LEFT_OUT_LISTED).filter((n) => !made.includes(n));
  const pictureOnly = pages(raw.pictureOnly, MAX_SVG_PAGES).filter((n) =>
    made.includes(n),
  );
  const empty = pages(raw.empty, MAX_SVG_PAGES).filter(
    (n) => made.includes(n) && !pictureOnly.includes(n),
  );
  const compare = pages(raw.compare, MAX_SVG_PAGES).filter((n) =>
    made.includes(n),
  );
  return {
    pageCount,
    letters: (SVG_LETTERS as readonly unknown[]).includes(raw.letters)
      ? raw.letters
      : "shapes",
    made,
    pictureOnly,
    ...(empty.length > 0 ? { empty } : {}),
    ...(compare.length > 0 ? { compare } : {}),
    leftOut: {
      tooLarge: leftOut("tooLarge"),
      unreadable: leftOut("unreadable"),
      notReached: leftOut("notReached"),
    },
    ...(raw.printColours && PRINT_COLOURS.includes(raw.printColours)
      ? { printColours: raw.printColours }
      : {}),
  };
}
