import type { ToolContent } from "./types";
import {
  INDIC_WORDS,
  INDIC_WORDS_ELSEWHERE,
} from "@/lib/tools/indic-words-copy";
import {
  RIGHT_TO_LEFT_SLIDES,
  RIGHT_TO_LEFT_SLIDES_LIMITS,
} from "@/lib/tools/right-to-left-slides-copy";
import { PDF_OPEN_PASSWORD_LABEL } from "@/lib/jobs/pdf-open-password";
import { DEFAULT_RETENTION } from "@/lib/jobs/types";
import { WORKER_FILE_CEILING } from "@/lib/tools/file-ceilings";
import { WORD_OCR_LABEL } from "@/lib/jobs/pdf-office-export";
import {
  MAX_BILEVEL_PICTURE_SIDE,
  MAX_LAYERS_PER_PAGE,
  MAX_PICTURE_SIDE,
} from "@/lib/workers/pdf-office-export/picture-limits";
import { PDF_READING_LIMIT_MS } from "@/lib/workers/pdf-office-export/scan-deadline";
import { workerBatchPageSentence } from "@/lib/batch/worker-copy";

/*
 * Behaviour claims below were read from the implementation on 2026-10-10
 * (they were first read on 2026-09-27; what changed is marked):
 *  - src/components/tools/pdf-office-export-worker-panel.tsx — the run area
 *    renders at once and its Export works only while the status badge reads
 *    "Secure server" (otherwise it reads "Not enabled" or "Status unknown"
 *    and Export stays off; WP-10); the
 *    drop zone titled "Add your PDF, or" + runner-kit's "browse" (the whole
 *    box is a <label>, so clicking anywhere opens the picker), single-file
 *    only with a "Remove" button once a file is chosen, the "Export PPTX"
 *    button (busy label jobBusyLabel(phase, "Exporting PPTX…"): "Uploading
 *    your file…", "Waiting for the worker…", "Exporting PPTX…", "Downloading
 *    the result…"; until 2026-10-07 the step said "Exporting PPTX…" covered
 *    the upload and the fetch-back), "Your PPTX file is ready." and a
 *    button labelled "Download <output filename>". pdf-security-client.ts
 *    step 5 has ALREADY fetched the .pptx bytes before that button appears,
 *    and the button saves them from tab memory, so it keeps working past the
 *    worker link's TTL until the tab is closed. The copy therefore puts the
 *    TTL on the worker's copy, never on the button;
 *  - CHANGED 2026-10-10. Until then engine.ts pptx() wrote one slide per
 *    extracted page, ONE text shape per slide, one paragraph per non-empty
 *    `pdftotext -layout` line, on a fixed 16:9 slide, and nothing else (no
 *    images, fonts, colours or positions); a PDF with no text in ANY page was
 *    refused as `no_text`. The owner reported the missing pictures on that
 *    day, with a competitor's deck that had them. Now
 *    src/lib/workers/pdf-office-export/page-scan.ts reads every page with
 *    pdf.js, and deck-from-scan.ts + pptx-package.ts write it:
 *      · the slide size is the one most pages share, as displayed (a tie
 *        goes to the earliest page; page 1 until 2026-11-29, audit wave 2
 *        pdf-to-powerpoint#3, heartbeat pptxCommonSlideSize); other pages
 *        are fitted inside it, centred, aspect kept;
 *      · each raster picture is its own picture at its place and size (a
 *        plain JPEG of at most MAX_PICTURE_SIDE px on its longer side copied
 *        byte for byte, others re-encoded, the long side capped at that);
 *        CHANGED 2026-10-11: a picture shown through a clip that is not an
 *        upright rectangle is cut to the clip's shape (what the clip hides
 *        is transparent, and not in the file); a stencil mask or a repeated
 *        image is drawn into the drawing pictures, not placed on its own;
 *        a picture too large for the worker's memory budget, or one pdf.js
 *        cannot decode, is left out and COUNTED (`picturesNotCarried`), and
 *        the panel names its page. Until 2026-10-11 such a picture vanished
 *        and its page was called empty;
 *      · CHANGED 2026-12-23 (audit wave 2 pdf-to-powerpoint#5, heartbeat
 *        pptxParagraphsAndLinks): the lines of a paragraph are ONE text box
 *        that wraps (deck-paragraphs.ts, which holds the rules and what was
 *        measured in PowerPoint); every other line of selectable text is
 *        still a text box of its own. Until then every line was. Its
 *        size, bold/italic and colour from the PDF, its font MAPPED
 *        (typeface.ts since 2026-11-15, OFFICE_FAMILIES: a family Office or Windows
 *        ships keeps its name; a free metric clone of one — Liberation,
 *        Carlito, Caladea — becomes the family it clones; any other becomes
 *        Arial, Times New Roman or Courier New by class; until 2026-10-11
 *        the clones and DejaVu/Noto kept their own names); invisible text
 *        (an OCR layer) stays invisible;
 *      · CHANGED 2026-10-11: a page whose drawing would need more than
 *        MAX_LAYERS_PER_PAGE layers to keep paint order is ONE picture of
 *        the page with its text in invisible boxes, and the panel says so.
 *        Until the second review the page did NOT say so: intro[0],
 *        useCases[1] ("not flattened into one image of the page"), the
 *        design FAQ and tool-facts' "What goes on each slide?" promised
 *        separate pictures and visible, styled text of every page — false
 *        of a 33-cell table that paints each cell's text before its border.
 *        Each now carries the exception, its number from the constant;
 *      · CHANGED 2026-10-11 (the second review): on a page whose content
 *        the reader cannot read ahead — every page of an encrypted file,
 *        whose streams pdf-lib cannot decrypt, or of a damaged one — a
 *        picture over MAX_DECODED_IMAGE_PIXELS can be removed by pdf.js
 *        and nothing can count it, so the note cannot name its page. Every
 *        sentence promising the note says so;
 *      · CHANGED again the same day (the second re-review): the reader now
 *        reads an encrypted page (`standard-security.ts`), so "an
 *        encrypted … PDF" is no longer an exception, and the size is gone:
 *        it was the floor of a ceiling with no bound under it (one locked
 *        page decoded 2.2 GB), and an unreadable page is now held to the
 *        page budget, which promises no size. What is left is a page the
 *        worker cannot read before it is drawn, as in a damaged PDF;
 *      · CHANGED again the same day: a PDF the reader cannot read ahead at
 *        all (pdf-lib cannot load it, or pdf.js finds a page its page tree
 *        does not hold) was scanned with no decode bound. It is now rebuilt
 *        first with the worker's Repair PDF engine and converted from the
 *        rebuilt copy, with a note saying so, or — when it cannot be rebuilt
 *        into a file the reader can read — not converted, with a message
 *        that names Repair PDF. The FAQ "Can I convert a password-protected
 *        or damaged PDF?" says both (one entry: the page holds 4–6 FAQs); claims-vs-capability.test.ts holds it to engine runs;
 *      · CHANGED 2026-12-26 (heartbeat pptxNativeShapes; native-shapes.ts,
 *        split-layer.ts): plain boxes, ovals and straight lines are shapes,
 *        and a page that begins with one colour all over is a slide with that
 *        background. The rest is rendered into transparent pictures, in paint
 *        order with the rest, as all drawing was until then. A box that
 *        covers something, or shares its colour, stays in the picture with
 *        it, so the copy says "many" and never "all";
 *      · ADDED 2026-12-27 (heartbeat pptxRightToLeft, right-to-left-lines.ts):
 *        Arabic, Hebrew, Persian and Urdu stand in reading order, each line in
 *        a box held at its right edge, and the paragraph FAQ says so with what
 *        is not perfect. Until then every word of them was back to front and
 *        this page did not say it. It says "search" and "copy", never
 *        "edit": the exit condition of that word is below, and not met;
 *      · a page with no text is NOT refused: it is a slide of pictures, and
 *        the job result names those pages (`picturePageCount`), which the
 *        panel shows. Word and Excel still refuse a PDF with no text;
 *      · CHANGED 2026-12-23 (audit wave 2 pdf-to-powerpoint#8): http, https
 *        and mailto links are carried, on their words or as a clickable area
 *        over a picture, and so are the PDF's title, author, subject and
 *        keywords. Links to a page of the same PDF, to files and to scripts
 *        are not, nor is form-field interactivity: a field is drawn as it
 *        looks.
 *  - src/lib/workers/pdf-text/native.ts — pdftotext still OPENS the file
 *    first, with no `-upw`, so a PDF that needs a password to open is
 *    refused by poppler, the runner throws PdfTextOpenError("needs-password"),
 *    and engine.ts classifyFailure returns `password_protected` ("This PDF is
 *    password-protected. Unlock it with Unlock PDF…", non-retryable); the
 *    panel links Unlock PDF by error code. Until 2026-10-07 this docblock and
 *    the FAQ said it failed as the generic `failed` kind and never mentioned
 *    a password;
 *  - src/lib/workers/processor/pdf-office-export.ts — exactly one input,
 *    output named after the upload's (sanitised, possibly truncated) stem
 *    with a .pptx extension.
 *
 * ── DOES IT OPEN IN POWERPOINT? What the copy may say, and why ──────────────
 *
 * HISTORY (kept). Measured 2026-09-27, not inferred, twice independently: the
 * engine's output of that day (runPdfOfficeExport + parseLayoutText, 3-page
 * and 1-page documents, then a 3-page document whose middle page is empty)
 * was opened through PowerPoint's COM `Presentations.Open` (PowerPoint 16.0,
 * Windows desktop) and refused with "The file or directory is corrupted and
 * unreadable" (0x80070570), while a deck PowerPoint saved itself reopened in
 * the same run. That pptx() wrote no slideMaster, slideLayout or theme parts,
 * no <p:sldSz>/<p:notesSz>, and empty nvSpPr/nvGrpSpPr. From then until
 * 2026-10-09 this page said PowerPoint refuses the file, in six places (the
 * meta description, intro[1], both of the first two use cases, step 4 and the
 * first FAQ answer), and that was true of every worker image production ran.
 *
 * 8920ee1b (reached main with #167) packs through pptx-package.ts, which
 * writes the master, layout and theme chain and <p:sldSz>; since a85ba73e the
 * engine runs pptx-inspect.ts over its own package and refuses to deliver one
 * that fails. On 2026-10-09 `pnpm prove:pptx-opens` ran a real job through the
 * worker's processor and PowerPoint 16.0 build 20430 opened the result through
 * COM, READ-ONLY with alerts off, with 3 slides and 1 master, and read every
 * page's text back.
 *
 * 2026-10-10, the deck of pictures and positioned text boxes. Two measurements,
 * both through COM, both read-only with PowerPoint's alerts off, on PowerPoint
 * 16.0 build 20430 (the Windows desktop app):
 *   - `pnpm prove:pptx-opens` on the new engine: the real job's deck (7,706
 *     bytes, a three-page PDF, the middle page blank) opened with 3 slides and
 *     1 master, and the text PowerPoint read back matched every page; the
 *     pre-2026-09-27 package was refused (0x80070570) in the same run;
 *   - `pnpm measure:pptx-fidelity --renderer powerpoint`: decks the engine made
 *     from the five committed fixture PDFs (src/tests/pptx-fidelity-fixtures.ts)
 *     and from a 33-page slide-style tutorial were opened and saved as PDF, and
 *     each page compared with its source (`fidelity.ts`): 0.000–0.011 a page on
 *     the fixtures, mean 0.034 on the tutorial, on a scale where a blank page
 *     scores 1 (the text-only deck scored 0.98–1.40 a page).
 * The copy states that, dated, and says what was not checked. It does not say
 * "editable": nobody has edited a slide.
 *
 * THE OWNER'S DOUBLE-CLICK (2026-10-10) WAS OF THE OLD DECK. Main recorded
 * that a production .pptx opened by double-click in PowerPoint for Windows
 * with no repair prompt (worker:prove-tools pdf-to-powerpoint, 10,539 bytes,
 * one text-only slide), and the copy said "opens" on that evidence. That file
 * was the text-only structure this branch replaces: pictures, media parts and
 * positioned boxes are new parts PowerPoint has not been seen to open on a
 * double-click. So the copy below states only the automation measurements
 * until the owner double-clicks a deck the new engine made in production.
 *
 * WHICH IMAGE IT IS TRUE OF. The measurements are of the engine on this branch,
 * and the copy says "this tool's export code", so it is true of a download only
 * while production runs an image carrying it; merging is not shipping (#167's
 * publish failed on 2026-10-09). The live answer is the heartbeat:
 * `pptxPresentationChain` (wired in scripts/worker-daemon.ts since 2026-10-09)
 * and `pptxPictures` (2026-10-10), which runs the probe PDF's picture through
 * the running image's engine. A static string cannot read either: the copy
 * dates its measurements and states what was not checked.
 *
 * WHAT HOLDS IT. capability-hedges.test.ts reads every entry on this page for a
 * DEFERRAL shape. claims-vs-capability.test.ts holds the page and its guides
 * to no "editable" claim, and holds the catalogue description to a two-way
 * rule: it may say the output is text only exactly when the engine's slides,
 * decoded, carry no pictures. worker-tool-answers.test.ts runs the engine and
 * holds the served answers to the deck it writes.
 *
 * EXIT CONDITION for an "opens in PowerPoint" claim — the PROPERTY, not the
 * mechanism: a file a user DOWNLOADS FROM PRODUCTION opens on a double-click
 * in PowerPoint for Windows with no repair prompt. That is the owner's check,
 * made in PowerPoint's own window, and it has to be made again for the deck
 * of 2026-10-10: it is a different file from the one before. None of these
 * licenses the claim: the inspector passing, either heartbeat key being true,
 * a COM `Presentations.Open` succeeding, a round trip scoring well. An
 * "editable" claim has its own exit, and opening is not it: that same
 * download, edited and saved in PowerPoint for Windows, reopens with no
 * repair prompt.
 *
 * The upload ceiling below is WORKER_FILE_CEILING (JOB_LIMITS.maxFileBytes).
 * The extractor has its own env-configurable cap
 * (PDFXYZ_PDF_TEXT_MAX_INPUT_BYTES), which defaults to the same figure but is
 * a second number; if the worker's env lowers it, the stated ceiling overstates.
 * Every number is interpolated from the constant that owns it.
 */

