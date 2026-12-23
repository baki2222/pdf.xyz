import type { ToolContent } from "./types";
import { DEFAULT_RETENTION } from "@/lib/jobs/types";
import {
  HTML_AUTO_SIZE,
  HTML_START_SIZE,
  htmlLayoutAnswer,
} from "@/lib/tools/html-layout-copy";
import {
  WEBPAGE_OVERLAY_ANSWER,
  WEBPAGE_PRINT_STYLES_SENTENCE,
  WEBPAGE_OUTLINE_SENTENCE,
  WEBPAGE_SCROLL_SENTENCE,
  WEBPAGE_SETTINGS_STEP,
  WEBPAGE_STAMP_RETENTION_SENTENCE,
  WEBPAGE_STAMP_SENTENCE,
} from "@/lib/tools/webpage-capture-copy";
import { WEBPAGE_CAPTURE_LABELS } from "@/lib/jobs/webpage-capture-options";
import {
  ADDRESS_LIST_FAILURE_SENTENCE,
  ADDRESS_LIST_OPEN,
  ADDRESS_LIST_PAGE_SENTENCE,
} from "@/lib/batch/webpage-copy";
import { BATCH_LIMITS } from "@/lib/batch/limits";

/*
 * Behaviour claims below were read from the implementation on 2026-09-27:
 *  - src/components/tools/html-render-worker-panel.tsx — url mode for this
 *    slug: one text field prefilled with "https://" (placeholder
 *    "https://example.com"), the "Render PDF" button (busy label
 *    "Rendering PDF…"), errors in an ErrorNote under the button, and on success
 *    "Your PDF is ready." with a "Download <filename>" button. Since
 *    2026-10-25 a Page layout group (src/lib/tools/html-layout-copy.ts); since
 *    2026-11-08 a Capture group (src/lib/tools/webpage-capture-copy.ts:
 *    hide cookie notices and pop-ups); no delay setting. Since 2026-12-23 a
 *    list of addresses (audit webpage-to-pdf#6): src/components/tools/runner/
 *    batch/webpage-batch.tsx, one of these jobs per address, joined or zipped
 *    in the browser; its sentences are src/lib/batch/webpage-copy.ts;
 *  - src/lib/workers/html-render-client.ts — the job body is
 *    { tool, inputs: [], options: { ...layout, url } } (layout empty unless
 *    a setting was changed) and the client fetches the
 *    artifact bytes BEFORE reporting success, so the Download button saves
 *    bytes already in the page;
 *  - src/lib/jobs/validation.ts `isSafePublicHttpUrl` — the address as the
 *    WHATWG parser normalises it (http://2130706433/ and http://127.1/ are
 *    127.0.0.1): http/https only, no user:password@, and the host must not be
 *    internal by `isInternalHostname` (src/lib/net/public-address.ts):
 *    localhost and other reserved suffixes (.localhost, .local, .internal,
 *    .lan, .test …), a single-label name, or any non-public IPv4 or IPv6
 *    literal. Probed 2026-10-06: http://localhost./, http://[fc00::1]/,
 *    http://[::ffff:127.0.0.1]/ and https://https://example.com (a paste
 *    after the prefilled prefix; host "https", one label) are all REFUSED.
 *    Since 2026-11-06 (audit #33) the panel reads the field first
 *    (src/components/tools/webpage-address.ts): a doubled scheme collapses to the
 *    pasted one as it is typed, a scheme-less dotted host gets https://, and
 *    Render PDF stays off with a plain reason under it (and Enter does
 *    nothing) until the address passes the same classifier — pinned equal to
 *    `isSafePublicHttpUrl` by webpage-address.test.ts. Checked at job creation and
 *    again in the worker (html-render processor `readUrl`, engine
 *    `runWebpageToPdf`);
 *  - src/lib/workers/html-render/network.ts — while rendering, every request
 *    (the page, its redirects, its sub-resources) is resolved by the worker
 *    and fetched only from public addresses, pinned to the checked one;
 *    Chromium's own network is dead (`chromiumArgs`). A main document that
 *    leads somewhere private fails with the "blocked" message;
 *  - src/lib/workers/html-render/native.ts — Chromium over a CDP pipe, a
 *    virtual-time budget, then `Page.printToPDF` with `PRINT_TO_PDF_OPTIONS`:
 *    no header or footer, backgrounds printed, the stylesheet's @page size
 *    preferred (held to this page by worker-tool-answers.test.ts). The
 *    per-render temp folder, the fresh --user-data-dir profile inside it
 *    included, is removed in `finally`. `mainDocumentVerdict` fails the job
 *    on a 4xx/5xx or a `cf-mitigated: challenge` answer (engine.ts
 *    `webpageFetchMessage` words it); a bot check served with a 200 is still
 *    printed;
 *  - src/lib/workers/processor/html-render.ts `webpagePdfOutputName` — host
 *    plus path, slashes to dashes, query string and fragment dropped
 *    (https://example.com/blog/post/?a=1#x -> example.com-blog-post.pdf, run);
 *  - src/components/tools/notify-me.tsx — when the worker is not drainable
 *    the panel shows a status line and "Notify me when this ships" instead
 *    of the field;
 *  - src/lib/workers/queue/redis.ts + redis-scripts.ts — the address lives
 *    only in the job's spec (options.url). FINALIZE DELs the spec on every
 *    terminal transition (complete, terminal fail, dead-letter, cancel,
 *    expire); REQUEUE keeps it for a retry. The status record (`Job`) has no
 *    options field: what stays is artifacts[].filename, from
 *    `webpagePdfOutputName`. The record's TTL is env-configured with no
 *    compile-time owner, so no figure is given.
 *
 * Real render, 2026-09-27, local Chrome 154 with the CLI argv since replaced
 * (NOT the production worker's Debian chromium): text extracted by pdftotext
 * with embedded Unicode-mapped fonts; @media print applied (print-only marker
 * present, screen-only absent); script ran; a scroll-triggered
 * IntersectionObserver image was absent while a loading="lazy" image loaded.
 * Since 2026-11-08 (audit webpage-to-pdf#4) native.ts scrolls a webpage
 * before printing; capture.chromium.test.ts reads an IntersectionObserver
 * image and a scroll-handler image back from the PDF.
 * That CLI also stamped the date, title, full URL and "n/N" on every page;
 * the CDP print does not (native.chromium.test.ts reads it back).
 * No figure below is typed: the only number is the download-link lifetime.
 */
