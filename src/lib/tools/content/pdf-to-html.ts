import type { ToolContent } from "./types";
import { BOARD_PAGE_LIMIT_SENTENCE } from "@/lib/pdf/pdfjs-board-limit";
import { getRunnerKind } from "@/lib/pdf/registry";
import {
  htmlOutputName,
  PICTURE_DPI,
  PICTURES_MAX_MB,
} from "@/lib/pdf/reflow-options";
import { getToolBySlug } from "@/lib/tools";
import {
  type FileRunnerKind,
  RUNNER_FILE_CEILINGS,
} from "@/lib/tools/file-ceilings";

/*
 * What the file holds is read back from a real PDF in reflow.test.ts, and
 * from the file a browser saves in e2e/pdf-to-html.spec.ts.
 */
const ceilingMb = Math.round(
  RUNNER_FILE_CEILINGS[getRunnerKind("pdf-to-html") as FileRunnerKind] /
    (1024 * 1024),
);
const name = (slug: string) => getToolBySlug(slug)!.name;

const content: ToolContent = {
  slug: "pdf-to-html",

  seoTitle: "PDF to HTML: One Web Page, Pictures Inside",

  metaDescription:
    "Convert a PDF to one HTML file with headings, lists, tables, links and pictures. It opens without the internet. Made in your browser, no upload.",

  intro: [
    "PDF to HTML writes the text of a PDF as a web page you can read on any screen, search, edit or paste into a website. Headings, paragraphs, lists, tables, bold and italic words and links come out as real HTML. The pictures sit inside the file, so there is one file to keep and it opens without the internet.",
    `It gives you the text in reading order. It is not a copy of how the pages look: fonts, colours, columns and the place of things on the page are not kept. To edit a file that looks closer to the PDF, use ${name("pdf-to-word")}. For an exact picture of each page, use ${name("pdf-to-png")}.`,
    `The page is made in your browser and the PDF is not uploaded. It takes one PDF of up to ${ceilingMb} MB at a time. ${BOARD_PAGE_LIMIT_SENTENCE}`,
  ],

  useCases: [
    {
      title: "Putting a report on a website",
      body: "Copy the headings, paragraphs and tables from the HTML into your site, and give them your own style.",
    },
    {
      title: "Reading a PDF on a phone",
      body: "The text wraps to the width of the screen, so you do not have to zoom and drag. It follows the light or dark setting of your device.",
    },
    {
      title: "Translating or reading aloud in the browser",
      body: "A web page works with the translate and read-aloud features many browsers have.",
    },
    {
      title: "Taking text and tables out together",
      body: `Headings, tables and links keep their meaning when you paste them into an editor. ${name("pdf-to-text")} gives only plain text.`,
    },
  ],

  steps: [
    {
      title: "Add your PDF",
      body: `Drop a PDF on the box, or click the box to pick one, up to ${ceilingMb} MB.`,
    },
    {
      title: "Choose what to keep",
      body: "Keep the pictures is ticked at the start, and so is Leave out repeated headers and footers. Tick Show page numbers if you want to see where each page of the PDF starts.",
    },
    {
      title: "Convert",
      body: "Press Convert to HTML. The button shows how many pages have been read. Cancel stops the run.",
    },
    {
      title: "Check it and download",
      body: `The result shows the page as it will open. Press Download HTML to save it: report.pdf becomes ${htmlOutputName("report.pdf")}.`,
    },
  ],

  faqs: [
    {
      q: "Will the web page look like my PDF?",
      a: `No. You get the words, tables and pictures in the order you would read them, in one column with a plain style. Fonts, colours, columns and exact positions are left behind. Use ${name("pdf-to-word")} for a file that looks closer to the PDF, or ${name("pdf-to-png")} for a picture of each page.`,
    },
    {
      q: "How does it know what is a heading or a table?",
      a: `Most PDFs do not say. A short line in larger letters, or a bold line above a paragraph, becomes a heading. Words that line up in columns become a table, and its first row becomes the header row. Text that wraps inside a cell stays in one cell when the rows stand further apart than its lines. This is the same reading ${name("pdf-to-markdown")} uses. It can miss a table or a heading, or take spaced-out words for a table, so look through the result.`,
    },
    {
      q: "Which pictures are kept?",
      a: `Photos and other images on the pages, as they look on the page, at ${PICTURE_DPI} DPI. Very small ones, such as icons, are left out, and so is a picture behind the whole page of text. Charts and drawings made of lines are not pictures in a PDF, so they are not in the file. Pictures stop being added at ${PICTURES_MAX_MB} MB, and the result says how many are missing.`,
    },
    {
      q: "Do the links work, and is the file safe to share?",
      a: "Links to websites and email addresses do. A link to another place in the PDF, such as a line in the contents, jumps to that place in the web page. Links that run a script or open a file on a computer are left out, and their words stay. The file has no scripts and tells the browser not to run any or load anything from the internet. Everything in the PDF is written as text, even if it looks like code.",
    },
    {
      q: "Can I convert a scanned PDF?",
      a: `Not directly. A scan is a picture with no text in it, and this tool says so instead of making an empty page. Run the scan through ${name("ocr-pdf")} first, then bring the new PDF here. ${name("ocr-pdf")} runs on our server, so that step uploads the file.`,
    },
    {
      q: "What can be missing or wrong in the text?",
      a: `Two things, and the result warns you when it finds them. Answers typed or ticked in a fillable form belong to the form, not to the page, so they are not in the web page. ${name("flatten-pdf")} makes typed answers part of the page, but they can land away from their question, and ticks stay missing. Bengali and Hindi come out as they read when the PDF says what its joined letters are, as one saved from Word, Chrome or LibreOffice does, though a few joined letters can still split a word. In other PDFs their letters can come out in the wrong order or be missing. Arabic, Hebrew, Persian and Urdu are read from the right, with numbers and Latin words in their places, and the first column of a table is the one at the right. In a font that joins letters, as Calibri does in Arabic, two letters of a word can still change places, and a space can be missing or one too many. Vowel signs can end up beside their letter. The note about the order comes up whenever the text has more than a few words in one of these scripts, also when it is right. For Hebrew it comes up only when there are vowel signs.`,
    },
  ],

  relatedGuides: ["how-to-convert-pdf-to-markdown"],
};

export default content;
