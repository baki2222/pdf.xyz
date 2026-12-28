import type { ToolContent } from "./types";
import { PDF_PASSWORD_LABEL } from "@/lib/pdf/owner-password-copy";
import {
  CUSTOM_DPI_CEILING_SENTENCE,
  STATED_DPI_SENTENCE,
} from "../raster-custom-copy";
import { BOARD_PAGE_LIMIT_SENTENCE } from "@/lib/pdf/pdfjs-board-limit";
import {
  BLACK_WHITE_HINT,
  DEFAULT_JPEG_QUALITY,
  DEFAULT_JPEG_QUALITY_ID,
  DEFAULT_RESOLUTION_ID,
  JPEG_QUALITY_LABEL,
  RASTER_JPEG_QUALITIES,
  RASTER_COLORS,
  RASTER_CUSTOM_DPI,
  RASTER_PREVIEW_LIMIT,
  RASTER_RESOLUTIONS,
  pageImageName,
  rasterScaleForDpi,
  resolutionById,
  shouldZipPages,
  zipOutputName,
} from "@/lib/pdf/pdf-to-image";
import { LARGE_RASTER_PAGES, defaultResolution } from "@/lib/intent/defaults";
import { getToolBySlug } from "@/lib/tools";
import { toolFileCeilingMb } from "@/lib/tools/file-ceilings";
import {
  IMAGE_BATCH_FOLDERS,
  IMAGE_BATCH_TOOLS,
  batchLimitsSentence,
} from "@/lib/batch/tools";

/*
 * Every behavioural claim below was read from the code on 2026-09-27:
 *  - runner: src/components/tools/runner/pdf-to-image-runner.tsx (format
 *    "jpg") inside SinglePdfRunner — a Dropzone that renders "Drop your PDF
 *    here, or browse" (runner-kit.tsx); two or more files open the batch
 *    (runner/batch/pdf-to-image-batch.tsx, batch plan P2);
 *    FileHeader shows "<n> pages · <size>"; the "Resolution" section maps
 *    RASTER_RESOLUTIONS to chips showing label + "<dpi> DPI"; the run button
 *    reads "Render <n> page(s)" and "Rendering JPG… done/total" while busy.
 *    Result: "Download JPG" (one page) or "Download ZIP (<n> images)",
 *    "Change resolution" (clears the result, back to the chips), "Start over"
 *    (ResultPanel default), per-tile download buttons on a preview grid that
 *    is capped (PREVIEW_LIMIT, not exported, so no number is stated), and
 *    UndecodedImagesNotice with the count of images pdfjs failed to decode.
 *  - pages and colour (ADDED 2026-10-24): a "Pages" section with "All
 *    pages" (the default) and "Select pages", which shows a text box read by
 *    rasterPageSelection → parsePageList (ranges.ts, the parser Extract Pages
 *    uses), and a "Colour" section with Colour (default) and Grayscale. The
 *    run button counts the CHOSEN pages; file names keep the page's number
 *    in the document (pageImageName with the document's page count), so a
 *    single chosen page of a longer PDF downloads as "<name>-page-NN".
 *    Grayscale JPEG is NOT the browser's encoder (which writes only 3-component
 *    YCbCr): rasterCapture encodes the luminance plane with encodeGrayJpeg, a
 *    one-component JPEG — pdf-to-image-options.test.ts and the e2e proof read
 *    the component count from the bytes.
 *  - quality (SUPERSEDED 2026-11-07, audit pdf-to-jpg#3; history kept): the
 *    runner passed no quality, so rasterizePdf encoded with
 *    clampJpegQuality(DEFAULT_JPEG_QUALITY) on a "#ffffff" background, and
 *    the intro said "There is no quality slider". Now the runner offers
 *    RASTER_JPEG_QUALITIES under JPEG_QUALITY_LABEL and passes the chosen
 *    preset's quality; the default preset is DEFAULT_JPEG_QUALITY, and
 *    pdf-to-image-chain.test.tsx reads each preset at the encoder.
 *  - file names: pageImageName / zipOutputName, called here with the same
 *    arguments shape the runner uses, so the examples cannot drift.
 *  - encryption (AMENDED 2026-10-06): the runner reads with reader="pdfjs"
 *    (single-pdf-reader.test.ts derives it, and that every function it hands
 *    the bytes opens them with pdf.js only), and pdf.js opens a file that only
 *    carries an owner password, so it converts. Only a file that needs a
 *    password to open is refused, with PDF_NEEDS_PASSWORD_MESSAGE. This said
 *    pdf-lib refused every /Encrypt until then; encryption-claims.test.ts now
 *    holds the page to the runner's reader. Unlock PDF is a SERVER tool and
 *    its panel requires a non-empty password, so the FAQ says both.
 *    CHANGED 2026-12-28 (pictures-6): under that refusal is a password field
 *    (owner-password-door.tsx), checked in the browser by openForCopy.
 *  - decoders: PDFJS_DOCUMENT_DEFAULTS (wasm-assets.ts) passes wasmUrl and
 *    cMapUrl pointing at /pdfjs-wasm/ and /pdfjs-cmaps/ on our own origin; the
 *    pdfjs worker is bundled via new URL(..., import.meta.url).
 *  - pixel cap: RASTER_MAX_DEVICE_PX in render.ts is not exported, so the copy
 *    says a cap exists without a number. The Letter example below (612 x 792
 *    pt at the highest preset = 2550 x 3300 px) is inside that cap (5000)
 *    today. NOTHING CHECKS THAT: this file cannot import the cap, and a
 *    comment is not a guard. If render.ts ever exports it, compare the
 *    example's long side against it here and throw, like the ZIP rule below.
 *  - size cap: toolFileCeilingMb, which resolves the slug through the runner
 *    registry to the constant validatePdfFile refuses above.
 */
