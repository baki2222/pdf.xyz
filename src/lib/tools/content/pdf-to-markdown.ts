import type { ToolContent } from "./types";
import { BOARD_PAGE_LIMIT_SENTENCE } from "@/lib/pdf/pdfjs-board-limit";
import { getToolBySlug } from "@/lib/tools";
import { RUNNER_FILE_CEILINGS } from "@/lib/tools/file-ceilings";
import { DEFAULT_OCR_OUTPUT_MODE, OCR_OUTPUT_MODES } from "@/lib/jobs/ocr";
import {
  HEADING_MAX_CHARS,
  HEADING_SIZE_RATIO,
  MARKDOWN_LINK_SCHEMES,
  markdownOutputName,
  PARAGRAPH_GAP_RATIO,
} from "@/lib/pdf/pdf-to-markdown";
import {
  PAGE_HEADINGS_HINT,
  REPEATED_LINES_HINT,
} from "@/lib/tools/pdf-to-markdown-options";

/**
 * The byte cap this runner's own gate (`useSinglePdf` → `validatePdfFile`,
 * default MAX_PDF_BYTES) refuses above, read through the per-runner ceiling
 * table and stated in whole megabytes like every other tool page.
 */
const MAX_MB = Math.round(
  RUNNER_FILE_CEILINGS["pdf-to-markdown"] / (1024 * 1024),
);

/*
 * Where-the-file-goes claims are pinned to the catalog, not typed: this page
 * says the PDF stays in the browser and that OCR PDF and Unlock PDF upload it.
 * If any of those processing modes changes, importing this file throws rather
 * than shipping a sentence that became false underneath it.
 */
function toolOrThrow(slug: string, processing: "client" | "server") {
  const tool = getToolBySlug(slug);
  if (!tool || tool.processing !== processing) {
    throw new Error(
      `pdf-to-markdown content says ${slug} is "${processing}", but the catalog disagrees`,
    );
  }
  return tool;
}
toolOrThrow("pdf-to-markdown", "client");
const ocrName = toolOrThrow("ocr-pdf", "server").name;
const unlockName = toolOrThrow("unlock-pdf", "server").name;
const flattenName = toolOrThrow("flatten-pdf", "client").name;
const tablesName = toolOrThrow("extract-tables", "server").name;

/** The OCR panel's default output choice, by the label it shows. */
const ocrSearchableLabel = OCR_OUTPUT_MODES.find(
  (mode) => mode.id === DEFAULT_OCR_OUTPUT_MODE,
)?.label;
if (!ocrSearchableLabel) {
  throw new Error("pdf-to-markdown content: OCR default output has no label");
}

/** A worked example of the download name, from the runner's own namer. */
const exampleOutput = markdownOutputName("report.pdf");

/** "http:, https: or mailto:": the link addresses the Markdown keeps. */
const LINK_SCHEMES = `${MARKDOWN_LINK_SCHEMES.slice(0, -1).join(", ")} or ${MARKDOWN_LINK_SCHEMES.at(-1)}`;

/** "20%": how much larger than the body a line must be to become a heading. */
const HEADING_PERCENT = Math.round((HEADING_SIZE_RATIO - 1) * 100);

