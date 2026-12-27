/**
 * PDF to SVG's two choices, in the words the panel and the tool page use, and
 * the parser the worker runs on the job's options.
 *
 * `pages` travels as it was typed ("1-3, 8-"), because only the worker always
 * knows how many pages there are: the browser cannot count the pages of a
 * locked PDF. Its characters are checked here, its numbers against the document
 * by the engine (`parsePageList`, the one page grammar).
 *
 * Import-light on purpose: the panel imports it.
 */
import { apiError, type ParseResult } from "./responses";

export const PDF_TO_SVG_TOOL = "pdf-to-svg" as const;

export const SVG_LETTERS = ["shapes", "text"] as const;
export type SvgLetters = (typeof SVG_LETTERS)[number];

export const SVG_LETTERS_LABEL: Readonly<Record<SvgLetters, string>> = {
  shapes: "As shapes",
  text: "As text",
};
export const SVG_LETTERS_HINT: Readonly<Record<SvgLetters, string>> = {
  shapes:
    "Every letter becomes an outline. It looks the same on every computer, and it is what a cutting machine or a logo needs. You can't retype it.",
  text: "The words stay words, so you can change them. They look right only where the PDF's font is installed, and each letter keeps its own place. For Arabic, Hebrew, Hindi or Bengali, shapes are the better choice.",
};

/** What the job route says when no running worker makes SVGs. */
export const SVG_NOT_RUNNING_MESSAGE =
  "Our server can't make SVG files right now. PDF to PNG still works. Nothing was processed.";

/** The most characters of a typed page list. */
export const MAX_SVG_PAGES_TEXT = 200;
const PAGE_LIST = /^[\d\s,;–—−-]+$/;

export interface PdfToSvgOptions {
  letters: SvgLetters;
  /** As typed; null for every page. */
  pages: string | null;
}

function invalid(field: string, message: string): ParseResult<never> {
  return {
    ok: false,
    error: apiError("invalid_request", message, [{ field, message }]),
  };
}

export function parsePdfToSvgOptions(
  options: Record<string, unknown>,
): ParseResult<PdfToSvgOptions> {
  const letters = options.letters ?? "shapes";
  if (!(SVG_LETTERS as readonly unknown[]).includes(letters))
    return invalid(
      "options.letters",
      `\`options.letters\` must be one of: ${SVG_LETTERS.join(", ")}.`,
    );
  const { pages } = options;
  if (
    pages !== undefined &&
    (typeof pages !== "string" ||
      pages.length > MAX_SVG_PAGES_TEXT ||
      (pages.trim() !== "" && !PAGE_LIST.test(pages)))
  )
    return invalid(
      "options.pages",
      "Write the pages as numbers and ranges, for example 1-3, 5.",
    );
  const typed = typeof pages === "string" ? pages.trim() : "";
  return {
    ok: true,
    value: { letters: letters as SvgLetters, pages: typed || null },
  };
}
