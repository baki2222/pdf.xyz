import type { ToolContent } from "./types";
import { MAX_PDF_BYTES } from "@/lib/pdf/files";
import { DEFAULT_RETENTION } from "@/lib/jobs/types";
import {
  MERGE_MODE_LABEL,
  MERGE_SORTS,
  MERGE_SORT_LABEL,
} from "@/lib/pdf/merge-order";

/** The Sort buttons, in the order and words the runner draws them. */
const SORT_LABELS = new Intl.ListFormat("en", { type: "disjunction" }).format(
  MERGE_SORTS.map((sort) => MERGE_SORT_LABEL[sort]),
);

/** The third Page order button, as the runner labels it. */
const ARRANGE = MERGE_MODE_LABEL.pages;

/**
 * The size the merge runner refuses above. `MergeRunner.addFiles` calls
 * `partitionPdfFiles(files)` with its default budget, which is MAX_PDF_BYTES
 * (and RUNNER_FILE_CEILINGS.merge is the same constant) — so this is the gate's
 * own number, not a copy of it.
 */
const maxMb = Math.round(MAX_PDF_BYTES / (1024 * 1024));

/**
 * Unlock PDF is a secure-worker tool, so the one FAQ that sends a reader there
 * states the worker's retention from the constant that governs it.
 */
const linkMinutes = DEFAULT_RETENTION.outputTtlMinutes;

