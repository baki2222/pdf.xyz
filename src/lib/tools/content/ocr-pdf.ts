import type { ToolContent } from "./types";
import { DEFAULT_RETENTION } from "@/lib/jobs/types";
import {
  MAX_OCR_LANGUAGES,
  OCR_LANGUAGES,
  OCR_IMAGE_MAX_TURN_PIXELS,
  OCR_MIN_WORDS_FOR_CONFIDENCE_ADVICE,
  OCR_OUTPUT_MODES,
  REDO_OCR_SCOPE,
  describeOcrLanguage,
  type OcrLanguage,
  type OcrOutputMode,
} from "@/lib/jobs/ocr";
import { WORKER_FILE_CEILING } from "@/lib/tools/file-ceilings";
import { OCR_START_SENTENCE } from "@/lib/jobs/ocr-start-copy";
import { BATCH_LIMITS } from "@/lib/batch/limits";
import { workerBatchPageSentence } from "@/lib/batch/worker-copy";
import { ocrBatchPageSentence } from "@/lib/batch/ocr-copy";
import { OWNER_PASSWORD_LABEL } from "@/lib/pdf/owner-password-copy";
import { OCR_SIGNED_COPY_LABEL } from "@/lib/pdf/ocr-signed-copy";
import { OCR_IMAGE_PAGE_BOUND } from "@/lib/jobs/ocr-image-page";
import { OCR_CLEAN_LABEL } from "@/lib/jobs/ocr-clean";

