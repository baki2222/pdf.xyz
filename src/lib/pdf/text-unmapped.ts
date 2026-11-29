import { assembleExtraction, type ExtractedPdfText } from "./text";

/**
 * PDF to Text's output without the NUL characters (U+0000) pdf.js returns
 * for a glyph the PDF gives no letter for, and how many there were.
 *
 * Review of audit search-demand#10 (2026-11-29): an ordinary Bangla PDF
 * printed by Chromium (src/tests/fixtures/bangla-text) came out of PDF to
 * Text with a NUL wherever a joined letter was drawn, 17 in three lines,
 * and those NULs went into the downloaded .txt, which some editors and
 * scripts refuse or cut short. They carry no text, so they are dropped, and
 * the count is kept so the panel can say letters are missing instead of
 * handing over a file that looks complete.
 *
 * Only PDF to Text uses this. `extractPdfText` itself is unchanged: its
 * `characterCount` is what the AI tools declare and the worker measures,
 * and Translate's page offsets depend on its text.
 *
 * A feature module of its own so the runner's lazy chunk gains it and no
 * first-load module gains an export.
 */
export function withoutUnmappedGlyphs<T extends ExtractedPdfText>(
  extracted: T,
): T & { unmapped: number } {
  let unmapped = 0;
  const pages = extracted.pages.map((page) => {
    const text = page.text.replace(/\u0000/g, () => {
      unmapped += 1;
      return "";
    });
    return text === page.text
      ? page
      : { ...page, text, characterCount: text.length };
  });
  if (unmapped === 0) return { ...extracted, unmapped };
  return {
    ...extracted,
    ...assembleExtraction(extracted.pageCount, pages),
    unmapped,
  };
}
