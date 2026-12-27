import type { ToolContent } from "./types";
import { DEFAULT_RETENTION } from "@/lib/jobs/types";
import { GRAYSCALE_PASSWORD_LABEL } from "@/lib/pdf/grayscale-password-label";
import {
  GRAYSCALE_DPI_PRESETS,
  grayscalePresetById,
  grayscalePresetTradeoff,
} from "@/lib/pdf/grayscale";
import { RUNNER_FILE_CEILINGS } from "@/lib/tools/file-ceilings";
import {
  GRAY_TONES,
  grayToneResult,
} from "@/components/tools/runner/grayscale-tone";
import { BW_THRESHOLD } from "@/lib/pdf/grayscale-bitonal";
import { TEXT_STAYS_SELECTABLE } from "@/lib/pdf/letters-kept-copy";
import { DEEP_COMPRESSION_PRESETS } from "@/lib/pdf/offered-kinds";
import { RASTER_MAX_DEVICE_PX } from "@/lib/pdf/pdf-to-image";
import { getToolBySlug } from "@/lib/tools";
import { SETTINGS_BATCH_TOOLS, batchLimitsSentence } from "@/lib/batch/tools";

/*
 * Behaviour claims below were read from the implementation on 2026-09-27:
 *  - src/components/tools/runner/grayscale-runner.tsx — the "Output quality"
 *    segmented control (labels built from GRAYSCALE_DPI_PRESETS, "print"
 *    preselected), "Convert to grayscale", the "Converting pages… n/total"
 *    progress, the result summary, "Download grayscale PDF", and
 *    UndecodedImagesNotice;
 *  - src/lib/pdf/grayscale.ts — pages rendered, then a NEW PDFDocument built
 *    from those images only, output named `<name>-grayscale.pdf`. CHANGED
 *    since (history kept): this said the pages were JPEGs and the file was
 *    titled "Grayscale PDF". Since L08 (85ee451) each page's luminance plane
 *    goes to createGrayscaleBuilder (grayscale-builder.ts), which stores it
 *    as whichever is smaller, a lossless FlateDecode image or a one-component
 *    JPEG (encodeGrayJpeg), both /DeviceGray; the title is
 *    grayscaleTitle(source title, file name) = "<title or stem> (grayscale)",
 *    "Grayscale PDF" only when both are empty;
 *  - src/lib/pdf/render.ts — rasterizePdf reports progress per page rendered
 *    (the new PDF is assembled only after every page is done), calls
 *    page.render() with no annotationMode, so pdfjs-dist 6.1.200 uses
 *    AnnotationMode.ENABLE (build/pdf.mjs render() default) and draws saved
 *    annotation/widget appearances; converts with Rec. 601 weights in
 *    grayscaleImageData; and clamps the LONGER rendered side to the private
 *    RASTER_MAX_DEVICE_PX. That constant is not exported, so no figure for it
 *    is stated below; the cap is reached at a smaller page size for the
 *    higher-DPI preset, so the copy does not claim both presets are cut.
 *    AMENDED 2026-10-31: RASTER_MAX_DEVICE_PX is now exported from
 *    src/lib/pdf/pdf-to-image.ts (the PDF to PNG guide states it); this page
 *    still states no figure.
 *  - use-single-pdf.ts → engine.ts loadPdf — PDFDocument.load without
 *    ignoreEncryption, so ANY /Encrypt dictionary is refused. RUN 2026-09-27:
 *    an owner-password-only PDF (pypdf, user password "", opens with an
 *    empty password) was refused by getPageRotations with "This PDF is
 *    password-protected. Unlock it first, then try again."; an unencrypted
 *    control loaded. AMENDED 2026-10-06: still refused, but since wave1's
 *    encryption work in the words of the pdf.js probe's verdict
 *    (src/lib/pdf/encryption.ts) — that file now gets the editing-
 *    restrictions sentence, and only a file that needs a password to open is
 *    called password-protected.
 *  - colour space, RUN 2026-09-27: Chromium 152's canvas.toBlob("image/jpeg")
 *    on an already-gray canvas wrote SOF components = 3; those bytes through
 *    embedRasterImage → pdf-lib saved an image XObject with /ColorSpace
 *    /DeviceRGB, and the preflight answer said the output was RGB.
 *    SUPERSEDED (history kept): canvas.toBlob is no longer called. Every page
 *    image is /DeviceGray (grayscale-output.test.ts walks every image XObject
 *    and every content stream), so the answer now says a colour-space
 *    preflight reports grayscale; tool-faq-substance builds pages through the
 *    builder and holds the served answer to what the saved file declares.
 *    AMENDED 2026-11-08 (audit grayscale-pdf#6): under that refusal the
 *    runner draws GrayscalePassword (grayscale-password.tsx): the typed
 *    password is checked in the browser (security/open-with-password.ts),
 *    and the decrypted copy opens when it is the OWNER password, or the open
 *    password of a file whose /P withholds nothing (grayscale-unlock.ts) —
 *    the copy is unencrypted, so anything else would lift a restriction.
 *    grayscale-password.test.tsx drives all three and reads the output.
 *  - Unlock PDF's password field cannot be empty (unlock-pdf.ts header), and
 *    its owner-password acceptance is qpdf's documented behaviour, untested
 *    by pdf.xyz; the FAQ only repeats what that tool's own page says.
 *  - pdf-lib and pdf.js are dynamic imports (pdf-lib.ts loadPdfLib,
 *    render.ts loadPdfjs), fetched when a file is opened and when Convert
 *    runs — so the page needs the network until conversion is under way, not
 *    only to open.
 * Every number is interpolated from the constant that owns it.
 */
