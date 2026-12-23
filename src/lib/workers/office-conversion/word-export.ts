/**
 * Word to PDF's "PDF type" (audit wave 2 word-to-pdf#7, 2026-12-23).
 *
 * Measured in the worker image (LibreOffice 7.4.7.2) before this was
 * written: the plain export already turns headings into nested bookmarks and
 * keeps web links and links inside the document, for .docx, .doc, .odt and
 * .rtf alike, so neither is an option here. (A .docx link whose text does not
 * use Word's Hyperlink style is lost, and so are a link on a drawn shape and one
 * to Word's "Top of the Document", hence the hint's exact words.) What it does not do is tag the
 * file or declare PDF/A. Both are filter options of the same Writer export,
 * passed as JSON on `--convert-to` like `CALC_SINGLE_PAGE_SHEETS_TARGET`:
 * `UseTaggedPDF`, and `SelectPdfVersion` 2, which writes PDF/A-2b.
 *
 * One list, not two boxes: a PDF/A-2b file from this export is tagged as
 * well, so the two never combine. The panel offers it only while the live
 * worker proves `wordExportOptions`; an older image would ignore the key and
 * hand back an ordinary PDF. Pure strings: safe for the panel's chunk.
 */

export const WORD_PDF_TYPE_OPTION = "pdfType";
export const WORD_PDF_TYPE_LABEL = "PDF type";

export type WordPdfType = "tagged" | "pdfa-2b";

/** The list, in order; null is the plain export and sends nothing. */
export const WORD_PDF_TYPES: ReadonlyArray<{
  readonly value: WordPdfType | null;
  readonly label: string;
  readonly hint: string;
}> = [
  {
    value: null,
    label: "Standard PDF",
    hint: "Headings become bookmarks. Links on text in Word's Hyperlink style stay clickable, except a link to the top of the document.",
  },
  {
    value: "tagged",
    label: "Tagged PDF",
    hint: "Also marks which text is a heading, a paragraph or a link, for screen readers.",
  },
  {
    value: "pdfa-2b",
    label: "PDF/A-2b",
    hint: "For archives that ask for PDF/A. It is tagged too. We check that the file declares PDF/A-2b, not that it passes a validator.",
  },
];

/** "Tagged PDF or PDF/A-2b": the choices beside the plain one, for copy. */
export const WORD_PDF_TYPE_WORDS = WORD_PDF_TYPES.flatMap((t) =>
  t.value ? [t.label] : [],
).join(" or ");

export type WordPdfTypeParse =
  { ok: true; value: WordPdfType | null } | { ok: false; message: string };

/** Read the choice from a job's option bag; anything unknown is refused. */
export function parseWordPdfType(
  options: Record<string, unknown>,
): WordPdfTypeParse {
  const raw = options[WORD_PDF_TYPE_OPTION];
  if (raw === undefined) return { ok: true, value: null };
  if (raw === "tagged" || raw === "pdfa-2b") return { ok: true, value: raw };
  return {
    ok: false,
    message: `\`options.${WORD_PDF_TYPE_OPTION}\` must be "tagged" or "pdfa-2b".`,
  };
}

/** What follows `--convert-to` for each choice but the plain one. */
export function wordPdfTarget(type: WordPdfType): string {
  return `pdf:writer_pdf_Export:${JSON.stringify({
    UseTaggedPDF: { type: "boolean", value: "true" },
    ...(type === "pdfa-2b"
      ? { SelectPdfVersion: { type: "long", value: "2" } }
      : {}),
  })}`;
}