/*
 * Behaviour claims below were read from the implementation on 2026-09-27:
 *  - src/components/tools/ocr-worker-panel.tsx — control labels ("Languages",
 *    "Output", "Redo existing OCR", the "Add a scan to OCR" drop zone, the
 *    "Recognize text" run button, re-read 2026-11-29), English preselected (plus browser languages since; see ocr-start-copy.ts), the per-job language cap, the
 *    "Recognition summary" (ocr-result-summary.tsx), one file per job. Until 2026-09-27 the checkbox
 *    was "Skip pages that already have text"; this page told readers to tick
 *    it after it was gone (fixed 2026-10-07);
 *  - src/lib/workers/ocr-native.ts — PDFs go to OCRmyPDF (text layer added to
 *    the existing pages, `--skip-text` by default and `--redo-ocr` only when
 *    Redo existing OCR is ticked; `--rotate-pages` since 2026-11-01, below), JPG/PNG
 *    go to Tesseract (no OSD either) UNLESS Straighten or Turn is ticked:
 *    then the browser puts the photo on a PDF page and sends that PDF
 *    (src/lib/pdf/ocr-photo-pdf.ts, audit ocr-pdf#2, 2026-11-22); outputs are
 *    named `<name>-ocr.pdf` and `<name>.txt`; a confidence figure exists for
 *    image inputs only (tsvOut is null for OCRmyPDF). The inline comment near
 *    the meta build in that file still says meanConfidence is always null —
 *    that comment is stale; the code (readConfidence over the TSV) and
 *    OcrResultMeta's own docblock agree with the FAQ below;
 *  - `--deskew` (INVERTED 2026-11-01): until then the line above read "no
 *    `--deskew` or `--rotate-pages`", and the FAQ said neither engine is told
 *    to straighten pages. Since then src/lib/workers/ocr-native.ts passes
 *    `--deskew` to OCRmyPDF when "Straighten crooked pages" is ticked (the
 *    panel's label; `deskew` in src/lib/jobs/ocr.ts). Each limit the copy
 *    states is the code's or OCRmyPDF's: a photo is straightened only as the
 *    PDF page the browser makes of it (until 2026-11-22: "PDFs only"); only pages
 *    without text (`--skip-text` copies a page with text through, so it is
 *    not straightened); not with Redo existing OCR (`parseOcrOptions`
 *    refuses the pair, OCRmyPDF calls it a usage error); and a page it
 *    straightens is a new image of the page (OCRmyPDF shows the
 *    preprocessed image: measured 2026-11-01 in the live image, a 3.5° page
 *    came back as different, larger image bytes; a page it found level kept
 *    its picture's bytes, so "every page it works on" was not claimed).
 *    That it actually straightens is MEASURED in the built worker image by
 *    `pnpm worker:ocr-deskew-proof`
 *    (src/lib/workers/ocr-deskew-proof.ts), with deskew off as the control.
 *    Still not claimed: any angle range. Until 2026-11-01 this line also
 *    said "or turning a sideways page upright", and the FAQ told readers
 *    nothing turns one;
 *  - `--rotate-pages` (ADDED 2026-11-01, the item above's "not claimed"
 *    retired): src/lib/workers/ocr-native.ts passes it to OCRmyPDF, with
 *    `--rotate-pages-threshold` OCR_ROTATE_PAGES_THRESHOLD (5; at OCRmyPDF's
 *    default of 14 it turned no page in the live image), when "Turn pages
 *    upright" is ticked (`rotatePages` in src/lib/jobs/ocr.ts). Each claim
 *    is measured by `pnpm worker:ocr-rotate-proof`
 *    (src/lib/workers/ocr-rotate-proof.ts) in the built worker image:
 *    sideways and upside-down scans come back upright and read; the turn
 *    is a `/Rotate`, so the page keeps its picture (byte-identical to the
 *    option-off control's); an upright page is left alone; a page that
 *    already has text is copied through unturned under `--skip-text`
 *    (hence "Unless Redo existing OCR is ticked": redo's effect on a page
 *    with old OCR text is not claimed); it works with Redo existing OCR and
 *    with Straighten crooked pages (both run there). "One with only a line
 *    of text may be left as it is" is the threshold's measurement (a 1-line
 *    page at confidence 1.80, see the constant), worded "may" because the
 *    proof does not re-run it. A photo is turned as the PDF page the browser
 *    makes of it; Tesseract itself is still given no rotation flag;
 *  - `--clean` (ADDED 2026-12-23, audit ocr-pdf#7): src/lib/workers/ocr-native.ts
 *    passes it to OCRmyPDF when "Clean up noisy scans" is ticked, and never
 *    `--clean-final`: unpaper cleans the copy Tesseract reads and the page is
 *    left as it was scanned (src/lib/jobs/ocr-clean.ts says why). That the
 *    words come back and the page picture does not change is measured by
 *    `pnpm worker:ocr-clean-proof` in the built worker image, with the box off
 *    as the control, and beside each other box. The box can be ticked only
 *    while the running worker proves it (`ocrClean`). Not claimed: that it
 *    helps a clean scan, or by how much it helps a real one;
 *  - uneven light (ADDED 2026-12-27): src/lib/workers/ocr-native.ts gives
 *    every OCRmyPDF run src/lib/workers/ocr-light/even_light.py, which evens
 *    the light in the copy Tesseract reads. Measured in the worker image over
 *    195 made pages in six languages (17,141 words read before, 20,857 after,
 *    of 21,054), and on every image by `pnpm worker:ocr-light-proof` and the
 *    start-up proof `ocrUnevenLight`, the page in the file included. Not
 *    claimed: blurred or very small print, which reads as before, nor lines
 *    that curve (24 shaded book pages: 10,917 words before, 10,822 after;
 *    without any shadow such lines are lost as well). A JPG or
 *    PNG on its own, which Tesseract reads without OCRmyPDF, goes through the
 *    same file (src/lib/workers/ocr-light/picture.ts; the same two proofs).
 *    Read in its own light: a CMYK JPG, one of over 89 million pixels;
 *  - src/lib/jobs/ocr.ts — the language list, the cap, the output modes;
 *  - src/lib/workers/processor/ocr.ts — a selected language with no installed
 *    pack is refused by name before the runner is called (nativeOcrDeps always
 *    supplies installedLanguages when OCR is enabled, so the check runs);
 *  - the picker (ocr-language-picker.tsx) has a "Find a language" field and
 *    headings by region since 2026-12-23;
 *  - the language chips are toggle buttons (aria-pressed), not checkboxes, so
 *    the copy says "select" for them and "tick" only for the redo box;
 *    the run area renders only once /api/worker/status reports OCR available;
 *  - src/lib/workers/ocr-native-config.ts — the engine subprocess has a hard
 *    timeout (env-tunable, so no figure is stated here);
 *  - src/lib/workers/pdf-office-export/engine.ts — PDF to Word writes the
 *    extracted text as paragraphs, which is all the OCR FAQ promises of it.
 * The "${LANGUAGE_COUNT} languages" figure has two bounds besides the list:
 * src/deploy/ocr-languages.test.ts fails CI when the Dockerfile stops installing
 * a pack for any OCR_LANGUAGES code, and on 2026-09-27 production
 * /api/worker/status listed every code as installed on the running worker. The
 * worker image is built by hand, so the first bound does not prove the second;
 * if they ever diverge, the job still refuses the missing language by name.
 * The panel does NOT narrow its picker to the installed list, so no sentence
 * here claims the page reflects it.
 * Not claimed, because it is OCRmyPDF's behaviour rather than this repo's: how
 * well a redo run separates an old OCR layer from text typed into the page,
 * beyond the panel's own "Text typed into the document is kept either way".
 * Batch (batch plan P5, 2026-11-09): two or more files open OCR PDF's batch
 * (src/components/tools/runner/batch/ocr-batch.tsx), each file one of
 * today's single OCR jobs, at BATCH_LIMITS.ocrMaxFiles. Since 2026-11-22
 * (audit ocr-pdf#3) its “Combine into one PDF” box makes them one PDF in
 * the browser, sent as one job, within the per-file ceiling. Until then this page
 * said "One scan goes in per run", "The tool takes one file per run" and
 * "Drop one PDF, JPG or PNG"; batch-claims.test.ts holds those sentences,
 * and the patterns that catch them, in both directions. Its words are
 * src/lib/batch/worker-copy.ts and src/lib/batch/ocr-copy.ts.
 * Restricted PDFs (2026-11-17, competitor-audit backlog #11): the "OCR a PDF
 * with editing restrictions" use case is true of a worker with and without
 * `ocrOwnerPassword`. With it, src/components/tools/ocr-worker-panel.tsx
 * shows the Owner password field (src/components/tools/ocr-owner-password.tsx)
 * for a PDF the browser's probe finds restricted, and
 * src/lib/workers/ocr-native.ts checks the password against the file's own
 * encryption dictionary before qpdf decrypts anything
 * (src/lib/workers/ocr-owner-password.ts: any other password, and a file
 * that needs one to open, is refused), then restricts the searchable PDF
 * again with the same grant and owner password and no open password, read
 * back before delivery. The text file is written from the decrypted copy,
 * so "has no restrictions" is said of it. Without the capability the field
 * is never drawn and the worker refuses the file, naming Unlock PDF
 * (OCR_REFUSAL_MESSAGES.restricted), which the answer's last sentences say.
 * Every number is interpolated from the constant that owns it.
 */

