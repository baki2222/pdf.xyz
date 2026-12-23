import type { ToolContent } from "./types";
import { RUNNER_FILE_CEILINGS } from "@/lib/tools/file-ceilings";
import {
  PAGE_NUMBER_BATCH_RESTARTS,
  SETTINGS_BATCH_TOOLS,
  batchLimitsSentence,
} from "@/lib/batch/tools";
import { PAGE_NUMBER_BATCH_CONTINUES } from "@/lib/batch/page-sequence";
import { toolFacts } from "@/lib/tools/tool-facts";
import {
  BATES_MAX_DIGITS,
  batesFormat,
  DEFAULT_BATES_DIGITS,
  DEFAULT_PAGE_NUMBER_FORMAT,
  numberedOutputName,
  numberingPlan,
  PAGE_NUMBER_MARGINS,
  NUMERALS,
  PAGE_NUMBER_TOKENS,
  previewPageNumber,
} from "@/lib/pdf/page-numbers";
import {
  STAMP_FONT_FAMILIES,
  STAMP_FONT_LABELS,
  STAMP_POSITIONS,
} from "@/lib/pdf/stamp";
import { SUPPORTED_SCRIPTS, UNSUPPORTED_SCRIPTS } from "@/lib/pdf/font-packs";
import { formatNumeral, NUMERAL_MAX } from "@/lib/pdf/numerals";

/**
 * Every figure and list on this page is read from the code that enforces it:
 *
 *  - The size cap is the "page-numbers" runner's own gate (`useSinglePdf` ->
 *    `validatePdfFile` -> MAX_PDF_BYTES), read through RUNNER_FILE_CEILINGS and
 *    rounded the way `toolFileCeilingMb` rounds it.
 *  - The default template is DEFAULT_PAGE_NUMBER_FORMAT, the value the engine
 *    and the runner's first render both start from.
 *  - The number of placement cells is STAMP_POSITIONS.length, the list the
 *    runner's PositionPicker maps over.
 *  - The scripts named are SUPPORTED_SCRIPTS, the list `embedStampFont` can
 *    draw; the right-to-left names are the UNSUPPORTED_SCRIPTS rows whose
 *    stated reason is direction, so a new RTL face (or a dropped one) moves
 *    this sentence with it.
 *
 *  - The preset labels are read from the "Formats" entry of `toolFacts`, the
 *    one string `page-numbers-formats.test.ts` pins, as a set, to the runner's
 *    FORMAT_PRESETS. FORMAT_PRESETS itself lives in a "use client" module and
 *    cannot be imported into server-rendered copy as a value, so the chain is
 *    FORMAT_PRESETS -> (test) -> fact -> (this file). The fact spells the
 *    last one with en dashes; they are normalised to the hyphens the button
 *    shows. Fewer than two extracted labels throws: a regex that stopped
 *    matching must not quietly print an empty list.
 *  - The example output name is `numberedOutputName` applied to a sample name,
 *    and the {total} example is `previewPageNumber` over the default template.
 *
 * Control labels ("Start on page", "First number", "Font size", "Add page
 * numbers", "Download numbered PDF", "Back to adjust", "Start over", "Bottom
 * center") are quoted from `page-numbers-runner.tsx`, `runner-kit.tsx` and
 * `stamp-controls.tsx`. Back to adjust clears the result and nothing else
 * (`onAdjust` = the run's `reset`), so the options and the file survive it;
 * until it existed this step said a changed setting meant picking the
 * original again (unbacked-claims rule 6 holds that sentence).
 * The presets are never counted in prose: a spelled count ("Three numbering
 * formats") is the defect `page-numbers-formats.test.ts` exists for.
 *
 * Checked with a real job on 2026-09-27 (tsx, pdf-lib 1.17.1, scratch script
 * calling `addPageNumbers`, content streams inflated and read back): a 10-page
 * fixture with an outline, a URI link annotation, a filled text field and a
 * /Rotate 90 page kept all four; Title and Author survived while Producer and
 * Creator came back as "pdf.xyz" (stampProducer). With Start on page 3 and
 * First number 1 the drawn labels were exactly "Page 1 of 8" .. "Page 8 of 8"
 * and pages 1-2 carried none. "X-{n}" from 7 drew "X-7" .. "X-16" (no zero
 * padding). A Hebrew label was refused naming its characters; a Bengali +
 * Korean label was refused naming both scripts. Re-run independently the same
 * day with the same results; note the read-back must use
 * `PDFDocument.load(bytes, { updateMetadata: false })`, or pdf-lib rewrites
 * Producer to "pdf-lib" on the READER's side and the check reports a defect
 * the file does not have.
 *
 * NOT tested: the digital-signature sentence. It follows from `doc.save()`
 * writing every object out afresh around new page content, so the bytes a
 * signature's ByteRange covered no longer exist; no signed fixture was run.
 *
 * relatedGuides is empty on purpose: no guide in `src/lib/guides/catalog.ts`
 * mentions page numbers, and the merge guide only shares a use case.
 *
 * 2026-10-24 (feat/stamp-options): the "fixed margin", the one ink and the
 * one face above are SUPERSEDED, history kept. The runner adds Margin
 * (PAGE_NUMBER_MARGINS, read below for the figures), and under "Pages, font
 * and color": Leave the cover unnumbered (`skipCover`: counted, not
 * stamped), Facing pages (left and right swapped on even pages of the file),
 * Skip last pages (`skipLast`: not stamped and not counted, so {total} stays
 * the last number printed), Font (Helvetica, Times, Courier) and Color. Each
 * is read back from the saved file by `src/lib/pdf/stamp-options.test.ts`,
 * and the skipped-tail example below is `numberingPlan`, the arithmetic the
 * engine and the runner's preview share. With Courier picked, a label in
 * another script may be set in the shipped monospace face rather than Noto,
 * so the intro says "a matching typeface", not "Noto".
 *
 * 2026-10-30 (feat/tool-options-wave2): "(no zero padding)" above is
 * SUPERSEDED, history kept. `{n:W}` / `{total:W}` pad to W digits (1 to
 * BATES_MAX_DIGITS), and the runner's Numbering style "Bates number" builds
 * `batesFormat(Prefix, Digits)`. The Bates FAQ said fixed-width numbers were
 * "not available" until then; `bates-numbering.test.ts` reads ACME-000001..
 * back from the saved file with pdf.js and holds this FAQ and the Bates fact
 * to `batesExample`, which is the engine's own preview of that template.
 */
