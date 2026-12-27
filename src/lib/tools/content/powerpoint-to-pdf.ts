import type { ToolContent } from "./types";
import { DEFAULT_RETENTION } from "@/lib/jobs/types";
import { getToolBySlug } from "@/lib/tools";
import { toolFileCeilingMb } from "@/lib/tools/file-ceilings";
import {
  DOCUMENT_WORDS,
  ODF_PASSWORD_REMOVAL,
  POWERPOINT_TO_PDF_TOOL,
} from "@/lib/workers/office-conversion/engine";
import { resolveNativeOfficeConversionConfig } from "@/lib/workers/office-conversion/native-config";
import { officePdfOutputName } from "@/lib/workers/processor/office-conversion";
import {
  HANDOUT_COUNTS,
  HANDOUT_LABEL,
  HANDOUT_LINED_COUNT,
  HANDOUT_PAPERS,
  HANDOUT_PAPER_LABEL,
  HANDOUT_RTL_LABEL,
  handoutCountLabel,
} from "@/lib/pdf/deck-handout-options";
import { outputName } from "@/lib/pdf/files";
import { IMAGE_PAGE_SIZES } from "@/lib/pdf/image-page-layout";
import {
  COMBINE_PDFS_LABEL,
  workerBatchPageSentence,
} from "@/lib/batch/worker-copy";

/**
 * The deck ceiling: the smaller of what `/api/uploads` accepts and what the
 * LibreOffice step refuses above (`runOfficeToPdf` → `too_large`, and again
 * inside the native runner). The converter's cap is the smaller, so it is the
 * ceiling — and ONE figure, the one the panel's Limit row, the derived FAQ
 * and the pick refusal (`fileOverCeilingMessage`, through `pickRefusal` on
 * the panel's Dropzone) state too: `toolFileCeilingMb` is that figure. Until 2026-09-27 this page quoted the upload gate beside the cap
 * as "the upload limit", while the derived answer said "Up to 100 MB".
 *
 * The other limits are the config resolver's defaults (empty environment). A
 * deployment can override them with PDFXYZ_OFFICE_CONVERSION_MAX_INPUT_BYTES,
 * _MAX_OUTPUT_BYTES and _TIMEOUT_MS; the deploy files in the repo set none of
 * them (`file-ceilings.test.ts` fails on the input cap if one does), but the
 * production worker's environment was not checked. The OUTPUT cap is named but
 * not given a figure: it equals the upload gate today, and a second size on
 * this page would read as a second, false ceiling.
 */
const CEILING_MB = toolFileCeilingMb(getToolBySlug("powerpoint-to-pdf")!);
if (CEILING_MB === null)
  throw new Error("powerpoint-to-pdf content states a ceiling it cannot find");
const OFFICE_DEFAULTS = resolveNativeOfficeConversionConfig({});
const TIMEOUT_SECONDS = Math.round(OFFICE_DEFAULTS.timeoutMs / 1000);

const LINK_MINUTES = DEFAULT_RETENTION.outputTtlMinutes;
/** Where PowerPoint removes a password: the words the engine's refusal uses. */
const PROTECT = DOCUMENT_WORDS[POWERPOINT_TO_PDF_TOOL];

/** The handout's counts and papers, as the panel offers them. */
const HANDOUT_RANGE = `${HANDOUT_COUNTS.slice(0, -1).join(", ")} or ${HANDOUT_COUNTS.at(-1)}`;
const HANDOUT_PAPER_NAMES = HANDOUT_PAPERS.map(
  (id) => IMAGE_PAGE_SIZES.find((s) => s.id === id)!.label,
).join(" or ");
const LINED = handoutCountLabel(HANDOUT_LINED_COUNT);

const EXAMPLE_IN = "Quarterly review.pptx";
const EXAMPLE_OUT = officePdfOutputName(EXAMPLE_IN);

