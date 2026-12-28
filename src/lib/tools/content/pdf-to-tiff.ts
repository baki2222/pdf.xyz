import type { ToolContent } from "./types";
import { PDF_PASSWORD_LABEL } from "@/lib/pdf/owner-password-copy";
import {
  DEFAULT_TIFF_FILES,
  DEFAULT_TIFF_RESOLUTION_ID,
  TIFF_COLORS,
  TIFF_FILES,
  TIFF_FILES_LABEL,
  TIFF_MAX_DEVICE_PX,
  TIFF_MAX_OUTPUT_BYTES,
  TIFF_PREVIEW_LIMIT,
  TIFF_RESOLUTIONS,
  tiffColor,
  tiffOutputName,
  tiffPageName,
  tiffResolution,
  tiffZipName,
} from "@/lib/pdf/pdf-to-tiff-options";
import { BOARD_PAGE_LIMIT_SENTENCE } from "@/lib/pdf/pdfjs-board-limit";
import { getRunnerKind } from "@/lib/pdf/registry";
import {
  type FileRunnerKind,
  RUNNER_FILE_CEILINGS,
} from "@/lib/tools/file-ceilings";

/*
 * Every figure and label is read from the module the runner draws from.
 * What the file holds (the compression, the DPI, each page's pixels) is read
 * back from real output in pdf-to-tiff.test.ts, and from the file a browser
 * saves in e2e/pdf-to-tiff.spec.ts.
 *
 * "Grey text turns black, pale tints turn white" is the cut's own test:
 * greys to #BBBBBB stay, #BFBFBF and lighter go. The highlighter colours, the
 * light grey scan and the very dark one are rows in the same file.
 */
const ceilingMb = Math.round(
  RUNNER_FILE_CEILINGS[getRunnerKind("pdf-to-tiff") as FileRunnerKind] /
    (1024 * 1024),
);
const label = (id: (typeof TIFF_COLORS)[number]["id"]) => tiffColor(id).label;
const COLOUR = label("color");
const GRAY = label("gray");
const BW = label("bw");
const G4 = tiffColor("bw").compression;
const LZW = tiffColor("color").compression;
const ONE = TIFF_FILES.find((f) => f.id === DEFAULT_TIFF_FILES)!.label;
const EACH = TIFF_FILES.find((f) => f.id === "each")!.label;
const standard = tiffResolution(DEFAULT_TIFF_RESOLUTION_ID);
const fax = tiffResolution("200");
const highest = TIFF_RESOLUTIONS.at(-1)!;
const choices = TIFF_RESOLUTIONS.map((r) => `${r.label} (${r.dpi} DPI)`);
const choiceList = `${choices.slice(0, -1).join(", ")} or ${choices.at(-1)}`;
const MAX_PX = TIFF_MAX_DEVICE_PX.toLocaleString("en-US");
const MAX_INCHES = TIFF_MAX_DEVICE_PX / highest.dpi;
const MAX_GB = TIFF_MAX_OUTPUT_BYTES / 1024 ** 3;