/** The per-file cap a worker-tier upload is refused above, in whole MB. */
const CEILING_MB = Math.round(WORKER_FILE_CEILING / (1024 * 1024));
const OUTPUT_TTL = DEFAULT_RETENTION.outputTtlMinutes;
const LANGUAGE_COUNT = OCR_LANGUAGES.length;

/** Typed as OcrLanguage, so removing one of these from the list fails the build. */
const NON_LATIN_EXAMPLES: readonly OcrLanguage[] = [
  "ben",
  "ara",
  "chi_sim",
  "hin",
];
const NON_LATIN = new Intl.ListFormat("en", { type: "conjunction" }).format(
  NON_LATIN_EXAMPLES.map(describeOcrLanguage),
);
const SHORT_NON_LATIN = NON_LATIN_EXAMPLES.slice(0, 2)
  .map(describeOcrLanguage)
  .join(" and ");

/** The output chip labels exactly as the panel renders them. */
function modeLabel(id: OcrOutputMode): string {
  const mode = OCR_OUTPUT_MODES.find((entry) => entry.id === id);
  if (!mode) throw new Error(`ocr-pdf content names unknown output mode ${id}`);
  return mode.label;
}
const PDF_MODE = modeLabel("searchable-pdf");
const TEXT_MODE = modeLabel("text");
const BOTH_MODE = modeLabel("both");