const tool = getToolBySlug("pdf-to-jpg");
const maxMb = tool ? toolFileCeilingMb(tool) : null;
if (maxMb === null) {
  throw new Error("pdf-to-jpg content states a file ceiling it cannot find");
}

const presets = RASTER_RESOLUTIONS.map((r) => `${r.label} (${r.dpi} DPI)`);
const presetList = `${presets.slice(0, -1).join(", ")} or ${presets[presets.length - 1]}`;
const presetNames = RASTER_RESOLUTIONS.map((r) => r.label);
const presetNameList = `${presetNames.slice(0, -1).join(", ")} or ${presetNames[presetNames.length - 1]}`;
// The Custom chip (audit pdf-to-jpg#4, 2026-12-06): any whole DPI in
// RASTER_CUSTOM_DPI, checked by `parseCustomDpi` in the runner.
const customRange = `${RASTER_CUSTOM_DPI.min} to ${RASTER_CUSTOM_DPI.max}`;
// HISTORY: it said "or 600 for fine print" and the FAQ "For anything in
// between, or above"; an A4 page at 600 comes out at 427 DPI, so the top
// end now says which pages reach it (raster-page-claims.test.ts).
const customSentence = `Or press Custom and type any whole number of DPI from ${customRange}, such as 72 for small pictures on a web page. ${CUSTOM_DPI_CEILING_SENTENCE}`;
// The copy calls the first preset the smallest and the last the sharpest; that
// is only true while the list runs from lowest to highest DPI.
if (
  RASTER_RESOLUTIONS.length < 2 ||
  RASTER_RESOLUTIONS.some(
    (r, i) => i > 0 && r.dpi <= RASTER_RESOLUTIONS[i - 1]!.dpi,
  )
) {
  throw new Error(
    "pdf-to-jpg content: RASTER_RESOLUTIONS is no longer ascending",
  );
}
const lowest = RASTER_RESOLUTIONS[0]!;
const highest = RASTER_RESOLUTIONS[RASTER_RESOLUTIONS.length - 1]!;
const standard = resolutionById(DEFAULT_RESOLUTION_ID);
// What the runner opens at (pdf-to-image-runner.tsx): a long PDF at the
// smart default, otherwise the resolution last picked in this browser
// (option memory), otherwise DEFAULT_RESOLUTION_ID. ADDED 2026-11-06 (audit
// #41): the page said only that the default was "selected at the start".
const longStart = defaultResolution(LARGE_RASTER_PAGES + 1, RASTER_RESOLUTIONS);
if (!longStart || longStart.id === DEFAULT_RESOLUTION_ID) {
  throw new Error("pdf-to-jpg content: the long-PDF resolution rule changed");
}
const longLabel = resolutionById(longStart.id).label;
const startSentence = `${standard.label} is selected at the start for a PDF of up to ${LARGE_RASTER_PAGES} pages and ${longLabel} for a longer one; once you convert at a resolution you picked, this browser remembers it and opens a PDF of up to ${LARGE_RASTER_PAGES} pages at it next time.`;
const quality = Math.round(DEFAULT_JPEG_QUALITY * 100);
/** "Smaller file (75), Standard (92) or Maximum (100)", from the runner's table. */
const qualityChoices = (() => {
  const items = RASTER_JPEG_QUALITIES.map(
    (q) => `${q.label} (${Math.round(q.quality * 100)})`,
  );
  return `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`;
})();
const qualityDefault = RASTER_JPEG_QUALITIES.find(
  (q) => q.id === DEFAULT_JPEG_QUALITY_ID,
)!;
const qualitySmallest = RASTER_JPEG_QUALITIES[0];
if (Math.round(qualityDefault.quality * 100) !== quality) {
  throw new Error("pdf-to-jpg content: the default quality preset changed");
}