/*
 * Behaviour claims below were checked against src/lib/pdf/pdf-to-markdown.ts,
 * src/lib/pdf/text.ts, src/components/tools/runner/pdf-to-markdown-runner.tsx,
 * single-pdf-runner.tsx / use-single-pdf.ts and runner-kit.tsx (Dropzone
 * "Drop your PDF here, or" + "browse", ResultPanel "Start over").
 *
 * Probes of the shipped chain as it was on 2026-09-27 (pdfjs 6.1.200
 * getTextContent → textItemsToPlainText → joinPageTexts →
 * extractedTextToMarkdown; since then the runner calls extractPdfLines, and
 * the converter builds each page from its lines' geometry):
 *  - 2026-09-27, a two-page PDF drawn with pdf-lib: pdfjs emits ONE line break
 *    for a vertical move, however large, so the gap between paragraphs never
 *    becomes an empty line; title and both paragraphs came out as one Markdown
 *    paragraph. "• bullet one" joined the paragraph; "2023. Revenue grew" was
 *    split out as a list item; "exam-" + "ple" became "exam- ple".
 *  - 2026-09-27 (re-check), an HTML page with h1, two <p>, h2, <ul>, <ol> and a
 *    <br>-broken "exam-/ple", printed to PDF by headless Chrome: identical
 *    result. The h1, both paragraphs, the h2 and both <ul> items ran into ONE
 *    paragraph (Chrome draws the disc bullets as shapes, so no marker survived
 *    at all); "1. Numbered one" and "2. Numbered two" were split out; the text
 *    after the list started a new paragraph only because a list line flushed
 *    it; "exam- ple" again. Do not claim paragraphs are "kept" or "detected".
 *    SUPERSEDED (2026-10-06): both probes ran the text-only chain. Since
 *    ed6a206c / e59b2f01 the runner hands the converter each line's geometry,
 *    and blocksFromGeometry splits a paragraph on a step over
 *    PARAGRAPH_GAP_RATIO x the line pitch, on a first-line indent, and on a
 *    jump back up the page; isHeadingLine promotes a short line at least
 *    HEADING_SIZE_RATIO x the body size; listItem keeps the BULLET_GLYPHS.
 *    The page said the opposite of all three until then, and
 *    pdf-to-markdown-copy.test.ts now holds what it serves to the converter.
 * Re-checked 2026-10-06 for the "Is the wording changed" answer, through
 * extractPdfLines → extractedTextToMarkdown on a pdf-lib page: "exam-" +
 * "ple" → "example" and "Jean-" + "Paul" → "Jean-Paul" (joinWrappedLines
 * now repairs line-end hyphens, so the "exam- ple" probes above are
 * history); "# not a heading", "---", "> quoted" and "| pipe" each opened
 * with a backslash; "<div> & &lt; R&D" → "&lt;div> & &amp;lt; R&D". Reading
 * order: the extracted lines are in the order text.ts gives PDF to Text
 * (text-reading-order.test.ts runs every fixture through this converter).
 * Encrypted files (AMENDED 2026-10-06): the runner reads with reader="pdfjs"
 * (single-pdf-reader.test.ts), and pdf.js opens a file that only carries an
 * owner password, so it converts like any other. Only a file that needs a
 * password to open is refused, with PDF_NEEDS_PASSWORD_MESSAGE. Until then
 * this said pdf-lib refused every /Encrypt; encryption-claims.test.ts now
 * holds the page to the runner's reader.
 */
