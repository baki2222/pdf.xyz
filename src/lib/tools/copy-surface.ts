/**
 * The surfaces the honesty guards read, defined once.
 *
 * Until 2026-08-10 each guard hand-copied the copy-file walk, and a comment
 * promised the copies could "never cover different pages". They already did:
 * the marketing guard's copy was missing `src/lib/site.ts`, which the pricing
 * guard had gained — the comment-enforced invariant drifted exactly the way
 * the prose those guards police does. Importing one function is the
 * mechanical version of the promise.
 *
 * Scope note: the numbers census and the legal-pages overclaim scan read
 * DIFFERENT, deliberate surfaces (the numbers census still walks its own
 * roots, which now overlap this one; the legal scan is narrower — the
 * FAQ-plus-sections block) and do not import this walk. A new guard that
 * wants the visitor-readable page surface imports it from here rather than
 * copying it.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();

/**
 * Walked roots that do not exist YET, each with the package that creates it.
 * A pending root is walked from its first file, so the phrase code planned
 * for it is under the copy guards the day it lands — nobody has to remember
 * to add it. Once the folder exists `copy-surface.test.ts` fails until the
 * root is moved into `copyFiles()`'s own root list and its entry here is
 * deleted, so a typo'd root cannot hide here.
 */
export const PENDING_COPY_ROOTS: Record<string, string> = {};

/**
 * Every user-facing source file whose text a visitor can read.
 *
 * `src/lib/tools` is WALKED, not listed, since 2026-08-10: the explicit list
 * drifted twice — marketing-honesty missed `site.ts`, and then the walk
 * itself missed `tool-facts.ts`, the file holding the facts, FAQ answers,
 * and steps for all fifty tool pages, in the very change built so that
 * class could not recur. A list is the thing that drifts; the walk also
 * picks up `categories.ts` and `processing.ts`, whose descriptions are
 * user-facing copy the list never carried. `faq.ts` and `site.ts` stay
 * listed because they live outside any walked root — each with this reason.
 *
 * `src/components/tools` joined on 2026-08-11, and the reason is the sixth
 * appearance of the same gap. A census of AI-scope claims found ten in the
 * tool panels — including the sentence a visitor reads directly above the
 * file picker while deciding whether to upload a 300-page report. Every one
 * of them sat outside this walk, so `marketing-honesty`, `pricing-honesty`
 * and `account-honesty` were blind to the panels entirely; only
 * `numbers-honesty` reached them, through a wider list of its own. The
 * earlier scope note said the runner surface "belongs to a different guard",
 * which was true of numbers and false of everything else — a page a visitor
 * reads is a page a copy guard should read, and where the component happens
 * to live is not a reason.
 *
 * `src/lib/jobs/ai-allowance.ts` joined on 2026-08-11, and it is the seventh
 * appearance: the AI allowance sentence was moved OUT of `tool-facts.ts` into
 * the lowest layer all six of its call sites could import — the right home for
 * the constant, and outside every walked root. Membership survived and
 * COVERAGE LEFT. Measured: the sentence *"Your own 3 free AI runs a day — sign
 * in to upgrade to Pro for $9 per month, or buy 500 runs."* in the new home
 * gave 30 passed / 0 failed; the identical sentence in the old home gave 6
 * failures (sign-in invitation, literal price, billing cadence, upgrade CTA,
 * upsell pitch, and the census's unowned `500 runs`).
 *
 * WHY A FILE AND NOT THE DIRECTORY, because a list is the thing that drifts and
 * this entry is one: walking `src/lib/jobs` was tried first and produces two
 * findings that are comments rather than copy — `types.ts` writes
 * `maxFileBytes: 100 * 1024 * 1024, // 100 MB`, and {@link withoutComments}
 * strips only FULL-LINE `//`. Buying the directory costs either two baseline
 * entries (which this census refuses on principle) or a change to the stripper
 * that would blind it wherever a string contains `//`. So the list entry stays
 * and the drift is closed a different way: `copy-surface.test.ts` DISCOVERS
 * every file under `src/lib` that defines an allowance sentence and requires
 * the walk to reach it, so moving the constant again collapses loudly wherever
 * it lands.
 *
 * ALL of `src/components` since 2026-09-27, replacing the two component roots
 * (`sections`, `tools`) — the eighth appearance. The docblock above promised
 * "every user-facing source file", and the walk skipped the site footer
 * ("Privacy-first by architecture, not by policy."), the upload zone, the
 * status and legal components, and the shared social card. That card
 * (`src/lib/og.tsx`, now listed) carried an unhedged "Runs in your browser"
 * chip while roughly two in five tools upload to a worker, and every
 * honesty guard was blind to it. A component folder is user-facing by
 * construction, so the whole directory is walked; `copy-surface.test.ts`
 * requires every component file to be reached, so a new folder cannot fall
 * outside it.
 *
 * `src/lib/workspace` joined on 2026-10-09 — the ninth appearance, found by
 * the redesign's survey rather than by a defect: the workspace's tool
 * suggestions are sentences a visitor reads beside their files, and the folder
 * was the one copy-holding lib directory outside the walk. The same day the
 * walk stopped being the only proof: `copy-surface.test.ts` now DISCOVERS
 * every `src/lib` module that holds words for a reader (copy reach) and every
 * `.tsx` with JSX text, and requires each to be walked or recorded with a
 * reason.
 *
 * Eight page-copy modules joined the same day — the tenth appearance, and the
 * first found by the discovery rather than by a defect. Copy reach first found
 * its modules by the NAME of an export (…Message, …Label), and the Crop
 * disclosure, the capability summaries, three option tables, the JSON-LD
 * prose and the panels' error reader were named otherwise, so it could not see them. It now discovers by
 * content: any sentence, in any literal, whatever it is called.
 */