// The Colour chips (RASTER_COLORS), by their labels; Black & white joined
// 2026-12-06 (audit pdf-to-jpg#7). Its JPEG is not smaller than Grayscale's
// (raster-bilevel.test.ts measured it), so no sentence here says it is.
const colourLabel = (id: string) =>
  RASTER_COLORS.find((c) => c.id === id)!.label;
const colourChoices = `${RASTER_COLORS.slice(0, -1)
  .map((c) => c.label)
  .join(", ")} or ${RASTER_COLORS.at(-1)!.label}`;

/** US Letter is 612 x 792 PDF points; pixels = points x the renderer's scale. */
const LETTER_WIDTH_PT = 612;
const letterWidthAtHighest = Math.floor(
  LETTER_WIDTH_PT * rasterScaleForDpi(highest.dpi),
);

/** File names the runner would give a multi-page "report.pdf" and a 1-page one. */
const EXAMPLE_PAGES = 12;
const exampleFirst = pageImageName("report.pdf", 0, EXAMPLE_PAGES, "jpg");
const exampleLast = pageImageName(
  "report.pdf",
  EXAMPLE_PAGES - 1,
  EXAMPLE_PAGES,
  "jpg",
);
const exampleZip = zipOutputName("report.pdf", "jpg");
const exampleSingle = pageImageName("flyer.pdf", 0, 1, "jpg");
if (!shouldZipPages(EXAMPLE_PAGES) || shouldZipPages(1)) {
  throw new Error("pdf-to-jpg content: the single-vs-ZIP rule changed");
}

