import type { ToolContent } from "./types";
import {
  DRAWING_DENSITY_LABEL,
  DRAWING_FIT_LABEL,
  DRAWING_PAGE_LABEL,
  DRAWING_TURN_LABEL,
  MAX_DRAWINGS,
  PIXELS_LABEL,
} from "@/lib/jobs/svg-to-pdf-options";
import { DEFAULT_RETENTION } from "@/lib/jobs/types";
import { getToolBySlug } from "@/lib/tools";
import { toolFileCeilingMb } from "@/lib/tools/file-ceilings";
import {
  MAX_DRAWING_PARTS,
  SVG_MAX_UNPACKED_BYTES,
} from "@/lib/workers/svg-to-pdf/native-config";

/*
 * Read off the engine (`src/lib/workers/svg-to-pdf`) and measured with real
 * Chromium on 2026-12-27; `svg-to-pdf.chromium.test.ts` holds the sizes, the
 * lines, the words, the 300 dpi of effects and that nothing is requested, and
 * `worker:svg-to-pdf-proof` holds them in the worker image.
 */
const tool = getToolBySlug("svg-to-pdf");
if (!tool) throw new Error("svg-to-pdf content has no catalogue tool");
const CEILING_MB = toolFileCeilingMb(tool);
if (CEILING_MB === null)
  throw new Error("svg-to-pdf content states a file ceiling it cannot find");
const LINK_MINUTES = DEFAULT_RETENTION.outputTtlMinutes;
const TOGETHER_MB = SVG_MAX_UNPACKED_BYTES / 1024 / 1024;
const OWN = DRAWING_PAGE_LABEL.drawing;

const content: ToolContent = {
  slug: "svg-to-pdf",

  seoTitle: "SVG to PDF: True Size, Sharp Lines",

  metaDescription:
    "Turn SVG drawings into one PDF, a page for each at its true size. Lines stay sharp and text stays text. Your files are deleted after the job.",

  intro: [
    "SVG to PDF prints each SVG file on a page of its own. A line in the drawing is a line in the PDF, so it stays sharp at every zoom and on paper, and its text is text you can select and search.",
    "The page is the size of the drawing. A drawing of 100 by 50 mm gives a page of 100 by 50 mm, so a part, a pattern or a label prints at its true size. You can also put the drawings on A4, Letter or A3 paper.",
    `Your files are uploaded to our secure server over an encrypted connection. The server deletes them when the job finishes. The link to the PDF stops working after ${LINK_MINUTES} minutes, and a daily storage rule erases the stored copy after that.`,
  ],

  useCases: [
    {
      title: "Print a plan or a part at its true size",
      body: `Keep ${OWN}, and print the PDF at 100% in your PDF program. A ruler on the paper then shows the numbers in the drawing.`,
    },
    {
      title: "Send a logo to a print shop",
      body: "Print shops ask for a PDF with lines in it, not a photo. The outlines in your SVG stay outlines in the PDF. Its colors are screen colors, so ask the shop if it needs print colors.",
    },
    {
      title: "Put many drawings in one file",
      body: `Add up to ${MAX_DRAWINGS} files and put them in order. The PDF has one page for each, in that order.`,
    },
    {
      title: "Share a diagram with anyone",
      body: "Diagram programs export SVG, but not everyone can open one. A PDF opens on every phone and computer.",
    },
  ],

  steps: [
    {
      title: "Add your SVG files",
      body: `Drop up to ${MAX_DRAWINGS} .svg or .svgz files on the box, or browse. A file over ${CEILING_MB} MB is refused before anything is sent.`,
    },
    {
      title: "Put them in order",
      body: "Move a file up or down with its arrows. The first file is page 1.",
    },
    {
      title: "Choose the page size",
      body: `Keep ${OWN} for a page as large as each drawing. On A4, Letter or A3 you also choose the direction (${Object.values(DRAWING_TURN_LABEL).join(", ")}) and the size of the drawing: ${DRAWING_FIT_LABEL.fit}, or ${DRAWING_FIT_LABEL.own}. The paper keeps an empty edge of 10 mm. If a drawing's size is in pixels, ${PIXELS_LABEL} says how long a pixel is.`,
    },
    {
      title: "Press Convert to PDF",
      body: "Your files are uploaded only when you press it. The result says how large each page is, and names what is missing or was replaced.",
    },
  ],

  faqs: [
    {
      q: "How does it know the size of my drawing?",
      a: "It reads the width and height in the file. A size in mm, cm, inches or points is used as it is. A size in pixels, or without a unit, counts 96 pixels to an inch, as in a web browser, unless you choose another number. A file with no width and height gets the size of its viewBox, counted the same way. A PDF page can be at most 200 inches (508 cm) long or wide, so a larger drawing is made smaller to fit, and the result says by how much.",
    },
    {
      q: "Why is my Illustrator or Figma page too small?",
      a: `Those programs count 72 pixels to an inch, but the file does not say so. Choose ${DRAWING_DENSITY_LABEL["72"]}, under ${PIXELS_LABEL}, and an A4 page from them is A4 again. Inkscape before version 0.92 counted 90. When a file looks as if it was made that way, the result tells you and names the size it would have.`,
    },
    {
      q: "Does everything stay a line?",
      a: "Almost everything. Lines, areas, gradients and text stay as they are. Blurs, shadows and masks become a picture at 300 dots per inch, only where they are used. Text under a shadow is then part of that picture, and the result says so. A pattern that repeats becomes a picture too, and the result says so. A photo inside the SVG keeps its own pixels. Writing in which letters join, such as Bengali or Hindi, looks right but gives wrong letters when you copy it.",
    },
    {
      q: "Why is a picture or a font missing?",
      a: "An SVG can hold a picture, or only the address of one. We never fetch an address in your file, so a linked picture is left out, and the result names it. Save the SVG with its pictures embedded to keep them. A font works the same way: if it is not inside the file and our server does not have it, a similar font is used and the result names both. To keep the exact look, turn the text into paths before you save the SVG.",
    },
    {
      q: "What about scripts, animations and links?",
      a: "Scripts in the file do not run. An animation prints as a still picture of its start. Links in a drawing cannot be clicked in the PDF. The result says when a drawing has a script or moves.",
    },
    {
      q: "What happens with a file that cannot be drawn?",
      a: "You get the reason, not an empty page. A file with an error in it is refused with the line of the error. So is a drawing with nothing to see in it, one that holds only white shapes, and one that takes too long to draw. If one of several files is refused, no PDF is made, and the message names that file, so you never get a PDF that is short of a page.",
    },
    {
      q: "How large can my files be?",
      a: `Up to ${CEILING_MB} MB for each file, and ${MAX_DRAWINGS} files at a time. A .svgz file is unpacked first. The drawings of one PDF can hold ${TOGETHER_MB} MB together after that. One drawing can have about ${MAX_DRAWING_PARTS / 1_000_000} million parts, with every copy inside it counted.`,
    },
  ],

  relatedGuides: [],
};

export default content;