const positionCount = STAMP_POSITIONS.length;
/** The tokens the engine fills, as a reader types them; the rest are refused. */
const tokenList = listOf(PAGE_NUMBER_TOKENS.map((token) => `{${token}}`));

/** {pagecount}'s example, from the engine's own filler: page 3 of 12. */
const pageCountLabel = previewPageNumber(
  "Page {n} of {pagecount}",
  3,
  10,
  "arabic",
  12,
);
const ceilingMb = Math.round(
  RUNNER_FILE_CEILINGS["page-numbers"] / (1024 * 1024),
);

/** "a, b and c" — the list is derived, so its grammar has to be too. */
function listOf(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

const scripts = listOf(SUPPORTED_SCRIPTS);
const rtlScripts = listOf(
  UNSUPPORTED_SCRIPTS.filter((entry) =>
    entry.reason.includes("right to left"),
  ).map((entry) => entry.name),
);
const rtlSentence = rtlScripts
  ? ` ${rtlScripts} labels are refused, because they would be laid out left to right and read backwards.`
  : "";

/** Preset labels, as the buttons show them, via the test-pinned facts line. */
const formatsFact =
  toolFacts("page-numbers").find((fact) => fact.label === "Formats")?.value ??
  "";
const presets = [...formatsFact.matchAll(/[“"]([^“”"]+)[”"]/g)].map((m) =>
  m[1]!.replace(/[–—]/g, "-"),
);
if (presets.length < 2) {
  throw new Error(
    `page-numbers content read ${presets.length} preset labels from the Formats fact; the fact or its quoting changed`,
  );
}
const presetList = `${presets.slice(0, -1).join(", ")} or ${presets[presets.length - 1]}`;

const fontNames = listOf(
  STAMP_FONT_FAMILIES.map((family) => STAMP_FONT_LABELS[family]),
);
const marginFigures = `${PAGE_NUMBER_MARGINS.small}, ${PAGE_NUMBER_MARGINS.medium} or ${PAGE_NUMBER_MARGINS.large} points`;

/** The skipped-tail example: twelve pages, the last two left unnumbered. */
const tailPages = 12;
const tailSkipped = 2;
const tailPlan = numberingPlan(tailPages, { skipLast: tailSkipped });
const tailLastLabel = previewPageNumber(
  DEFAULT_PAGE_NUMBER_FORMAT,
  tailPlan.total,
  tailPlan.total,
);

/** The Bates example: prefix ACME- at the default digit count, page 1. */
const batesExample = previewPageNumber(
  batesFormat("ACME-", DEFAULT_BATES_DIGITS),
  1,
  1,
);

/**
 * The number styles as the buttons label them (NUMERALS), and the thesis
 * example: ten pages with four of front matter, from `numberingPlan` and the
 * engine's own label formatter (page-numbers-numerals.test.ts reads the same
 * shape back from a saved file).
 */
const numeralList = listOf(NUMERALS.map((s) => s.label));
const thesisFront = 4;
const thesisPlan = numberingPlan(10, { frontMatter: thesisFront });
const thesisLastFront = previewPageNumber(
  "{n}",
  thesisFront,
  thesisFront,
  "roman",
);
const thesisFirstMain = previewPageNumber(
  "{n}",
  thesisPlan.stamps[thesisFront]!.n,
  thesisPlan.total,
);
const thesisFrontLabel = previewPageNumber(
  "Page {n} of {total}",
  2,
  thesisFront,
  "roman",
);

const sampleName = "report.pdf";
const sampleOutput = numberedOutputName(sampleName);

/** The {total} example: ten pages, numbering from page 3, First number 1. */
const examplePages = 10;
const exampleStartPage = 3;
const exampleFirst = 1;
const exampleTotal = exampleFirst + (examplePages - (exampleStartPage - 1)) - 1;
const exampleFirstLabel = previewPageNumber(
  DEFAULT_PAGE_NUMBER_FORMAT,
  exampleFirst,
  exampleTotal,
);
const exampleLastLabel = previewPageNumber(
  DEFAULT_PAGE_NUMBER_FORMAT,
  exampleTotal,
  exampleTotal,
);

const content: ToolContent = {
  slug: "page-numbers",

  seoTitle: "Add Page Numbers to PDF – In Your Browser",

  metaDescription: `Number PDF pages as ${presets[0]}, ${presets[1]} or your own template, skip a cover page, and pick one of ${positionCount} spots. Numbering happens on your device.`,

  intro: [
    `Add Page Numbers stamps a number onto every page of a PDF, or onto every page from a chosen page onward, and can leave a cover or the last pages without one. The format starts as "${DEFAULT_PAGE_NUMBER_FORMAT}", and a row of presets switches it with one click. You can also type your own template, where {n} becomes the page's number and {total} the last number printed, so "Exhibit A – {n}" works as well as a bare figure, and a Bates number style prints a prefix with a zero-padded number, such as ${batesExample}. A Preview pill beside the Format heading shows the label the first numbered page will carry. A Number style writes the numbers as ${numeralList}, and the front matter can count in its own style before 1, 2, 3 starts. For a document printed as a book, Facing pages swaps left and right on even pages so the number stays on the outer edge.`,
    `All of the numbering happens inside the open tab: your PDF is loaded from your device into memory, stamped with pdf-lib, and saved back to you, with no upload to pdf.xyz at any point. A file over ${ceilingMb} MB is refused as soon as you pick it, before any numbering starts. Plain Western labels use the font you pick, ${fontNames}, all built into the PDF format; a label in another script the tool can draw pulls a matching typeface down from the pdf.xyz site, and only the font travels, never your document.`,
    "Page content, bookmarks, links and filled-in form fields come through; each number is drawn into the page as text, in a dark slate ink unless you pick another Color, at a Small, Medium or Large margin from the edge. Document properties keep their title and author, but the producer and creator fields now read pdf.xyz. Because the pages gain new content and the whole file is written out again, a digital signature already in it will no longer validate. On a page with a rotation flag, the number still lands at the edge you see and reads horizontally. A password-protected PDF is refused when you pick it and has to be unlocked first.",
  ],

  useCases: [
    {
      title: "Paginate a thesis or report after the front matter",
      body: `Set Start on page to the first chapter so the title page, abstract and contents stay clean, and keep First number at 1 so chapter one opens on page 1. Or number the front matter too: tick Number the front matter in its own style, under Pages, font and color, and set Front matter pages to ${thesisFront}, so those pages read i to ${thesisLastFront} and chapter one opens on ${thesisFirstMain}.`,
    },
    {
      title: "Number a merged bundle before it goes out",
      body: 'After combining separate files with Merge PDF, one continuous sequence lets a reader say "see page 14" and mean the same page as everyone else on the call.',
    },
    {
      title: "Label exhibits or a document production",
      body: `The Bates number style, a prefix with a zero-padded number such as ${batesExample}, and a First number that continues from the last batch give every page a unique, fixed-width reference. Add several PDFs at once and one Bates sequence runs through all of them, in the order you put them in.`,
    },
    {
      title: "Number a set of separate files",
      body: `Add two or more PDFs and they open as a batch list, with one set of settings for them all: a format preset and Number style or a Bates number, the position, First number, Leave the cover unnumbered (not for Bates numbers) and Facing pages. ${PAGE_NUMBER_BATCH_RESTARTS} With a Bates number, or with Continue from file to file ticked, it is one sequence instead. ${PAGE_NUMBER_BATCH_CONTINUES} Drag a row or press its move buttons to change the order, and each row shows the first and last number it will get before you run. Font size and margin are the single-file defaults. Press Number with the number of files and each one is numbered in turn, in your browser, with nothing uploaded. Download a file from its row, or press “Download all” for ${SETTINGS_BATCH_TOOLS["page-numbers"].zipName}. ${batchLimitsSentence()} Front matter in its own style is in the single-file editor only.`,
    },
  ],

  steps: [
    {
      title: "Choose a PDF",
      body: "Drop a PDF onto the dashed box or click browse. The settings then open under a bar giving that file's name, page count and size. Two or more PDFs open a batch list instead.",
    },
    {
      title: "Pick a format",
      body: `Click a preset (${presetList}) or type into the Custom format field using ${tokenList}, padded like {n:6} if you want leading zeros; any other word in braces, such as {date}, is refused with a note before you can run. Number style switches between ${numeralList}. For a Bates number, switch the Numbering style and fill in Prefix and Digits. The Preview pill follows each keystroke, and Page preview, below Placement, draws the number where it will print on a picture of the first page that gets one and of the first even page after it, where Facing pages moves it to the other side. The preview is a guide drawn in your browser's own font; the saved file uses the real one.`,
    },
    {
      title: "Set placement",
      body: `The number sits at Bottom center unless you click another of the ${positionCount} cells in the position grid. A position or preset you used last time comes back on your next visit with a note saying so, and Use defaults puts both back. Start on page skips leading pages and First number sets the opening value. Both start at 1, except that Number more files, under a finished batch, fills in the next First number of that sequence. A slider sets Font size, and Margin moves it Small, Medium or Large from the edge. Pages, font and color holds the rest: Pages to number (keep All pages, or choose Selected pages and type a list such as 3-10, 14, so only those pages get a number and the others are counted but left blank), Leave the cover unnumbered, Number the front matter in its own style, Facing pages, Skip last pages, a Font choice with Bold and Italic boxes (both work when the label can be drawn in Helvetica, Times or Courier; a label that needs another font, such as Bengali text, stays regular and upright, and the preview shows it that way), and a Color picker; left closed, the numbers come out as they always have.`,
    },
    {
      title: "Add page numbers",
      body: "Press Add page numbers. When it finishes, a summary states how many pages received a number and the size of the new file.",
    },
    {
      title: "Download numbered PDF",
      body: `Save the result; ${sampleName} comes back as ${sampleOutput}. To try different settings, press Back to adjust: the options come back as you left them, with the same file still loaded, and the next run makes a fresh copy.`,
    },
  ],

  faqs: [
    {
      q: "What does {total} count when I skip the first pages?",
      a: `It is the last number that will be printed, not the physical page count. With the default "${DEFAULT_PAGE_NUMBER_FORMAT}" template, a ${examplePages}-page file numbered from page ${exampleStartPage} with First number ${exampleFirst} reads "${exampleFirstLabel}" through "${exampleLastLabel}"; the Preview pill uses the same arithmetic. For the number of pages the file really has, type {pagecount} instead: "Page {n} of {pagecount}" reads "${pageCountLabel}" on page 3 of a 12-page file, whichever pages get a number.`,
    },
    {
      q: "How do I start page numbers on page 2 or 3, or number the front matter i, ii, iii?",
      a: `Set Start on page to the page that should carry the first number. Pages before it get no number, and numbering counts from First number on that page, so a document with a cover and a contents page can start at 1 on its third physical page. Number style writes the numbers as ${numeralList}. To number the front matter as well, in its own style, tick Number the front matter in its own style under Pages, font and color, say how many pages it has and pick its style: with ${thesisFront} front pages, they read i to ${thesisLastFront} and the next page starts at First number. {total} counts within each part, so "Page {n} of {total}" reads "${thesisFrontLabel}" in the front matter. Roman numerals stop at ${NUMERAL_MAX.roman} and letters at ${formatNumeral(NUMERAL_MAX.alpha, "alpha")}, and neither has a zero, so the tool tells you before the run if a number would fall outside that. Zero padding such as {n:6} works only with 1, 2, 3.`,
    },
    {
      q: "Can I do Bates numbering with this, across several files?",
      a: `Yes. Pick Bates number as the Numbering style, type a Prefix such as ACME- and choose how many Digits the number has: with ${DEFAULT_BATES_DIGITS} digits the first page reads ${batesExample}. Add several PDFs and one sequence runs through them in the order you put them in: each row shows its first and last number before you run, and Number more files carries on from the last number afterwards. A locked or unreadable file takes no numbers, and the page names it before you run. If a file fails during the run, the others keep their numbers, the page says which numbers are in no file, and Retry failed uses those same numbers. In your own template, {n:${DEFAULT_BATES_DIGITS}} pads the number the same way, from 1 to ${BATES_MAX_DIGITS} digits; a number longer than the width is printed in full, never cut short. The number is drawn as real text, so it can be searched and copied.`,
    },
    {
      q: "Will the numbers cover text already on the page?",
      a: `They can. The label is drawn over the page's existing content, so a page that already has a footer or a scanned image reaching the margin may overlap. Tick Box behind the number, under Placement, to draw a white box behind each number, or pick its color and opacity, so the number reads on a dark scan; the box hides whatever is under it. Or pick another of the ${positionCount} positions, another Margin (Small, Medium and Large are ${marginFigures} from the edge) or a smaller font size and number the original again, not the numbered copy, or pages will carry two numbers.`,
    },
    {
      q: "Can I skip the last pages, or number a document printed as a book?",
      a: `Both are under Pages, font and color. Skip last pages leaves the end without numbers, and those pages are not counted, so {total} stays the last number printed: a ${tailPages}-page file with the last ${tailSkipped} skipped ends on "${tailLastLabel}". Facing pages mirrors the position left to right on every even-numbered page of the file, the left-hand page of a printed spread, so a number at Bottom right sits bottom left on pages 2, 4, 6 and stays on the outer edge; a centered number does not move.`,
    },
    {
      q: "Which languages can a page-number label use?",
      a: `A label can be written in ${scripts}.${rtlSentence} If a character cannot be drawn, the tool stops with a message listing it instead of printing question marks or blanks. A label mixing two scripts that no single shipped font covers is refused as well, with a message naming both.`,
    },
  ],

  relatedGuides: [],
};

export default content;