const content: ToolContent = {
  slug: "pdf-to-jpg",

  seoTitle: "PDF to JPG — Save Each Page as a JPEG, No Upload",

  metaDescription: `Convert PDF to JPG in your browser, with no upload. Each page becomes a JPEG at ${presetNameList} resolution; several pages download as one ZIP.`,

  intro: [
    `PDF to JPG paints the pages of your PDF — all of them, or only the ones you pick — onto a canvas with pdf.js and saves each one as a JPEG picture, in colour, in grayscale or in black and white, with the page's built-in rotation applied. The renderer and its decoders for JPEG 2000 and JBIG2 images load from pdf.xyz itself, and all of the drawing and encoding is done by your own browser: the PDF is not uploaded.`,
    `There are ${RASTER_RESOLUTIONS.length} preset resolutions to choose from: ${presetList}. ${customSentence} ${startSentence} Under ${JPEG_QUALITY_LABEL}, choose ${qualityChoices} out of 100; ${qualityDefault.label} is selected at the start, and this browser remembers the one you convert with. ${qualitySmallest.label} gives the lightest JPEGs for an upload limit, at the cost of some sharpness around text. Every JPEG has a white background, since JPEG cannot store transparency. A one-page PDF downloads as a single file (flyer.pdf becomes ${exampleSingle}). When more than one page is rendered they arrive as a ZIP: all pages of a ${EXAMPLE_PAGES}-page report.pdf become ${exampleZip}, holding ${exampleFirst} through ${exampleLast}, with page numbers zero-padded to the width of the page count so the images sort in reading order. Grayscale saves single-channel JPEGs, which are smaller than colour ones. ${colourLabel("bw")} is for text and scans: ${BLACK_WHITE_HINT.jpg}`,
    `It takes PDFs of up to ${maxMb} MB each, and two or more at once open as a batch. ${BOARD_PAGE_LIMIT_SENTENCE} One that needs a password to open stops at the loading step, and a ${PDF_PASSWORD_LABEL} field takes that password there. A PDF that opens without a password converts even if its author restricted printing or copying. When pdf.js fails to decode an embedded image, the result panel states how many images could not be decoded rather than leaving you to spot the gap yourself.`,
  ],

  useCases: [
    {
      title: "Attach a page where only images are allowed",
      body: "Many photo fields, on listing sites, profile galleries and support-ticket forms, accept JPEG but not PDF. Convert the menu, certificate or poster and upload the JPG of the page you need.",
    },
    {
      title: "Put slides into a document or email",
      body: `A deck exported as PDF becomes one JPG per slide, ready to paste into a report, a newsletter or a wiki page. ${lowest.label} is enough when a slide is shown at its natural size; ${standard.label} leaves room for readers to zoom in on small print.`,
    },
    {
      title: "Send a print shop an image file",
      body: `Some printers and photo kiosks want images rather than PDFs. At ${highest.label} (${highest.dpi} DPI) a US Letter page comes out ${letterWidthAtHighest} pixels wide.`,
    },
    {
      title: "Convert a stack of PDFs at once",
      body: `Add two or more PDFs and they open as a batch list. Pick one resolution, colour and quality for all of them and press Convert with the number of files: every page of each file becomes a JPG, each file in turn, in your browser, and nothing is uploaded. Download a file's images from its row, or press “Download all” for ${IMAGE_BATCH_TOOLS["pdf-to-jpg"].zipName}. ${IMAGE_BATCH_FOLDERS} ${batchLimitsSentence("pdf-to-jpg")} To choose pages, open one file on its own. A file whose author restricted it fails on its own row in a batch; opened on its own, it converts.`,
    },
    {
      title: "Make thumbnails for a catalogue or archive",
      body: `${lowest.label} (${lowest.dpi} DPI) gives the smallest images of the ${RASTER_RESOLUTIONS.length} presets, which suits preview grids, intranet listings and quick visual indexes of long reports.`,
    },
  ],

  steps: [
    {
      title: "Choose your PDF",
      body: `Drag the PDF onto the box labelled "Drop your PDF here, or browse", or click it to pick a file up to ${maxMb} MB; two or more open a batch list instead. A header line then shows its page count and size.`,
    },
    {
      title: "Pick a resolution",
      body: `Under Resolution, click ${presetList}, or click Custom and type a DPI from ${customRange}. A higher DPI gives sharper text and larger files.`,
    },
    {
      title: "Choose the pages, colour and quality",
      body: `Under Pages, keep All pages, or click Select pages and type the ones you want, such as 1-3, 5 or 8- for page 8 to the end, or press them on the thumbnails drawn below the box, which updates it; a page the PDF does not have is named in a note, and nothing renders until the range is fixed. Under Colour, pick ${colourChoices}, and under ${JPEG_QUALITY_LABEL}, pick ${qualityChoices}.`,
    },
    {
      title: "Render the pages",
      body: `Click the button that reads "Render" followed by the number of pages chosen, for example "Render ${EXAMPLE_PAGES} pages". While it works, a progress line and bar count the pages as they are drawn.`,
    },
    {
      title: "Download the images",
      body: `One rendered page gives a "Download JPG" button; more than one, say ${EXAMPLE_PAGES}, gives "Download ZIP (${EXAMPLE_PAGES} images)" instead. Each of the first ${RASTER_PREVIEW_LIMIT} pages can also be saved on its own from the download button on its preview tile. "Change resolution" goes back to the resolution choice so you can render again.`,
    },
  ],

  faqs: [
    {
      q: "What DPI should I use for JPG pages?",
      a: `Each inch of page becomes as many pixels as the DPI. ${lowest.label} (${lowest.dpi} DPI) suits screens, ${standard.label} (${standard.dpi} DPI) is the default middle ground, and ${highest.label} (${highest.dpi} DPI) is for print or zooming in. For anything in between, press Custom and type a DPI from ${customRange}. ${CUSTOM_DPI_CEILING_SENTENCE} ${STATED_DPI_SENTENCE}`,
    },
    {
      q: "Can I convert only some pages?",
      a: `Yes. Click Select pages and type them, for example 1-3, 5, or press them on the thumbnails under the box. Only those pages are rendered, and each image keeps its page number from the PDF: page 5 of a ${EXAMPLE_PAGES}-page report.pdf is ${pageImageName("report.pdf", 4, EXAMPLE_PAGES, "jpg")}, whether it downloads on its own or, with more than one page chosen, in the ZIP.`,
    },
    {
      q: "Can I convert a password-protected PDF?",
      a: `Yes. A PDF that needs a password to open is stopped at first, with a ${PDF_PASSWORD_LABEL} field under the message. Type the password there and the pages can be converted; it is checked in your browser and never uploaded, and the PDF itself is not changed. If its author also restricted what may be done with the PDF, it has to be the owner password, because only that one lifts restrictions. A PDF that opens freely but restricts printing or copying converts like any other, with no password. A password nobody remembers cannot be recovered here.`,
    },
    {
      q: "Will the text in the JPG still be selectable or searchable?",
      a: "No. A JPG is a flat picture, so the words become pixels. If you need the text itself, use PDF to Text. If you want the embedded photos at their stored resolution rather than pictures of whole pages, Extract Images saves them as separate files and lists as skipped any image it cannot recover.",
    },
    {
      q: "Is JPG the right format for text-heavy pages?",
      a: `JPEG is lossy and suits photos and scans best; around sharp black-on-white edges it can leave faint smudges even at ${qualityDefault.label} (${quality}). PDF to PNG renders the same pages at the same resolutions losslessly, keeping type and line art crisp. PDF to SVG, on our secure server, keeps lines and letters as shapes that stay sharp at any size.`,
    },
    {
      q: "What does the warning about images that could not be decoded mean?",
      a: "pdf.js counts each embedded image it could not decode. Those images are blank in the JPGs while the rest of each page converts normally, so the count tells you to check the output before relying on it.",
    },
  ],

  relatedGuides: ["how-to-convert-jpg-to-pdf"],
};

export default content;
