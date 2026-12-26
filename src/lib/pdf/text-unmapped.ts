import type { ExtractedPdfText } from "./text";

const NUL = /\u0000/g;

/**
 * PDF to Text's output without the NUL characters (U+0000) pdf.js returns
 * for a glyph the PDF gives no letter for, and how many there were.
 *
 * Review of audit search-demand#10 (2026-11-29): an ordinary Bangla PDF
 * printed by Chromium (src/tests/fixtures/bangla-text) came out of PDF to
 * Text with a NUL wherever a joined letter was drawn, 17 in three lines,
 * and those NULs went into the downloaded .txt, which some editors and
 * scripts refuse or cut short. That file says beside its shapes what they
 * are, and since 2026-12-26 they are read (`./named-letters`); a PDF that
 * says nothing still gives a NUL for each. They carry no text, so they are dropped, and
 * the count is kept so the panel can say letters are missing instead of
 * handing over a file that looks complete.
 *
 * The joined text and each page's text are cleaned the same way; the page
 * separators hold no NUL, so the joined text stays the pages' join. Only
 * PDF to Text uses this. `extractPdfText` itself is unchanged: its
 * `characterCount` is what the AI tools declare and the worker measures,
 * and Translate's page offsets depend on its text. Only a type comes from
 * ./text, so this module reads no page (text-reading-order.test.ts).
 *
 * A feature module of its own so the runner's lazy chunk gains it and no
 * first-load module gains an export.
 */
export function withoutUnmappedGlyphs<T extends ExtractedPdfText>(
  extracted: T,
): T & { unmapped: number } {
  const unmapped = extracted.text.match(NUL)?.length ?? 0;
  if (unmapped === 0) return { ...extracted, unmapped };
  const text = extracted.text.replace(NUL, "");
  const pages = extracted.pages.map((page) => {
    const clean = page.text.replace(NUL, "");
    return clean === page.text
      ? page
      : { ...page, text: clean, characterCount: clean.length };
  });
  return {
    ...extracted,
    pages,
    text,
    characterCount: text.length,
    hasText: text.trim().length > 0,
    unmapped,
  };
}