export function copyFiles(): string[] {
  const roots = [
    path.join(ROOT, "src", "components"),
    path.join(ROOT, "src", "app"),
    path.join(ROOT, "src", "lib", "tools"),
    // The guides catalogue: long-form instructional prose a visitor reads at
    // /guides/[slug], shipped to crawlers as HowTo + FAQPage JSON-LD. Joined
    // 2026-09-17, BEFORE the first guide was written — the tool-facts lesson
    // applied in order. A directory root, not a listed file, so a second
    // guides module cannot land outside the wall. Its files must not carry
    // trailing unit comments (`// 100 MB`): only full-line comments are
    // stripped, by design — see withoutComments.
    path.join(ROOT, "src", "lib", "guides"),
    // The workspace's suggestions and file classification (see above). Same
    // rule: no trailing unit comments in its files.
    path.join(ROOT, "src", "lib", "workspace"),
    // The redesign's intent layer: what a file is, what a query means, and
    // the answers both produce ("No tool here opens HEIC photos."). Pending
    // from 2026-10-09 and walked from its first file (2026-10-09, WP-03), so
    // its phrase code was never outside the guards. Same rule: no trailing
    // unit comments in its files.
    path.join(ROOT, "src", "lib", "intent"),
    // What /privacy says about processors, analytics events, what tools ask
    // for, rate limits and site security (2026-10-10): the registries the
    // policy renders. A directory root, so a sixth module is walked on
    // arrival. Same rule: no trailing unit comments in its files.
    path.join(ROOT, "src", "lib", "privacy"),
    // The in-browser security handler (2026-10-29): what a restricted PDF's
    // save refuses, and why a file could not be decrypted. New phrase code,
    // walked from its first file. Same rule: no trailing unit comments.
    path.join(ROOT, "src", "lib", "pdf", "security"),
    // Compare PDF's engine (2026-11-14, audit compare-pdf#4): lines, diff,
    // hunks and word marks, and the one refusal a reader sees when two
    // documents differ in too many places. It left `compare-pdf.ts`, which
    // sat outside the walk; walked from its first file. Same rule: no
    // trailing unit comments in its files.
    path.join(ROOT, "src", "lib", "pdf", "compare"),
    // Protect PDF's password hint (2026-12-06, audit protect-pdf#5): the
    // weak / fair / strong sentences under a new password. A directory root,
    // walked from its first file. Same rule: no trailing unit comments.
    path.join(ROOT, "src", "lib", "security"),
    ...Object.keys(PENDING_COPY_ROOTS).map((root) => path.join(ROOT, root)),
  ];
  const out: string[] = [
    path.join(ROOT, "src", "lib", "faq.ts"),
    path.join(ROOT, "src", "lib", "site.ts"),
    path.join(ROOT, "src", "lib", "jobs", "ai-allowance.ts"),
    // The shared social card, painted on every link to a page without its
    // own image. Outside every walked root; listed for that reason.
    path.join(ROOT, "src", "lib", "og.tsx"),
    // The logo that card and every page's header draw (2026-10-21). It holds
    // no words — its strings are SVG path data, where a decimal after three
    // coordinates reads as a sentence to the phrase-module predicate — and is
    // walked rather than recorded, as the ratchet asks of a new module.
    path.join(ROOT, "src", "lib", "brand.ts"),
    // Request Signatures' refusal of a PDF with too many pages (2026-12-23),
    // said by the process that reads it. It sits with the limits it states.
    path.join(ROOT, "src", "lib", "workers", "request-signatures", "limits.ts"),
    // Page copy that lives beside engine code, found 2026-10-09 when copy
    // reach began discovering by CONTENT (see the docblock above): option
    // tables a tool page renders, the Crop disclosure, the capability
    // summaries, the JSON-LD prose every tool page ships, and the reader
    // that turns a worker's error into the sentence a panel shows. Each is
    // listed singly — their folders hold engine code — and none carries a
    // trailing `//` comment.
    path.join(ROOT, "src", "lib", "structured-data.ts"),
    // Redact PDF's Find and Detect (2026-11-22, audit redact-pdf#4): the
    // sentence a "Find more from page N" step says, built in the module
    // Find already loads so the page's first load does not carry it.
    path.join(ROOT, "src", "lib", "pdf", "redact-find.ts"),
    // Add Page Numbers' number styles (2026-11-29, audit page-numbers#1):
    // the refusals for a number Roman numerals or letters cannot write,
    // kept beside the formatter. Walked from its first file.
    path.join(ROOT, "src", "lib", "pdf", "numerals.ts"),
    // Add Page Numbers' run across several files (2026-12-23, audit
    // page-numbers#4): how it counts, and what it says about a gap. Walked
    // from its first file.
    path.join(ROOT, "src", "lib", "batch", "page-sequence.ts"),
    // Add Watermark's one copy per name (2026-11-29, review of lane w2):
    // the refusals for too many names, or more copies than a browser holds,
    // moved out of watermark.ts so the editor's first load does not carry
    // them. Walked from its first file.
    path.join(ROOT, "src", "lib", "pdf", "watermark-recipients.ts"),
    // Flatten PDF's "Flatten to images" (2026-11-29, audit flatten-pdf#4):
    // its two refusals. New phrase code, walked from its first file.
    path.join(ROOT, "src", "lib", "pdf", "flatten-images.ts"),
    // Flatten PDF's refusal of a dynamic XFA form and its download names,
    // moved out of the engine (2026-11-29) so the page loads without it.
    path.join(ROOT, "src", "lib", "pdf", "flatten-copy.ts"),
    // What a text made into a PDF lost to an empty box (2026-12-28): the
    // note on the result. Walked from its first file.
    path.join(ROOT, "src", "lib", "pdf", "run-faces.ts"),
    // Create Fillable Forms' edits to existing fields (2026-11-29, audit
    // create-forms#6): the card's refusals. Walked from its first file.
    path.join(ROOT, "src", "lib", "pdf", "existing-fields.ts"),
    // Create Fillable Forms' per-field properties (2026-11-29, audit
    // create-forms#5): the checks' refusals. Walked from its first file.
    path.join(ROOT, "src", "lib", "pdf", "field-properties-apply.ts"),
    // Redact PDF's "Flatten only pages with boxes" (2026-11-29, review
    // finding 3): its refusal when answers can't be drawn into the pages.
    path.join(ROOT, "src", "lib", "pdf", "redact-marked.ts"),
    // Repair PDF's note for a file renamed .pdf (2026-12-06, audit
    // repair-pdf#6): what it really is and which tool turns it into a PDF.
    // New phrase code, walked from its first file.
    path.join(ROOT, "src", "lib", "uploads", "renamed-file-hint.ts"),
    // Edit PDF's refusals of a picture: over the size limit as picked or
    // once made PDF-ready, a WebP the browser cannot decode, not a PNG, JPG
    // or WebP (2026-12-06, audit edit-pdf#7). New phrase code, walked from
    // its first file.
    path.join(ROOT, "src", "lib", "pdf", "editor", "picture-reencode.ts"),
    // Edit PDF's refusals of a retyped paragraph (2026-12-26, audit
    // edit-pdf#4): off the page, or lines the editor did not show. Walked
    // from its first file.
    path.join(ROOT, "src", "lib", "pdf", "editor", "paragraph-export.ts"),
    // Edit PDF's Find fields (2026-12-26, audit edit-pdf#5): what a search
    // did, page by page, and the words of a row. Walked from its first file.
    path.join(ROOT, "src", "lib", "pdf", "editor", "found-fields.ts"),
    // PDF to JPG's and PNG's Custom DPI (2026-12-06, audit pdf-to-jpg#4):
    // the box's label and its note. Walked from its first file.
    path.join(ROOT, "src", "lib", "pdf", "raster-custom-dpi.ts"),
    // PDF to TIFF (2026-12-23): its labels, hints and result notes.
    path.join(ROOT, "src", "lib", "pdf", "pdf-to-tiff-options.ts"),
    // PDF to HTML and PDF to EPUB (2026-12-23): their hints and notes.
    path.join(ROOT, "src", "lib", "pdf", "reflow-options.ts"),
    path.join(ROOT, "src", "lib", "pdf", "form-answers.ts"),
    path.join(ROOT, "src", "lib", "pdf", "pdf-to-html.ts"),
    // Verify PDF Signatures (2026-12-23): every sentence of its report.
    path.join(ROOT, "src", "lib", "pdf", "signature-check", "copy.ts"),
    path.join(ROOT, "src", "lib", "jobs", "capabilities.ts"),
    path.join(ROOT, "src", "lib", "jobs", "ocr.ts"),
    // What the OCR language picker starts on (2026-11-07), one sentence the
    // guides and OCR PDF's page all render; ocr-start-copy.test.ts holds it
    // to the picker's hook.
    path.join(ROOT, "src", "lib", "jobs", "ocr-start-copy.ts"),
    // OCR PDF's owner password for a restricted PDF: the job route's
    // refusal while the running worker cannot use one (2026-11-17,
    // competitor-audit backlog #11).
    path.join(ROOT, "src", "lib", "jobs", "ocr-owner-password.ts"),
    // "Clean up noisy scans": the box's words in every OCR panel, and the
    // job route's refusal while the running worker cannot do it
    // (2026-12-23, audit ocr-pdf#7).
    path.join(ROOT, "src", "lib", "jobs", "ocr-clean.ts"),
    // What the OCR language picker says when a language cannot be picked.
    path.join(ROOT, "src", "lib", "jobs", "ocr-language-names.ts"),
    // The password that opens a locked PDF, typed on the PDF to Office pages
    // and Extract Tables (2026-12-23): what a wrong one says, and the job
    // route's refusal while the running worker cannot use one.
    path.join(ROOT, "src", "lib", "jobs", "pdf-open-password.ts"),
    // The password-field rule Protect, Unlock and OCR PDF's owner password
    // share (2026-11-17): its refusals, moved out of pdf-security.ts.
    path.join(ROOT, "src", "lib", "jobs", "pdf-password.ts"),
    path.join(ROOT, "src", "lib", "jobs", "pdf-security.ts"),
    // AI Data Extraction's saved schemas (2026-11-17, competitor audit
    // #16): what a refused name, save or schema file says. Walked from its
    // first file.
    path.join(ROOT, "src", "lib", "jobs", "ai-extract-schemas.ts"),
    // AI Data Extraction's option parser (2026-11-17), moved out of
    // ai-extract.ts so the panel's first load does not carry it: the
    // refusals a job and a schema file share. Walked from its first day.
    path.join(ROOT, "src", "lib", "jobs", "ai-extract-options.ts"),
    // The page-selection option's refusals (2026-11-16, Summarize page
    // ranges): what `POST /api/jobs` answers a malformed `pages` list. The
    // panel parses before upload, so a reader meets them only through a
    // client that skips it; walked from its first file all the same.
    path.join(ROOT, "src", "lib", "jobs", "page-spans-option.ts"),
    // Summarize's page-choice refusal at the route and the panel's rollback
    // warning (2026-11-16, slice 5): one module both sides import.
    path.join(ROOT, "src", "lib", "jobs", "summarize-pages.ts"),
    // The chosen-pages no-text sentence both tools' measures and engines say
    // (2026-11-16, slice 6): moved out of summarize-pages.ts so no panel
    // ships it; walked from its first file.
    path.join(ROOT, "src", "lib", "jobs", "chosen-pages-no-text.ts"),
    // Translate's page-choice refusal at the route (2026-11-16, competitor
    // audit #29 slice 6), walked from its first file.
    path.join(ROOT, "src", "lib", "jobs", "translate-pages.ts"),
    // What Translate PDF says about pages withheld because the job's
    // reservation ran out (2026-11-17): one sentence, said by the package's
    // marker and the panel's notice. Walked from its first file.
    path.join(ROOT, "src", "lib", "jobs", "translate-withheld-copy.ts"),
    // The typed page text's one author, shared by Summarize's and
    // Translate's measures (2026-11-16, slice 6): the span-limit refusal.
    path.join(ROOT, "src", "lib", "pdf", "typed-page-spans.ts"),
    // Summarize's refusals before upload (2026-11-16, slice 5): a locked,
    // unreadable or text-less PDF, and chosen pages the PDF cannot give.
    path.join(ROOT, "src", "lib", "workers", "summarize-measure.ts"),
    // Summarize's selection sentence, "This summary covers pages 3–5 of 40,
    // the pages you chose." (2026-11-16, slice 5): moved out of the
    // truncation module on review so the AI panels' shared chunk does not
    // carry it. Walked from its first file, as a new phrase module must be.
    path.join(ROOT, "src", "lib", "workers", "ai", "selection-notice.ts"),
    // The pdf.js board's page limit as the reader:'pdfjs' tool pages state it
    // (2026-11-10), beside the constant the guard enforces.
    path.join(ROOT, "src", "lib", "pdf", "pdfjs-board-limit.ts"),
    // What Merge PDF says of a file name it could not draw as it is
    // (2026-12-28, organize-2). Walked from its first file.
    path.join(ROOT, "src", "lib", "pdf", "name-runs.ts"),
    // Chat with PDF's line on how a longer file's pages are chosen
    // (2026-11-16, audit #30 slice 3), drawn by the panel only when the
    // observed worker proves `chatRetrieval`; chat-retrieval-copy.test.ts
    // holds the static copy away from it.
    path.join(ROOT, "src", "lib", "pdf", "chat-retrieval-anchor.ts"),
    // How chat's model notice says a relevance window's pages were chosen
    // (2026-11-16, audit #30 slice 3, moved out of the engine on review so
    // chat-retrieval-claims.ts can compose it into its shipped corpus).
    // Walked from its first file, as a new phrase module must be.
    path.join(
      ROOT,
      "src",
      "lib",
      "workers",
      "chat-with-pdf",
      "relevance-notice.ts",
    ),
    // The chat page-selection proof's questions and fake answer
    // (2026-11-16), walked for the reason translate-ocr-proof.ts is.
    path.join(
      ROOT,
      "src",
      "lib",
      "workers",
      "chat-with-pdf",
      "retrieval-proof-questions.ts",
    ),
    // The Summarize page-range proof (2026-11-16, slice 5): its check lines
    // and fake summary are printed by the in-image proof step.
    path.join(
      ROOT,
      "src",
      "lib",
      "workers",
      "summarize",
      "pages-capability.ts",
    ),
    // The Translate page-range proof (2026-11-16, audit #29 slice 6): its
    // check lines and the selection sentence it expects are printed by the
    // in-image proof step.
    path.join(
      ROOT,
      "src",
      "lib",
      "workers",
      "translate",
      "page-range-capability.ts",
    ),
    // The PDF to Office exports' OCR switch hints, per tool (2026-11-08,
    // audit pdf-to-excel#2), drawn by the export panel.
    path.join(ROOT, "src", "lib", "jobs", "office-export-ocr.ts"),
    // What the OCR-first step says when OCR cannot help (2026-11-08), read
    // by the PDF to Office and Extract Tables panels' job errors.
    path.join(ROOT, "src", "lib", "workers", "processor", "ocr-first.ts"),
    // OCR inside Translate PDF (2026-11-09, audit translate-pdf#3): the scan
    // check, the explainer and charge the panel shows, the static scan
    // sentence the page and guide render, and the route's refusal.
    path.join(ROOT, "src", "lib", "jobs", "translate-ocr.ts"),
    // Which languages get Translate PDF's reflowed PDF (2026-11-15, audit
    // #29 slice 2): the coverage sentence the page and guide render.
    path.join(ROOT, "src", "lib", "jobs", "translate-pdf-coverage.ts"),
    // How Translate PDF reads columns and heads the PDF's pages (2026-11-16,
    // audit #29 slice 5): the two sentences the page and guide render.
    path.join(ROOT, "src", "lib", "jobs", "translate-reading-copy.ts"),
    // The Translate OCR proof's German page and verdict lines (2026-11-09),
    // walked for the reason options-proof.ts is.
    path.join(ROOT, "src", "lib", "probes", "translate-ocr-proof.ts"),
    // The Translate probes' printed sentences (2026-11-16): the reading-order
    // page's columns and the page-map probe's three paragraphs, walked for the
    // reason options-proof.ts is. They moved out of
    // reading-order-capability.ts into ./probe-pdf in slice 4.
    path.join(ROOT, "src", "lib", "workers", "translate", "probe-pdf.ts"),
    // PDF to Word's placement probe page (2026-12-26): its printed notice,
    // walked for the reason options-proof.ts is.
    path.join(
      ROOT,
      "src",
      "lib",
      "workers",
      "pdf-office-export",
      "docx-placement-probe.ts",
    ),
    // And its reading-order probe's pages, for the same reason.
    path.join(
      ROOT,
      "src",
      "lib",
      "workers",
      "pdf-office-export",
      "reading-order-probe.ts",
    ),
    // And its drawn-tables probe's page.
    path.join(
      ROOT,
      "src",
      "lib",
      "workers",
      "pdf-office-export",
      "drawn-tables-probe.ts",
    ),
    // EPUB to PDF's anchors probe book (2026-11-29, audit wave 2
    // epub-to-pdf#2): its printed marks and filler lines, walked for the
    // reason options-proof.ts is.
    path.join(ROOT, "src", "lib", "workers", "epub", "anchor-proof.ts"),
    // Protect PDF's permission switch labels and their two "why it cannot
    // be turned off" sentences (2026-10-24), drawn by the panel and the page.
    path.join(ROOT, "src", "lib", "jobs", "pdf-permission-labels.ts"),
    // Extract Tables' "Combine tables into one sheet" label and hint
    // (2026-11-08, audit extract-tables#2), drawn by the panel and the page.
    path.join(ROOT, "src", "lib", "jobs", "extract-tables-options.ts"),
    // PDF to Excel's "One sheet per page" label and hint (2026-11-08, audit
    // pdf-to-excel#3), drawn by the panel and the page.
    path.join(ROOT, "src", "lib", "jobs", "pdf-to-excel-options.ts"),
    // The in-image options proof's verdict lines (2026-10-24): operator
    // output, walked because the record outside the walk may not grow.
    path.join(ROOT, "src", "lib", "workers", "options-proof.ts"),
    // HTML and Webpage to PDF's layout option labels and refusals
    // (2026-10-25), drawn by the panel; and the two proof modules' verdict
    // lines and fixture pages, walked for the reason options-proof.ts is.
    path.join(ROOT, "src", "lib", "jobs", "html-render-options.ts"),
    // Webpage to PDF's Capture labels and field errors (2026-11-08), drawn
    // by the panel; and the consent-tool names and hiding script the copy
    // counts and names (audit webpage-to-pdf#1). New phrase code, walked.
    path.join(ROOT, "src", "lib", "jobs", "webpage-capture-options.ts"),
    path.join(ROOT, "src", "lib", "workers", "html-render", "overlays.ts"),
    // "Hide common ads" (audit wave 2 webpage-to-pdf#1): the ad hosts the
    // copy counts and the slot script, walked for the reason overlays.ts is.
    path.join(ROOT, "src", "lib", "workers", "html-render", "ads.ts"),
    path.join(ROOT, "src", "lib", "workers", "html-render", "layout-proof.ts"),
    path.join(ROOT, "src", "lib", "workers", "ocr-languages-proof.ts"),
    // The OCR deskew proof's verdict lines and fixture words (2026-11-01),
    // walked for the reason options-proof.ts is.
    path.join(ROOT, "src", "lib", "workers", "ocr-deskew-proof.ts"),
    path.join(ROOT, "src", "lib", "workers", "ocr-clean-proof.ts"),
    path.join(ROOT, "src", "lib", "workers", "ocr-light", "light-proof.ts"),
    // The OCR rotate proof's verdict lines and fixture words (2026-11-01),
    // walked for the same reason.
    path.join(ROOT, "src", "lib", "workers", "ocr-rotate-proof.ts"),
    // The OCR redo proof's verdict lines and fixture words (2026-11-08),
    // walked for the same reason.
    path.join(ROOT, "src", "lib", "workers", "ocr-redo-proof.ts"),
    // The OCR owner-password proof's verdict lines (2026-11-17, backlog
    // #11), walked for the same reason.
    path.join(ROOT, "src", "lib", "workers", "ocr-owner-proof.ts"),
    // Compress PDF's page-orientation proof fixture (2026-11-06, audit #21),
    // walked for the same reason.
    path.join(
      ROOT,
      "src",
      "lib",
      "workers",
      "compression",
      "rotation-proof.ts",
    ),
    // The wave-3 production proofs' verdict lines (2026-11-08): Compress
    // PDF's image quality and PDF to PDF/A's level, walked for the reason
    // options-proof.ts is.
    path.join(
      ROOT,
      "src",
      "lib",
      "workers",
      "compression",
      "image-quality-proof.ts",
    ),
    path.join(ROOT, "src", "lib", "workers", "pdf-archive", "level-proof.ts"),
    // HTML to PDF's ZIP input (2026-11-14, competitor audit #26): the
    // refusals a reader meets (from the worker, and before upload in the
    // browser, in the same words) and the ZIP run's own failure lines.
    path.join(ROOT, "src", "lib", "workers", "html-render", "zip-config.ts"),
    path.join(ROOT, "src", "lib", "workers", "html-render", "zip-names.ts"),
    path.join(ROOT, "src", "lib", "workers", "html-zip-client.ts"),
    // Excel to PDF's layout labels and hints (one page per sheet,
    // orientation, fit columns to width; the .xlsx-only note)
    // (2026-11-08, audit excel-to-pdf#1), drawn by the Office panel.
    path.join(
      ROOT,
      "src",
      "lib",
      "workers",
      "office-conversion",
      "sheet-layout.ts",
    ),
    // Excel to PDF's CSV Delimiter and Character set: the select labels,
    // their choices, the hint under them and the worker's refusals
    // (2026-11-17, competitor audit #18), drawn by the Office panel.
    path.join(
      ROOT,
      "src",
      "lib",
      "workers",
      "office-conversion",
      "csv-import.ts",
    ),
    // PowerPoint to PDF's Include speaker notes and Include hidden slides:
    // the labels, their hints and the worker's refusals (2026-11-29, audit
    // wave 2 powerpoint-to-pdf#3), drawn by the Office panel.
    path.join(
      ROOT,
      "src",
      "lib",
      "workers",
      "office-conversion",
      "slide-export.ts",
    ),
    // PowerPoint to PDF's handout: the lists, their hints and why there is
    // none (2026-12-27, audit powerpoint-to-pdf#3), drawn by the same panel.
    path.join(ROOT, "src", "lib", "pdf", "deck-handout-options.ts"),
    path.join(ROOT, "src", "lib", "pdf", "deck-handout.ts"),
    // Word to PDF's PDF type list (2026-12-23, audit wave 2 word-to-pdf#7):
    // its label, the three choices and their hints, drawn by the panel and
    // the page.
    path.join(
      ROOT,
      "src",
      "lib",
      "workers",
      "office-conversion",
      "word-export.ts",
    ),
    // PDF to PDF/A's level picker: its label and each level's hint
    // (2026-11-08, audit pdf-to-pdfa#1), drawn by the panel and the page.
    path.join(ROOT, "src", "lib", "workers", "pdf-archive", "levels.ts"),
    // PDF to PDF/A's colour sentence (2026-11-08, audit pdf-to-pdfa#5),
    // drawn by the panel, the page and the guide.
    path.join(ROOT, "src", "lib", "workers", "pdf-archive", "colour.ts"),
    // PDF to PDF/A's carried-fields rules (audit wave 2 pdf-to-pdfa#3), drawn
    // by the notes block, the page, the facts and the guide.
    path.join(ROOT, "src", "lib", "workers", "pdf-archive", "docinfo-words.ts"),
    // Translate PDF's warning when Auto-detect meets a PDF already in the
    // target language (2026-11-06, audit #38), drawn by the panel.
    path.join(ROOT, "src", "lib", "jobs", "translate-script.ts"),
    // The editor's Comment (sticky note) label and the one sentence every
    // flattening description names it in (2026-11-08), drawn by the run bar,
    // Annotate PDF's footer and the Annotate and Edit PDF pages.
    path.join(ROOT, "src", "lib", "pdf", "editor", "sticky.ts"),
    // Word, Excel and PowerPoint to PDF's refusal of an .odt, .ods, .odp or
    // .rtf whose bytes are another format (2026-11-04): new phrase code, so
    // walked rather than recorded outside.
    path.join(
      ROOT,
      "src",
      "lib",
      "workers",
      "office-conversion",
      "input-content.ts",
    ),
    path.join(ROOT, "src", "lib", "pdf", "crop-disclosure.ts"),
    // Compress PDF's Grayscale sentence (2026-10-24), its own leaf so it is
    // not bundled with every runner that reads offered-kinds.
    path.join(ROOT, "src", "lib", "pdf", "compress-grayscale.ts"),
    // Compress PDF's Target size labels, hint and outcome (2026-10-31).
    path.join(ROOT, "src", "lib", "pdf", "compress-target.ts"),
    // Compress PDF's Image quality labels and hint (2026-11-08).
    path.join(ROOT, "src", "lib", "pdf", "compress-image-quality.ts"),
    // Compress PDF's batch on our secure server: its choice labels (2026-11-08).
    path.join(ROOT, "src", "lib", "pdf", "compress-batch-copy.ts"),
    // What Compress PDF's deep step keeps and loses (2026-12-23), measured.
    path.join(ROOT, "src", "lib", "pdf", "compress-deep-copy.ts"),
    // OCR PDF's choice for a digitally signed PDF (2026-12-23, ocr-pdf#8).
    path.join(ROOT, "src", "lib", "pdf", "ocr-signed-copy.ts"),
    // Compress PDF's lossless cleanup sentence and line (2026-11-08).
    path.join(ROOT, "src", "lib", "pdf", "compress-cleanup.ts"),
    // What is said of the text in Compress PDF's gray copy (2026-12-27).
    path.join(ROOT, "src", "lib", "pdf", "letters-kept-copy.ts"),
    // A picture that compressing would have lost: the panel's lines, the two
    // tools' refusal and what their pages say of the check (2026-12-27).
    path.join(ROOT, "src", "lib", "pdf", "pictures-kept-copy.ts"),
    // OCR PDF's photo-to-PDF step and its refusal (2026-11-22, ocr-pdf#2/#3).
    path.join(ROOT, "src", "lib", "pdf", "ocr-photo-pdf.ts"),
    // Split PDF's "By file size" field label (2026-11-17, audit #2): the
    // runner draws it and the Compress size guide quotes it.
    path.join(ROOT, "src", "lib", "pdf", "split-size.ts"),
    // A batch's refusal of a file past its count or byte total (2026-11-08,
    // batch plan P0b): the sentences are built from BATCH_LIMITS.
    path.join(ROOT, "src", "lib", "batch", "limits.ts"),
    // The settings batch's registration (2026-11-08, batch plan P1): the
    // archive names and the limits sentence the tool pages state.
    path.join(ROOT, "src", "lib", "batch", "tools.ts"),
    // The worker batch's words about our server (2026-11-08, batch plan
    // P3): when a file uploads, how long anything stays, the hourly jobs.
    path.join(ROOT, "src", "lib", "batch", "worker-copy.ts"),
    // Webpage to PDF's list of addresses (2026-12-23, audit
    // webpage-to-pdf#6): its labels, its account of what our server does,
    // and the joined PDF's last page.
    path.join(ROOT, "src", "lib", "batch", "webpage-copy.ts"),
    // Protect's and Unlock's batch (2026-11-09, batch plan P4): the rows a
    // file left out gets, the retry, and the tool pages' password sentence.
    path.join(ROOT, "src", "lib", "batch", "security-copy.ts"),
    // OCR PDF's batch (2026-11-09, batch plan P5): the language sentence
    // before Run, a low-confidence row, and the page's account of the batch.
    path.join(ROOT, "src", "lib", "batch", "ocr-copy.ts"),
    // JPG / PNG to PDF's Max file size (2026-10-31): labels, hint, outcome
    // lines, and the browser re-encoder's error messages.
    path.join(ROOT, "src", "lib", "pdf", "image-size-limit.ts"),
    // The decode-budget refusal (2026-11-08, hostile lane l01): what a file
    // whose compressed data unpacks past the budget is told, on every tool.
    path.join(ROOT, "src", "lib", "pdf", "decode-budget.ts"),
    // JPG / PNG to PDF's per-image Rotate button (2026-11-08, audit
    // png-to-pdf#2): its tooltip and accessible name.
    path.join(ROOT, "src", "lib", "pdf", "image-rotation.ts"),
    // Which stored resolutions Fit to image ignores (2026-11-08, audits
    // jpg-to-pdf#4 / png-to-pdf#4).
    path.join(ROOT, "src", "lib", "pdf", "image-density.ts"),
    // Small images: Keep size / Enlarge to fit (2026-11-08).
    path.join(ROOT, "src", "lib", "pdf", "image-enlarge.ts"),
    // The add-time decode refusal (2026-11-08, audit png-to-pdf#8).
    path.join(ROOT, "src", "lib", "pdf", "image-intake.ts"),
    // Sort by name and Bookmarks (2026-11-08, audit png-to-pdf#6).
    path.join(ROOT, "src", "lib", "pdf", "image-bookmarks.ts"),
    // Custom page size and margin (2026-11-08, audit jpg-to-pdf#3).
    path.join(ROOT, "src", "lib", "pdf", "image-page-custom.ts"),
    // What UTIF's require("pako") resolves to in the browser bundle
    // (2026-11-04): one error sentence, thrown only if UTIF's Deflate path
    // is ever reached.
    path.join(ROOT, "src", "lib", "pdf", "utif-pako-unused.ts"),
    path.join(ROOT, "src", "lib", "pdf", "image-reencode.ts"),
    path.join(ROOT, "src", "lib", "pdf", "raster-check.ts"),
    path.join(ROOT, "src", "lib", "pdf", "text-page-ceiling.ts"),
    path.join(ROOT, "src", "lib", "pdf", "offered-kinds.ts"),
    // The WYSIWYG editor's export refusals (2026-10-24): new phrase code,
    // so walked rather than recorded outside.
    path.join(ROOT, "src", "lib", "pdf", "editor-export.ts"),
    // Edit text and Redact's refusals (2026-10-24, Phase 2): the sentences
    // the editor shows when a run or a box cannot be rewritten.
    path.join(ROOT, "src", "lib", "pdf", "editor", "content-edit.ts"),
    path.join(ROOT, "src", "lib", "pdf", "editor", "run-styles.ts"),
    // Text that is stored as shapes (2026-12-27): why it is not opened.
    path.join(ROOT, "src", "lib", "pdf", "editor", "shaped-runs.ts"),
    // Phase 3 (2026-10-24): what a typed link address and a form field are
    // refused with.
    path.join(ROOT, "src", "lib", "pdf", "editor", "links.ts"),
    path.join(ROOT, "src", "lib", "pdf", "editor", "fields.ts"),
    // What a signed PDF's edit takes out, so it is rewritten rather than
    // appended (2026-11-08, audit sign-pdf#5 review): the labels the
    // editor's notices and the Sign and Annotate FAQs list.
    path.join(ROOT, "src", "lib", "pdf", "editor", "signed-edit.ts"),
    // Redact PDF's Find text / Detect personal data labels and the removal
    // method's refusals (2026-10-25): new phrase code, so walked.
    path.join(ROOT, "src", "lib", "pdf", "redact-categories.ts"),
    path.join(ROOT, "src", "lib", "pdf", "redact-remove.ts"),
    path.join(ROOT, "src", "lib", "pdf", "overlay.ts"),
    // The four tools of 2026-10-30 (Scan to PDF, Edit PDF Metadata, Resize
    // PDF, Multiple Pages per Sheet): their option labels and refusals are
    // new phrase code, so walked from the first commit.
    path.join(ROOT, "src", "lib", "pdf", "scan-enhance.ts"),
    path.join(ROOT, "src", "lib", "pdf", "scan-to-pdf.ts"),
    path.join(ROOT, "src", "lib", "pdf", "scan-browser.ts"),
    // Its crop and straighten (2026-12-22, audit scan-to-pdf#1): the labels
    // the editor shows and the tool page and phone guide quote.
    path.join(
      ROOT,
      "src",
      "components",
      "tools",
      "runner",
      "scan-corners-copy.ts",
    ),
    path.join(ROOT, "src", "lib", "pdf", "metadata.ts"),
    path.join(ROOT, "src", "lib", "pdf", "resize.ts"),
    path.join(ROOT, "src", "lib", "pdf", "n-up.ts"),
    // Merge PDF's "Make every page the same size" (2026-12-06, audit
    // merge-pdf#7): its size table and refusal.
    path.join(ROOT, "src", "lib", "pdf", "merge-same-size.ts"),
    // Split PDF Pages in Half (2026-11-01): its option labels, hints and refusals.
    path.join(ROOT, "src", "lib", "pdf", "split-half.ts"),
    // Remove Annotations (2026-11-10): its group labels, defaults and
    // consequence lines, and the engine's refusals.
    path.join(ROOT, "src", "lib", "pdf", "annotation-groups.ts"),
    path.join(ROOT, "src", "lib", "pdf", "remove-annotations.ts"),
    // Its kind labels, moved out of offered-kinds.ts (2026-11-10) so they
    // stop shipping in seven other tool pages' first load.
    path.join(ROOT, "src", "lib", "pdf", "annotation-kinds.ts"),
    // Edit PDF Bookmarks (2026-11-10): its labels and limits, the engine's
    // refusals, and the page-number generator's titles.
    path.join(ROOT, "src", "lib", "pdf", "bookmark-labels.ts"),
    path.join(ROOT, "src", "lib", "pdf", "bookmarks.ts"),
    path.join(ROOT, "src", "lib", "pdf", "bookmark-tree.ts"),
    // PDF Booklet Maker (2026-11-09): its option labels, the back-cover
    // reasons and its refusals. sheet-embed.ts, the page embedding it shares
    // with n-up, holds no sentence: each caller passes its own refusal.
    path.join(ROOT, "src", "lib", "pdf", "booklet.ts"),
    // PDF Viewer (2026-11-10): its labels and notes (viewer-copy.ts), the
    // search status (viewer-search.ts), the bookmark fallback title
    // (viewer-links.ts). viewer-geometry.ts and viewer.ts hold numbers and
    // pdf.js plumbing, no sentence, so they are not walked.
    path.join(ROOT, "src", "lib", "pdf", "viewer-copy.ts"),
    path.join(ROOT, "src", "lib", "pdf", "viewer-search.ts"),
    path.join(ROOT, "src", "lib", "pdf", "viewer-links.ts"),
    path.join(ROOT, "src", "lib", "workers", "read-error.ts"),
    // EPUB to PDF (2026-11-06): its refusals, its options' field errors and
    // its processor's readiness sentence.
    path.join(ROOT, "src", "lib", "workers", "epub", "engine.ts"),
    path.join(ROOT, "src", "lib", "jobs", "epub-render-options.ts"),
    path.join(ROOT, "src", "lib", "workers", "processor", "epub.ts"),
    // PDF to SVG (2026-12-27): the letters setting and its hints, the
    // engine's refusals and its processor's sentence.
    path.join(ROOT, "src", "lib", "jobs", "pdf-to-svg-options.ts"),
    path.join(ROOT, "src", "lib", "workers", "pdf-to-svg", "engine.ts"),
    path.join(ROOT, "src", "lib", "workers", "processor", "pdf-to-svg.ts"),
    // SVG to PDF (2026-12-27): the page choices, the engine's refusals and
    // its processor's sentence.
    path.join(ROOT, "src", "lib", "jobs", "svg-to-pdf-options.ts"),
    path.join(ROOT, "src", "lib", "workers", "svg-to-pdf", "engine.ts"),
    path.join(ROOT, "src", "lib", "workers", "processor", "svg-to-pdf.ts"),
    path.join(ROOT, "src", "lib", "workers", "svg-to-pdf-client.ts"),
    // No visitor reads these two (the code run in the browser's page, the
    // proof's verdict lines); the record outside the walk may not grow.
    path.join(ROOT, "src", "lib", "workers", "svg-to-pdf", "page-script.ts"),
    path.join(ROOT, "src", "lib", "workers", "svg-to-pdf", "image-proof.ts"),
    // The sentence an upload that did not reach storage ends with
    // (2026-10-29): the kind, the HTTP status and the next step. New phrase
    // code beside the upload engine, so walked, like read-error.ts.
    path.join(ROOT, "src", "lib", "workers", "slot-upload.ts"),
    // The lost-attempt error's sentences (2026-10-31). The executor discards
    // that result, but a log or a job record could carry them. Listed, as
    // the record outside the walk may not grow.
    path.join(ROOT, "src", "lib", "workers", "attempt-abort.ts"),
    // The fix a known refusal offers, and where its file goes there (WP-08):
    // the words an error's remedy line says. Beside engine code, so listed.
    path.join(ROOT, "src", "lib", "pdf", "remedies.ts"),
    // Where a hand-off came from, and the sentence the receiving tool page
    // says about it (WP-04). Listed singly, not the whole folder: the rest
    // of src/lib/handoff is storage code (addendum WP-04 #76).
    path.join(ROOT, "src", "lib", "handoff", "origin.ts"),
    // What the site keeps in a visitor's browser and for how long, rendered
    // by /privacy §5 (WP-04, addendum #76). Outside every walked root.
    path.join(ROOT, "src", "lib", "browser-storage.ts"),
    // The hand-off lifetime sentence those pages say (a leaf, so a page can
    // say it without loading the registry).
    path.join(ROOT, "src", "lib", "handoff", "lifetime.ts"),
    // What a null means in AI Extract's answer, and the sentences the panel,
    // the page and the download each say about one. Engine-adjacent, so
    // listed singly, like the modules above.
    path.join(ROOT, "src", "lib", "jobs", "ai-extract-null-meaning.ts"),
    // Split PDF's by-size, merged-ranges and by-bookmarks engines
    // (2026-10-24): their refusals are the sentences the split runner shows.
    // A new module beside engine code, so walked, as the ratchet asks.
    path.join(ROOT, "src", "lib", "pdf", "split-modes.ts"),
    // Merge PDF's page-order labels and Alternate pages' refusals
    // (2026-10-30): the words the merge runner shows. Beside engine code,
    // so listed singly, as the ratchet asks of a new module.
    path.join(ROOT, "src", "lib", "pdf", "merge-order.ts"),
    path.join(ROOT, "src", "lib", "pdf", "merge-alternate.ts"),
    // Merge PDF's Arrange pages engine (2026-11-17): its refusal of a file
    // with no pages is a sentence the merge runner shows. Beside engine
    // code, so listed singly, as the ratchet asks of a new module.
    path.join(ROOT, "src", "lib", "pdf", "merge-pages.ts"),
    // JPG / PNG to PDF's WebP, GIF and BMP decoder (2026-10-30): its
    // refusals are the sentences the image runners show.
    path.join(ROOT, "src", "lib", "pdf", "image-transcode.ts"),
    // Its TIFF reader (2026-11-04): the refusals that name a page are the
    // sentences the image runners show; the leaf holds the limits they state.
    path.join(ROOT, "src", "lib", "pdf", "tiff.ts"),
    path.join(ROOT, "src", "lib", "pdf", "tiff-limits.ts"),
    // The engine's refusal copy (encrypted, unreadable), and the raster
    // presets' wording the catalogue quotes — moved out of engine.ts and
    // pdf-to-image.ts on 2026-10-29 so tool pages stop loading those modules
    // up front. New modules, so walked, as the ratchet asks.
    path.join(ROOT, "src", "lib", "pdf", "engine-errors.ts"),
    path.join(ROOT, "src", "lib", "pdf", "raster-format.ts"),
    // The page-tree check every loader makes (2026-11-08): its refusal names
    // the page pdf-lib could not read. New module, so walked.
    path.join(ROOT, "src", "lib", "pdf", "page-tree.ts"),
    // pdf.js's missing bounds (2026-11-08, hostile lane l07): what a file
    // that expands too far, or nests its page content too deeply, is told.
    path.join(ROOT, "src", "lib", "pdf", "pdfjs-guard.ts"),
    // A character map or a decoder that did not arrive (2026-12-23): the one
    // sentence every tool that reads a PDF with pdf.js shows for it.
    path.join(ROOT, "src", "lib", "pdf", "part-missing.ts"),
    // Auto-crop's words for pages it keeps whole (2026-11-14): moved here
    // from crop-runner.tsx so they ride Auto-crop's lazy chunk. Walked, as
    // the ratchet asks; no trailing comments in it.
    path.join(ROOT, "src", "lib", "pdf", "auto-crop-render.ts"),
    // Translate PDF's reflowed PDF (2026-11-15, competitor audit #29 slice
    // 1): the gap notices the ZIP and the PDF both say (moved out of
    // engine.ts), the note and section headings printed on the PDF, and the
    // language proof's probe text. New modules, so walked.
    path.join(ROOT, "src", "lib", "workers", "translate", "assembly.ts"),
    path.join(ROOT, "src", "lib", "workers", "translate", "typeset.ts"),
    path.join(ROOT, "src", "lib", "workers", "translate", "pdf-capability.ts"),
  ];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.tsx?$/.test(entry.name) && !entry.name.includes(".test."))
        out.push(full);
    }
  };
  for (const dir of roots) {
    // Only a PENDING root may be absent; any other missing root throws here,
    // so a renamed folder cannot quietly empty the walk.
    const pending = Object.keys(PENDING_COPY_ROOTS).some(
      (root) => path.join(ROOT, root) === dir,
    );
    if (pending && !existsSync(dir)) continue;
    if (statSync(dir).isDirectory()) walk(dir);
  }
  return out.filter((file) => {
    try {
      return statSync(file).isFile();
    } catch {
      return false;
    }
  });
}

