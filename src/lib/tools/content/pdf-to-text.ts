import type { ToolContent } from "./types";
import { BOARD_PAGE_LIMIT_SENTENCE } from "@/lib/pdf/pdfjs-board-limit";
import { RUNNER_FILE_CEILINGS } from "@/lib/tools/file-ceilings";
import { DEFAULT_RETENTION } from "@/lib/jobs/types";
import { PAGE_TEXT_LIMIT } from "@/components/tools/ai-result-limits";

/**
 * The byte cap the PDF to Text runner's own gate (`useSinglePdf` →
 * `validatePdfFile`) refuses above, read from the per-runner ceiling table and
 * stated in whole megabytes. Derived, never typed.
 */
const MAX_MB = Math.round(RUNNER_FILE_CEILINGS["pdf-to-text"] / (1024 * 1024));

/** Minutes a worker download link lasts, for the OCR PDF cross-link. */
const OUTPUT_TTL = DEFAULT_RETENTION.outputTtlMinutes;

/*
 * Behaviour claims below were checked against src/lib/pdf/text.ts, the runner
 * (pdf-to-text-runner.tsx, single-pdf-runner.tsx, runner-kit.tsx) and pdfjs
 * 6.1.200 probes on 2026-09-27, using getTextContent({includeMarkedContent:
 * false}) exactly as text.ts does:
 *  - text under a drawn black box, white text and render-mode-3 (invisible)
 *    text ARE extracted;
 *  - two words drawn apart with no space glyph came out "LEFT RIGHT": pdfjs
 *    inserts spaces and line ends from glyph positions, so the copy must not
 *    say nothing is inferred;
 *  - a filled form field's value is NOT extracted until pdf-lib form.flatten()
 *    (what flatten.ts calls); after it the value ran on with no separator
 *    ("WHITE TEXTFIELDVALUE");
 *  - a blank page contributes nothing (pageTextChunks drops empty chunks), but
 *    the result line's page count is doc.numPages, blank pages included;
 *    AMENDED 2026-10-31: when any page contributed nothing, the line reads
 *    "<n> of <total> pages" and EmptyPagesNote names those pages
 *    (pdf-to-text-runner.tsx pagesWithoutText); the copy now says so;
 *  - encryption (AMENDED 2026-10-06): the runner reads with reader="pdfjs"
 *    (single-pdf-reader.test.ts derives that), and pdf.js opens a file that
 *    only carries an owner password, so it is read like any other
 *    (runner-flows.test.tsx "PDF to Text reads a restricted (owner-only) PDF
 *    end to end"). Only a file that needs a password to open is refused, with
 *    PDF_NEEDS_PASSWORD_MESSAGE (text-load-errors.test.ts). This said every
 *    encrypted file was refused until then; encryption-claims.test.ts now
 *    holds the page to the runner's reader.
 *  - comments (ADDED 2026-12-23): getTextContent returns page text only. A
 *    sticky note's words and a text box annotation's are not extracted;
 *    pdf-to-text-options.test.ts builds both beside page text.
 *  - Excel (MEASURED 2026-12-23, Excel 16.0 on Windows, File > Open): the
 *    plain TXT showed an accented letter and Bengali as wrong letters, and the
 *    second download (windowsText: byte order mark, CRLF) showed both right.
 *  - OCRmyPDF runs without --force-ocr (ocr-native.ts), so OCR PDF cannot
 *    re-read pages that already carry a (garbled) text layer: the FAQ must not
 *    offer OCR as the fix for fonts with no Unicode map.
 *  - Unlock PDF requires a non-empty password (pdf-security.ts); the FAQ
 *    sends it only the file that needs one to open, the one this refuses.
 *  - Re-probed in review (pdf-lib + pdfjs-dist 6.1.200 from this tree): white,
 *    under-box, render-mode-3 and LEFT/RIGHT all came out as above; the
 *    flattened field value ran on ("LINE2FIELDVALUE") even 180pt lower on the
 *    page.
 *  - text.ts itself says pdfjs "already provides real space glyphs for most
 *    PDFs", so the intro must not claim a PDF never records word ends.
 *  - Reading order (2026-10-06): text.ts reorders a page's lines — a title
 *    or heading drawn after its body, a header drawn last, a footer or page
 *    number drawn first, alone or in two pieces on one baseline — and keeps
 *    stored order for a page drawn a column at a time, for rotated or
 *    vertical text, and above MAX_ORDERED_BLOCKS blocks. Every one of those
 *    is a fixture in src/lib/pdf/text-reading-order.test.ts. The copy said
 *    "in the order the program that made the PDF wrote it" until then, and
 *    derived-tool-copy.test.ts now bans that shape on every page whose
 *    runner reads through the extractor.
 */