/*
 * What a merge keeps and drops was checked against the real engine
 * (`mergePdfs` in src/lib/pdf/engine.ts) on 2026-09-27, not assumed: a source
 * with a title, author, one outline item, a text field and a URI link, plus a
 * rotated landscape page, merged with a second file. Output: page sizes and
 * the 90° rotation kept; the Link annotation and the field's Widget kept on
 * the page; no /Outlines, no /AcroForm (0 form fields), no title or author.
 * SUPERSEDED 2026-10-06 (kept as history): the page assembler (page-copy.ts, merge
 *    state) now publishes EVERY source's form in one /AcroForm, renaming a
 *    root field an earlier file already uses (`name_2`), and writes every
 *    source's bookmarks one file after another; title, author, page labels
 *    and /Lang are still not carried. Probed through mergePdfs on
 *    makeStructuredPdf(3) twice: 2 outline items, fields customer.name and
 *    customer_2.name, no title. tool-page-substance.test.ts holds the page;
 * A file whose trailer carries /Encrypt is refused by `getPageCount` with
 * "This PDF is password-protected. Unlock it first, then try again."
 *
 * Re-checked independently the same day by the review pass: a real
 * owner-password-only file (pypdf, RC4-128, empty user password, opens
 * without a prompt) was refused by `getPageCount` with that same message, and
 * an embedded image stream's bytes and /Filter were identical before and after
 * `mergePdfs` — the "not re-encoded" FAQ rests on that. The merged file was
 * SMALLER than its inputs (pdf-lib drops unreferenced objects and packs object
 * streams), so the copy must not say the file is left the same size.
 * Unlock PDF rejects an empty password (parseUnlockPdfOptions), so a
 * permissions-only file needs its owner password there. That qpdf's
 * `--decrypt` accepts the owner password is qpdf's documented behaviour; no
 * pdf.xyz test runs an owner-only file through runUnlock.
 *
 * Third pass, 2026-09-27, through the real `mergePdfs`/`getPageCount`: all of
 * the above reproduced (DCTDecode image stream: same length, same /Filter,
 * same content hash). It also found that Compress PDF's lossless pass
 * (`optimizeLossless` in src/lib/pdf/analyze.ts, a pdf-lib re-save with object
 * streams) gains nothing on a merge output — 2,512 bytes in, 2,516 out —
 * because `mergePdfs` already saves the same way. So the size FAQ must not
 * offer that pass as the remedy for a large merge; only the deep, uploading
 * step can shrink images. Removing a row drops that file's bytes from state
 * (`removeAt`), so memory is freed by remove as well as by "Start over".
 *
 * ADDED 2026-10-25 (merge-contents.ts; merge-contents-split-text.test.ts
 * reads the merged file back): "Add a contents page" puts pages in FRONT of
 * the merged pages, headed "Contents", one line per file — its name without
 * the extension, dot leaders, and the merged file's page number it starts
 * on (contents pages counted) — and each line is a Link whose /Dest is that
 * page. It follows the list order and each file's Pages selection; bookmarks
 * point at page objects, so they still open the right page. A long list runs
 * onto more contents pages. A name in another script is drawn in a
 * downloaded face. CHANGED 2026-12-28 (name-runs.ts; merge-names.test.ts
 * reads the saved file back): each name is drawn in its own font, or fonts;
 * a letter no shipped face has is "?", an emoji is left out, and the result
 * names every file this happened to. Until then one such name turned all of
 * them into "?" and nothing said so.
 *
 * ADDED 2026-10-30 (merge-alternate.ts; merge-alternate.test.ts reads page
 * order back from the saved file, page-copy.test.ts holds it to carry what
 * mergePdfs carries): Page order "Alternate pages" interleaves one page per
 * file in turn, the longer file's leftovers appended in order, with a
 * per-file Reverse applied after its Pages selection. The runner does not
 * offer file bookmarks or a contents page in this mode (a file has no single
 * first page); source bookmarks point at page objects and still resolve.
 * One after another stays the default and is the merge it always was.
 *
 * ADDED 2026-11-07 (audit merge-pdf#3; merge-split-options.test.ts reads the
 * widths back, merge-runner.test.tsx drives the checkbox to the download):
 * "Add a blank page after files with an odd page count" adds, after each file
 * whose selected page count is odd except the last, one blank page the size
 * of that file's last page. It is added after the pages are assembled, so
 * file bookmarks and contents lines still open each file's first page, and
 * the contents numbers count the blanks. Not offered with Alternate pages.
 *
 * ADDED 2026-11-07 (audit merge-pdf#6; merge-filename.ts, read back through
 * pdf.js in merge-contents-split-text.test.ts and from the download in
 * merge-runner.test.tsx): "Print each file's name at the foot of its pages"
 * draws each file's name without its extension, 8 pt (down to 6 pt, then cut
 * with "…" when too wide), at the bottom left of each page that file gives,
 * as a reader sees the page. Blank pads and contents pages carry none. Not
 * offered with Alternate pages.
 *
 * ADDED 2026-11-07 (audit merge-pdf#7; merge-order.ts, held in
 * merge-split-options.test.ts and from the download in merge-runner.test.tsx):
 * Sort "Oldest first" / "Newest first" order by File.lastModified, ties in
 * the order added. CHANGED 2026-12-06 (history kept): this said the
 * finding's other half, one page size for the whole merge, was not offered
 * and Resize PDF did it after. It is now the opt-in "Make every page the
 * same size" (merge-same-size.ts, Resize PDF's "Scale content to fit" run
 * on the merged file; every page's MediaBox read back from the saved file
 * in merge-same-size.test.ts and from the download in e2e/merge-tool.spec).
 *
 * ADDED 2026-11-17 (audit backlog #9; merge-pages.ts, read back page by page
 * from the saved file by merge-pages.test.ts, and from the download by
 * merge-runner.test.tsx; claims-vs-capability.test.ts holds the copy to
 * both): Page order "Arrange pages" shows every page of every file in one
 * grid. A page can be dragged anywhere, even between pages of another file
 * (or moved with its buttons, or from the keyboard), turned left or right,
 * or left out; the merged PDF follows the grid. A file keeps at least one
 * page. The Pages boxes still say which pages of each file go in, never
 * their order. File names at the foot work in every arrangement; a bookmark
 * for each file, a contents page and blank pages after odd files are offered
 * only while each file's pages sit together. Duplicating a page or adding a
 * blank one is not offered: Organize Pages does that after merging.
 *
 * ADDED 2026-11-29 (audit merge-pdf#4; runner/merge-inputs.ts, runner/merge-images.ts,
 * read back by merge-images.test.ts and from the download by
 * e2e/merge-images.spec.ts): JPG and PNG photos join the list beside PDFs.
 * Each becomes a one-page PDF in the browser through Image to PDF's engine
 * (imagesToPdf, "Fit to image", no margin), so the page is the photo's own
 * size, the image is embedded as it is (camera and location details removed
 * from a JPEG), and the row then behaves like any PDF's. The list's one
 * ceiling stays MAX_PDF_BYTES for every file; turning a photo into a page
 * also meets Image to PDF's lower per-image limit (validateImagePdfInputs),
 * which refuses a larger photo by name, stating the figure. The page says a
 * photo has a lower limit, and that the refusal gives it, without a second
 * figure, since a page states one ceiling (file-ceilings.ts). It used to
 * point at "Image to PDF's lower per-image limit", another tool's limit
 * the reader would have to look up (review of lane w1, finding 5). Other
 * image formats (WebP, GIF, BMP, TIFF, HEIC) are refused here, by name.
 */
