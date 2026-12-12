import type { ToolContent } from "./types";
import { RUNNER_FILE_CEILINGS } from "@/lib/tools/file-ceilings";
import {
  MAX_RESIZE_SIDE_PT,
  MIN_RESIZE_SIDE_PT,
  RESIZE_SIZES,
} from "@/lib/pdf/resize";
import { PT_PER_INCH } from "@/lib/pdf/page-geometry";
import { SETTINGS_BATCH_TOOLS, batchLimitsSentence } from "@/lib/batch/tools";

// The byte ceiling the resize runner's file gate refuses above.
const MAX_MB = Math.round(RUNNER_FILE_CEILINGS.resize / (1024 * 1024));
const MIN_IN = MIN_RESIZE_SIDE_PT / PT_PER_INCH;
const MAX_IN = MAX_RESIZE_SIDE_PT / PT_PER_INCH;
// The named sizes as the runner's chips label them, read from the list the
// chips are drawn from, so a size added there is named here too.
const SIZE_NAMES = new Intl.ListFormat("en", { type: "disjunction" }).format(
  RESIZE_SIZES.map((s) => s.label),
);

const content: ToolContent = {
  slug: "resize-pdf",

  seoTitle: "Resize PDF Pages to A4 or Letter — No Upload",

  metaDescription:
    "Change a PDF's page size to A4, US Letter, A3, A0, Tabloid or a custom size, scaling the content to fit or changing only the canvas. Runs in your browser.",

  intro: [
    `Resize PDF changes the size of a PDF's pages. The common case is paper: a document laid out on US Letter has to print on A4 in Europe, or the other way round, without its edges being cut off. Pick ${SIZE_NAMES}, or type a custom width and height in millimetres, inches or points, then choose whether every page changes or only the pages you list.`,
    `There are two ways to resize. Scale content to fit gives the page the new size and scales what is on it, up or down, to fit inside it, centred and with its proportions kept, so nothing is cut off and nothing is stretched. Links, comments and form fields are moved and scaled along with the content, so they stay on the words they belong to. Change canvas only keeps the content at its size and grows or shrinks the page around it, centred: a bigger page gains blank margin, and on a smaller one whatever falls outside is hidden, though still in the file, much as Crop PDF hides it. With Scale content to fit, margins keep the content a set distance from the new edges; with Change canvas only, the content is centred inside them, and content larger than the room they leave still runs past them to the edge. A Preview draws a page as it will come out, with the new paper's outline, the blank bands of a fit and the strip a smaller canvas hides, before you download. Each side must be between ${MIN_IN} and ${MAX_IN} inches.`,
    `It runs in your browser with pdf-lib, with no upload: the PDF is not sent anywhere. The file gate refuses PDFs over ${MAX_MB} MB. Text stays text and images are not re-compressed: the page's own drawing is kept and only placed differently. A page that a reader shows turned (one with a rotation set, as Rotate PDF writes) gets the new size the way it is displayed, so a landscape page becomes a landscape A4 page.`,
  ],

  useCases: [
    {
      title: "Several files at once",
      body: `Add two or more PDFs and they open as a batch list, with one page size, Orientation and content choice for them all. Press Resize with the number of files and every page of each file is resized in turn, in your browser, with nothing uploaded; for a custom size, margins or only some pages, open one file on its own. Download a file from its row, or press “Download all” for ${SETTINGS_BATCH_TOOLS["resize-pdf"].zipName}. The batch adds no margin. ${batchLimitsSentence()}`,
    },
    {
      title: "Letter to A4, or A4 to Letter",
      body: "A US contract has to print on A4 in another office. Scaled to fit, every line stays on the page and the margins shrink a little rather than the text running off the edge.",
    },
    {
      title: "Making mixed page sizes match",
      body: "A file assembled from scans, slides and exported pages has pages of every size. Resize them all to one size so the document prints and reads as a set, or choose “Selected pages”: every page is drawn with its size under it, such as A4 or 141.1 × 105.8 mm, so the odd ones out are the ones you press.",
    },
    {
      title: "Adding room for binding or notes",
      body: "Margins keep the content away from the new page's edges: set the same margin on all sides, or a wider left margin for a binding gutter or hole punching. With Scale content to fit the content shrinks to fit inside them; with Change canvas only it keeps its size and is centred inside them, so a wider left margin moves it right, and content larger than the room left runs past the margins and is cut at the edge.",
    },
    {
      title: "A5 handouts from A4 pages",
      body: "Scale A4 pages down to A5 to print small booklets or handouts; the content shrinks with the page and keeps its layout.",
    },
  ],

  steps: [
    {
      title: "Open the PDF",
      body: `Drop the PDF on the box or browse for it; it takes files of up to ${MAX_MB} MB each, and two or more open a batch list.`,
    },
    {
      title: "Pick the new page size",
      body: `Choose ${SIZE_NAMES} under New page size, or “Custom” to type a width and height in mm, in or pt. Under Orientation, Match each page keeps each page's own portrait or landscape shape; Portrait or Landscape makes them all one.`,
    },
    {
      title: "Choose how to resize",
      body: "Under How to resize, pick Scale content to fit or Change canvas only. Under Margins, keep No margin, or choose Same on all sides or Per side and type how much room to leave at the edges, in mm, in or pt. Under Pages, keep “All pages” or choose “Selected pages” and type a list such as 1-3, 5, or press the pages on the thumbnails below the box, each labelled with its size; a press updates the list, and Select all, Clear, Odd pages and Even pages pick in one go. The Preview shows the first page you are resizing as it will come out, and Preview page steps to another.",
    },
    {
      title: "Resize and download",
      body: "Press “Resize PDF”. The result says how many pages were resized and the new file size. Press “Download resized PDF” to save it with -resized added to its name.",
    },
  ],

  faqs: [
    {
      q: "Is my PDF uploaded when I resize it?",
      a: "No. The pages are resized in your browser tab and the copy is saved on your device; the PDF is not sent to pdf.xyz.",
    },
    {
      q: "Will resizing make the text blurry?",
      a: "No. The page's text and drawings stay as they are, vector content stays vector, and images are not re-encoded. Scaling changes how large everything is drawn, the way a printer's fit-to-page setting does, so very small text becomes smaller when you scale a page down.",
    },
    {
      q: "What is the difference between the two resize options?",
      a: "Scale content to fit makes the page the new size and shrinks or enlarges the content to fit inside it, centred, keeping its proportions; when the shapes differ there are blank bands at two edges. Change canvas only leaves the content at its size and moves the page edges, centred on it: a bigger size adds margin, a smaller size hides what falls outside the new edges without deleting it.",
    },
    {
      q: "Do links and form fields still work after resizing?",
      a: "Yes. With Scale content to fit, the clickable area of each link, comment and form field is moved and scaled with the content, the strokes of drawn comments and lines with it, and bookmarks and links within the document still open the same spot on the page. With Change canvas only none of them move, because the content does not.",
    },
    {
      q: "Can I resize only some pages?",
      a: "Yes. Choose “Selected pages” and type the pages, such as 2, 4-6, or press them on the thumbnails. The pages you leave out keep their size, so the copy can mix sizes.",
    },
  ],

  relatedGuides: ["how-to-resize-pdf-pages"],
};

export default content;