/** The page box's cap, as the result views apply it (ai-result-limits.ts). */
const PAGE_TEXT_CHARS = PAGE_TEXT_LIMIT.toLocaleString("en-US");

const content: ToolContent = {
  slug: "pdf-to-text",

  seoTitle: "PDF to Text: Extract a PDF to TXT in Your Browser",

  metaDescription:
    "Copy the selectable text out of a PDF into a UTF-8 .txt file and read it in a preview before saving. It is extracted locally, so the file is not uploaded.",

  intro: [
    `PDF to Text reads the text stored in one PDF and saves it as a plain UTF-8 .txt file. A PDF records where each run of text sits rather than where its lines end, and some files leave out the spaces between words, so the extractor, pdf.js, works both out from positions: a new line where the text drops down the page, a space where the gap between letters is wide enough to be one. Pages are separated by one blank line, a page with no text adds nothing, and no page numbers or markers are inserted unless you tick “Add a line before each page”, which starts every page with a line such as “--- Page 3 ---”. Typefaces, bold, colour, pictures and ruled lines are left behind.`,
    `Extraction runs inside your browser tab, so the PDF is not uploaded to pdf.xyz. It takes one file at a time, up to ${MAX_MB} MB. ${BOARD_PAGE_LIMIT_SENTENCE} Before you save, the result gives the character count and how many of the document's pages it came from, names any page with no selectable text, and shows the text in a scrollable box, with a Copy text button that puts all of it on your clipboard. The box holds at most the first ${PAGE_TEXT_CHARS} characters of a longer text, and a note under it says so; Copy text and the TXT still hold every character.`,
    `Text comes out in reading order where the order the PDF stores it in is out of step with the page: a title or heading stored after the text under it, a running header stored last, and a footer or page number stored first are each moved to where they read. A page stored a column at a time comes out a column at a time, while a page carrying rotated or vertical text, or more separate pieces of text than the extractor will sort (a detailed map can have that many), keeps the order stored in the file. A scanned page stores a picture, not characters, so an image-only PDF is reported as having no selectable text rather than producing an empty file. Hidden text is the opposite case: white lettering, words under a black box drawn on top, and the invisible layer an OCR pass adds are all extracted.`,
  ],

  useCases: [
    {
      title: "Taking a whole document's words in one go",
      body: "Instead of selecting page after page in a viewer, get every page's text as one file to paste into an email, a spreadsheet or a translation tool.",
    },
    {
      title: "Feeding a script, search index or word count",
      body: "A UTF-8 .txt file with no markup is plain input for grep, a word counter, a diff against an earlier draft, or a search index.",
    },
    {
      title: "Testing whether a redaction really removed the words",
      body: "If a name was blacked out by drawing a box over it, the name is still in the text layer and appears in the preview.",
    },
    {
      title: "Reading what an OCR pass actually recognised",
      body: "A searchable PDF from OCR carries an invisible text layer. This shows it as plain words, so a page recognised in the wrong language stands out before you rely on it.",
    },
  ],

  steps: [
    {
      title: "Add a PDF",
      body: `Drop one PDF where the page says "Drop your PDF here, or browse", or click there to open your file picker. A file that is not a PDF, is empty, or is over ${MAX_MB} MB gets a message naming it before any page is read.`,
    },
    {
      title: "Press Extract text",
      body: 'The file name, page count and size appear. Under Options, type pages such as 1-3, 5 to read only those, or leave the box empty for every page, and tick “Add a line before each page” if you want the page breaks marked. Press Extract text: the button reads "Extracting text…" with a count of the pages read so far, and Cancel stops it without saving anything.',
    },
    {
      title: "Check the preview",
      body: `Under "Text extracted" you see the character and page counts and the text itself in a scrollable box (the first ${PAGE_TEXT_CHARS} characters, for a longer text). Press Copy text to put all of it on your clipboard, or select any part of the box to copy just that passage.`,
    },
    {
      title: "Download TXT",
      body: 'The button shows the size of the file it will save, named after your PDF with "-text.txt" on the end. "TXT for Excel and older Windows" saves the same text for programs that show accented letters or other scripts wrongly. "Start over" clears the page for another document.',
    },
  ],

  faqs: [
    {
      q: 'What does "No selectable text found" mean?',
      a: `No page of the PDF has stored characters, usually because the pages are scans or photos, or the lettering was converted to outlines. OCR PDF can recognise the words and return a searchable PDF, a .txt file, or both, but it is not local: the file goes over TLS to pdf.xyz's secure server, the input is deleted when the job finishes, and the download link expires after ${OUTPUT_TTL} minutes.`,
    },
    {
      q: "Are columns, tables, spacing and comments kept?",
      a: "A new line on the page becomes a new line in the file; horizontal alignment is lost. Columns and table cells come out as plain text, split by spaces and line breaks, and a page stored a column at a time comes out a column at a time. For a grid you can sort and sum, Extract Tables returns a ZIP of per-table CSV files plus one Excel workbook; it runs on our secure server, so that document is uploaded. Comments, sticky notes and text boxes added as annotations sit on top of the page and are not part of its text, so they are left out.",
    },
    {
      q: "Why are my form entries missing from the text?",
      a: "Answers typed into fillable fields belong to the form, not the page, so they are not extracted, and the result says how many it left out. Run the file through Flatten PDF first, which also works in your browser; the entries become page text, though a value can run straight on from the words before it with no space.",
    },
    {
      q: "Can it open a password-protected PDF?",
      a: "Not one that needs a password to open: it stops while loading with a message saying it is password-protected. Unlock PDF removes that password if you enter it, but it runs on pdf.xyz's secure server, so the file and the password are uploaded. A PDF that opens without a password, even one whose author set it to forbid copying, is read like any other file.",
    },
    {
      q: "Will accented letters and other scripts come out right?",
      a: "Download TXT saves UTF-8 with Unix-style line breaks, which can hold every alphabet, but the PDF has to say which letter each of its shapes is. Accented letters, Greek and Cyrillic come out right when it does. Bengali, Hindi, Tamil, Gujarati, Punjabi and Malayalam from Word, Chrome and LibreOffice come through as words, though a few joined letters can still split one. Kannada and Telugu can still show a space inside many words. Arabic, Hebrew, Persian and Urdu come out in the order they are read, from the right, with numbers, dates and Latin words in their places. In a font that joins letters, as Calibri does in Arabic, two letters of a word can still change places, and a space can be missing or one too many. Vowel signs can end up beside their letter. A font without that map gives wrong characters or none, and this tool cannot repair them. If the letters are right in the preview but wrong in Excel or an older Windows program, that program is reading the file as an older character set: use “TXT for Excel and older Windows”, which is the same text with a UTF-8 marker at the start and Windows line breaks. For a script or a search index, keep Download TXT, which has no marker.",
    },
    {
      q: "Does a PDF from Redact PDF still have text to extract?",
      a: "It depends on the method chosen there. Redact PDF opens set to flatten every page: each one becomes an image with the areas you choose painted over, so no text layer is left and this tool reports that it found no selectable text. If only the pages with a box were flattened, the other pages keep their text, and if only the text under the boxes was removed, everything outside them does; that text still comes out here. If a word you meant to remove is in the preview, no box covered it.",
    },
  ],

  relatedGuides: ["how-to-make-a-scanned-pdf-searchable"],
};

export default content;