/** The per-file cap a worker-tier upload is refused above, in whole MB. */
const CEILING_MB = Math.round(WORKER_FILE_CEILING / (1024 * 1024));
const OUTPUT_TTL = DEFAULT_RETENTION.outputTtlMinutes;
const PICTURE_PX = MAX_PICTURE_SIDE.toLocaleString("en-US");
const BILEVEL_PX = MAX_BILEVEL_PICTURE_SIDE.toLocaleString("en-US");
/** Past this many drawing pictures a page is drawn as one. */
const LAYERS = MAX_LAYERS_PER_PAGE.toLocaleString("en-US");
/** The scan deadline in whole minutes, and what to do past it. */
const DEADLINE_MINUTES = PDF_READING_LIMIT_MS / 60_000;
const LONG_PDF = `Our server spends at most ${DEADLINE_MINUTES} minute${DEADLINE_MINUTES === 1 ? "" : "s"} reading a PDF: first its text, then its pages. A very long or picture-heavy PDF that needs longer is not converted, and trying again would take just as long, so split it into smaller PDFs with Split PDF and convert each part.`;
/** Where the note can miss a picture: a page the reader cannot read ahead. */
const UNNOTED =
  "except on a page our server cannot read before it is drawn, as in a damaged PDF, where a picture can be left out with no note";