const content: ToolContent = {
  slug: "merge-pdf",

  seoTitle: "Merge PDF Files Online — Combine in Your Browser",

  metaDescription:
    "Combine two or more PDFs into one file in the order you choose. Drag rows or use the arrow buttons, then merge in your browser. Your files are not uploaded.",

  intro: [
    `Merge PDF joins documents end to end: the pages of the first file in your list, then the pages of the next, down to the bottom. Set Page order to Alternate pages and it takes one page from each file in turn instead, for a double-sided scan saved as two files. Choose ${ARRANGE} to see every page of every file in one grid instead: drag a page anywhere, even between pages of another file, turn it, or leave it out. By default every page of every file goes in; type a range such as 1-3, 5 in a file's Pages box to take only those pages, which keep their own order. Each row gives the file's page count and size next to a thumbnail of its first page (a plain file icon stands in if that page can't be drawn), and a running total of files and pages heads the list, so you know how long the result will be before you merge. JPG and PNG photos can go in the list too, such as a photographed certificate after a CV: each becomes one page, the size of the photo, at its place in the order. It all happens online in your browser: the files you add are read on your device, not uploaded to pdf.xyz.`,
    "Pages are copied with their content, dimensions and rotation intact, so a landscape spreadsheet printout stays landscape next to portrait letters. To give the whole file one size instead, tick “Make every page the same size” and pick a paper size: every page becomes that size, upright, with its content scaled to fit and centred. Links to web addresses on a page still point where they did. Each file's bookmarks follow one another in the merged bookmarks panel (a bookmark to a page you left out is dropped), and ticking “Add a bookmark for each file” also writes one bookmark per file, named after it and opening its first page, with that file's own bookmarks beneath it. Form fields stay fillable with what was typed in them; when two files use the same field name, the later one is renamed so their answers stay separate. The title and author, page labels and language each describe one file, so none of them is copied into the merged PDF.",
    `Each file can be up to ${maxMb} MB. A photo has a lower limit: one that is too big is turned away by name, and the message gives that limit. The merge button stays disabled until at least two files are in the list. The tool sets no count limit of its own, but every file you add is held in your browser's memory until you remove its row, press “Start over” or leave the page, so the practical ceiling is your device's memory. If one file in a batch is password-protected, only that file is refused, by name, and the others remain in the list.`,
  ],

  useCases: [
    {
      title: "One attachment for an application portal",
      body: "Job and university portals often accept just one file. Stack the cover letter, CV, transcripts and certificates in the order a reviewer should read them and submit a single PDF.",
    },
    {
      title: "Scans that came out one page per file",
      body: "Phone scanner apps often save each capture as its own PDF. Add them all at once, confirm the order from the thumbnails, and get one multi-page document back.",
    },
    {
      title: "A year of statements for your accountant",
      body: "Monthly bank statements, invoices or payslips become one file in date order. The file count and page total above the list make a missing month easy to spot before you merge.",
    },
    {
      title: "A report with its appendices attached",
      body: "Put the main report first and the exhibits after it. An A4 memo, a letter-size form and a landscape chart each keep their own page size in the result, or all become one size if you tick “Make every page the same size”.",
    },
  ],

  steps: [
    {
      title: "Add your PDFs and photos",
      body: "Drop files onto the box, or click browse and select several at once. Each readable file becomes a row, and a JPG or PNG photo becomes a one-page row of its own; any file that fails is listed under “couldn't be added” with the reason.",
    },
    {
      title: "Put them in order",
      body: `Drag a row, or press its up and down arrow buttons, which also work from the keyboard, or sort the whole list by ${SORT_LABELS}. ${MERGE_SORT_LABEL["modified-asc"]} and ${MERGE_SORT_LABEL["modified-desc"]} use each file's last-modified date, for scans whose names carry none. The top row supplies the opening pages; the X button removes a file. Page order stays at One after another unless you pick Alternate pages or ${ARRANGE}.`,
    },
    {
      title: "Pick pages and bookmarks (optional)",
      body: "Leave a file's Pages box empty to take all of it, or type pages such as 1-3, 5 to take only those. Tick “Add a bookmark for each file” for a bookmark per file in the result, “Add a contents page” for a first page that lists every file with the page it starts on, “Add a blank page after files with an odd page count” if you will print the result double-sided, so every file starts on the front of a sheet, “Print each file's name at the foot of its pages” to mark every printed page with the file it came from, and “Make every page the same size” to give every page one paper size, content scaled to fit.",
    },
    {
      title: "Add anything you missed",
      body: "The “Add more PDFs or photos” area under the list accepts extra files by drop or click, and each one lands at the bottom, ready to be moved.",
    },
    {
      title: "Merge and download",
      body: "Press the Merge button, whose label counts your files, then “Download merged PDF”. The download is named after whichever PDF is at the top, so march-report.pdf there gives march-report-merged.pdf, and “Start over” clears the list for a new batch.",
    },
  ],

  faqs: [
    {
      q: "Why was one of my PDFs refused?",
      a: "A warning box lists each file that couldn't be added and why: not a PDF, JPG or PNG, empty, over the size limit, unreadable, or locked. A file that needs a password to open is called password-protected. A file that opens without a password but carries its author's restrictions is named as restricted and refused too: the merged PDF is a new file that can't carry its author's encryption, so merging it would drop those restrictions, and only the owner (permissions) password that set them can lift them. Type that password in the Owner password field under the file's name and the file joins the merge; it is checked in your browser and never uploaded. Accepted files stay in the list while you fix the one that failed.",
    },
    {
      q: "How do I merge a PDF that has a password?",
      a: `Type its owner password in the Owner password field under the refused file, or, if its author set no restrictions, the password that opens it. The file then joins the merge, the password is checked in your browser and never uploaded, and the merged PDF has no password or restrictions. The password that only opens a file is not enough if its author restricted it, because the merged PDF would drop those restrictions. Or remove the protection first, then add the unlocked copy: Unlock PDF strips it when you supply a password it accepts: the one that opens the file or, for a PDF that opens without one yet blocks printing or editing, the owner password; an empty password field is not accepted. Unlike Merge, Unlock does not run in your browser. Unlock PDF uploads the locked PDF over TLS to pdf.xyz's secure server, which deletes that input when the job finishes; the link to the unlocked copy expires after ${linkMinutes} minutes, and a daily storage rule then erases our server's stored copy. If your own PDF app can save an unprotected copy, that keeps the file on your device.`,
    },
    {
      q: "Can I merge only some pages of a file, or reorder single pages?",
      a: `Yes to both. Type the pages you want in that file's Pages box, such as 1-3, 5 or 10-, and only those are merged; an empty box takes every page, and the page total above the list counts your selection. Pages chosen in the box keep the file's own order, so typing 5, 1 still gives page 1 before page 5. To put single pages in any order, mixing files, choose ${ARRANGE} under Page order: drag a page, or use its move buttons, which also work from the keyboard; you can turn a page or leave it out there too. To duplicate pages or add blank ones, open the merged file in Organize Pages.`,
    },
    {
      q: "How do I combine a double-sided scan saved as two files?",
      a: "Add the file of front sides first and the file of back sides second, then set Page order to Alternate pages. The merged PDF takes one page from each file in turn: front 1, back 1, front 2, back 2, and so on; if one file is longer, its extra pages go at the end in their own order. Most scanners feed a stack of backs last sheet first, so tick Reverse page order on the backs file to turn its pages round before they are paired. Each file's Pages box still works, and is applied before the reversal. A bookmark for each file and a contents page are not offered in this mode, because a file's pages are spread through the result; bookmarks already in your files still open the right pages.",
    },
    {
      q: "Can the merged PDF start with a table of contents?",
      a: "Yes: tick “Add a contents page”. The merged PDF then opens with a page headed Contents that lists each file by name, without its .pdf ending, with the page it starts on, and clicking a line jumps to that page. The page numbers count the contents page itself, so they match what your PDF reader shows, and they follow the order of the list and the pages you picked for each file. A long list continues onto more contents pages. A name in another script is drawn with a matching font. We have no font for some letters, such as Arabic ones: each of those is printed as a question mark, emoji are left out, and the result says which names this happened to. Bookmarks still open the right pages.",
    },
    {
      q: "Will merging change the quality or size of my pages?",
      a: "Text, fonts and images are copied as they are, not re-encoded, so nothing gets blurrier. Each page keeps its own dimensions unless you tick “Make every page the same size”, which makes every page the paper size you pick and scales its content to fit, keeping its proportions. Images are not downsampled either, so a merge of large scans stays large. If the result is too big to email, Compress PDF's in-browser lossless pass will find almost nothing left to remove, since the merge already packs the file the same way. The step that can shrink scans is Compress PDF's optional deep image compression, which uploads the merged file to pdf.xyz's secure server.",
    },
  ],

  relatedGuides: ["how-to-merge-pdf-files", "how-to-split-a-pdf"],
};

export default content;
