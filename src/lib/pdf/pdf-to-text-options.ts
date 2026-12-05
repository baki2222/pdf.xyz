/**
 * PDF to Text's reading, with the choices its page offers (audit wave 2,
 * pdf-to-text#3 and #6):
 *
 *  - `pages`: read only these (1-based) pages, from the page range field;
 *  - `markers`: put a marker line before every page read, so page breaks can
 *    be found in the TXT ({@link pageMarker});
 *  - `onPage` / `signal`: a count after each page for "x / y pages", and a
 *    Cancel that stops between pages;
 *  - always: a page pdf.js cannot open becomes {@link unreadablePageMarker}
 *    where it was, and the rest of the document is kept. Until this, one bad
 *    page threw away every page already read. A document where NO page can
 *    be read still fails, with the first page's error. A DEFENCE only: on
 *    the served page no known file reaches it (the loader refuses a file
 *    whose page cannot be opened, and pdf.js reads a damaged page as empty
 *    text), so the page's copy does not promise it; pdf-to-text-copy.test.ts
 *    bans the sentence that did.
 *
 * With no options the TXT is byte-identical to `extractPdfText`'s, because
 * it IS that text: the same reader, the same join (`pdf-to-text-options
 * .test.ts` compares them). A feature module of its own, so `./text` gains
 * only optional parameters (it is shared by Compare, Redact and the AI tools).
 */
import { loadPdfjs } from "./pdfjs";
import {
  extractPdfText,
  joinPageTexts,
  normalizeExtractedText,
  PAGE_JOIN,
  type ExtractedPdfText,
  type ExtractedTextPage,
  type PdfTextReader,
} from "./text";

export interface PdfToTextOptions {
  /** 1-based page numbers to read, in order. Every page when absent. */
  pages?: readonly number[];
  /** A marker line before every page read. Off by default. */
  markers?: boolean;
  onPage?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

export interface PdfToTextResult extends ExtractedPdfText {
  /** Pages that could not be read, each marked in the text. */
  unreadable: number[];
}

/** The line before each page when markers are on: "--- Page 3 ---". */
export function pageMarker(pageNumber: number): string {
  return `--- Page ${pageNumber} ---`;
}

/** The line that stands in for a page that could not be read. */
export function unreadablePageMarker(pageNumber: number): string {
  return `--- Page ${pageNumber} could not be read ---`;
}

export async function extractTextWithOptions(
  bytes: Uint8Array,
  options: PdfToTextOptions = {},
  /** See {@link PdfTextReader}; tests pass pdfjs's legacy build. */
  loadReader: PdfTextReader = loadPdfjs,
): Promise<PdfToTextResult> {
  const failures = new Map<number, unknown>();
  const read = await extractPdfText(bytes, loadReader, {
    ...(options.pages ? { pages: options.pages } : {}),
    ...(options.onPage ? { onPage: options.onPage } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    onPageError: (pageNumber, error) => failures.set(pageNumber, error),
  });
  const unreadable = [...failures.keys()];
  // Nothing at all could be read: the document's failure, as it always was.
  if (read.pages.length > 0 && unreadable.length === read.pages.length)
    throw failures.get(unreadable[0]!);

  // The pages as read, with each unreadable one standing in its own place.
  const pages: ExtractedTextPage[] = read.pages.map((page) =>
    failures.has(page.pageNumber)
      ? {
          pageNumber: page.pageNumber,
          text: unreadablePageMarker(page.pageNumber),
          characterCount: unreadablePageMarker(page.pageNumber).length,
        }
      : page,
  );
  // `hasText` is about the PDF's own text, never the markers.
  const hasText =
    joinPageTexts(
      read.pages.filter((page) => !failures.has(page.pageNumber)),
    ).trim().length > 0;
  const text = options.markers
    ? pages
        .map((page) => {
          if (failures.has(page.pageNumber)) return page.text;
          const body = normalizeExtractedText(page.text);
          return body
            ? `${pageMarker(page.pageNumber)}\n${body}`
            : pageMarker(page.pageNumber);
        })
        .join(PAGE_JOIN)
    : joinPageTexts(pages);
  return {
    pageCount: read.pageCount,
    pages,
    text,
    characterCount: text.length,
    hasText,
    unreadable,
  };
}