const LINK_MINUTES = DEFAULT_RETENTION.outputTtlMinutes;

const content: ToolContent = {
  slug: "webpage-to-pdf",

  seoTitle: "Webpage to PDF: Convert a Web Page URL to PDF",

  metaDescription: `Paste a public link and Chromium on pdf.xyz's secure server loads the live page, runs its scripts and prints it to a PDF with real, selectable text.`,

  intro: [
    `Webpage to PDF turns a web address into a PDF without you opening the page. Paste the link and a headless copy of Chromium, the engine behind Chrome and Edge, loads it, lets its JavaScript run for a fixed budget of page time, and prints it to PDF with backgrounds included. Page size starts on ${HTML_START_SIZE}; choose ${HTML_AUTO_SIZE} to use the page size the site's print stylesheet sets. Text stays text, so the PDF can be searched and copied from. ${WEBPAGE_PRINT_STYLES_SENTENCE}`,
    `pdf.xyz's secure server fetches the page, not your browser. The job carries only the address you typed, sent over TLS, and the site sees our server's visit with none of your cookies. The temporary folder Chromium runs in is removed after each render, the download link lapses after ${LINK_MINUTES} minutes, and a storage rule on a daily cycle erases the stored copy after that. The full address is deleted from the job queue when the job finishes; the job's status record keeps only the PDF's file name, built from the site and path without the query string, until that record times out.`,
    `Our server arrives as a signed-out stranger, so members-only walls and paywalls come along, and so do cookie banners, though ticking ${WEBPAGE_CAPTURE_LABELS.hideOverlays} removes the common ones. ${WEBPAGE_STAMP_SENTENCE} Addresses written as localhost or as a private IPv4 number are refused before any job starts. For an HTML file on your computer, use HTML to PDF instead.`,
  ],

  useCases: [
    {
      title: "Keep a public page as it reads today",
      // Until 2026-11-08: "keep the PDF, named with the date, in your own
      // files; the PDF itself adds no date or address line" — true until
      // the stamp option (audit webpage-to-pdf#7).
      body: `Terms of service, a returns policy or a price list can change without notice. Convert the page on the day you rely on it with ${WEBPAGE_CAPTURE_LABELS.stamp} ticked, so the foot of every page says where it came from and when, and keep the PDF in your own files.`,
    },
    {
      title: "Save a job posting before it closes",
      body: "Listings vanish when applications close, taking the duties you will be asked about at interview with them. It works when the posting is open to anyone rather than to a jobs site's members. A site that screens out automated browsers usually answers with an error or a bot check, and the job ends with a message saying so instead of a PDF; a check page served as an ordinary page can still be printed, so glance at the result.",
    },
    {
      title: "Read documentation offline",
      body: `Turn a long reference or tutorial page into a searchable PDF for a flight or an e-reader instead of a stack of screenshots. ${WEBPAGE_OUTLINE_SENTENCE}`,
    },
    {
      title: "Check how your own site prints",
      body: `By default the PDF shows the result of your print CSS rather than your screen layout, with backgrounds printed and no header or footer lines added; untick ${WEBPAGE_CAPTURE_LABELS.printStyles} to print the screen layout for comparison, and choose “As the page sets it” under Page size to print on the @page size your stylesheet sets. The site must be reachable from the public internet: a localhost address is refused, and a preview that only resolves inside your office network cannot be reached.`,
    },
  ],

  steps: [
    {
      title: "Paste the full address",
      body: `The field starts with "https://". Paste the complete link from your address bar, over the prefix or after it: a doubled https:// is removed as you paste, and an address typed without one, such as example.com, gets it. Hitting Enter in the field starts the render as well. Only http and https links are accepted, and an address our server cannot open, such as localhost or a private network, is explained under the button before any job starts. For several pages, press “${ADDRESS_LIST_OPEN}” or paste a list, up to ${BATCH_LIMITS.workerMaxFiles} addresses. If our secure server is unavailable, the Render PDF button stays off and a status note and a "Notify me when this ships" button appear under it.`,
    },
    WEBPAGE_SETTINGS_STEP,
    {
      title: "Press Render PDF",
      body: "The button activates once the field holds more than its starting https://. Your address goes to our secure server, where Chromium opens and prints the page.",
    },
    {
      title: "Wait while it renders",
      body: 'While the job runs, the button says where it is: "Waiting for our server…" while it is queued, "Rendering PDF…" while Chromium opens and prints the page, and "Downloading the result…" at the end. If the address is refused or the render fails, an error message appears under the button instead.',
    },
    {
      title: "Download the PDF",
      body: `When "Your PDF is ready." appears, the file is already in the page and the button reads Download plus the file name. The name is the site plus the path, so example.com/blog/post becomes example.com-blog-post.pdf, with the query string and any #fragment left out and a very long name cut short.`,
    },
  ],

  faqs: [
    {
      q: "Can I convert several web pages at once?",
      a: `Yes, up to ${BATCH_LIMITS.workerMaxFiles}. ${ADDRESS_LIST_PAGE_SENTENCE} ${ADDRESS_LIST_FAILURE_SENTENCE}`,
    },
    {
      q: "Can I convert a page I have to be logged in to see?",
      a: "No. Our server receives only the address, never your cookies or anything else from your browser session, so a members-only or paywalled page usually comes out as the screen a logged-out stranger gets, or, if the site answers with an access-refused error, as an error message instead of a PDF. For those, open the page yourself and use your browser's Print dialog with Save as PDF.",
    },
    {
      q: "Why was my address refused?",
      a: "It must begin with http:// or https:// and must not carry a username or password before the host. Refused hosts include localhost, a name with no dot in it, names ending in .localhost, .local or .internal, and loopback, private or link-local addresses such as 127.0.0.1, 10.x.x.x, 192.168.x.x or [::1]. That first check reads only the address as written, and our server repeats it before Chromium starts. While rendering, our server also looks up where every name points, including redirects and the page's own images and scripts, and fetches only public addresses, so a link that leads into a private network ends with an error instead of a PDF.",
    },
    {
      q: "Does it capture pages built with JavaScript?",
      // Until 2026-11-08 this said "nothing scrolls the page: … images a
      // site's script fetches only as you scroll can be missing" — true
      // until the scroll pass (src/lib/workers/html-render/lazy-scroll.ts).
      a: `Usually. It is a full Chromium, so single-page apps, client-rendered articles and pages that fill in after loading get their scripts run before printing, within a fixed rendering budget. ${WEBPAGE_SCROLL_SENTENCE} Their text can be selected and copied like any other, though words a site draws as a picture or on a canvas stay pictures.`,
    },
    {
      q: "Can I set the page size or margins, or hide cookie notices and ads?",
      // Until 2026-10-25 the answer began "Not here. The tool has one field
      // and one button" — true until the Page layout group shipped
      // (src/lib/tools/html-layout-copy.ts). Until 2026-11-08 the question
      // was "… orientation, or remove ads?" and answered "Ads cannot be removed … cookie
      // notices or adverts shown to a new visitor can appear"; cookie
      // notices have their own option (audit webpage-to-pdf#1).
      a: `${htmlLayoutAnswer("site")} ${WEBPAGE_OVERLAY_ANSWER} To tidy the result further, drop pages with Delete Pages or trim edges with Crop PDF.`,
    },
    {
      q: "What happens to the address and the PDF afterwards?",
      a: `The address is saved with the job so our server knows which page to open, and it is deleted from the job queue when the job finishes (an automatic retry keeps it until the last attempt). The job's status record keeps the PDF's file name, made from the site and path without any query string, until that record expires. The PDF's download link works for ${LINK_MINUTES} minutes; after that, a storage rule that runs daily erases the file. ${WEBPAGE_STAMP_RETENTION_SENTENCE}`,
    },
  ],

  relatedGuides: ["how-to-convert-a-webpage-to-pdf"],
};

export default content;