/*
 * Behaviour claims below were read from the code on 2026-09-27:
 *   - accepted extensions: pptx, ppt and odp (`OFFICE_INPUT_EXTENSIONS` in
 *     office-conversion/engine.ts; odp since 2026-11-04, and an .odp must
 *     carry the OpenDocument presentation `mimetype` or it is refused before
 *     LibreOffice, `input-content.ts`). The per-tool upload validator uses the
 *     catalogue's `accept`, so another type is refused at /api/uploads, and a
 *     type with no MIME entry at all, such as .key, is refused in the
 *     browser by `declaredContentTypeFor` before /api/uploads is called);
 *   - exactly one input per job (`requireSingleInput`), and the panel's
 *     Dropzone is `multiple={false}`; the job is created with `options: {}`
 *     unless Include speaker notes or Include hidden slides is ticked
 *     (CHANGED 2026-11-29, audit wave 2 powerpoint-to-pdf#3: until then the
 *     page offered no settings at all; the boxes show only while the live
 *     worker proves `pptExportOptions`, `office-conversion/slide-export.ts`);
 *   - output name = `officePdfOutputName`, interpolated below;
 *   - the engine is `soffice --headless --convert-to pdf` with no export
 *     filter options, so LibreOffice's default PDF export settings apply,
 *     except that a ticked box adds `ExportNotesPages` or
 *     `ExportHiddenSlides` to the Impress PDF export (`impressPdfTarget`);
 *   - failures, RE-READ 2026-10-07 (office-conversion/engine.ts and
 *     processor/office-conversion.ts `jobError`): a LibreOffice run that
 *     cannot load the deck or writes no usable PDF is `unreadable`, a timeout
 *     is `timeout`, an oversize input or output is `too_large`, and each maps
 *     to a NON-retryable job error. Only a fault that is not a
 *     `LibreOfficeRunError` (kind `failed`) is retried. Until then this page
 *     said every failure was retried, true of the engine before the change
 *     that made document failures final;
 *   - a password-protected .pptx is caught by `isEncryptedOoxml` before
 *     soffice runs, with a message naming PowerPoint's Protect Presentation
 *     command (`DOCUMENT_WORDS`, interpolated); since 2026-11-04 a locked
 *     .odp is caught by `isEncryptedOdf`, with LibreOffice's Save As
 *     (`ODF_PASSWORD_REMOVAL`, interpolated). A locked legacy .ppt cannot be
 *     recognised that way; what this worker's LibreOffice does with one was
 *     not observed, so the copy promises the named message for .pptx only;
 *   - an over-ceiling deck is refused WHEN PICKED (`pickRefusal`), before it
 *     is read or uploaded; the engine's `too_large` is a backstop this page
 *     cannot reach;
 *   - the button's busy label is `jobBusyLabel(phase, "Converting to PDF…")`, so
 *     it follows the job (busy-label-claims.test.ts);
 *   - "is a PDF" is `looksLikePdf`: a `%PDF` header in the first 1 KiB and
 *     `%%EOF` in the last 2 KiB, nothing deeper, so the copy says exactly that;
 *   - relatedGuides was empty until 2026-10-29, when the Word to PDF and
 *     PDF to PowerPoint guides began listing powerpoint-to-pdf;
 *   - the browser client downloads the artifact bytes BEFORE showing "Your PDF
 *     is ready.", and the Download button saves those in-memory bytes
 *     (`downloadBytes(outcome.output, …)`), so it does not depend on the
 *     stored link staying alive;
 *   - the client polls for one conversion timeout plus a margin
 *     (OFFICE_TO_PDF_JOB_POLL) and then shows `WorkerJobStatus`'s "still on
 *     this job" note with Keep waiting and Cancel the job; no job id.
 *   - ADDED 2026-12-27 (audit powerpoint-to-pdf#3): the handout is made in
 *     the browser from the finished PDF (`src/lib/pdf/deck-handout.ts`): no
 *     job option, no second upload, links dropped, text and the title kept,
 *     off beside Include speaker notes.
 * Claims that depend on LibreOffice's DEFAULT export behaviour (notes pages
 * and hidden slides not exported, page size = slide size, text kept as text)
 * are NOT proven by a real job on this worker yet. Links and bookmarks
 * are (audit wave 2 powerpoint-to-pdf#5, measured 2026-12-23 and held by
 * `pnpm worker:office-input-proof`): from .pptx, .odp and .ppt a web link
 * and a link to another slide stay clickable and every slide is a bookmark,
 * named by its title except from the .ppt, whose are "Slide 1", "Slide 2".
 * Dead in the PDF, held by the same proof: a slide link that points at a
 * hidden slide or past one, unless hidden slides are included, and words
 * linked to a slide-show action (First, Last, Next, Previous Slide, Last
 * Slide Viewed, End Show). The two boxes' effect
 * (a notes page per slide, after all the slides; the hidden slide printed) is proven inside the
 * built image by `pnpm worker:office-input-proof` on a generated deck.
 */
