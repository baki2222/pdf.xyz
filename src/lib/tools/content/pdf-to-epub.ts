import type { ToolContent } from "./types";
import { BOARD_PAGE_LIMIT_SENTENCE } from "@/lib/pdf/pdfjs-board-limit";
import { getRunnerKind } from "@/lib/pdf/registry";
import {
  epubOutputName,
  PICTURE_DPI,
  PICTURES_MAX_MB,
} from "@/lib/pdf/reflow-options";
import { getToolBySlug } from "@/lib/tools";
import {
  type FileRunnerKind,
  RUNNER_FILE_CEILINGS,
} from "@/lib/tools/file-ceilings";

/*
 * What the book holds is read back from a real PDF in reflow.test.ts, and
 * from the file a browser saves in e2e/pdf-to-epub.spec.ts. The readers named
 * as not tried are the ones nobody has opened a book in: take one off the
 * list when somebody has.
 */
const ceilingMb = Math.round(
  RUNNER_FILE_CEILINGS[getRunnerKind("pdf-to-epub") as FileRunnerKind] /
    (1024 * 1024),
);
const name = (slug: string) => getToolBySlug(slug)!.name;

const content: ToolContent = {
  slug: "pdf-to-epub",

  seoTitle: "PDF to EPUB: An E-Book With Chapters",

  metaDescription:
    "Convert a PDF to an EPUB 3 e-book with chapters, a table of contents and pictures. The text fits any screen. Made in your browser, no upload.",

  intro: [
    "PDF to EPUB turns a PDF into an e-book. In an EPUB the text wraps to fit the screen and you choose the size of the letters, so a book, a manual or a long report is easier to read on a phone or an e-reader than its PDF pages are.",
    "Chapters and the table of contents come from the bookmarks in the PDF. If it has none, its headings are used. Page headers, footers and page numbers are taken out of the text, a sentence that runs over a page break is joined, and so is a word split at the end of a line. Links between places in the book still work.",
    `The book is made in your browser and the PDF is not uploaded. It takes one PDF of up to ${ceilingMb} MB at a time. ${BOARD_PAGE_LIMIT_SENTENCE}`,
  ],

  useCases: [
    {
      title: "Reading a book on an e-reader",
      body: "Text in the size you like, one column, and a table of contents that takes you to a chapter.",
    },
    {
      title: "Taking a long report on a phone",
      body: "The text fits a small screen, so you do not have to zoom in and drag each page from side to side.",
    },
    {
      title: "Making a first draft of an e-book",
      body: "If all you have left of a book is its PDF, this gives you chapters and text to correct in an EPUB editor.",
    },
  ],

  steps: [
    {
      title: "Add your PDF",
      body: `Drop a PDF on the box, or click the box to pick one, up to ${ceilingMb} MB.`,
    },
    {
      title: "Check the title, author and language",
      body: "They are filled in when the PDF states them, and you can change them. An empty title becomes the name of the file. If you leave the language at Not stated, a book in Hebrew, Arabic, Persian or Urdu still says so when its letters show which one it is. The language tells a reader how to read the book aloud and where to split words.",
    },
    {
      title: "Convert",
      body: "Keep the pictures and Leave out repeated headers and footers are ticked at the start. Press Convert to EPUB. The button shows how many pages have been read, and Cancel stops the run.",
    },
    {
      title: "Look at the contents and download",
      body: `The result shows the table of contents of the book. Press Download EPUB to save it: report.pdf becomes ${epubOutputName("report.pdf")}.`,
    },
  ],

  faqs: [
    {
      q: "Which PDFs make a good e-book?",
      a: `Ones that are mostly running text: novels, reports, manuals. Forms, posters, slides and pages full of formulas or side notes do not, because an e-book has one column of text. Use ${name("pdf-to-png")} if the look of the page is the point.`,
    },
    {
      q: "Where do the chapters come from?",
      a: "From the top level of the PDF's bookmarks. If there are no bookmarks, from its largest headings. If one bookmark or heading covers the whole book, as a title does, the level under it is used. A very long chapter is stored in more than one file, and you do not see that when you read.",
    },
    {
      q: "Which readers have you tried?",
      a: `We checked the structure of the books with a separate ZIP and XML reader, and we turned them into PDF with ${name("epub-to-pdf")}, which uses Chromium. We have not opened them in Apple Books, Kindle, Kobo, Google Play Books, Thorium or Calibre. The format is EPUB 3, without copy protection. Check one in your own reader before you rely on it.`,
    },
    {
      q: "Are the pictures kept, and is there a cover?",
      a: `Photos and other images are, as they look on the page, at ${PICTURE_DPI} DPI. Very small ones, such as icons, are left out, and so is a picture behind the whole page of text. Charts and drawings made of lines are not pictures in a PDF, so they are not in the book. Pictures stop being added at ${PICTURES_MAX_MB} MB, and the result says how many are missing. No cover is set, so a reader shows its own.`,
    },
    {
      q: "Can I convert a scanned book?",
      a: `Not directly. A scan is a picture with no text in it, and this tool says so instead of making an empty book. Run the scan through ${name("ocr-pdf")} first, then bring the new PDF here. ${name("ocr-pdf")} runs on our server, so that step uploads the file.`,
    },
    {
      q: "What can be missing or wrong in the text?",
      a: `Two things, and the result warns you when it finds them. Answers typed or ticked in a fillable form belong to the form, not to the page, so they are not in the book. ${name("flatten-pdf")} makes typed answers part of the page, but they can land away from their question, and ticks stay missing. Bengali and Hindi come out as they read when the PDF says what its joined letters are, as one saved from Word, Chrome or LibreOffice does, though a few joined letters can still split a word. In other PDFs their letters can come out in the wrong order or be missing. Arabic, Hebrew, Persian and Urdu are read from the right, tables too, and a book mostly in one of them opens from that side. Dates, amounts and Latin words keep their places. Letters that a font joins, as Calibri does in Arabic, can still change places or lose the space between two words, and vowel signs can end up beside their letter. The note about the order comes up whenever the text has more than a few words in one of these scripts, also when it is right. For Hebrew it comes up only when there are vowel signs.`,
    },
  ],

  relatedGuides: ["how-to-convert-pdf-to-markdown"],
};

export default content;