const SCREEN = grayscalePresetById("screen");
const PRINT = grayscalePresetById("print");
const FINE = grayscalePresetById("fine");
/** "A, B or C" from the runner's own preset table. */
const listOr = (items: readonly string[]) =>
  items.length < 2
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`;
/** Fine print's pixel multiple over Print, as the runner's line states it. */
const FINE_TIMES = Math.round((FINE.dpi / PRINT.dpi) ** 2);
if (!grayscalePresetTradeoff(FINE.id)?.includes(`${FINE_TIMES} times`)) {
  throw new Error("grayscale-pdf content: the runner's trade-off line changed");
}
/** The longest page side kept at Fine print's full DPI, to a tenth of an inch. */
const FINE_CAP_IN = Math.floor((RASTER_MAX_DEVICE_PX / FINE.dpi) * 10) / 10;
if (FINE_CAP_IN < 14) {
  // US Legal is 14 in long: the FAQ says the cap still covers it.
  throw new Error("grayscale-pdf content: Fine print no longer fits US Legal");
}
const MAX_MB = Math.round(RUNNER_FILE_CEILINGS.grayscale / (1024 * 1024));
const OUTPUT_TTL = DEFAULT_RETENTION.outputTtlMinutes;
/**
 * Compress PDF's secure-server Grayscale switch (audit grayscale-pdf#2,
 * 2026-11-07): Ghostscript pdfwrite with -sColorConversionStrategy=Gray
 * (workers/compression/native.ts), which rewrites the PDF rather than
 * rasterising it. The same step downsamples images to the DPI picked there,
 * so its sharpest preset is named as the bound. Until this date the select-
 * text answer sent readers only to OCR PDF.
 */
const COMPRESS = getToolBySlug("compress-pdf")!.name;
const OCR = getToolBySlug("ocr-pdf")!.name;
const DEEP_TOP = DEEP_COMPRESSION_PRESETS.at(-1)!;
const PRESET_LABELS = listOr(
  GRAYSCALE_DPI_PRESETS.map((preset) => `${preset.label} (${preset.dpi} DPI)`),
);
const PRESET_DPIS = listOr(GRAYSCALE_DPI_PRESETS.map((p) => String(p.dpi)));
/*
 * Black and white (audit grayscale-pdf#3, 2026-11-29): the runner's "Pages"
 * control (GRAY_TONES, runner/grayscale-tone.ts) picks shades of gray (default) or
 * pure black and white; the builder then writes each page as a 1-bit
 * DeviceGray Flate image cut at BW_THRESHOLD (grayscale-bitonal.ts).
 * grayscale-bitonal.test.ts decodes that through pdf.js (only 0 and 255, pale
 * blue text black, a yellow highlight white, smaller than the gray output of
 * the same page) and e2e/grayscale-black-white.spec.ts reads the downloaded
 * file. The batch (batch/grayscale-batch.tsx) has no such control: it makes
 * shades of gray, and the copy says so.
 */
const GRAY = GRAY_TONES.find((t) => t.id === "gray")!.label;
const BW = GRAY_TONES.find((t) => t.id === "bw")!.label;
const BW_DOWNLOAD = grayToneResult("bw").download;
if (BW_THRESHOLD < 128) {
  // The FAQ says pale coloured text prints black: a cut below the middle
  // would turn it white.
  throw new Error("grayscale-pdf content: the black-and-white cut moved");
}

const content: ToolContent = {
  slug: "grayscale-pdf",

  seoTitle: "Grayscale PDF — Convert a Color PDF to Grayscale",

  metaDescription: `Turn a color PDF into shades of gray in your browser, with no upload. Choose ${PRESET_DPIS} DPI. Text becomes part of a page image, so keep the original.`,

  intro: [
    `Grayscale PDF returns a copy of your document in which every page is shades of gray, or, if you choose ${BW}, pure black and white. Each page is drawn to an image and every pixel becomes a weighted brightness value that counts green most and blue least, so pure red and pure green end up as two distinct grays rather than one. The gray images go into a new PDF, each page at the size the original displays at.`,
    `The conversion runs in your browser using a bundled copy of pdf.js, and your PDF is not uploaded to pdf.xyz: the file you choose is read into memory on your device, and the result is saved as a download named after the original with "-grayscale" added. The picker takes PDFs of up to ${MAX_MB} MB each; two or more open as a batch.`,
    "Because every page becomes a picture (a lossless image for text-heavy pages, a JPEG for photographic ones, whichever is smaller), the result is a copy for printing or submitting, not for editing. Selectable text, sharp vector lines, links and bookmarks do not carry over, and the new file is titled after the original's own title, or its file name if it has none, with \"(grayscale)\" added. Form fields or comments are painted in from their saved appearance, so they can no longer be filled in or clicked. The new file's size follows the page count, the resolution you pick and how busy each page is, so a short text-only file can grow while a photo-heavy one can shrink. Keep the original alongside it.",
  ],

  useCases: [
    {
      title: "Printing on a monochrome laser printer",
      body: "Colored charts, highlighted rows and brand-colored headings can collapse into similar gray blocks when a printer driver desaturates them. Converting first gives you a gray copy to inspect on screen, and printing that copy sends the printer gray pixels instead of leaving the color-to-gray mapping to its driver.",
    },
    {
      title: "Portals that ask for grayscale uploads",
      body: "Some application forms and document portals ask for grayscale files. This gives you a gray copy of a PDF you already have without re-scanning the paper. Its page images are stored in the single-channel grayscale (DeviceGray) color space, which is what a portal that inspects the file's declared color space looks for.",
    },
    {
      title: "Checking a chart before black-and-white handouts",
      body: "Two data series told apart only by hue, with similar brightness, will look almost identical in the output. That flags a chart that needs patterns or direct labels before it is photocopied.",
    },
    {
      title: "Convert a stack of PDFs to grayscale",
      body: `Add two or more PDFs and they open as a batch list. Pick one output quality for all of them and press Convert with the number of files: each file is turned gray page by page, in turn, in your browser, and nothing is uploaded. Download a file from its row, or press “Download all” for ${SETTINGS_BATCH_TOOLS["grayscale-pdf"].zipName}. ${batchLimitsSentence("grayscale-pdf")} An encrypted file fails on its own row, since a batch takes no passwords: open it on its own to enter its password. A digitally signed file is held out of the download until you choose to include it.`,
    },
    {
      title: "Toning down a scanned color document",
      body: `Receipts and forms scanned in color often carry a yellow or blue cast from the paper. In the gray version that cast becomes a light gray, so the page no longer looks tinted. ${BW} makes evenly yellow or gray paper white. To search the text as well, do this first and then run the new file through ${OCR}: used after OCR, this tool removes the searchable text.`,
    },
  ],

  steps: [
    {
      title: "Add your PDF",
      body: `Drag a PDF into the dashed box, or click "browse" and choose it; two or more open a batch list instead. Anything over ${MAX_MB} MB, empty, not a PDF, or encrypted is refused with a reason. An encrypted PDF can still be opened with its password, typed into the field under that reason.`,
    },
    {
      title: "Choose shades of gray or black and white",
      body: `Under "Pages", ${GRAY} is selected by default and keeps photos and shading as gray tones. ${BW} turns every pixel pure black or pure white: printed text comes out crisper and the file is smaller, but photos and shaded areas become solid black and white. A batch of files always gets shades of gray.`,
    },
    {
      title: "Pick the output quality",
      body: `Under "Output quality", choose ${PRESET_LABELS}. ${PRINT.label} is selected by default; ${SCREEN.label} renders fewer pixels per page and usually gives a smaller file, and ${FINE.label} is for small type and fine lines on paper. When ${FINE.label} is chosen, a line under the choice gives the cost: it draws ${FINE_TIMES} times the pixels of ${PRINT.label} on every page, so the file is larger and takes longer to make.`,
    },
    {
      title: "Convert to grayscale",
      body: 'Press "Convert to grayscale". A progress line counts pages as each is rendered and turned gray; the new PDF is assembled after the last one.',
    },
    {
      title: "Download the result",
      body: `Press "Download grayscale PDF" (or "${BW_DOWNLOAD}" if you chose ${BW}). The summary shows how many pages were rasterized and the new file size, with a warning if any embedded picture could not be decoded. Such a picture is left out of its page rather than guessed at, and the rest of the page converts normally, so check those pages in the download before you rely on it.`,
    },
  ],

  faqs: [
    {
      q: "Can I get pure black and white instead of gray?",
      a: `Yes. Under "Pages", choose ${BW}: every pixel then becomes pure black or pure white, and each page is stored as a one-bit image, which makes the file smaller than the gray copy and printed text crisper. Pale colored text, such as a light-blue link, comes out black, and a yellow highlighter mark drops to white. Where black ends and white begins is set from each page's own paper, so a dim or gray scan keeps its text instead of turning solid black. Photos and shaded charts lose their tones and turn into solid black and white, so keep ${GRAY} for those; a page that comes out mostly black is named on the result screen. The file is named with "-black-and-white" instead of "-grayscale". A batch of two or more files always makes shades of gray; open a file on its own to choose black and white.`,
    },
    {
      q: "Does converting to grayscale send my PDF anywhere?",
      a: "No. Rendering, the gray conversion and building the new PDF all happen in your browser tab, and the file is not sent to pdf.xyz. The PDF engines themselves are fetched from the site when you choose a file and when you press Convert to grayscale, so stay online until the conversion finishes; saving the finished file needs no connection.",
    },
    {
      q: "Can I still select or search the text after converting?",
      a: `No. Each page is stored as one image, so the text is part of the picture. If you need the original text kept, ${COMPRESS} turns a PDF gray another way: its optional secure-server step has a Grayscale switch, and there Ghostscript rewrites the PDF with every colour turned to gray instead of turning each page into a picture, ${TEXT_STAYS_SELECTABLE}. The secure-server step also makes images smaller, even at its sharpest setting, ${DEEP_TOP.label}, which keeps images up to ${DEEP_TOP.dpi} DPI, so it is not only a colour change. Or keep this tool's copy and run it through ${OCR}, which adds a recognized text layer; the ${PRINT.label} setting gives it more pixels to read. Unlike this tool, ${COMPRESS}'s secure-server step and ${OCR} upload the file over TLS to pdf.xyz's secure server; there the input is deleted when the job finishes, the result's download link expires after ${OUTPUT_TTL} minutes, and a daily storage rule erases the stored copy after that.`,
    },
    {
      q: `What is the difference between ${SCREEN.label}, ${PRINT.label} and ${FINE.label}?`,
      a: `They set how many pixels each page is drawn at: ${SCREEN.dpi} DPI for ${SCREEN.label}, ${PRINT.dpi} DPI for ${PRINT.label} and ${FINE.dpi} DPI for ${FINE.label}. ${SCREEN.label} suits reading on a monitor and keeps the file lighter; ${PRINT.label} keeps small type and fine lines crisper on paper; ${FINE.label} matches the resolution usually asked for when images are printed, for the smallest type and hairlines, and the file grows with it. There is also a ceiling on how many pixels one side of a page may be drawn at, so the browser does not run out of memory: a poster-size page can come out with fewer pixels than the setting asks for, and a sharper setting reaches that ceiling on smaller pages: ${FINE.label} at about ${FINE_CAP_IN} in on a side, which still covers A4, US Letter and US Legal.`,
    },
    {
      q: "Will a print shop's preflight check see the file as grayscale?",
      a: "Yes, by color space. Every page image is stored as a single-channel grayscale (DeviceGray) image: either losslessly compressed or a one-channel JPEG, whichever is smaller for that page. Nothing on the page is drawn in color, so a preflight check that reads the declared color space reports grayscale, not RGB. The pages are images, though, so a check that also expects live text or vector artwork will not find any. Keep the original for that.",
    },
    {
      q: "Does it work on password-protected PDFs?",
      a: `Yes, with its password, and the file stays in your browser. An encrypted PDF is turned away as you choose it, with a message saying which lock it has, and under that message a ${GRAYSCALE_PASSWORD_LABEL} field takes its password, checked in your browser against the file itself and never uploaded. The grayscale copy is a new file with no password or encryption, so the password that opens the file is enough only when its author restricts nothing else; if the author withholds changes, copying or anything else, the panel names what is withheld and the owner password is needed. A file that opens without a password but carries its author's restrictions takes its owner password the same way.`,
    },
  ],

  relatedGuides: ["how-to-make-a-scanned-pdf-searchable"],
};

export default content;