const content: ToolContent = {
  slug: "ocr-pdf",

  seoTitle: "OCR PDF Online: Make Scanned PDFs Searchable",

  metaDescription: `OCR a scanned PDF, JPG or PNG in ${LANGUAGE_COUNT} languages including ${SHORT_NON_LATIN}. Download a searchable PDF, a plain TXT file, or both. No account.`,

  intro: [
    `A scanner or phone camera saves each page as a picture, so Ctrl+F finds nothing and no sentence can be copied out. OCR PDF reads the lettering and returns it as real text. For a PDF, your pages stay as they are and an invisible text layer is laid underneath, so the document looks the same but becomes searchable and selectable, unless you ask for crooked pages to be straightened or turned pages to be set upright. Send a JPG or PNG instead, such as a photographed receipt or a screenshot of a form, and any PDF you ask for comes back as a single page holding that image with the recognised words beneath it. Tick “Straighten crooked pages” or “Turn pages upright” for a photo and your browser first puts it on a PDF page of its own, so it is straightened and turned the same way a scanned PDF is. A phone photo saved as a JPG is read the way up your phone shows it (up to ${OCR_IMAGE_MAX_TURN_PIXELS / 1_000_000} megapixels; a larger one is read as stored), and its page is no longer than ${OCR_IMAGE_PAGE_BOUND.label}.`,
    `Recognition needs a native OCR engine, so this online tool does not run in your browser. Your file is uploaded over TLS to pdf.xyz's secure server, which runs OCRmyPDF on PDFs and Tesseract on images. The input is deleted when the job finishes, the download link expires after ${OUTPUT_TTL} minutes, and a daily storage rule then erases the stored result. Each scan is a job of its own, at most ${CEILING_MB} MB, and up to ${BATCH_LIMITS.ocrMaxFiles} can be added at once as a batch. Tick “Combine into one PDF” in the batch and your browser makes them one PDF, in the order listed, recognised as one job.`,
    `Of every choice on the page, the language is the one most likely to spoil a result. ${LANGUAGE_COUNT} are on offer, with ${NON_LATIN} among them, and a single job can combine up to ${MAX_OCR_LANGUAGES}. Picking the wrong one does not produce an error: the engine matches shapes against the alphabet it was given and returns fluent-looking nonsense.`,
  ],

  useCases: [
    {
      title: "Search an archive of scanned letters",
      body: `Old correspondence, deeds or minutes digitised as images become findable by name, date or phrase with a PDF viewer's search once each file carries a text layer. Add up to ${BATCH_LIMITS.ocrMaxFiles} scans at once and they run as a batch, one after another, with the same languages for each. To get one searchable PDF of a multi-page letter photographed page by page, tick “Combine into one PDF”.`,
    },
    {
      title: "Recognize several scans in one go",
      body: `${workerBatchPageSentence("ocr-pdf")} ${ocrBatchPageSentence()}`,
    },
    {
      title: "Copy a paragraph out of a photographed page",
      body: `Choose ${TEXT_MODE} and you get only the recognised words in a .txt file, ready to paste into an email or document without retyping from the photo.`,
    },
    {
      title: "Read a mixed-language document",
      body: `A form printed in ${describeOcrLanguage("ben")} with English headings, or an ${describeOcrLanguage("ara")} contract with French clauses, needs every language on the page selected. Up to ${MAX_OCR_LANGUAGES} can be selected for one run.`,
    },
    {
      title: "Finish a PDF that is only partly scanned",
      body: `When typed pages and scanned pages sit in the same file, just run it: pages that already have text are skipped and kept as they are, and only the image pages are recognised. A scanned page that already carries any text, such as a digitally added stamp or header, counts as having text and is skipped too. Tick “Redo existing OCR” only when an earlier OCR text layer is poor and should be recognised again. ${REDO_OCR_SCOPE} Text typed into the document is kept either way.`,
    },
    {
      title: "Straighten a scan that went in crooked",
      body: "A sheet fed through the scanner at a slight angle comes out with every line on a slope. Tick “Straighten crooked pages” and each page of the PDF that has no text yet is turned level before its words are recognised, so the downloaded file reads straight. It works on scanned pages that have no text yet: a page that already has text is kept exactly as it is, so it is not straightened. Each page it straightens is saved as a new image of that page rather than the original picture. It cannot be combined with “Redo existing OCR”. It works on a JPG or PNG too: your browser first puts the photo on a PDF page, and that page is straightened.",
    },
    {
      title: "Turn pages scanned sideways or upside down",
      body: "Sheets fed in the wrong way round come out sideways or upside down, and their words cannot be read until they are turned. Tick “Turn pages upright” and each page of the PDF that has no text yet is checked for which way its lines run and turned the right way up before its words are recognised. The turn is saved as the page's rotation setting, so on its own it keeps the page's picture as it was. A page needs enough text to tell which way is up, so one with only a line of text may be left as it is. Unless “Redo existing OCR” is ticked, a page that already has text is kept exactly as it is, so it is not turned. It can be combined with “Straighten crooked pages” and with “Redo existing OCR”, and it works on a JPG or PNG too: your browser first puts the photo on a PDF page, and that page is turned.",
    },
    {
      title: "Read a scan covered in specks",
      body: `Dust on the glass or a worn photocopy can hide letters from the reader. Tick “${OCR_CLEAN_LABEL}” and our server cleans a copy of each page and reads the words from that copy. The page in your file is not cleaned: it keeps every mark, stamp and signature as it was scanned. Leave the box off for a scan that is already clean, because very small or faint marks in the text can be lost with the dirt. It works with every other box, and on a JPG or PNG too, which your browser first puts on a PDF page. To make gray or yellow pages white in the file itself, run Grayscale PDF with Black and white first, then bring that file here. The other way round loses the searchable text.`,
    },
    {
      // Measured: see "uneven light" in the block above.
      title: "Read a page or photo with a shadow or dark corners",
      body: "A shadow, a dark corner or a stain can hide words from the reader, because it judges the whole page by one level of gray. There is no box to tick for this: our server evens the light in the copy of each page, JPG or PNG that it reads, and the page or picture in your file is not changed. It does not help with blurred or very small print, or where glare has washed the letters out. Lines that curve strongly, as near the spine of a thick book, can still be lost, with or without a shadow: press the page flat and scan it again.",
    },
    {
      title: "OCR a PDF with editing restrictions",
      body: `A PDF that opens without a password but carries its author's restrictions needs the owner (permissions) password that set them. When you add such a file, the page shows an ${OWNER_PASSWORD_LABEL} field below it if our server can use the password: type it there and press Recognize text. Our server checks that it is the owner password before it reads the file, and refuses any other password with nothing processed. The searchable PDF keeps the same owner password and the author's restrictions, except that screen readers are always allowed to read its text. It still opens without a password; a text file, if you ask for one, has no restrictions. If the field does not appear, remove the restrictions with Unlock PDF and the owner password first, then run OCR. A PDF that needs a password just to open always goes through Unlock PDF first.`,
    },
    {
      // ADDED 2026-12-23 (audit ocr-pdf#8), measured in the worker image:
      // src/lib/pdf/ocr-signed-copy.ts.
      title: "Make a searchable copy of a digitally signed PDF",
      body: `A searchable copy is a changed file, so the signature in it no longer verifies. When the PDF you add is digitally signed, the page says so and waits until you tick “${OCR_SIGNED_COPY_LABEL}”. Your signed original is not changed, so keep it. ${TEXT_MODE} makes no copy of the PDF, so it needs no tick. “Redo existing OCR” cannot run on a signed PDF. In a batch, a signed file is left out with a note unless you chose ${TEXT_MODE}.`,
    },
  ],

  steps: [
    {
      title: "Select the languages printed on the page",
      body: `Under Languages, ${OCR_START_SENTENCE}. The others are listed by region, and the “Find a language” field takes a language's English name or its own. Add every language the document actually uses, up to ${MAX_OCR_LANGUAGES}; to swap one out once you are at the limit, deselect a language first.`,
    },
    {
      title: "Choose what you want back",
      body: `Under Output, pick ${PDF_MODE}, ${TEXT_MODE} (a .txt file), or ${BOTH_MODE}. Pages of a PDF that already have text are skipped and kept as they are; tick “Redo existing OCR” only if the PDF's existing OCR text is poor and should be recognised again.`,
    },
    {
      title: "Add the scan and run it",
      body: `Drop a PDF, JPG or PNG into the Add a scan to OCR area and press Recognize text; two or more files open a batch list instead, under a button that names how many. That area takes a file as soon as the page loads; the button stays off until the page confirms the OCR server is available, and your file is sent only when you press it.`,
    },
    {
      title: "Download and check the result",
      body: `Each file appears as a download button named after your original, with -ocr added to the PDF, above a Recognition summary of what was produced. Save each file within ${OUTPUT_TTL} minutes of the job finishing, because its link expires then.`,
    },
  ],

  faqs: [
    {
      q: "Why does my OCR output look like gibberish?",
      a: `Usually the selected language does not match the page. ${describeOcrLanguage("ben")} read as English comes back as Latin characters that look plausible and mean nothing, with no error. The file stays loaded after a run, so change the language selection and press Recognize text again. Blurry, skewed or low-resolution scans cause the same symptom. For a PDF scanned at a slight angle, tick “Straighten crooked pages”, for one with pages sideways or upside down, tick “Turn pages upright”, and for one covered in specks, tick “${OCR_CLEAN_LABEL}”.`,
    },
    {
      q: "Does OCR change how my PDF looks?",
      a: `The ${PDF_MODE} output keeps your pages and adds hidden text underneath them, so it looks like the scan you uploaded. “Straighten crooked pages” is the exception: each page it straightens is saved as a new, level image of that page rather than the original picture. “Turn pages upright” on its own changes only which way up a page is shown, and keeps its picture. “${OCR_CLEAN_LABEL}” cleans only the copy that is read, never the page you get back. The same goes for a page or photo with a shadow: our server evens the light only in the copy it reads. The words are not made editable on the page. To rewrite them, run the OCR'd file through PDF to Word, which turns its new text layer into paragraphs in a DOCX; a table read from a scan may come through as a Word table or as lines of text.`,
    },
    {
      q: "Can I OCR a photo or screenshot?",
      a: `Yes, JPG and PNG are accepted. An image sent on its own is read by Tesseract, whose per-word scores give the Recognition summary a Confidence row, plus a low-confidence warning when at least ${OCR_MIN_WORDS_FOR_CONFIDENCE_ADVICE} words were recognised and their scores come out poor. PDFs go through OCRmyPDF, which reports no confidence, so that row is absent for them, and for a photo sent with “Straighten crooked pages”, “Turn pages upright” or “${OCR_CLEAN_LABEL}” ticked, which your browser puts on a PDF page first.`,
    },
    {
      q: "Which languages are supported, and can I mix them?",
      a: `The menu lists ${LANGUAGE_COUNT}, from English and Spanish to ${NON_LATIN}, and one job can combine up to ${MAX_OCR_LANGUAGES}. If our server ever lacks the recognition pack for a language you selected, the job stops before recognition starts and the error names that language, instead of blaming your file.`,
    },
    {
      q: "What happens to my file on our secure server?",
      a: `It is uploaded over TLS, recognised on pdf.xyz's secure server, and the input is deleted when the job ends. You have ${OUTPUT_TTL} minutes to download the result before its link expires, and a daily storage rule clears the stored output after that. The tool never asks you to create an account.`,
    },
    {
      q: "How big a scan can I process, and how many at once?",
      a: `Up to ${CEILING_MB} MB a file, and up to ${BATCH_LIMITS.ocrMaxFiles} files at once: two or more open as a batch, each file its own job, run one after another. With “Combine into one PDF” ticked they become one PDF and one job, and together they can be at most ${CEILING_MB} MB; above that the button stays off, and the page asks you to remove some files or untick the box. Size is not the only limit, since every page takes recognition time and a job has a time limit on our secure server, so cut a very long scan into parts with Split PDF first.`,
    },
  ],

  relatedGuides: [
    "how-to-make-a-scanned-pdf-searchable",
    "how-to-ocr-a-pdf-in-other-languages",
    "how-to-convert-pdf-to-word",
    "how-to-translate-a-pdf",
  ],
};

export default content;
