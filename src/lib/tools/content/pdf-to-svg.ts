import type { ToolContent } from "./types";
import { PDF_OPEN_PASSWORD_LABEL } from "@/lib/jobs/pdf-open-password";
import { SVG_LETTERS_LABEL } from "@/lib/jobs/pdf-to-svg-options";
import { MAX_SVG_PAGES } from "@/lib/jobs/pdf-to-svg-results";
import { DEFAULT_RETENTION } from "@/lib/jobs/types";
import { svgPageFileName, svgZipName } from "@/lib/pdf/svg-file-names";
import { getToolBySlug } from "@/lib/tools";
import { toolFileCeilingMb } from "@/lib/tools/file-ceilings";

/*
 * What an SVG holds was read from 57 pages drawn by the worker image's MuPDF
 * and cleaned by `workers/pdf-to-svg/page-svg.ts` (2026-12-26); its tests hold
 * the sentences about letters, clips, links and size on recorded pages.
 * The answer about Arabic, Hebrew, Hindi and Bengali was read on 2026-12-27 from
 * pages Chromium printed, with their fonts installed, and from the Hebrew page of
 * a Word file; `page-svg.test.ts` holds the order of its letters.
 * The one about repeating patterns was read the same day from nine pages, each
 * drawn beside its PDF: seven looked alike, two had lost a part of every tile.
 * MuPDF writes them so (read with a newer one than the image's).
 * The one about print and spot colours is held by `worker:svg-proof`, in the image.
 */
const tool = getToolBySlug("pdf-to-svg");
if (!tool) throw new Error("pdf-to-svg content has no catalogue tool");
const CEILING_MB = toolFileCeilingMb(tool);
if (CEILING_MB === null)
  throw new Error("pdf-to-svg content states a file ceiling it cannot find");
const LINK_MINUTES = DEFAULT_RETENTION.outputTtlMinutes;
const SHAPES = SVG_LETTERS_LABEL.shapes;
const TEXT = SVG_LETTERS_LABEL.text;

const content: ToolContent = {
  slug: "pdf-to-svg",

  seoTitle: "PDF to SVG: One SVG for Each Page",

  metaDescription:
    "Turn PDF pages into SVG drawings. Keep the letters as shapes for logos and cutting, or as text you can still change. Your file is deleted after the job.",

  intro: [
    "PDF to SVG draws each page of a PDF as an SVG file. A line in the PDF is a line in the SVG and a filled area is an area, so you can make the drawing larger and its edges stay sharp. Photos go in as pictures.",
    `You choose what happens to the letters. ${SHAPES} turns every letter into an outline, which looks the same on every computer. ${TEXT} keeps the words, so you can still change them in a drawing program.`,
    `Your PDF is uploaded to our secure server over an encrypted connection. The server deletes it when the job finishes. The link to the result stops working after ${LINK_MINUTES} minutes, and a daily storage rule erases the stored copy after that.`,
  ],

  useCases: [
    {
      title: "Get a logo out of a PDF",
      body: `A designer often sends a logo as a PDF. With ${SHAPES} you get its outlines in an SVG, with no font to install.`,
    },
    {
      title: "Cut a shape with a machine",
      body: "Programs for cutters and engravers read outlines. Every letter is an outline of its own in the file. A part that lies wholly outside the page is left out, but a shape that crosses the page's edge is kept whole. Check the size and the edges before you cut.",
    },
    {
      title: "Put a chart on a web page",
      body: "A chart saved as SVG stays sharp on every screen. The file holds no script and loads nothing from another site.",
    },
    {
      title: "Change a drawing",
      body: `Open the SVG in a drawing program and move, recolour or delete its parts. Choose ${TEXT} to change the words too, and set the spacing of a changed word again.`,
    },
  ],

  steps: [
    {
      title: "Add your PDF",
      body: `Drop one PDF on the box, or browse. A file over ${CEILING_MB} MB is refused before anything is sent. If the PDF needs a password to open, type it in the ${PDF_OPEN_PASSWORD_LABEL} field that appears under the file.`,
    },
    {
      title: "Choose the letters",
      body: `Keep ${SHAPES} for a logo, for cutting, or when the file must look the same everywhere. Pick ${TEXT} when you want to change the words later.`,
    },
    {
      title: "Choose the pages",
      body: "Leave the Pages field empty for the whole document, or type a list such as 1-3, 8.",
    },
    {
      title: "Press Convert to SVG",
      body: `Your file is uploaded only when you press it. One page downloads as an SVG. More pages come in one ZIP, with a file for each page. The result names the pages that are only a picture, those with nothing on them, and those that were left out.`,
    },
  ],

  faqs: [
    {
      q: "Should I choose shapes or text?",
      a: `${SHAPES} is right for most files. Each letter is a drawing, so the page looks the same on every computer, but you can't retype a word. ${TEXT} keeps the words. They look right only where the PDF's fonts are installed; another computer uses a different font. Each letter keeps the place it had in the PDF, so a word you change needs its letter spacing set again, or typing as new text. In some PDFs the font does not say which letter a shape stands for, and ${TEXT} then loses that letter. ${SHAPES} keeps it.`,
    },
    {
      q: "Does text work in Arabic, Hebrew, Hindi or Bengali?",
      a: `Not well, so choose ${SHAPES} for them. In Arabic and Hebrew the page looks right where the font is installed, but the letters are usually stored in the order they stand on the page, from left to right. A word you copy out of the SVG or change there then comes out backwards. In Hindi, Bengali and other scripts whose signs join, ${TEXT} can lose signs or set them beside their letter, even with the font installed.`,
    },
    {
      q: "Can it turn a scan into lines?",
      a: "No. A scanned page is one photo, and its SVG holds that same photo. The tool does not trace pictures. The result says which pages are only a picture.",
    },
    {
      q: "Will the SVG open in the program for my cutting machine?",
      a: "Programs differ in what they read from an SVG. This file is kept plain for them: each letter is a path of its own, there are no links and no style sheet, and most clips that hide nothing are removed. The size is written in points, as in the PDF. Open one page first, and check its size and its shapes before you cut.",
    },
    {
      q: "What does not come along?",
      a: "Links, bookmarks and form fields you can fill are left behind, and the PDF's layers are not kept as layers. Colours made for print are turned into screen colours, and a spot colour comes as its screen look, so they can differ a little from what your PDF program shows. A colour gradient becomes a picture. A repeating pattern, such as a grid or a hatched area, can look a little different or lose some of its parts, so check it. The white of the paper is not in the file, so the background is see-through: on a dark web page, put a white area behind it. Some clipped or see-through parts stay clips and masks in the SVG, and a simple program can ignore those.",
    },
    {
      q: "How many pages can I convert at once?",
      a: `One run makes up to ${MAX_SVG_PAGES} pages. It stops earlier when the files get very large or take too long. The result says which pages are missing, so you can type them in the Pages field and run it again. A page that is too detailed for one SVG is left out and named; the others still come. Each file has the number of its page: a plan.pdf of 12 pages gives ${svgZipName("plan")} with ${svgPageFileName("plan", 1, 12)}, ${svgPageFileName("plan", 2, 12)} and so on.`,
    },
    {
      q: "Can I convert a PDF that has a password?",
      a: `Yes, when you know it. Type it in the ${PDF_OPEN_PASSWORD_LABEL} field, which appears when your PDF needs one. The SVG files have no password. To get an unlocked copy of the PDF itself, use Unlock PDF.`,
    },
  ],

  relatedGuides: [],
};

export default content;