const content: ToolContent = {
  slug: "pdf-to-markdown",

  seoTitle: "PDF to Markdown: Convert PDF to MD in Your Browser",

  metaDescription:
    "Turn a PDF's selectable text into a Markdown .md file with headings, lists, tables and links, and ## Page headings if you want them. In your browser, no upload.",

  intro: [
    `PDF to Markdown writes the text layer of one PDF out as a .md file. The file name, minus its extension, becomes the # title, and in a multi-page PDF each page that yields text gets its own "## Page" heading with its original page number, unless you untick "Start each page with a Page heading": then the text runs on from page to page, a sentence broken by a page break is joined back up, and headings found on the page start at ##. Within a page, lines that wrap are joined back into sentences, a word hyphenated at a line end is rejoined, and list lines, whether they start with -, *, +, a number or a bullet character such as •, stay on lines of their own as Markdown list items.`,
    `Paragraph breaks are worked out from where the lines sit on the page: a new paragraph starts where the gap between two lines is more than ${PARAGRAPH_GAP_RATIO} times the spacing between the wrapped lines of a paragraph, where a line is indented like the first line of a paragraph, where the line above stopped with room to spare for the next word, or where the text moves back up the page to a new column without a sentence running on across it. So the lines of an address, a signature or a verse mostly stay apart, and so do the entries of a contents page with dots before its page numbers. Where nothing on the page shows how wide the column is, short lines can still run together, and a page that mixes line spacings may split more often than it should, so check the breaks before you publish.`,
    `The Markdown is built on your own device, in this browser tab, and the PDF is not uploaded to pdf.xyz; each run takes a single file of at most ${MAX_MB} MB. ${BOARD_PAGE_LIMIT_SENTENCE} A short line set at least ${HEADING_PERCENT}% larger than the body text becomes a Markdown heading, larger sizes ranking higher, and so does a short line set wholly in bold at the body size with space above and below it and a paragraph of ordinary text after it, at the lowest level. A bold label over a short value, such as “Total due” over an amount, stays bold text. Words in a bold or italic font come out as **bold** and *italic*. Both are read from the font. A bold that Chrome made itself is found by the shape of its letters. Bold made by drawing a line round a regular font's letters, and italics made by slanting a regular font, are not seen, and images are dropped. A table whose cells line up in columns becomes a Markdown table with its first row as the header, found by the same detector ${tablesName} uses; a table it does not find, or one that shares its rows with other text, stays as plain lines. A link whose address starts with ${LINK_SCHEMES} keeps it: the words it covers become a Markdown link, such as [setup guide](https://example.com/guide). A page with no text layer, such as a scan, adds nothing, and a PDF where no page yields text gets a "No selectable text found" result instead of an empty file.`,
  ],

  useCases: [
    {
      title: "Moving a report into a notes app or wiki",
      body: "Get an exported report into a Markdown notes app, a wiki or a README without deleting every hard line break by hand; check the paragraph breaks and headings it found before you publish.",
    },
    {
      title: "Giving a document to a chat assistant",
      body: "Paste the Markdown into an AI chat so the assistant reads text rather than a file; in a multi-page PDF the ## Page headings let you point it at a page by number.",
    },
    {
      title: "Finding out whether a PDF has text at all",
      body: 'A "No selectable text found" result means no page gave up any stored text, so search and copy in a PDF viewer usually find nothing either; the file needs OCR before its words can be read.',
    },
  ],

  steps: [
    {
      title: "Pick the PDF",
      body: `Hand over a single PDF through the "Drop your PDF here, or browse" panel, either by dropping the file on it or by clicking it and choosing from your device. A file over ${MAX_MB} MB, an empty file, a file that is not a PDF or cannot be read as one, and a PDF that needs a password to open are each refused with a message; otherwise the file's name, page count and size appear.`,
    },
    {
      title: "Press Create Markdown",
      body: `Under Options, "Leave out repeated headers and footers" starts ticked: ${REPEATED_LINES_HINT} Untick "Leave out repeated headers and footers" to keep every line. For a PDF of more than one page, "Start each page with a Page heading" starts ticked too: ${PAGE_HEADINGS_HINT} The button reads "Creating Markdown…" while every page's text is read and rearranged on your device.`,
    },
    {
      title: "Read the result",
      body: 'Under the heading "Markdown created", a summary line gives the number of Markdown characters and the PDF\'s page count, plus, when there were any, how many links kept their address, how many header and footer lines were left out and how many tables were written, with the Markdown itself below in a box you can scroll and select from.',
    },
    {
      title: "Download MD",
      body: `Download MD saves a UTF-8 .md file named after your PDF with "-markdown" added, so report.pdf becomes ${exampleOutput}. "Start over" brings back the empty drop box for the next document.`,
    },
  ],

  faqs: [
    {
      q: 'Why does it say "No selectable text found"?',
      a: `No page gave up a stored character other than white space, which is typical of a scan, a phone photo, or a file whose lettering was turned into drawn outlines. ${ocrName} can add a text layer: leave its Output on "${ocrSearchableLabel}" and select every language printed on the pages, then convert the PDF it returns here. ${ocrName} runs on pdf.xyz's secure server, so unlike this tool it uploads your file.`,
    },
    {
      q: "Does it keep headings, tables, bold text and links?",
      a: `Headings, partly. Besides the # title made from the file name and, in a multi-page PDF, the ## Page headings (unless you untick "Start each page with a Page heading"), short lines set at least ${HEADING_PERCENT}% larger than the body text become Markdown headings, the larger sizes ranked higher. A heading set less than ${HEADING_PERCENT}% larger, longer than ${HEADING_MAX_CHARS} characters, or ending in a full stop, comma or semicolon stays ordinary text. A numbered heading such as "1. Introduction" stays a heading and keeps its number, and each numbered line is a heading of its own. A short line set wholly in bold at the body size, standing on its own above a paragraph of ordinary text, becomes a heading at the lowest level, and other words in a bold or italic font are written as **bold** or *italic*. Images are lost. A table whose cells line up in columns is written as a Markdown table, its first row the header row and any | inside a cell escaped. Text that wraps inside a cell stays in one cell when the table's rows stand further apart than those lines do; in a tighter table each printed line can become a row. On a page in Arabic, Hebrew, Persian or Urdu the first column is the one at the right. A table the detector does not find comes through as lines of words. A link keeps its address when it starts with ${LINK_SCHEMES}: the words it covers become [words](address), and words that are the address itself become <address>. A link to a page inside the PDF, or to any other kind of address, keeps its words only.`,
    },
    {
      q: "Which bullet styles become Markdown lists?",
      a: 'A line becomes a list item when it opens with -, * or + and a space, with digits followed by "." or ")" and a space, or with a bullet character such as •, ▪, ● or ◦, including the Symbol and Wingdings bullets some PDFs store in place of •. Every unordered marker becomes "- " and numbers are kept. The rule reads characters, not layout. Bullets drawn as small shapes rather than stored as characters leave nothing to read. Their short lines mostly stay apart, each on its own, but they carry no list marker, and an entry that fills its line can still run into the next one. A line such as "2023. Revenue grew" that follows a finished sentence is split out as if it were numbered. A wrapped line that only begins that way in the middle of a sentence, at the same left edge as the line before it, stays in its paragraph, unless the line under it carries the next number or the same dash, which makes them a list.',
    },
    {
      q: "Why are my form entries missing from the Markdown?",
      a: `Answers typed or ticked in a fillable form belong to the form, not the page, so they are not in the Markdown. The result says how many it left out. ${flattenName} also works in your browser and makes typed answers part of the page: convert the PDF it gives you, and look where they land, because they can end up away from their question. Ticks stay missing.`,
    },
    {
      q: "Is the wording changed during conversion?",
      a: `Words are not rewritten, and they come out in reading order where the order the PDF stores them in is out of step with the page: a title or heading stored after the text under it, a running header stored last, and a footer or page number stored first are each moved to where they read, while a page stored a column at a time comes out a column at a time. A header or footer repeated across the pages is left out instead while "Leave out repeated headers and footers" is ticked, as it starts, and the summary line says how many lines that was. Lines in Arabic, Hebrew, Persian and Urdu are written in the order they are read, from the right, with numbers and Latin words in their places. In a font that joins letters, as Calibri does in Arabic, two letters of a word can still change places, and a space can be missing or one too many. Vowel signs can end up beside their letter. Runs of spaces shrink to one. A word hyphenated at a line end is rejoined, so "exam-" and "ple" become "example"; a compound broken at its own hyphen, like "well-" and "known", loses the hyphen too, while one followed by a capital or a digit keeps it, as in "Jean-Paul". A paragraph that would otherwise read as Markdown syntax (one to six # signs and a space, a rule such as --- or ***, a code fence, a > quote or a | table row) gets a backslash so a Markdown viewer shows it as typed, and a < or & that would open an HTML tag or entity is escaped; other asterisks, underscores and backticks pass through and may be formatted by a Markdown viewer.`,
    },
    {
      q: "Will it open a PDF that has a password or copy restrictions?",
      a: `Copy or printing restrictions are no obstacle: a PDF that opens without a password is converted like any other file. One that needs a password to open is refused as it opens, with a message saying it is password-protected; ${unlockName} can remove that password if you enter it, but that tool uploads the PDF to pdf.xyz's secure server.`,
    },
  ],

  relatedGuides: [],
};

export default content;