const content: ToolContent = {
  slug: "pdf-to-tiff",

  seoTitle: "PDF to TIFF — Multi-Page, Group 4, No Upload",

  metaDescription: `Convert a PDF to one multi-page TIFF, or a TIFF per page. Black and white as ${G4} for fax and archives, or lossless colour. No upload.`,

  intro: [
    `PDF to TIFF draws each page of a PDF as a picture and saves the pictures as TIFF. A TIFF can hold many pages, so a whole PDF becomes one file, which is what fax servers, scanning software and document archives usually want. You can also save one TIFF for each page.`,
    `${BW} pages are stored as one bit a pixel with ${G4} compression, the kind fax and archive systems ask for. ${COLOUR} and ${GRAY} pages use ${LZW}, which loses nothing. The resolution you pick is written into the file, so the pages keep their size on paper. The words in a TIFF are part of the picture and can no longer be selected.`,
    `It runs in your browser: pdf.js draws the pages, the TIFF is written on your device, and the PDF is not uploaded. It takes one PDF of up to ${ceilingMb} MB at a time. Pages are made one after another, and only one page's pixels are in memory at once. A page can be up to ${MAX_PX} pixels on a side, which is ${MAX_INCHES} inches at ${highest.dpi} DPI. A larger page is drawn at a lower DPI and the result says so. A run stops when its pages reach ${MAX_GB} GB and keeps the pages it has made. ${BOARD_PAGE_LIMIT_SENTENCE}`,
  ],

  useCases: [
    {
      title: "Sending pages to a fax server",
      body: `Choose ${BW} and ${fax.label} (${fax.dpi} DPI). You get one multi-page ${G4} TIFF with a page for each page of the PDF.`,
    },
    {
      title: "Filing papers in a document archive",
      body: `Many archive systems take black-and-white TIFF at ${standard.dpi} DPI. ${BW} with ${standard.label} makes that file.`,
    },
    {
      title: "Handing pages to software that reads images only",
      body: `Some OCR, print and case-management programs open TIFF and not PDF. ${ONE} keeps the pages together and in order.`,
    },
    {
      title: "One image file for each page",
      body: `${EACH} gives every page its own TIFF, numbered as in the PDF. More than one download as a ZIP.`,
    },
  ],

  steps: [
    {
      title: "Add your PDF",
      body: `Drop a PDF on the box, or click the box to pick one, up to ${ceilingMb} MB.`,
    },
    {
      title: "Choose the colour and resolution",
      body: `Under Colour, pick ${COLOUR}, ${GRAY} or ${BW}. The line below says how the pages will be stored. Under Resolution, pick ${choiceList}. ${standard.label} is chosen at the start.`,
    },
    {
      title: "Choose the pages and the file",
      body: `Under Pages, keep All pages, or press Select pages and type a list such as 1-3, 5, or press the pages themselves. Under ${TIFF_FILES_LABEL}, keep ${ONE} or pick ${EACH}.`,
    },
    {
      title: "Convert and download",
      body: `Press Convert, which says how many pages it will make. The result shows how large the file is, and the size in inches, pixels and DPI of each of the first ${TIFF_PREVIEW_LIMIT} pages. Press Download TIFF, or Download ZIP when there is more than one TIFF.`,
    },
  ],

  faqs: [
    {
      q: "Does the whole PDF go into one TIFF?",
      a: `Yes, with ${ONE}: report.pdf becomes ${tiffOutputName("report.pdf")} with every page in order. With ${EACH} you get ${tiffZipName("report.pdf")}, holding ${tiffPageName("report.pdf", 0, 12)} and so on for a 12-page PDF.`,
    },
    {
      q: `Which compression does the TIFF use?`,
      a: `${BW} pages use ${G4}. ${COLOUR} and ${GRAY} pages use ${LZW}. Both keep every pixel. We opened the files with libtiff and with Windows' own image readers, and both read the same pixels on every page.`,
    },
    {
      q: `What happens to grey text and photos in ${BW}?`,
      a: `Each pixel becomes black or white. The cut is set so that grey text turns black and stays readable, while yellow highlighter and light shading turn white. Green, turquoise, pink or orange highlighter turns black and hides the text under it. The result names the pages where that happened to about a line or more. On a light grey scan the cut moves down with the paper, so the page does not turn black. Very dark grey paper does turn black, and the result says so. A photo keeps only its darkest shapes, so use ${GRAY} for pages with photos, coloured highlighter or dark paper.`,
    },
    {
      q: "Which resolution should I choose?",
      a: `${fax.dpi} DPI is close to a fine-quality fax and ${standard.dpi} DPI is the usual choice for archives. Higher settings make larger files and take longer. A phone or tablet may not be able to draw a page at ${highest.dpi} DPI. If a page cannot be drawn, it is left out and the result names it, so you can try a lower setting.`,
    },
    {
      q: "Why is my colour TIFF so large?",
      a: `Because nothing is thrown away. A photo in the PDF is usually a JPEG, which is small because it drops detail, and the TIFF stores every pixel of the page. ${GRAY}, a lower resolution or ${BW} makes a smaller file.`,
    },
    {
      q: "Is my PDF uploaded?",
      a: `No. The pages are drawn and the TIFF is written in your browser tab. The PDF is not sent to pdf.xyz. Nor is the password of a PDF that needs one to open: the ${PDF_PASSWORD_LABEL} field under the message takes it, and it is checked in your browser. If the author also restricted the PDF, it has to be the owner password.`,
    },
  ],

  relatedGuides: ["how-to-convert-tiff-to-pdf"],
};

export default content;
