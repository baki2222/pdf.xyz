import type { ToolContent } from "./types";
import { getToolBySlug } from "@/lib/tools";
import { toolFileCeilingMb } from "@/lib/tools/file-ceilings";
import { DEFAULT_RETENTION } from "@/lib/jobs/types";
import { webOptimizedOutputName } from "@/lib/workers/processor/pdf-structure";
import { workerBatchPageSentence } from "@/lib/batch/worker-copy";

/*
 * Every behavioral claim below was read from the code on 2026-09-27:
 *  - panel: src/components/tools/pdf-structure-worker-panel.tsx — the live
 *    server check ("Secure server" / "Not enabled" badge; the uploader
 *    renders at once and the run waits until the check says yes (WP-10):
 *    "Checking our secure server…" while it runs, "Check again" when it
 *    fails (WorkerStatusPending), and a count-only "Notify me when this
 *    ships" button only once the server is known to be off), the drop zone
 *    (one PDF runs here; two or more go to the worker batch), the "Optimize
 *    on our secure server" button, and "Download <name>" on success. Its
 *    "Largest file" row reads the page's own ceiling (`ToolRun.pick`,
 *    toolFileCeiling) since 2026-11-22 (audit optimize-web#7); it read the
 *    worker's global cap before, equal today only by chance. There is no options control and no
 *    password field. ADDED 2026-11-07 (audit optimize-web#2): a picked file
 *    is scanned in the browser for /ByteRange signatures
 *    (countDigitalSignatures, web-input-notices.tsx) before any upload; a
 *    signed file gets a warning and Run stays off until "Optimize anyway" is
 *    ticked (worker-tool-answers and tick-label-claims hold the quote to the
 *    panel's source). The same read runs isLinearized on the input and
 *    shows AlreadyLinearizedNote, advisory only (audit optimize-web#3). Pinned in pdf-structure-worker-panel.test.tsx.
 *  - engine: src/lib/workers/pdf-structure/native.ts runs `qpdf --linearize`
 *    and nothing else; engine.ts refuses input that fails looksCompletePdf (no
 *    `%PDF-` header in the first 1 KiB, or no `%%EOF` anywhere after it), and
 *    holds the output to looksLikePdf (`%%EOF` in the last 2 KiB). CHANGED
 *    2026-11-06 (audit #50): the input was held to looksLikePdf too, so a
 *    complete PDF with over 2 KiB of padding after its marker was refused as
 *    cut off; the FAQ now says data after the marker is allowed. qpdf exit 3 ("warnings, output
 *    written") is ACCEPTED for linearize too, so damage inside a file that
 *    passes looksLikePdf is worked around, and (since 2026-09-27) the
 *    processor attaches qpdf's warnings for BOTH tools; OptimizeOutcome shows
 *    them above the download (RepairWarnings variant "optimize"). Until
 *    2026-10-07 this said repair-only and the FAQ told readers this page
 *    shows no warnings. Any other exit, a timeout, output failing the check,
 *    or output that is not linearized (isLinearized) → the job fails with no
 *    output.
 *  - button: jobBusyLabel(phase, "Optimizing on our secure server…"), so the step
 *    names all four stages; busy-label-claims.test.ts holds it to that.
 *  - download: runSecurityJob fetches the output into the page as soon as the
 *    job completes; "Download <name>" saves those in-memory bytes. The outputTtlMinutes
 *    figure is the worker link, not the button.
 *  - NOT probed with a real job: qpdf-level behaviour (what is preserved, size
 *    change, password-protected input, signatures, Acrobat display).
 *  - output name: the example is RENDERED through webOptimizedOutputName(),
 *    so a changed suffix changes this page with it.
 *  - output check: looksLikePdf looks for `%PDF-` in the first 1 KiB and
 *    `%%EOF` in the last 2 KiB, so the copy says "near", never "starts with".
 *  - a missing header is also refused by Repair PDF (looksRepairable needs the
 *    header), so the FAQ sends only the missing-EOF case there.
 *  - the upload's declared type comes from the file's extension
 *    (declaredContentTypeFor); a name not ending in .pdf never gets a slot.
 *  - the drop box shows whenever canRunPdfStructure is true; the badge then
 *    reads "Secure server" in production and "Local-dev server" locally
 *    (badgeFor in worker-panel-shell.tsx), so the step names the live
 *    site's label. Until 2026-11-29 this note named two labels the shell no
 *    longer drew (audit optimize-web#7); optimize-web-badge-note.test.ts now
 *    holds every quoted badge label here to the shell's own set.
 *  - the proof harness (scripts/worker-prove-tools.ts) checks only that the
 *    output is a PDF, not that it is linearized; the verification FAQ is
 *    written as a check for the reader to run, not as a result we observed.
 *  - the size cap is the worker-tier ceiling, read via toolFileCeilingMb.
 *  - retention: DEFAULT_RETENTION + the daily storage rule named on /privacy.
 */