const content: ToolContent = {
  slug: "pdf-to-powerpoint",

  // CHANGED 2026-11-07 (audit search-demand#3): was "PDF to PowerPoint:
  // Slides with Pictures and Text", naming neither PPT nor PPTX, the words
  // most searches use. The file is a .pptx; the intro says the old .ppt is
  // not written. output-format-in-title.test.ts holds the title to `outputs`.
  seoTitle: "PDF to PPT (PPTX): Slides with Pictures and Text",

  metaDescription:
    "PDF to PPT, as a .pptx file: each page becomes a slide with its pictures, text boxes and web links, and many plain boxes and lines as shapes.",

  intro: [
    `PDF to PowerPoint turns each page of a PDF into a slide of a .pptx file, in page order, and the slides take the size and shape most of its pages share; a page of another shape, such as a portrait cover before wide slides, is fitted inside its slide, centred. A photo or screenshot on a page lands on its slide as a picture of its own, where the page shows it and at the size it is shown, cut to the shape the page shows it through. Selectable text becomes text boxes at their places, in its size, weight and colour, set in a font matched to the PDF's: fonts are not copied, so a line can run a little longer or shorter than on the page. A paragraph becomes one text box that wraps, when our server can tell its lines belong together; any other line has a box of its own. Links to web pages and email addresses stay links, and the PDF's title and author go into the file's properties. Many plain boxes, lines and circles become PowerPoint shapes you can recolour and move, and a background of one colour becomes the slide's own. Curves, gradients, shadows, logos, dashed lines and very detailed drawing stay pictures, and so can a box that overlaps them. The words on a box are a text box of their own: select both to move them together. Stencilled and tiled images are drawn into those pictures too. Everything is stacked in the order the page paints it, so a box drawn over a screenshot stays over it. A page whose drawing would take more than ${LAYERS} such pictures to stack in order, such as a table that draws a dashed border round each cell after its text, becomes one picture of the page instead, with its text in invisible text boxes over it: you can select and search that text, but not see or restyle it. A picture too large for our server to handle, or one it cannot decode, is left out, and a note beside the download names its page, ${UNNOTED}. If you are looking for PDF to PPT: the file you get is a .pptx, the format PowerPoint saves in by default; the older .ppt format is not written.`,
    "What has been checked, and how. On 10 October 2026, decks this tool's export code made from five generated test PDFs and a 33-page slide-style tutorial were opened read-only by PowerPoint for Windows through its automation interface, with its alerts switched off, and saved as PDF; every page of that PDF was compared, pixel by pixel, with the page it came from, and they matched closely, pictures included. The same day the same route opened the deck of a three-page test document and read every page's text back. On 22 December 2026, after paragraphs and links were added, the same route opened the deck of a test page, listed its links, and saved it as a PDF whose lines broke at the same words as the page's. On 26 December 2026 the same route recoloured one box of a two-slide test deck, thickened its border, moved another box and changed its corners, and changed a slide's background; the PDF it saved shows each change. Whether a downloaded file opens on a double-click without PowerPoint offering to repair it has not been checked for this version, no other editing of the slides has been tested, and this page makes no claim about any other presentation app.",
    `A scanned page holds a picture of its words rather than text, so its slide carries the page as a picture, and those words are not editable text. Tick “${WORD_OCR_LABEL}” and our server recognises the words first, in the languages you pick, and converts the result in the same job: its slides then also carry the recognised words, in invisible text boxes over the picture, as an OCR'd PDF does. The reading is done on a server, not inside your browser: your PDF (one per run, ${CEILING_MB} MB at most) is uploaded over TLS to pdf.xyz's secure server, where your input is deleted as each job finishes. Our server keeps the .pptx available for ${OUTPUT_TTL} minutes; after that its link fails, and a daily storage rule erases the stored copy.`,
  ],

  useCases: [
    {
      title: "Several files at once",
      body: workerBatchPageSentence("pdf-to-powerpoint"),
    },
    {
      title: "Rebuild a deck when only the PDF survived",
      body: "Each page becomes a slide with its pictures, text and drawing where they were, so the deck starts out looking like the PDF rather than as a list of its words. Text is set in fonts matched to the PDF's, many drawings arrive as pictures rather than shapes, and little editing of the slides has been tested, so keep the PDF open beside you as the reference.",
    },
    {
      title: "Take the screenshots and photos out of a PDF",
      body: `Pictures arrive on their slides as separate pictures, except on a page whose drawing would take more than ${LAYERS} pictures to stack in order: that page arrives as one picture of the page, with its text in invisible text boxes over it. A plain JPEG photo up to ${PICTURE_PX} pixels on its longer side is carried into the .pptx byte for byte; a larger picture is scaled down to ${PICTURE_PX} pixels on that side (a black-and-white scan to ${BILEVEL_PX}), and one with transparency, or cut to a shape, is re-saved as a PNG.`,
    },
    {
      title: "Bring a scanned handout into a deck",
      // CHANGED 2026-11-08 (audit pdf-to-powerpoint#4): "…, run OCR PDF
      // first: …" — before the panel ran OCR in the same job.
      body: `A scanned page comes through as a picture of the page on its slide. To have its words as text too, tick “${WORD_OCR_LABEL}” and pick the languages printed on it: the converted slides then carry the recognised words in invisible text boxes over each picture, ready to select, search and copy.`,
    },
  ],

  steps: [
    {
      title: "Check what is text in your PDF",
      body: `Try highlighting a sentence in any PDF viewer. What highlights becomes text boxes on the slides; what does not, such as a scanned page or a photo of one, comes through as a picture. If you need a scan's words as text, tick “${WORD_OCR_LABEL}” before converting.`,
    },
    {
      title: "Add your PDF",
      body: `The upload box takes a file as soon as the page loads, but the Export PPTX button works only while the panel's status badge reads Secure server; if it says Not enabled or Status unknown, nothing can be sent yet. Drop a PDF on the box headed "Add your PDF, or browse"; clicking inside the dashed outline brings up the file chooser as well, and two or more PDFs open a batch list instead. Anything over ${CEILING_MB} MB is turned away at upload. If you picked the wrong file, press Remove beside its name and the box comes back for another.`,
    },
    {
      title: "Press Export PPTX",
      body: "The button follows the job: it reads Uploading your file… while your PDF goes over TLS to pdf.xyz's server, Waiting for our server… while the job is queued, Exporting PPTX… while the slides are assembled, and Downloading the result… while the finished file comes back to this tab. Once that job is over, our server erases the PDF you sent it.",
    },
    {
      title: "Save the .pptx",
      body: `"Your PPTX file is ready." appears with a Download button labelled with the output's name: your PDF's name, ending in .pptx. If some pages had no selectable text, or a picture could not be put on its slide, a note beside it names those pages, ${UNNOTED}. The page has already pulled the file into the tab, so that button saves it from there; our server's own copy becomes unreachable after ${OUTPUT_TTL} minutes.`,
    },
  ],

  faqs: [
    {
      q: "Will the .pptx open in PowerPoint?",
      a: "Only one route has been checked. On 10 October 2026, PowerPoint 16.0 for Windows opened decks this tool made from test PDFs through its automation interface and saved them as PDF, pages matching their sources, and read a three-page test deck's text back. That route switched PowerPoint's alerts off and opened the files read-only, so it would not have shown a repair prompt. On 26 December 2026 the same route recoloured and moved boxes and changed a background in one test deck; no other editing has been tested. No download has been opened with a double-click, so pdf.xyz does not promise that PowerPoint opens the file without asking to repair it, or that every part of a slide can be edited there. This page makes no claim about other presentation apps.",
    },
    {
      q: "Will the design, images and fonts of my PDF be kept?",
      a: `The layout and the images, yes; the fonts, approximately. Each slide is the shape most of the pages share, each picture sits where the page shows it, and text is in text boxes at their places with its size, weight and colour, except on a page whose drawing would take more than ${LAYERS} pictures to stack in order, which comes as one picture of the page with its text in invisible text boxes over it. Fonts are matched rather than copied: a font that comes with Windows or Office, such as Calibri or Arial, keeps its name; a free look-alike of one of those, such as Liberation Sans or Carlito (common in PDFs made on Linux), becomes the font it copies; and any other becomes Arial, Times New Roman or Courier New by style, so a line can come out a little wider or narrower. Many plain boxes, lines and circles become PowerPoint shapes you can recolour and move, and a background of one colour becomes the slide's own. Curves, gradients, shadows, logos, dashed lines and very detailed drawing stay pictures, and so can a box that overlaps them. Links to web pages and email addresses come across, and PowerPoint underlines their words; links from one page of the PDF to another do not. ${INDIC_WORDS} ${INDIC_WORDS_ELSEWHERE}`,
    },
    {
      q: "What happens to a scanned PDF?",
      a: `It is converted, as pictures. A scanned page has no selectable text, only a picture of its words, so its slide carries the page as a picture and those words are not editable text; the note beside the download names the pages it happened to. For text as well, tick “${WORD_OCR_LABEL}”: our server runs OCR PDF's engine first, in the languages you pick, keeping pages that already have text as they are, and the slides carry the recognised words in invisible text boxes over each picture. OCR in the wrong language does not fail, it produces plausible-looking gibberish, so choose every language printed on the page. Without the switch, PDF to Excel, whose file would hold nothing, and PDF to Word, whose document would have nothing in it to edit, stop at a PDF with no selectable text.`,
    },
    {
      // INVERTED 2026-12-23 (audit wave 2 pdf-to-powerpoint#5): was "Why is
      // a paragraph split into separate text boxes?", answered "Each line of
      // the PDF becomes its own text box, …, so a paragraph wrapped over five
      // lines arrives as five boxes".
      q: "Does a paragraph stay in one text box?",
      a: `Usually. A PDF does not say where a paragraph begins, so our server looks at the lines: when they share a left edge, a size and an even spacing, look wrapped because the next word did not fit, and read as sentences, the paragraph becomes one text box that wraps at the same words. When it cannot be sure, each line keeps a text box of its own. That is what happens to lists with bullets or numbers, to most addresses and tables, to centred text, to paragraphs with words struck through, and to text outside the Latin, Greek and Cyrillic alphabets. A list with no bullets whose lines fill the column and read as one sentence can still be taken for a paragraph. Columns stay apart. A symbol drawn in a symbol font, such as an arrow, gets a box of its own so the words after it stay where the page has them. ${RIGHT_TO_LEFT_SLIDES} ${RIGHT_TO_LEFT_SLIDES_LIMITS}`,
    },
    {
      // CHANGED 2026-11-29 (audit wave 2 pdf-to-powerpoint#2): the page named
      // no time limit; the last two sentences now do. The figure is
      // PDF_READING_LIMIT_MS (pdftotext plus the page scan; the scan alone
      // until the 2026-11-29 review), held to the worker's own clamped
      // deadlines by scan-deadline.test.ts.
      q: "Can I convert a password-protected, damaged or very long PDF?",
      a: `A PDF that asks for a password when you open it converts if you know that password. Add it on its own, and a ${PDF_OPEN_PASSWORD_LABEL} field appears when our server can use the password: type it and press Export PPTX. The presentation has no password. Pressed with the field empty, the button asks for the password first. If the field does not appear, the job stops with a message saying the PDF is password-protected, and the page links you to Unlock PDF, which can remove a password you know but cannot recover one you lack. A damaged PDF is different. If its structure cannot be read, our server first rebuilds the file the way Repair PDF does and converts the rebuilt copy, and the note beside the download says so. If it cannot be rebuilt into a file our server can read, it is not converted, and the message suggests Repair PDF. A PDF whose structure reads but whose page content is damaged is converted, and on such a page a picture can be left out with no note. ${LONG_PDF}`,
    },
    {
      q: "Is my PDF kept after the conversion?",
      a: `No. Our server reads its pages, builds the .pptx and deletes the uploaded PDF once the job ends. The .pptx can be fetched from our server for ${OUTPUT_TTL} minutes. Beyond that the link no longer works, and a daily storage rule erases whatever copy is still stored. No account is involved.`,
    },
  ],

  relatedGuides: [
    "how-to-convert-pdf-to-powerpoint",
    "how-to-make-a-scanned-pdf-searchable",
  ],
};

export default content;