/**
 * Source with comments removed. These guards scan prose, and a docblock
 * explaining the defect a guard exists to prevent will contain the very
 * phrase it forbids — flagging those is a false positive, and a guard that
 * cries wolf is a guard the next person weakens. Only what a user can read
 * counts.
 *
 * `^\s*` IS LOAD-BEARING and stays: only full-line `//` comments are stripped,
 * so a TRAILING `// 100 MB` survives into the scan and reads as a claim. That
 * is a false positive, which errs toward over-reporting; dropping the anchor
 * would strip from the first `//` to end of line and silently eat the rest of
 * any line containing a URL, which errs toward a blind guard. Measured
 * 2026-08-11 on `src/lib/jobs/types.ts`, whose two trailing unit comments are
 * the reason that directory is not walked wholesale.
 */
export function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, "");
}

/**
 * Flatten source so a MULTI-WORD phrase can be searched for without the search
 * depending on where the formatter happened to break the line.
 *
 * **A line-based or literal phrase search has a hole at every wrap point**, and
 * this is the material where the holes matter: prose is reflowed to a column, and
 * long strings are split across lines by convention. Both were demonstrated on
 * 2026-08-11:
 *
 *  - The owner's `grep "circuit breaker"` returned two hits where there were
 *    three. In `ratelimit/policy.ts` the phrase straddled a wrap — `circuit` ended
 *    one line and `breaker` began the next — so a line-based search could not
 *    match it. Two hits was never "two copies"; it was "the copies where the
 *    phrase happens not to straddle a break".
 *  - The same hole was then found in OUR OWN guard. `ai-allowance-copy.test.ts`
 *    scans for `shared across everyone using pdf.xyz`; writing that sentence as
 *    `"…shared across everyone " + "using pdf.xyz…"` — ordinary, prettier-produced
 *    formatting — walked straight past it. Reproduced: the split literal in a
 *    walked file left the stale-claim assertion green.
 *
 * THREE EVASIONS, and they are genuinely different — the third was found by a
 * control that caught the author reproducing the wrong one:
 *
 *  1. **A real line break in the source.** A wrapped comment, or a template
 *     literal spanning lines. Closed by collapsing whitespace runs.
 *  2. **A concatenation join** — `"a " + "b"`, which prettier writes for you at
 *     80 columns. Closed by removing the join.
 *  3. **An ESCAPED break inside a string literal** — `"does\n  not resend"`. On
 *     disk that is a backslash and an `n`, not whitespace, so rule 1 cannot see
 *     it. Closed by treating `\n`/`\r`/`\t` escapes as spaces. This is the one
 *     the author's own reproduction actually used while believing it was case 1,
 *     which is why the control asserts the un-flattened miss as well as the
 *     flattened catch: without pinning the "before", a fix can appear to work on
 *     a mechanism it never touched.
 *
 * What is left is what a READER sees, which is the thing the guard is about.
 *
 * NOT CLOSED: a phrase broken by interpolation — `` `does not ${verb} the
 * document` `` — still passes every guard, because after flattening the source
 * still reads `does not ${verb} the document`. Closing it means evaluating
 * template expressions, which is a different instrument from a text scan, and
 * nothing in this codebase builds a user-facing claim out of runtime parts
 * today. Recorded as a known bound rather than left to be discovered.
 */