const optimizeTool = getToolBySlug("optimize-web");
const ceilingMb = optimizeTool ? toolFileCeilingMb(optimizeTool) : null;
if (ceilingMb === null) {
  throw new Error("optimize-web content states a file ceiling it cannot find");
}
const linkMinutes = DEFAULT_RETENTION.outputTtlMinutes;
const exampleInput = "catalogue.pdf";
const exampleOutput = webOptimizedOutputName(exampleInput);

const content: ToolContent = {
  slug: "optimize-web",

  seoTitle: "Optimize for Web — Linearize PDF for Fast Web View",

  metaDescription:
    "Linearize a PDF with qpdf so a browser can show page one while the rest is still downloading. Our server deletes your upload once the job ends.",

  intro: [
    "Optimize PDF for Web rewrites a PDF in linearized form, the layout Acrobat calls Fast Web View. An ordinary PDF keeps its object index at the end, so a viewer opening it from a link must fetch the tail before drawing anything. A linearized file puts what page one needs at the front, plus a hint table, so a viewer that requests byte ranges can show the first page while the rest arrives and fetch other pages as they are opened.",
    "The work is done by qpdf with its --linearize option and nothing else. qpdf changes the order and layout of the stored objects, not what they draw: no page is re-rendered and no image is downsampled, though by default qpdf may losslessly re-compress streams as it writes them. It is not a size reducer; for a smaller file, use Compress PDF.",
    `qpdf is a native program, so linearizing cannot happen in your browser: the PDF, at most ${ceilingMb} MB and one per job, is uploaded over TLS to pdf.xyz's secure server. Your original is removed from our server as soon as the job is over, successful or not. The linearized result stays fetchable for ${linkMinutes} minutes; after that its link is dead, and a storage rule on a daily cycle deletes what remains.`,
  ],

  useCases: [
    {
      title: "Several files at once",
      body: workerBatchPageSentence("optimize-web"),
    },
    {
      title: "Manuals and catalogues linked from a website",
      body: "A long manual served from your own site can show its cover quickly instead of making the visitor wait for the whole file, as long as the server answers byte-range requests.",
    },
    {
      title: "Reports hosted in a document portal or intranet",
      body: "Annual reports and policy handbooks are read a few pages at a time; linearized, a web viewer can fetch just the pages a reader opens.",
    },
    {
      title: "Meeting a Fast Web View requirement",
      body: "When a publishing checklist or a client asks for Fast Web View, this produces a qpdf-linearized file you can verify yourself (see the questions below).",
    },
    {
      title: "The final step after compressing or editing",
      body: "Shrink the file with Compress PDF or finish your page edits first, then linearize last. A later rewrite by another editor generally throws the linearized layout away again.",
    },
  ],

  steps: [
    {
      title: "Wait for the server check",
      body: "On load the panel asks the server status endpoint whether a server is ready to accept jobs, and shows the answer in a badge, which reads “Secure server” on the live site. The drop box takes a file at once, and it goes to our secure server only once that answer is yes and you press the button: while the check runs the panel says “Checking our secure server…”, a failed check offers “Check again”, and if our server is not enabled it offers “Notify me when this ships”, which only adds one to a count of requests for this tool.",
    },
    {
      title: "Add your PDF",
      body: `Drop the PDF on the dashed drop zone, or click that zone to open a file picker; two or more PDFs open a batch list instead. The chosen name then replaces the zone, with “Remove” beside it to start over. The upload is requested with the file's size and a type read from its name, so a file over ${ceilingMb} MB, or one whose name does not end in .pdf, is turned away before any of its bytes are sent.`,
    },
    {
      title: "Click “Optimize on our secure server”",
      body: "There are no options to set. The button shows each stage in turn: “Uploading your file…”, “Waiting for our server…” while the job is queued, “Optimizing on our secure server…” while qpdf linearizes it, then “Downloading the result…”. Before the result is accepted, our server checks that it is not empty, has a PDF header near its start and an end-of-file marker near its end, and is actually linearized.",
    },
    {
      title: "Download the result",
      body: `When the job completes, the page fetches the result straight away, and a button reading “Download” plus the new name saves it; ${exampleInput}, for example, comes back as ${exampleOutput}. The page keeps no link to our server's copy, which stops being served after ${linkMinutes} minutes anyway, so if you reload before saving, run the job again.`,
    },
  ],

  faqs: [
    {
      q: "What does it mean to linearize a PDF?",
      a: "It reorders the objects inside the file so the first page and a hint table come first, letting a viewer that requests parts of a file render page one early and fetch other pages on demand. What the pages show does not change.",
    },
    {
      q: "Does a linearized PDF load faster everywhere?",
      a: "No. It helps when a viewer that requests byte ranges opens the PDF from a server that honours them. An email attachment is downloaded whole before it opens, and a file on your disk can already be read in any order, so neither gains anything.",
    },
    {
      q: "How can I check that the result is linearized?",
      a: "In Adobe Acrobat or Reader, open File › Properties and check that the Fast Web View line reads Yes. From a command line, `qpdf --check-linearization yourfile.pdf` reports whether the linearization data is valid.",
    },
    {
      q: "Why was my PDF refused or why did the job fail?",
      a: "Before qpdf runs, the file must have a PDF header (%PDF-) near its start and an end-of-file marker (%%EOF) after it; padding or other data after that marker is allowed. A file with no header is refused as not readable as a PDF; it is usually not a PDF at all, and Repair PDF refuses it too. A file with a header but no end marker is refused as damaged or cut off, which is what an interrupted download loses; Repair PDF accepts such files and the message sends you there, so repair it first and optimize the repaired copy. Deeper damage in a file that has both markers is not refused: if qpdf can work around it the job succeeds, and qpdf's warnings are listed above the download so you can check the rebuilt parts against your original. Encrypted files that ask for a password before opening fail, because this tool hands qpdf no password and has no field for one; take the password off with Unlock PDF first. A qpdf error, a timeout, or output that is missing either marker or is not actually linearized ends in a failed job with no download, never a half-written file.",
    },
    {
      q: "What if my PDF is already linearized?",
      a: "Before anything is uploaded, the panel reads the file, and if it already passes the same linearization test the result is held to, it says the PDF is already linearized for fast web view and does not need this step. The button stays on, because some people re-linearize on purpose; running it again uploads the file as usual.",
    },
    {
      q: "Is it safe to linearize a digitally signed PDF?",
      a: `No. Linearizing rewrites the whole file, so the byte ranges a certificate-based digital signature covers no longer match and the signature will stop validating. Before anything is uploaded, the panel reads the file for signatures: if it finds any, it says how many, and the button stays off until you tick the box that begins “Optimize anyway”. If a document needs both, linearize the unsigned version and sign it last. Signing tools usually append the signature as an update at the end of the file, after which a viewer may no longer report it as linearized, so run the check above on the signed copy.`,
    },
  ],

  relatedGuides: ["how-to-compress-a-pdf"],
};

export default content;