const content: ToolContent = {
  slug: "powerpoint-to-pdf",

  seoTitle: "PowerPoint to PDF: Convert PPTX, PPT and ODP",

  metaDescription: `Turn a PPTX, PPT or ODP deck into a PDF with one slide per page, rendered by LibreOffice. Your upload is deleted after the job; the link expires in ${LINK_MINUTES} min.`,

  intro: [
    `PowerPoint to PDF takes a modern .pptx, a legacy .ppt from PowerPoint 97–2003, an OpenDocument .odp, or a PowerPoint Show or template (.ppsx, .pps, .potx, .pot), and returns a PDF with one slide per page. Each page keeps the slide's shape, so a widescreen deck is not squeezed onto A4 or Letter. Text typed into text boxes stays searchable, copyable text; words inside a picture stay a picture. Links to web pages stay clickable, and each slide gets a bookmark.`,
    `Conversion does not happen in your browser. The deck is uploaded over TLS to pdf.xyz's secure server, and LibreOffice exports it there with its default PDF settings, changed only by Include speaker notes and Include hidden slides, if you tick them. The uploaded presentation is deleted when the job finishes, the download link expires after ${LINK_MINUTES} minutes, and the stored copy is erased by a daily storage rule after that. The converter takes decks of up to ${CEILING_MB} MB.`,
    `Animations do not carry over, so bullet points that appeared one click at a time all show together. Speaker notes and hidden slides are left out unless you tick Include speaker notes or Include hidden slides. LibreOffice rather than Microsoft PowerPoint does the drawing, so the result is usually close but not pixel for pixel: a font the converter lacks is swapped for a substitute, which can move line breaks or overflow a text box, and complex effects and some SmartArt may be drawn differently. Skim the result before you send it.`,
    `To print the deck for an audience, choose a ${HANDOUT_LABEL}: ${HANDOUT_RANGE} slides on each ${HANDOUT_PAPER_NAMES} sheet, with ruled lines for notes beside each slide on the ${HANDOUT_LINED_COUNT} to a sheet. The sheets are laid out from the finished PDF, so you can try another count afterwards without converting the deck twice.`,
  ],

  useCases: [
    {
      title: "Several files at once",
      body: workerBatchPageSentence("powerpoint-to-pdf"),
    },
    {
      title: "Send a deck to someone without PowerPoint",
      body: "A client reading on a phone or a colleague on a Chromebook can open a PDF in whatever viewer they already have, with the visible slides in the order you set.",
    },
    {
      title: "Hand in slides where a portal wants PDF",
      body: "When a conference, course or grant site asks for slides as a PDF, convert the deck here, even on a machine with no PowerPoint to export from.",
    },
    {
      title: "Turn archived .ppt files into PDFs",
      body: "Decks saved in the pre-2007 binary .ppt format are accepted alongside .pptx, so an old presentation becomes a file that opens without any office suite installed.",
    },
    {
      title: "Print slides as a handout with lines for notes",
      body: `Under ${HANDOUT_LABEL} choose "${LINED}", and each sheet has ${HANDOUT_LINED_COUNT} slides down one side with ruled lines beside them to write on, like the 3 Slides handout in PowerPoint's print dialog. Four, six or nine to a sheet save more paper.`,
    },
    {
      title: "Build one PDF from several decks",
      body: `Add every deck at once and they convert in turn, as a batch, one presentation per job. Tick ${COMBINE_PDFS_LABEL} before you start, and when the batch ends you can download all of them as one PDF, in the order you added them, to hand out a single file for a whole workshop. With a ${HANDOUT_LABEL} chosen, each deck starts on a new sheet; to try another layout, press Run again: it starts from the PDFs already converted, with no second job for any deck.`,
    },
  ],

  steps: [
    {
      title: "Add your presentation",
      body: `Drop one .pptx, .ppt, .odp, .ppsx, .pps, .potx or .pot file on the box that reads "Add your ${PROTECT.noun}, or browse", or click browse to pick it. The box takes a file at once, and Convert to PDF works only when the status badge next to "Office conversion" says "Secure server"; any other badge comes with a short note under that button that says "Conversion is unavailable right now."`,
    },
    {
      title: "Check the file you picked",
      body: "The file name appears above the button. Choose Remove if you picked the wrong deck and add another; only one presentation goes into each conversion. Tick Include speaker notes or Include hidden slides if you want them in the PDF. To put several slides on a sheet, choose how many under Handout; Handout paper then offers A4 and US Letter.",
    },
    {
      title: "Click Convert to PDF",
      body: 'The button follows the round trip: "Uploading your file…" while the deck goes to our secure server, "Waiting for our server…" while the job is queued, "Converting to PDF…" during the LibreOffice export, and "Downloading the result…" while the finished PDF comes back into this tab.',
    },
    {
      title: "Download the PDF",
      body: `When "Your PDF is ready." appears, click the Download button, which carries the file's name: ${EXAMPLE_IN} comes back as ${EXAMPLE_OUT}. With a handout chosen the page says "Your handout is ready." and the file is ${outputName(EXAMPLE_OUT, "handout")}. The PDF has already been fetched to this page by then, so save it before you close or reload the page.`,
    },
  ],

  faqs: [
    {
      q: "How do I print 3 slides per page with lines for notes?",
      a: `Add your deck and, under ${HANDOUT_LABEL}, choose "${LINED}". Pick ${HANDOUT_PAPER_NAMES} under ${HANDOUT_PAPER_LABEL} and convert. The download has ${HANDOUT_LINED_COUNT} slides down the side of each sheet and ruled lines beside each one. Print it at one page per sheet, since the slides are already laid out. The text stays text you can search and copy. For Arabic or Hebrew slides, tick "${HANDOUT_RTL_LABEL}" and the lines go to the left of the slides.`,
    },
    {
      q: "Are my speaker notes included in the PDF?",
      // CHANGED 2026-11-29 (audit wave 2 powerpoint-to-pdf#3): was "No, and
      // this page has no option to add them."
      a: "Only if you tick Include speaker notes. After all the slides, the PDF then has a notes page for each one: the slide again, with its speaker notes under it, so it has twice as many pages. Without it, LibreOffice writes the slides only, one per page. Slides you have marked as hidden in PowerPoint are left out too, unless you tick Include hidden slides. Notes pages cannot be combined with a handout, which would shrink them as if they were slides.",
    },
    {
      q: "Do links in my slides still work in the PDF?",
      a: "Links to web pages do, and a link to a slide you picked by name jumps to that slide's page. Words linked to an action such as First Slide, Last Slide, Next Slide or Previous Slide do nothing in the PDF, so link them to the slide by its name instead. In a deck with a hidden slide, a link to that slide or to any slide after it does nothing either, unless you tick Include hidden slides. Each slide also becomes a bookmark in the PDF, named after the slide's title. On a handout the bookmarks open the sheet the slide is on. Links to web pages and to other slides do not work there, so the page also offers the PDF with one slide per page. From an older .ppt the bookmarks may read Slide 1, Slide 2 and so on instead.",
    },
    {
      q: "Can I convert Google Slides, Keynote or ODP presentations?",
      a: `ODP, yes: an OpenDocument .odp is accepted alongside .pptx and .ppt, and one whose contents are not an OpenDocument presentation is refused before it is converted. PowerPoint Show files (.ppsx, .pps) and templates (.potx, .pot) are accepted too, and convert like a normal deck. Google Slides and Keynote files are not accepted, and any other type is refused before anything is uploaded. From Google Slides, download the deck as a Microsoft PowerPoint file first; from Keynote, export it to PowerPoint, then convert that file here. A deck over ${CEILING_MB} MB is turned away as soon as you pick it, before anything is uploaded; PowerPoint's Compress Pictures command can shrink one full of photos.`,
    },
    {
      q: "What happens to my presentation after I convert it?",
      a: `It is kept in our secure server's storage while the job runs, including any automatic retry, and deleted when the job finishes, whether it succeeded or failed. The finished PDF's download link expires after ${LINK_MINUTES} minutes; a daily storage rule erases the stored copy after that.`,
    },
    {
      q: "Why did my conversion fail?",
      a: `A password-protected deck cannot be converted, because there is no field on this page to type the password into. A locked .pptx is recognised before LibreOffice runs, and the job stops with a message telling you to remove the password in ${PROTECT.app} (${PROTECT.protect}); save an unprotected copy and convert that. A locked .odp is recognised the same way, and its message sends you to ${ODF_PASSWORD_REMOVAL.app}: ${ODF_PASSWORD_REMOVAL.steps}. A file too damaged for LibreOffice to open also fails, as does one it cannot finish within ${TIMEOUT_SECONDS} seconds or whose PDF comes out larger than our server's output limit. None of those is retried, because the same file would fail the same way again. If the page stops waiting before our server finishes, it shows Keep waiting, which goes back to the same job instead of starting a new one. Our server also rejects any output missing the %PDF header or the closing %%EOF marker, so a broken export never comes back as a download.`,
    },
  ],

  relatedGuides: [
    "how-to-convert-powerpoint-to-pdf",
    "how-to-convert-word-to-pdf",
    "how-to-convert-pdf-to-powerpoint",
  ],
};

export default content;