export function flattenForPhraseSearch(source: string): string {
  return source
    .replace(/(["'`])\s*\+\s*\1/g, "")
    .replace(/\\[nrt]/g, " ")
    .replace(/\s+/g, " ");
}

/**
 * Every `.ts`/`.tsx` non-test source under `src/lib` — the search space for
 * "where did this constant go", not a guard surface of its own.
 */
export function libSourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.tsx?$/.test(entry.name) && !entry.name.includes(".test."))
        out.push(full);
    }
  };
  walk(path.join(ROOT, "src", "lib"));
  return out;
}

/**
 * Does this source DEFINE an allowance sentence, as opposed to re-exporting
 * one?
 *
 * The distinction is the whole point. `ratelimit/response.ts` and
 * `workers/ai-tool-availability.ts` both surface the sentence to users, but
 * neither holds the words — they re-export (`export { X }`) or alias
 * (`export const Y = X`). Only an initialiser that OPENS A STRING is a place
 * the words can go stale, and only that place has to be inside the copy walk.
 * Exercised in both directions by `copy-surface.test.ts`.
 */
export function definesAllowanceCopy(source: string): boolean {
  return /export\s+const\s+\w*ALLOWANCE\w*\s*(?::[^=]+)?=\s*[`"']/.test(source);
}

/** The operator docs: top-level `docs/*.md` — the docs-integrity surface. */
export function operatorDocs(): string[] {
  const dir = path.join(ROOT, "docs");
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => path.join(dir, entry.name));
}

/**
 * The tool-page content files — DERIVED from what the page consumes, not from
 * a directory listing: every `./<slug>` module `src/lib/tools/content/index.ts`
 * imports, keyed by slug. A file in that directory nobody imports is not on
 * any page (and `content.test.ts` fails it); an import is on a page by
 * construction, because the page reads the index through `page-copy.ts`.
 *
 * The honesty guards walk `src/lib/tools` recursively, so these files were in
 * their corpus the day they landed. This is how each guard PROVES it, rather
 * than trusting a recursive walk nobody asserted: a guard that asserts it
 * reads every entry of this map cannot quietly lose a content file to a
 * narrowed root, a renamed directory, or a list.
 */
export function toolContentFiles(): Map<string, string> {
  const dir = path.join(ROOT, "src", "lib", "tools", "content");
  const index = readFileSync(path.join(dir, "index.ts"), "utf8");
  const out = new Map<string, string>();
  for (const match of index.matchAll(/^import \w+ from "\.\/([^"]+)";$/gm)) {
    out.set(match[1]!, path.join(dir, `${match[1]!}.ts`));
  }
  return out;
}
