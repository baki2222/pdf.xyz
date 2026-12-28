/**
 * The per-tool derived facts source (owner requirement, TASK-20): every
 * figure or capability statement a tool page renders beyond the catalogue's
 * own prose lives HERE, derived from the constants that govern behavior —
 * never hand-written per page. The numbers census walks the rendered output
 * and the overclaim guard walks THIS FILE, which was added to that walk
 * before the first answer was written (the TASK-07 lesson, applied in
 * order).
 *
 * Shapes:
 *  - `toolFacts(slug)`  — short, per-tool fact lines ("Rotate 90°, 180° or
 *    270° — any page or all pages"), each derived from an exported constant
 *    a runner also imports, so the fact and the behavior share one source.
 *  - `toolFaq(slug)`    — question/answer pairs ONLY where the code answers
 *    (size caps, processing mode, retention, the AI allowance, OCR
 *    languages). These feed FAQPage JSON-LD — the same channel that once
 *    carried fabricated pricing to crawlers — so nothing speculative ships.
 *  - `howToSteps(tool)` — the tool's own catalogue steps when present, else
 *    the mode-true default flow. A client tool's steps NEVER claim an
 *    upload; the structured-data guard pins that relationship.
 */
import { TOOL_HOW } from "./catalog-how";
import { CUSTOM_DPI_CEILING_SENTENCE } from "./raster-custom-copy";
import { AI_INPUT_LIMITS, DEFAULT_RETENTION } from "@/lib/jobs/types";
import { TRANSLATE_MAX_INPUT_CHARS } from "@/lib/jobs/translate-limits";
import { CHAT_TOOL_SLUG } from "@/lib/jobs/chat-with-pdf";
import {
  aiReadLimitFor,
  aiReadPagesAtDensest,
  aiReadPagesAtSparsest,
} from "@/lib/jobs/ai-read-limit";
import {
  AI_ALLOWANCE_FACT,
  AI_ALLOWANCE_REFUSED_WHOLE,
  AI_CHARACTER_ALLOWANCE_DELIVERED,
  aiAllowanceFactFor,
} from "@/lib/jobs/ai-allowance";
import {
  CROP_KEEPS_CONTENT,
  SPLIT_HALF_KEEPS_CONTENT,
} from "@/lib/pdf/crop-disclosure";
import { capabilityForMode } from "@/lib/jobs/capabilities";
import { getToolInputKind } from "@/lib/jobs/tool-capability";
import { HYBRID_SUMMARY } from "./processing";
import { OCR_LANGUAGES, MAX_OCR_LANGUAGES } from "@/lib/jobs/ocr";
import { STAMP_POSITIONS } from "@/lib/pdf/stamp";
import { NUMERALS } from "@/lib/pdf/numerals";
import { MERGE_MODE_LABEL } from "@/lib/pdf/merge-order";
import {
  XLSX_CELL_BREAK_PHRASE,
  XLSX_MERGE_CAVEAT,
  XLSX_NUMBER_EXAMPLES,
  XLSX_SHEET_NAME,
  WORD_OCR_LABEL,
  XLSX_TEXT_EXAMPLE,
} from "@/lib/jobs/pdf-office-export";
import { PDF_A_STANDARD } from "@/lib/jobs/pdfa-results";
import {
  CARRIED_DOCINFO_RULE,
  CARRIED_DOCINFO_WORDS,
} from "@/lib/workers/pdf-archive/docinfo-words";
import {
  MAX_DOCX_PICTURES,
  MAX_LAYERS_PER_PAGE,
} from "@/lib/workers/pdf-office-export/picture-limits";
import { MAX_TOOL_NOTES } from "@/lib/jobs/tool-notes";
import {
  MAX_REQUEST_FIELDS,
  MAX_REQUEST_SIGNERS,
  REQUEST_PACKAGE_FILES,
} from "@/lib/jobs/request-signatures";
import { LANGUAGE_NAMES, TRANSLATE_LANGUAGES } from "@/lib/jobs/translate-pdf";
import {
  DEFAULT_PDF_KEY_LENGTH,
  PDF_ENCRYPTION_LEVELS,
  describePdfKeyLength,
} from "@/lib/jobs/pdf-security";
import { SUMMARY_FORMATS, SUMMARY_LENGTHS } from "@/lib/jobs/summarize-pdf";
import {
  EXTRACTION_FIELD_TYPES,
  MAX_EXTRACTION_FIELDS,
} from "@/lib/jobs/ai-extract";
import { MAX_CONTEXT_EXCHANGES } from "@/lib/workers/chat-with-pdf-conversation";
import {
  CHAT_PAGE_SELECTION,
  CHAT_SELECTION_MISS,
} from "./chat-page-selection";
import { IMAGE_HEAVY_SHARE, LOSSLESS_MIN_RATIO } from "@/lib/pdf/analyze";
import { buildSplitParts } from "@/lib/pdf/split-parts";
import {
  DEFAULT_REDACT_METHOD,
  DEFAULT_REDACT_PRESET_ID,
  REDACTED_PDF_TITLE,
  REDACT_DPI_PRESETS,
  REDACT_IMAGE_FORMAT,
  REDACT_METHODS,
} from "@/lib/pdf/redact-output";
import { PII_CATEGORIES, PII_NOUN } from "@/lib/pdf/redact-categories";
import {
  DEEP_COMPRESSION_PRESETS,
  DEEP_MONO_MIN_DPI,
  EDITOR_KINDS,
  EDITOR_KIND_FACT,
  EDITOR_FORMS_GROUP,
  COMMENT_KINDS,
  MARKUP_KINDS,
  FIELD_TYPE_FACT,
  GRAYSCALE_DPI_PRESETS,
  NEW_FIELD_TYPES,
  OVERLAY_FITS,
  OVERLAY_PAGE_SCOPES,
  OVERLAY_PAGINGS,
  SIGNATURE_SOURCE_FACT,
  SIGNATURE_SOURCES,
  SPLIT_MODE_FACT,
  SPLIT_MODES,
} from "@/lib/pdf/offered-kinds";
import {
  ANNOTATION_GROUP_IDS,
  ANNOTATION_GROUP_LABEL,
  type AnnotationGroupKind,
} from "@/lib/pdf/annotation-kinds";
import { DEEP_COMPRESSION_GRAYSCALE_HINT } from "@/lib/pdf/compress-grayscale";
import {
  MIN_CROP_DIMENSION,
  PT_PER_INCH,
  TEXT_PAGE_MARGIN_PT,
  inches,
} from "@/lib/pdf/page-geometry";
import {
  DEFAULT_TEXT_PAGE_OPTIONS,
  TEXT_FONT_SIZES,
  TEXT_MARGINS,
  TEXT_ORIENTATIONS,
  TEXT_PAGE_SETUP_LABELS,
  TEXT_PAGE_SIZES,
  TEXT_TAB_STOP,
} from "@/lib/pdf/text-page-options";
import {
  BLACK_WHITE_HINT,
  RASTER_COLORS,
  RASTER_PREVIEW_LIMIT,
  RASTER_RESOLUTION_CHOICES,
  pageImageName,
  rasterFormatForSlug,
} from "@/lib/pdf/pdf-to-image";
import {
  DEFAULT_IMAGE_PAGE_OPTIONS,
  IMAGE_MARGINS,
  IMAGE_ORIENTATIONS,
  IMAGE_OUTPUTS,
  IMAGE_PAGE_SIZES,
  imageMarginPoints,
  imagePageSizeById,
  type ImagePageSize,
} from "@/lib/pdf/image-page-layout";
import {
  LETTER_PAPER_REGIONS,
  LETTER_REGION_PAGE_SIZE,
  WORLD_PAGE_SIZE,
} from "@/lib/pdf/image-page-defaults";
import {
  SMALL_IMAGES_CHOICES,
  SMALL_IMAGES_LABELS,
} from "@/lib/pdf/image-enlarge";
import { CUSTOM_PAGE_LABELS } from "@/lib/pdf/image-page-custom";
import {
  MARKDOWN_BLOCK_KINDS,
  type MarkdownBlockKind,
} from "@/lib/pdf/markdown-blocks";
import { SIGNATURE_MAX_EDGE } from "@/lib/pdf/signature-image";
import { SIGNATURE_INKS } from "@/lib/pdf/editor/signature-ink";
import { HEADING_SIZE_RATIO } from "@/lib/pdf/pdf-to-markdown";
import { PDF_LINK_SCHEMES } from "@/lib/pdf/markdown-runs";
import {
  MAX_TIFF_PAGES,
  MAX_TIFF_PAGE_PIXELS,
  TIFF_COMPRESSIONS,
} from "@/lib/pdf/tiff-limits";
import {
  TIFF_MAX_DEVICE_PX,
  TIFF_RESOLUTIONS,
  tiffColor,
} from "@/lib/pdf/pdf-to-tiff-options";
import { getRunnerKind, type RunnerKind } from "@/lib/pdf/registry";
import { tools } from "./catalog";
import { STICKY_STAYS_COMMENT } from "@/lib/pdf/editor/sticky";
import { toolFileCeilingMb } from "./file-ceilings";
import type { Tool } from "./types";
import {
  TRANSLATE_OVER_ALLOWANCE_REMEDY,
  TRANSLATE_PAGES_NEED_TEXT,
} from "./translate-page-choice";

/* ------------------------------------------------------------------ *
 *  Owned constants the runners import back, so fact and behavior agree.
 *  They live in ./limits (a leaf) so the catalogue can also derive from
 *  them without a cycle; re-exported here for the runners and tests.
 * ------------------------------------------------------------------ */
import {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_MB,
  MAX_SOURCE_BYTES,
  MAX_SOURCE_MB,
} from "./limits";

export { MAX_IMAGE_BYTES, MAX_IMAGE_MB, MAX_SOURCE_BYTES, MAX_SOURCE_MB };

/*
 * `MAX_FILE_MB` used to sit here — `JOB_LIMITS.maxFileBytes` in megabytes, the
 * one figure every "How large can my file be?" answer was built from. It is
 * gone rather than kept beside the per-tool ceiling: a module-level number
 * spelling out ONE tier's cap is exactly what the FAQ reached for when it
 * needed a cap for a tool of another tier. `toolFileCeilingMb(tool)` cannot be
 * reached for without naming which tool is being answered about.
 */

/**
 * Translate's page floors, derived from ITS ceiling at the same measured
 * densities the read-bound floors use. `aiReadPagesAtDensest`/`Sparsest`
 * divide what one per-call run READS; translate is bounded by the model's OUTPUT budget
 * (its output is as long as its input), so its floors divide
 * `TRANSLATE_MAX_INPUT_CHARS` instead — a right ceiling with the shared cap's
 * page range beside it would be the same 49x defect one notch over.
 */
const translatePagesAtDensest = Math.floor(
  TRANSLATE_MAX_INPUT_CHARS / AI_INPUT_LIMITS.densestCharactersPerPage,
);
const translatePagesAtSparsest = Math.floor(
  TRANSLATE_MAX_INPUT_CHARS / AI_INPUT_LIMITS.sparsestCharactersPerPage,
);

/** "1 page" / "5 pages" — the dense floor IS 1 today, so this is exercised. */
const pluralPages = (n: number) => (n === 1 ? "page" : "pages");

/**
 * Grayscale's quality presets as the runner labels them — "Screen (96 DPI)" —
 * built from the constant the runner's SegmentedControl renders from, so a
 * changed preset changes the page's steps and facts with it
 * (`derived-tool-copy.test.ts`).
 */
const grayscalePresetNames = listed(
  GRAYSCALE_DPI_PRESETS.map((preset) => `${preset.label} (${preset.dpi} DPI)`),
  "or",
);

/**
 * Another tool's CURRENT name, for copy that sends the reader there. Typed
 * names went stale the day three tools were renamed for their head term; a
 * slug that stops resolving fails at import rather than shipping "undefined".
 * `tool-page-content.test.ts` requires every tool a page names to be one of
 * its visible related links.
 */
function toolName(slug: string): string {
  const tool = tools.find((t) => t.slug === slug);
  if (!tool) throw new Error(`tool-facts names unknown tool "${slug}"`);
  return tool.name;
}

/** The encryption strengths as the protect panel's selector labels them. */
const encryptionLabels = listed(
  PDF_ENCRYPTION_LEVELS.map((l) => l.label),
  "or",
);

/** Overlay scale modes as the overlay runner's control labels them. */
const overlayFitLabels = listed(
  OVERLAY_FITS.map((fit) => fit.label),
  "or",
);

/** Overlay paging modes as the overlay runner's control labels them. */
const overlayPagingLabels = listed(
  OVERLAY_PAGINGS.map((paging) => paging.label),
  "or",
);

/* ------------------------------------------------------------------ *
 *  Facts — each line's source is the runner constant or UI it names.
 * ------------------------------------------------------------------ */

export interface ToolFact {
  readonly label: string;
  readonly value: string;
  /**
   * The list a spelled count in this fact counts — the SAME array a runner
   * iterates, never a copy. `counted-facts.test.ts` finds every count word on
   * every fact and requires it to equal this list's length, and requires this
   * list to be one of the `offered-kinds` arrays by identity, so a count cannot
   * be typed by hand again.
   */
  readonly counts?: readonly string[];
}

const COUNT_WORDS = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
] as const;

/** A count as a word, for prose ("three ways"); throws past sixteen. */
export function countWord(n: number): string {
  const word = COUNT_WORDS[n];
  if (word === undefined) throw new Error(`no count word for ${n}`);
  return word;
}

/**
 * "Four element types: text, boxes, lines, and images." — the count word and the
 * named items both come from `ids`, so neither can drift from the other or from
 * the runner. Throws past twelve rather than printing a numeral in prose.
 */
function countedFact<Id extends string>(
  label: string,
  noun: string,
  ids: readonly Id[],
  phrase: Record<Id, string>,
  conjunction: "and" | "or",
): ToolFact {
  const word = countWord(ids.length);
  const names = ids.map((id) => phrase[id]);
  const list =
    names.length <= 2
      ? names.join(` ${conjunction} `)
      : `${names.slice(0, -1).join(", ")}, ${conjunction} ${names.at(-1)}`;
  return {
    label,
    value: `${word[0]!.toUpperCase()}${word.slice(1)} ${noun}: ${list}.`,
    counts: ids,
  };
}

/* ------------------------------------------------------------------ *
 *  Page and output facts for the in-browser converters, each built from
 *  the constant the engine draws with (see src/lib/pdf/page-geometry.ts).
 * ------------------------------------------------------------------ */

/** "a, b or c" — a reader's list. */
function orJoin(items: readonly string[]): string {
  return items.length <= 1
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`;
}

/**
 * How the page copy states the paper Image to PDF's runner starts on, from
 * the tables in src/lib/pdf/image-page-layout.ts: "A4, or US Letter if your
 * browser's preferred language is set for a country that uses Letter paper,
 * such as …" (audit jpg-to-pdf#1, 2026-11-07). `nameOf` lets a caller add
 * the size in inches; the countries named are the first four Letter
 * regions. src/lib/tools/image-page-default-copy.test.ts holds every page
 * that describes the default to this sentence.
 */
export function imageDefaultPaperCopy(
  nameOf: (size: ImagePageSize) => string = (size) => size.label,
): string {
  const names = LETTER_PAPER_REGIONS.slice(0, 4).map((r) => r.name);
  return `${nameOf(imagePageSizeById(WORLD_PAGE_SIZE))}, or ${nameOf(imagePageSizeById(LETTER_REGION_PAGE_SIZE))} if your browser's preferred language is set for a country that uses Letter paper, such as ${orJoin(names)}`;
}

/**
 * "A4 (8.27 × 11.69 in), or US Letter (8.5 × 11 in) if your browser's …":
 * the paper the runner STARTS on, which follows the browser's region since
 * 2026-11-07 (audit jpg-to-pdf#1). Until then this was one size, US Letter,
 * read from DEFAULT_IMAGE_PAGE_OPTIONS — which is still the engine's default
 * for a caller passing no options, but no longer what a person gets.
 */
const DEFAULT_IMAGE_SIZE = imageDefaultPaperCopy((size) =>
  size.size
    ? `${size.label} (${inches(size.size.width)} × ${inches(size.size.height)} in)`
    : size.label,
);
const DEFAULT_IMAGE_ORIENTATION = IMAGE_ORIENTATIONS.find(
  (o) => o.id === DEFAULT_IMAGE_PAGE_OPTIONS.orientation,
)!.label.toLowerCase();

/**
 * Image to PDF's page setup: every choice the runner offers (the same
 * tables its chips iterate, `@/lib/pdf/image-page-layout`) and the default
 * the engine draws when nothing is changed.
 *
 * Until 2026-10-24 this said the page was FIXED, because it was; the
 * options and this sentence arrived together, and
 * claims-vs-capability.test.ts runs the engine with every listed size.
 */
export const IMAGE_PAGE_OPTIONS_FACT = `Page size: ${orJoin([...IMAGE_PAGE_SIZES.map((s) => s.label), `${CUSTOM_PAGE_LABELS.chip} (a width and height in mm or inches)`])}. Orientation: ${orJoin(IMAGE_ORIENTATIONS.map((o) => o.label))} (Auto turns the page for a wide image). Margin: ${orJoin([...IMAGE_MARGINS.map((m) => (m.points > 0 ? `${m.label} (${inches(m.points)} in)` : m.label)), `${CUSTOM_PAGE_LABELS.chip} (in mm or inches)`])}.`;

/** "Enlarge to fit" under "Small images": the runner's own labels. */
const ENLARGE_CHOICE = SMALL_IMAGES_CHOICES.find((c) => c.id === "enlarge")!;

/**
 * Image to PDF's page, as the engine lays it out. "smaller ones are never
 * enlarged" until 2026-11-08 (audits jpg-to-pdf#4 / png-to-pdf#4), when the
 * Small images choice arrived; it is still the default.
 */
export const IMAGE_PAGE_FACT = `Each image goes on its own page, centred. Unless you change the page setup, that page is ${DEFAULT_IMAGE_ORIENTATION} with a ${inches(imageMarginPoints(DEFAULT_IMAGE_PAGE_OPTIONS.margin))} in margin, and its size is ${DEFAULT_IMAGE_SIZE}. Larger images are scaled down to fit; smaller ones keep their own size unless you choose ${ENLARGE_CHOICE.label} under ${SMALL_IMAGES_LABELS.heading}, which scales them up to the margin. Fit to image makes each page the size of its image instead, and sets Margin to None unless you have chosen a margin.`;

/**
 * JPG / PNG to PDF's TIFF input (2026-11-04), from the reader's own leaf
 * (`tiff-limits.ts`): the page and pixel ceilings it refuses at, and the
 * compressions it reads, so a new codec or a moved ceiling moves this line.
 */
export const TIFF_FACT = `Every page of a TIFF becomes a PDF page, in order, stored without loss at its size on paper (from the TIFF's resolution). Up to ${MAX_TIFF_PAGES} pages and ${MAX_TIFF_PAGE_PIXELS / 1_000_000} megapixels a page; ${orJoin([...new Set(Object.values(TIFF_COMPRESSIONS))])} TIFFs are read.`;

/**
 * Markdown to PDF's page: the sizes its chips offer, from Text to PDF's
 * table, starting on the browser region's paper, and margins that are fixed.
 * Until 2026-12-28 it was US Letter for everyone.
 */
export const MARKDOWN_PAGE_FACT = `${TEXT_PAGE_SETUP_LABELS.pageSize}: ${orJoin(TEXT_PAGE_SIZES.map((s) => s.label))}, starting on ${imageDefaultPaperCopy()}. Pages are portrait, with ${inches(TEXT_PAGE_MARGIN_PT)} in margins and a page number (1 / N) at the foot of each page.`;

const TEXT_DEFAULT_MARGIN = TEXT_MARGINS.find(
  (m) => m.id === DEFAULT_TEXT_PAGE_OPTIONS.margin,
)!;
/** "Narrow (0.5 in), Normal (0.75 in) or Wide (1 in)", from the chips' table. */
const textMarginChoices = (lower: boolean) =>
  orJoin(
    TEXT_MARGINS.map(
      (m) =>
        `${lower ? m.label.toLowerCase() : m.label} (${inches(m.points)} in)`,
    ),
  );

const TEXT_DEFAULT_ORIENTATION = TEXT_ORIENTATIONS.find(
  (o) => o.id === DEFAULT_TEXT_PAGE_OPTIONS.orientation,
)!.label.toLowerCase();

/**
 * Text to PDF's page: every choice its page setup offers (the tables its
 * chips iterate, `@/lib/pdf/text-page-options`), the paper it starts on
 * (the browser region's, as JPG/PNG to PDF: `imageDefaultPaperCopy`) and
 * the rest of its start, the page this tool always drew.
 */
export const TEXT_PAGE_FACT = `${TEXT_PAGE_SETUP_LABELS.pageSize}: ${orJoin(TEXT_PAGE_SIZES.map((s) => s.label))}, starting on ${imageDefaultPaperCopy()}. ${TEXT_PAGE_SETUP_LABELS.orientation}: ${orJoin(TEXT_ORIENTATIONS.map((o) => o.label))}, starting on ${TEXT_DEFAULT_ORIENTATION}. ${TEXT_PAGE_SETUP_LABELS.fontSize}: ${orJoin(TEXT_FONT_SIZES.map(String))} pt, starting on ${DEFAULT_TEXT_PAGE_OPTIONS.fontSize} pt. ${TEXT_PAGE_SETUP_LABELS.margin}: ${textMarginChoices(false)}, starting on ${TEXT_DEFAULT_MARGIN.label}. Every page has a page number (1 / N) at the foot.`;

/**
 * The same choices as one sentence for prose: what a reader can change, and
 * where each starts. Read by Text to PDF's page and its guide.
 */
export const TEXT_PAGE_SETUP_SENTENCE = `Under ${TEXT_PAGE_SETUP_LABELS.pageSize}, choose ${orJoin(TEXT_PAGE_SIZES.map((s) => s.label))}; under ${TEXT_PAGE_SETUP_LABELS.orientation}, ${orJoin(TEXT_ORIENTATIONS.map((o) => o.label.toLowerCase()))}; under ${TEXT_PAGE_SETUP_LABELS.fontSize}, ${orJoin(TEXT_FONT_SIZES.map(String))} pt; and under ${TEXT_PAGE_SETUP_LABELS.margin}, ${textMarginChoices(true)}. The paper starts on ${imageDefaultPaperCopy()}, the text on ${DEFAULT_TEXT_PAGE_OPTIONS.fontSize} pt, and the margins on ${TEXT_DEFAULT_MARGIN.label}.`;

/**
 * What Text to PDF does with a tab, from the stop the engine expands to
 * (`expandTabs`, audit wave 2 text-to-pdf#7).
 */
export const TEXT_TAB_PHRASE = `a tab moves the text to the next tab stop, every ${TEXT_TAB_STOP} characters, as in a text editor`;

/** What each block kind is called on the page. */
const MARKDOWN_BLOCK_PHRASE: Record<MarkdownBlockKind, string> = {
  heading: "headings",
  paragraph: "paragraphs",
  "list-item": "bulleted and numbered lists",
  quote: "block quotes",
  code: "fenced code blocks",
  rule: "horizontal rules",
  table: "tables",
};

/**
 * The syntax Markdown to PDF typesets — every kind in MARKDOWN_BLOCK_KINDS,
 * which cannot disagree with the renderer's own union (a compile check in
 * markdown-to-pdf.ts). What it does NOT style is said too, because a reader
 * pasting a README will have bold and links in it.
 *
 * It said "Tables, bold, italics and links print as plain text" until the
 * merge with L09 (20ba6ce), which draws GFM tables as a grid and horizontal
 * rules as rules; both joined the renderer's union and, through the compile
 * check, this list. Until 2026-11-08 (audit markdown-to-pdf#6) it said "Bold
 * and italics print as plain text"; the renderer now draws styled runs and
 * link annotations (`markdown-runs.ts`), and the schemes a link opens for are
 * read off PDF_LINK_SCHEMES. The review of that change found "opens when
 * clicked" said with no scope: a link in a table cell still only prints
 * (markdown-runs.test.ts reads no annotation for it), so the sentence says
 * "outside table cells". Until the review of 2026-11-17 the faces sentence had
 * no scope either; a word with a letter outside the Western European set has
 * no bold or italic here (the page's own FAQ says so), so it is scoped too.
 * stale-page-claims.test.ts bans the unscoped shape and reads the faces from
 * the PDF on both sides of the line.
 */
export const MARKDOWN_SYNTAX_FACT = (() => {
  const names = MARKDOWN_BLOCK_KINDS.map((k) => MARKDOWN_BLOCK_PHRASE[k]);
  const list = `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  const schemes = PDF_LINK_SCHEMES.map((s) => s.slice(0, -1));
  return `${list[0]!.toUpperCase()}${list.slice(1)}. For Western European text, bold, italics and backtick code are set in their own faces in paragraphs, list items, quotes and table cells. A link keeps its address in parentheses, and it opens when clicked if that address is ${schemes.slice(0, -1).join(", ")} or ${schemes.at(-1)}.`;
})();

/**
 * PDF to Markdown: how much larger than the body text a short line must be to
 * become a heading, read off the converter's own ratio ("20").
 * `pdf-to-markdown-copy.test.ts` runs the converter either side of it.
 */
const PDF_TO_MARKDOWN_HEADING_PERCENT = Math.round(
  (HEADING_SIZE_RATIO - 1) * 100,
);

/** The Black & white chip's label, as the runner draws it. */
const BLACK_WHITE_LABEL = RASTER_COLORS.find((c) => c.id === "bw")!.label;

/** PDF to JPG / PNG: the presets, and what one page becomes. */
function rasterFact(slug: string): ToolFact {
  const ext = rasterFormatForSlug(slug).toUpperCase();
  return {
    label: "Resolutions",
    value: `${RASTER_RESOLUTION_CHOICES} — each page (or the pages you choose, for one file) becomes one ${ext} image, in ${orJoin(RASTER_COLORS.map((c) => c.label.toLowerCase()))}, rendered in your browser.`,
  };
}

/* ------------------------------------------------------------------ *
 *  Redact PDF — what the output is, from the constants its assembler
 *  uses (src/lib/pdf/redact-output.ts). `redact-answers.test.ts` builds
 *  a real redacted file with `assembleRedactedPdf` and reads it back.
 * ------------------------------------------------------------------ */

/** "JPEG", as a reader calls the format the engine embeds. */
const IMAGE_FORMAT_NAME: Readonly<Record<"jpg" | "png", string>> = {
  jpg: "JPEG",
  png: "PNG",
};
const REDACT_IMAGE_NAME = IMAGE_FORMAT_NAME[REDACT_IMAGE_FORMAT];

/** "Screen (96 DPI) or Print (150 DPI)" — the runner's own option labels. */
export const REDACT_PRESET_CHOICES = REDACT_DPI_PRESETS.map(
  (p) => `${p.label} (${p.dpi} DPI)`,
).join(" or ");

const REDACT_DEFAULT_PRESET = REDACT_DPI_PRESETS.find(
  (p) => p.id === DEFAULT_REDACT_PRESET_ID,
)!;

/**
 * What a redacted PDF is — every page, not only the ones with a box. The
 * catalogue says "the text and vectors underneath are permanently removed",
 * which is true and undersells the cost: `redactPdf` renders EVERY page to an
 * image and `assembleRedactedPdf` builds a new document from the images alone,
 * so nothing on any page stays selectable, searchable or clickable. A reader
 * choosing a redaction tool needs that before they run it, not after.
 */
/*
 * AMENDED 2026-10-25: Redact PDF gained a second method, "Remove text under
 * boxes" (Edit PDF's removal engine, `redact-remove.ts`), and Find text /
 * Detect personal data. The flattening sentences below were true of the only
 * method there was; each now names the method it is true of, and the one
 * selected when the tool opens is still Flatten. `redact-answers.test.ts`
 * holds the flatten sentences to the assembler's bytes and the removal
 * sentences to a real removal's text.
 */
const REDACT_FLATTEN = REDACT_METHODS.find((m) => m.id === "flatten")!.label;
const REDACT_REMOVE = REDACT_METHODS.find((m) => m.id === "remove")!.label;
const REDACT_DEFAULT_METHOD = REDACT_METHODS.find(
  (m) => m.id === DEFAULT_REDACT_METHOD,
)!.label;

export const REDACT_OUTPUT_FACT = `With “${REDACT_FLATTEN}”, the method selected when the tool opens, every page — not only the ones with a box — is rebuilt as a flat ${REDACT_IMAGE_NAME} image, so the result has no selectable or searchable text, links, form fields, annotations or bookmarks on any page. Tick “Flatten only pages with boxes” to rebuild only the pages that have a box: the other pages are copied as they are, their text still selectable, with answers typed into form fields and comments drawn into the page where they can be; links, signatures and anything that can't be drawn are removed, and the document's properties, bookmarks and attached files are left out.`;

/** What the removal method keeps and takes, as `redact-remove.ts` does it. */
export const REDACT_REMOVE_FACT = `With “${REDACT_REMOVE}”, only what lies under each box is taken out of the file — its text, what the file says about that text for screen readers, the covered pixels of any picture and any annotation there — and the rest of every page stays as it was, still selectable and searchable, along with the file's bookmarks and properties. Text chosen with Find text or Detect personal data is also taken out of the properties, the bookmark titles and the comments that carry it, and the saved file is searched for it again — its page text and every property, bookmark, comment and form field — and is not saved if it is still there. A form field whose value you chose with Find text or Detect personal data is removed whole. Vertical text, any other form field or certain images under a box cannot be removed this way, and the redaction then stops with a message instead of saving.`;

/** Why a redaction cannot be undone, as the assembler makes it. */
export const REDACT_MECHANISM = `The box is not laid over the text. With “${REDACT_FLATTEN}”, each page is rendered to a ${REDACT_IMAGE_NAME} image, the box is painted into that image's pixels, and a new PDF is built from the images alone. None of the original's text, drawings, form fields or annotations is copied into it, and neither is its document information — the new file's only title is “${REDACTED_PDF_TITLE}”. With “Flatten only pages with boxes”, only the pages with a box are rendered; the others are copied into the new file with their form answers and comments drawn into the page where they can be, and without their links.`;

/** Why the removal method's result cannot be undone either. */
const REDACT_REMOVE_MECHANISM = `With “${REDACT_REMOVE}”, the text under each box is deleted from the page's own content and the old content is not kept in the file; then every match you ticked in the review list is searched for again in the redacted file, and nothing is saved if one is still there.`;

export const REDACT_RECOVERY_ANSWER = `No. ${REDACT_MECHANISM} ${REDACT_REMOVE_MECHANISM}`;

/** The searchability trade-off, per method, and the tool that recovers part of it. */
export const REDACT_SEARCH_ANSWER = `It depends on the method. With “${REDACT_FLATTEN}”, no — and that is true of every page, including the ones you did not redact, because every page is now an image, unless you ticked “Flatten only pages with boxes”, which keeps the text of every page without a box. To make the text you left visible searchable again, run the redacted file through ${toolName("ocr-pdf")}. The text under a box is gone, so OCR cannot bring it back. With “${REDACT_REMOVE}”, yes: only the text under the boxes is gone, and the rest of every page can still be selected and searched.`;

/** What Find text and Detect personal data look for, from the runner's lists. */
export const REDACT_FIND_FACT = `Search the PDF's text, with Match case and Whole word, or detect ${listed(
  PII_CATEGORIES.map((c) => PII_NOUN[c]),
  "and",
)} — card numbers only when they pass the card checksum, IBANs only when they pass the IBAN checksum, and dates of birth only after a “Date of birth” or “DOB” label. Both also search what is typed into form fields and written in comments, and a match there is boxed over the whole field or comment. Every match is listed with the words around it to tick or untick before anything is redacted. A page with no selectable text, such as a scan, has nothing to find.`;

const FACTS: Record<string, readonly ToolFact[]> = {
  "redact-pdf": [
    {
      label: "Resolution",
      value: `${REDACT_PRESET_CHOICES} — ${REDACT_DEFAULT_PRESET.label} is selected when the tool opens.`,
    },
    {
      label: "Methods",
      value: `${REDACT_METHODS.map((m) => `“${m.label}”`).join(" or ")} — “${REDACT_DEFAULT_METHOD}” is selected when the tool opens.`,
    },
    { label: "What you get", value: REDACT_OUTPUT_FACT },
    { label: "Removing instead", value: REDACT_REMOVE_FACT },
    { label: "Find and detect", value: REDACT_FIND_FACT },
  ],
  "rotate-pdf": [
    {
      label: "Angles",
      value:
        "Rotate in 90° steps, left or right — 90°, 180° or 270° in either direction.",
    },
    {
      label: "Scope",
      value:
        "Rotate every page, only the pages you select, or every odd or even page.",
    },
  ],
  "merge-pdf": [
    {
      label: "Ordering",
      value:
        "Drag files to reorder before merging, use each row's move buttons, sort by name or by the date each file was last changed, or arrange single pages across files in one grid. By default the output follows the list top to bottom.",
    },
    {
      // MERGE_MODE_LABEL.pages; merge-pages.ts, read back page by page from
      // the saved file by merge-pages.test.ts and from the download by
      // merge-runner.test.tsx.
      label: MERGE_MODE_LABEL.pages,
      value:
        "Optional: every page of every file in one grid, to drag into any order, even between pages of another file, turn, or leave out. A bookmark for each file, a contents page and blank pages after odd files stay on offer while each file's pages sit together.",
    },
    {
      // MERGE_MODE_LABEL.alternate; merge-alternate.ts, read back page by
      // page from the saved file by merge-alternate.test.ts.
      label: "Alternate pages",
      value:
        "Optional: one page from each file in turn, with a longer file's extra pages at the end, and Reverse page order per file for a double-sided scan whose backs were fed last sheet first.",
    },
    {
      // merge-contents.ts; merge-contents-split-text.test.ts reads the page's
      // text and each link's /Dest back from a merged file.
      label: "Contents page",
      value:
        "Optional: a first page listing each file by name with the page it starts on, each line a link to that page. It follows the order and the pages you chose, and runs onto more pages when the list is long.",
    },
    {
      // merge-same-size.ts (audit merge-pdf#7); every page's MediaBox read
      // back from the saved file by merge-same-size.test.ts.
      label: "Same page size",
      value:
        "Optional: every page of the merged PDF made the paper size you pick, upright, with its content scaled to fit and centred.",
    },
  ],
  "split-pdf": [
    countedFact(
      "Split modes",
      "ways to split",
      SPLIT_MODES,
      SPLIT_MODE_FACT,
      "or",
    ),
  ],
  "organize-pages": [
    {
      label: "Operations",
      value:
        "Reorder, rotate, duplicate, or delete pages and insert blank ones in one pass — drag pages or use keyboard moves.",
    },
  ],
  "watermark-pdf": [
    {
      label: "Colors",
      value:
        "Gray, red, blue or any custom color for watermark text, in Helvetica, Times or Courier — or a PNG or JPEG image instead.",
    },
    {
      label: "Placement",
      // STAMP_POSITIONS is the list the runner's PositionPicker renders;
      // the tile and page list are `position: "tile"` and `pages` in
      // watermarkPdf, both read back from the output by stamp-options.test.ts.
      value: `Diagonal across the middle by default; any of ${STAMP_POSITIONS.length} positions, or tiled in rows across the page, on every page or only the ones you list.`,
    },
    {
      label: "Fields and copies",
      // fillWatermarkText's fields and watermarkForRecipients, both read back
      // from saved pages (and the unpacked ZIP) by watermark-tokens.test.ts.
      value:
        "Text can hold {page}, {total}, {date} and {file}, filled on each page, and a list of names makes one copy per name, with {name} filled, handed over in a ZIP when there is more than one.",
    },
  ],
  "page-numbers": [
    {
      label: "Formats",
      // Every preset the runner offers, named — plus the free-form field
      // beside them. The old entry said "Three numbering formats" and was
      // wrong twice: it undercounted (there are four) and omitted the custom
      // template entirely. `page-numbers-formats.test.ts` pins this line to
      // PAGE_NUMBER_PRESETS so a new preset cannot leave it stale.
      // {n:6} is the width token `page-numbers.ts` pads (bates-numbering.test.ts
      // reads the padded text back from the saved file with pdf.js).
      value:
        "Presets “Page 1 of N”, “1 / N”, “1”, or “– 1 –” — or write your own template using {n} and {total}, where {n:6} pads the number with zeros to 6 digits.",
    },
    {
      label: "Bates numbering",
      // The runner's Numbering style "Bates number": Prefix + Digits, counted
      // from First number. The example is batesFormat("ACME-", 6) at 1,
      // checked as extractable text by bates-numbering.test.ts.
      value:
        "A Bates number style sets a prefix and a digit count, such as ACME-000001, counting on from First number so a new batch continues the last. Add several PDFs and one sequence runs through them in the order you choose.",
    },
    {
      label: "Placement",
      // STAMP_POSITIONS is the list the runner's PositionPicker renders; the
      // upright claim is placeStamp's rotation cancel, checked on a decoded
      // output page by tool-page-content.test.ts.
      value: `Any of ${STAMP_POSITIONS.length} positions — each corner, the middle of each edge, or the center — at a Small, Medium or Large margin, mirrored on even pages for facing pages. On a rotated page the number still lands there and reads upright.`,
    },
    {
      label: "Numbering",
      // The runner's NumberField labels, verbatim; the cover and tail
      // options are numberingPlan's, read back by stamp-options.test.ts.
      value:
        "Start on page skips earlier pages, such as a cover; First number sets the number counting starts from; Skip last pages leaves the end unnumbered.",
    },
    {
      label: "Number styles",
      // NUMERALS in page-numbers.ts, the list the runner's Number style
      // buttons are drawn from; the front-matter run is numberingPlan's
      // `frontMatter`. page-numbers-numerals.test.ts reads i, ii, iii then
      // 1, 2, 3 back from the saved file with pdf.js.
      value: `Numbers as ${NUMERALS.map((s) => s.label).join(" or ")}, and front matter can count in its own style (i, ii, iii) before 1, 2, 3 starts.`,
    },
  ],
  "header-footer": [
    {
      label: "Fields",
      // The runner's token buttons, pinned to its export by
      // tool-page-content.test.ts and to applyTokens by running it.
      value:
        "{n} inserts the page number, {total} the page count and {date} today's date — in the header, the footer or both.",
    },
  ],
  "overlay-pdf": [
    {
      label: "Vector overlay",
      // overlay.ts embeds the overlay page as a Form XObject; the test decodes
      // an output page and finds a Form, not an Image.
      value:
        "The overlay is drawn as vector content, not pasted in as a picture, so text in both PDFs stays sharp and selectable.",
    },
  ],
  "sign-pdf": [
    // Was "Five ways to make a signature: draw it, type it, pick an image, use a
    // script font, or print-and-scan style" — the typed signature counted once
    // per font style, and a "print-and-scan" style the runner does not have.
    countedFact(
      "Signature modes",
      "ways to make a signature",
      SIGNATURE_SOURCES,
      SIGNATURE_SOURCE_FACT,
      "or",
    ),
  ],
  "crop-pdf": [
    {
      label: "Crop modes",
      value:
        "Uniform margins, per-side control in pt, mm or in, or auto-detected white margins, applied to all pages or only the ones you select.",
    },
    {
      label: "Hidden, not deleted",
      value: CROP_KEEPS_CONTENT,
    },
  ],
  // The kinds the panel lists and removes, one per row of the table the
  // engine sorts by (annotation-groups.ts).
  "remove-annotations": [
    countedFact(
      "Annotation kinds",
      "kinds of annotation",
      ANNOTATION_GROUP_IDS,
      Object.fromEntries(
        ANNOTATION_GROUP_IDS.map((id) => [
          id,
          ANNOTATION_GROUP_LABEL[id].charAt(0).toLowerCase() +
            ANNOTATION_GROUP_LABEL[id].slice(1),
        ]),
      ) as Record<AnnotationGroupKind, string>,
      "and",
    ),
  ],
  // The halves are crop boxes (split-half.ts), so the page carries Crop's
  // disclosure in its own words; pinned in crop-disclosure.test.tsx.
  "split-pdf-pages-in-half": [
    {
      label: "Hidden, not deleted",
      value: SPLIT_HALF_KEEPS_CONTENT,
    },
  ],
  // Was "Eight element types, including text, boxes, lines, images, and filled
  // shapes" over an editor with four — a filled box is an option on the box.
  // Then, correctly, the coordinate form's four; since 2026-10-24 the
  // WYSIWYG editor's nine (EDITOR_KINDS).
  "edit-pdf": [
    countedFact(
      "Elements",
      "kinds of item",
      EDITOR_KINDS,
      EDITOR_KIND_FACT,
      "and",
    ),
  ],
  "create-forms": [
    countedFact(
      "Field types",
      "field types",
      NEW_FIELD_TYPES,
      FIELD_TYPE_FACT,
      "and",
    ),
  ],
  // Was "Six annotation kinds, including highlights, boxes, notes, and lines"
  // over a tool with four.
  // Was the coordinate form's four (highlight, box, note, line) until
  // 2026-10-24; the page now opens the editor on its Mark-up group.
  "annotate-pdf": [
    countedFact(
      "Mark-up tools",
      "mark-up tools",
      MARKUP_KINDS,
      EDITOR_KIND_FACT,
      "and",
    ),
  ],
  "jpg-to-pdf": [
    {
      label: "Per-image limit",
      value: `Up to ${MAX_IMAGE_MB} MB per image, assembled on your device into one PDF, or into one PDF per image (bundled as a ZIP when there is more than one).`,
    },
    { label: "Page", value: IMAGE_PAGE_FACT },
    { label: "Page setup", value: IMAGE_PAGE_OPTIONS_FACT },
    // tiff.ts; tiff.test.ts renders the saved pages through pdf.js.
    { label: "Multi-page TIFF", value: TIFF_FACT },
  ],
  "png-to-pdf": [
    {
      label: "Per-image limit",
      value: `Up to ${MAX_IMAGE_MB} MB per image, assembled on your device into one PDF, or into one PDF per image (bundled as a ZIP when there is more than one).`,
    },
    { label: "Page", value: IMAGE_PAGE_FACT },
    { label: "Page setup", value: IMAGE_PAGE_OPTIONS_FACT },
    { label: "Multi-page TIFF", value: TIFF_FACT },
  ],
  "text-to-pdf": [
    {
      label: "Source limit",
      value: `Plain-text sources up to ${MAX_SOURCE_MB} MB, typeset in your browser.`,
    },
    { label: "Page", value: TEXT_PAGE_FACT },
  ],
  "markdown-to-pdf": [
    {
      label: "Source limit",
      value: `Markdown sources up to ${MAX_SOURCE_MB} MB, rendered and typeset in your browser.`,
    },
    { label: "Supported syntax", value: MARKDOWN_SYNTAX_FACT },
    { label: "Page", value: MARKDOWN_PAGE_FACT },
  ],
  "grayscale-pdf": [
    {
      // Not "Two presets": a spelled count must declare the list it counts
      // (`counted-facts.test.ts`), and naming both says it already.
      label: "Quality",
      value: `${grayscalePresetNames} — the resolution each page is rendered at.`,
    },
    {
      label: "Raster output",
      // grayscale.ts renders every page to a single-channel grayscale image
      // (a JPEG, or a lossless plane when that is smaller) and builds a NEW
      // document from those images — nothing of the source's text layer,
      // outline, links or form fields is copied across.
      value:
        "Every page becomes a grayscale image, so text is no longer selectable or searchable, and links, bookmarks and form fields are not carried over.",
    },
    {
      label: "Undecodable images",
      value:
        "An image your browser cannot decode comes out blank, and the result says how many did.",
    },
  ],
  "pdf-to-markdown": [
    {
      label: "Structure",
      value: `The file name becomes the # title, a PDF with more than one page gets a ## Page N heading before each page's text unless you untick Start each page with a Page heading, and short lines set at least ${PDF_TO_MARKDOWN_HEADING_PERCENT}% larger than the body text become headings.`,
    },
    {
      label: "Paragraphs and lists",
      value:
        "Lines that wrap are joined into paragraphs, split where the page leaves a wider gap or indents a line; a line that starts with a list marker (-, *, +, •, ▪ or a number) stays a list item, unless it only wraps a sentence that is still running.",
    },
    {
      label: "Not rebuilt",
      value: `Images, fonts and colours are left out. A table whose cells line up in columns becomes a Markdown table; for the tables as CSV or Excel files, use ${toolName("extract-tables")}.`,
    },
  ],
  "pdf-to-html": [
    {
      label: "Output",
      value:
        "One .html file with its style and pictures inside. It has no scripts and loads nothing from the internet.",
    },
    {
      label: "Not kept",
      value: `Fonts, colours, columns and the place of things on the page. For an editable file that looks closer to the PDF, use ${toolName("pdf-to-word")}. For pictures of the pages, use ${toolName("pdf-to-png")}.`,
    },
  ],
  "pdf-to-epub": [
    {
      label: "Output",
      value:
        "An EPUB 3 e-book with chapters, a table of contents, pictures, and the page numbers of the PDF for readers that show them.",
    },
    {
      label: "Not kept",
      value:
        "Fonts, colours, columns and the place of things on the page. The reader chooses the font and the size.",
    },
  ],
  "pdf-to-text": [
    {
      label: "Output",
      value:
        "The PDF's embedded text as a plain .txt file, previewed on the page before you download it. A second download holds the same text for Excel and older Windows programs.",
    },
  ],
  "pdf-to-excel": [
    {
      label: "Cells",
      // Said "Blank cells are dropped, so a value can shift left" until the
      // wave-1 L03 merge (2026-09-28): the engine then placed cells by column
      // position (workers/pdf-office-export/layout-grid.ts). The limits named
      // here are the ones layout-grid.ts documents as NOT promised;
      // claims-vs-capability.test.ts holds the blank-cell sentence to a
      // decoded XLSX in both directions.
      value: `Every line of text becomes a row, and each value goes in the column it sits in on the page, so an empty cell stays empty. ${XLSX_MERGE_CAVEAT}`,
    },
    {
      label: "Tables",
      value: `For tables detected by their layout, exported as CSV and Excel files, use ${toolName("extract-tables")}.`,
    },
  ],
  "pdf-to-jpg": [rasterFact("pdf-to-jpg")],
  "pdf-to-png": [rasterFact("pdf-to-png")],
  "pdf-to-tiff": [
    {
      label: "Resolutions",
      value: `${orJoin(TIFF_RESOLUTIONS.map((r) => `${r.label} (${r.dpi} DPI)`))}, written into the file. No side of a page passes ${TIFF_MAX_DEVICE_PX.toLocaleString("en-US")} pixels.`,
    },
    {
      label: "Compression",
      value: `${tiffColor("bw").compression} for black and white, ${tiffColor("color").compression} for colour and grayscale. Neither loses a pixel.`,
    },
  ],
  "pdf-to-svg": [
    {
      label: "Output",
      value:
        "One .svg file for each page, at the size of the page. It has no scripts and loads nothing from the internet.",
    },
    {
      label: "Not kept",
      value: `Links, bookmarks, form fields and layers. A scanned page stays a picture. For pixels, use ${toolName("pdf-to-png")}.`,
    },
  ],
  "svg-to-pdf": [
    {
      label: "Output",
      value:
        "One PDF with a page for each drawing. Lines stay lines, text stays text you can select, and photos inside the file keep their pixels.",
    },
    {
      label: "Not kept",
      value:
        "Links you can click, scripts and movement. Pictures and fonts that the file only links to are not fetched, and the result names them.",
    },
  ],
  "verify-pdf-signatures": [
    {
      label: "Signature types",
      value:
        "RSA, ECDSA on P-256, P-384 and P-521, and Ed25519 where the browser has it, with SHA-256, SHA-384 or SHA-512. Older SHA-1 signatures are read, but a match is not taken as proof.",
    },
    {
      label: "What it does not check",
      value:
        "Whether the person is real, whether the issuer is to be trusted, and whether the certificate was cancelled.",
    },
  ],
  "signature-maker": [
    {
      label: "Picture size",
      value: `Cropped to the ink, up to ${SIGNATURE_MAX_EDGE.toLocaleString("en-US")} pixels on its longer side. A small drawing or photo gives a smaller picture: it is never enlarged.`,
    },
    {
      label: "Ink colours",
      value: `${SIGNATURE_INKS.map((ink) => ink.label).join(", ")}, for a drawn or typed signature. A photo keeps the ink it has.`,
    },
  ],
  "compress-pdf": [
    {
      // Was "Two paths": a count with no list behind it. The value names both.
      label: "Where it runs",
      value:
        "Lossless structural repack always runs in your browser; deep image compression is an optional, clearly-labeled secure-server step that needs a native engine.",
    },
  ],
  "ocr-pdf": [
    {
      label: "Languages",
      value: `${OCR_LANGUAGES.length} recognition languages advertised, up to ${MAX_OCR_LANGUAGES} per job — our server's own live report governs which packs are actually installed.`,
    },
  ],
  "summarize-pdf": [
    {
      label: "Free allowance",
      value: aiAllowanceFactFor("summarize-pdf"),
    },
  ],
  "translate-pdf": [
    {
      label: "Free allowance",
      value: aiAllowanceFactFor("translate-pdf"),
    },
    {
      label: "Languages",
      value: `${TRANSLATE_LANGUAGES.length} languages to translate into — the source language is detected automatically, or picked from the same list.`,
    },
  ],
  "request-signatures": [
    {
      label: "Signers",
      value: `Up to ${MAX_REQUEST_SIGNERS} per request, each with at least one named, fillable box: a signature, initials, a date, a name or other text, on any page, up to ${MAX_REQUEST_FIELDS} boxes in all.`,
    },
  ],
  "ai-extract": [
    {
      label: "Free allowance",
      value: aiAllowanceFactFor("ai-extract"),
    },
  ],
  "chat-with-pdf": [
    {
      label: "Free allowance",
      value: aiAllowanceFactFor("chat-with-pdf"),
    },
  ],
};

export function toolFacts(slug: string): readonly ToolFact[] {
  return FACTS[slug] ?? [];
}

/** The slugs with authored facts — exported so tests can pin the scoped set. */
export const FACTS_SLUGS = Object.keys(FACTS);

/* ------------------------------------------------------------------ *
 *  FAQ — derived by construction: every answer is built from the mode,
 *  the governing constants, or a fact above. No entry is speculative.
 * ------------------------------------------------------------------ */

export interface ToolFaqEntry {
  readonly question: string;
  readonly answer: string;
}

/**
 * What an in-browser tool's offline answer says about the network — and what
 * it must NOT say.
 *
 * It said "a dropped connection does not interrupt work in progress", on every
 * in-browser page and six guides. Then it said that with "One exception" — the
 * font a text-drawing engine fetches mid-run — which made the font fetch the
 * ONLY mid-run dependency. It is not: every pdfjs `getDocument` spreads
 * `PDFJS_DOCUMENT_DEFAULTS` (`src/lib/pdf/wasm-assets.ts`), so pdfjs fetches
 * its JPEG 2000 / JBIG2 decoders and its CJK character maps from our origin
 * the moment a page needs one — mid-render, mid-extraction. PDF to JPG, PDF to
 * PNG, Grayscale, Redact, the text extractors and every thumbnail grid depend
 * on that, and the page told readers and Google otherwise.
 *
 * So the answer makes no exclusivity claim at all. It says the engine arrives
 * in parts, and then names each document-dependent fetch the tool's runner can
 * actually reach. `tool-page-substance.test.ts` DISCOVERS the fetch sites (every
 * `fetch(` and every `getDocument` in the code a runner calls) and walks each
 * runner's call graph to them, so this table is held to the code in both
 * directions, and a runner that reaches an unclassified fetch fails loudly.
 */
export type MidRunFetch =
  | "drawing-font"
  | "handwriting-font"
  | "image-decoder"
  | "picture-decoder"
  | "character-map";

export const MID_RUN_FETCH_SENTENCE: Readonly<Record<MidRunFetch, string>> = {
  "drawing-font":
    "Drawing text in a script outside the Western European alphabet downloads a matching font from our site the first time it is needed, and that step needs a connection.",
  // Signature Maker (2026-12-26): it draws a typed name and no other text.
  "handwriting-font":
    "Typing a name downloads the handwriting fonts from our site the first time they are needed, and that step needs a connection.",
  "image-decoder":
    "Rendering a page that holds a JPEG 2000 or JBIG2 image, as scanned documents often do, downloads an image decoder from our site the first time it is needed, and that step needs a connection.",
  // The same decoders for a tool that renders no page (2026-12-23).
  "picture-decoder":
    "Reading a JPEG 2000, JBIG2 or CCITT fax image, which scanned documents often hold, downloads an image decoder from our site the first time it is needed, and that step needs a connection.",
  "character-map":
    "Chinese, Japanese or Korean text whose font is not embedded in the PDF needs a character map, downloaded from our site the first time it is needed, and that step needs a connection.",
};

/**
 * Per runner, the document-dependent fetches its call graph reaches. A full
 * `Record` over `RunnerKind`, so a new runner is a compile error until someone
 * decides — and the test then checks the decision against the code.
 */
export const RUNNER_MID_RUN_FETCHES: Readonly<
  Record<RunnerKind, readonly MidRunFetch[]>
> = {
  // The contents page draws each file's name (2026-10-25).
  merge: ["image-decoder", "character-map", "drawing-font"],
  // "By text" reads each page's text through pdf.js (2026-10-25); the cut
  // picker under Custom ranges renders page thumbnails (2026-11-08).
  split: ["image-decoder", "character-map"],
  rotate: ["image-decoder", "character-map"],
  "delete-pages": ["image-decoder", "character-map"],
  "extract-pages": ["image-decoder", "character-map"],
  organize: ["image-decoder", "character-map"],
  compress: [],
  "pdf-to-text": ["character-map"],
  "pdf-to-markdown": ["character-map"],
  "text-to-pdf": ["drawing-font"],
  "markdown-to-pdf": ["drawing-font"],
  "image-to-pdf": [],
  "pdf-to-image": ["image-decoder", "character-map"],
  "pdf-to-tiff": ["image-decoder", "character-map"],
  // The text is read, and the pages with pictures are drawn.
  "pdf-to-html": ["image-decoder", "character-map"],
  "pdf-to-epub": ["image-decoder", "character-map"],
  // The page preview renders the page (audit page-numbers#7, 2026-12-06).
  "page-numbers": ["image-decoder", "character-map", "drawing-font"],
  // The live preview renders the page (audit watermark-pdf#1, 2026-11-22).
  watermark: ["image-decoder", "character-map", "drawing-font"],
  // The page preview renders the page and reads its text to find overlaps
  // (audit header-footer#6, 2026-11-29).
  "header-footer": ["image-decoder", "character-map", "drawing-font"],
  // Auto renders every page through pdf.js to find its margins (2026-10-24).
  crop: ["image-decoder", "character-map"],
  sign: ["image-decoder", "character-map", "drawing-font"],
  // A redrawn answer outside the Western alphabet is drawn with a
  // downloaded face (audit flatten-pdf#5, 2026-11-29); "Flatten to images"
  // draws every page through pdf.js (audit flatten-pdf#4, 2026-11-29).
  flatten: ["image-decoder", "character-map", "drawing-font"],
  // The placement preview renders a base page and the overlay page
  // (audit overlay-pdf#6, 2026-11-29).
  overlay: ["image-decoder", "character-map"],
  grayscale: ["image-decoder", "character-map"],
  // "Flatten only pages with boxes" draws form answers into the pages
  // without a box, an answer outside the Western alphabet with a downloaded
  // face (review finding 3, 2026-11-29).
  redact: ["image-decoder", "character-map", "drawing-font"],
  // A value outside the Western alphabet is drawn with a downloaded face
  // (audit fill-forms#6, 2026-11-22). The page beside the rows is drawn
  // through pdf.js, and the words printed beside each box are read with it
  // (finding forms-3, 2026-12-28).
  "fill-forms": ["image-decoder", "character-map", "drawing-font"],
  // The page preview draws the selected card's page through pdf.js
  // (backlog #17, 2026-11-17): an image decoder or a character map when a
  // page needs one. A resized existing field whose answer is outside the
  // Western alphabet is redrawn with a downloaded face (review finding 8,
  // 2026-11-29).
  "create-forms": ["image-decoder", "character-map", "drawing-font"],
  annotate: ["image-decoder", "character-map", "drawing-font"],
  edit: ["image-decoder", "character-map", "drawing-font"],
  // JPEG 2000, JBIG2, CCITT and CMYK pictures are decoded by pdf.js, one at a
  // time (2026-12-23); no text is read, so no character map.
  "extract-images": ["picture-decoder"],
  // Show changes on the pages draws both files' pages and their text
  // through the viewer's open (2026-11-15): an image decoder too.
  compare: ["image-decoder", "character-map"],
  scan: [],
  metadata: [],
  // The page picker under Selected pages renders thumbnails (2026-11-08).
  resize: ["image-decoder", "character-map"],
  "n-up": [],
  // The cut preview draws the first page to be split through pdf.js
  // (audit split-pdf-pages-in-half#1, 2026-11-22).
  "split-half": ["image-decoder", "character-map"],
  // Every page is drawn and its text read for search and selection
  // (2026-11-10): pdf.js fetches an image decoder or a character map when
  // a page needs one.
  view: ["image-decoder", "character-map"],
  // pdf.js opens the file and draws no page of it.
  "verify-signatures": [],
  // The panel's own fonts and nothing else: no page is drawn.
  "signature-maker": ["handwriting-font"],
};

/** The document-dependent fetches the tool behind `slug` can make mid-run. */
export function midRunFetches(slug: string): readonly MidRunFetch[] {
  const kind = getRunnerKind(slug);
  if (!kind) throw new Error(`midRunFetches: ${slug} mounts no runner`);
  return RUNNER_MID_RUN_FETCHES[kind];
}

/**
 * Does the runner behind `slug` read page CONTENT with pdf.js — so a file
 * arriving there should warm pdf.js and its worker (`warmPdfjs`)?
 *
 * Derived, never typed: a `character-map` fetch is classified (in
 * `offline-answer.test.ts`, by walking each runner's call graph) exactly when
 * the runner reaches a `getDocument` that spreads `PDFJS_DOCUMENT_DEFAULTS`
 * AND evaluates page content — and every `getDocument` in shipped source
 * spreads those defaults. That is the property the warm-up wants: a metadata
 * read alone (the encryption probe, reached only for a locked file) is not
 * counted, so a pdf-lib writer is not made to fetch the worker for it.
 * Over-approximate in the direction that costs only bandwidth: a runner that
 * reaches pdf.js only in one mode (Split "by text") is warmed in every mode.
 */
export function runnerReadsWithPdfjs(slug: string): boolean {
  const kind = getRunnerKind(slug);
  return (
    kind !== undefined && RUNNER_MID_RUN_FETCHES[kind].includes("character-map")
  );
}

/** How the engine arrives — true of every in-browser tool, exclusive of nothing. */
export const ENGINE_ARRIVES_FACT =
  "The page and its processing engine load over the network, and parts of the engine are fetched the first time a step needs them. The processing itself runs on your device.";

/**
 * The in-browser offline answer for one tool: how the engine arrives, then
 * every fetch its runner can make because of what is in the document.
 */
export function offlineAnswer(slug: string): string {
  return [
    ENGINE_ARRIVES_FACT,
    ...midRunFetches(slug).map((f) => MID_RUN_FETCH_SENTENCE[f]),
  ].join(" ");
}

/** The list a reader types to pick every other page (parsed by `parsePageList`). */
export const EVERY_OTHER_PAGE_EXAMPLE = "2, 4, 6, 8";

/** A document-level part of a PDF: what a page tool's export may or may not keep. */
export type DocumentPart =
  | "bookmarks"
  | "form"
  | "titleAuthor"
  | "pageLabels"
  | "language"
  | "attachments"
  | "tags";

export const DOCUMENT_PARTS: readonly DocumentPart[] = [
  "bookmarks",
  "form",
  "titleAuthor",
  "pageLabels",
  "language",
  "attachments",
  "tags",
];

/** Each part as the answers name it, in a list. */
const DOCUMENT_PART_NAME: Record<DocumentPart, string> = {
  bookmarks: "bookmarks",
  form: "fillable form fields",
  titleAuthor: "the title and author",
  pageLabels: "page labels",
  language: "the document language",
  attachments: "attached files",
  tags: "a tagged PDF's accessibility tags",
};

/** How a page tool's export differs from its state's plain sentence. */
export interface PageToolKeepsOptions {
  /** Organize: a plan that only turns pages is saved in place. */
  inPlaceWhenOnlyTurned?: boolean;
  /** Split: attached files go into the first piece only. */
  attachmentsFirstPieceOnly?: boolean;
}

/** The two document states the page assembler builds (`AssembleOptions`). */
export type PageToolState = "subset" | "merge";

/**
 * What each state of the page assembler (`src/lib/pdf/page-copy.ts`
 * `AssembleOptions`, with `document-structure.ts`) carries besides the pages.
 * `tool-page-substance.test.ts` runs the engine each page runner calls on a
 * PDF that has every part and holds the served answer's state to this table.
 */
export const PAGE_TOOL_CARRIES: Readonly<
  Record<PageToolState, Readonly<Record<DocumentPart, boolean>>>
> = {
  subset: {
    bookmarks: true,
    form: true,
    titleAuthor: true,
    pageLabels: true,
    language: true,
    attachments: true,
    tags: false,
  },
  merge: {
    bookmarks: true,
    form: true,
    titleAuthor: false,
    pageLabels: false,
    language: false,
    attachments: false,
    tags: false,
  },
};

/** How bookmarks and fields come across, in each state that keeps both. */
const BOOKMARKS_AND_FORM: Record<PageToolState, string> = {
  subset:
    "Bookmarks and form fields travel with the pages you keep: a bookmark to a kept page still opens it, and the kept pages' fields stay fillable with their values. A bookmark that opens only a page you left out is not carried.",
  merge:
    "Every file's bookmarks come across, one file's after another, and every file's form fields stay fillable with their values; a field whose name an earlier file already uses is renamed, so two copies of one form keep separate answers.",
};

/** The parts whose names are plural nouns ("page labels"), for the verb. */
const PLURAL_PART_NAMES: ReadonlySet<DocumentPart> = new Set<DocumentPart>([
  "bookmarks",
  "form",
  "titleAuthor",
  "pageLabels",
  "attachments",
  "tags",
]);

/**
 * Split PDF's pieces: only the first piece written takes the attached files
 * (`splitPdf`), and By file size takes none (`splitPdfBySize`), so one
 * attachment is not copied into every piece or counted against every
 * piece's size. `tool-page-substance.test.ts` measures a later piece.
 */
export const FIRST_PIECE_ATTACHMENTS =
  "Attached files go into the first file only, so a large one is not copied into every file; By file size leaves them out, so they do not count against the size you set.";

const capitalized = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

/**
 * What a page tool's export keeps, composed from {@link PAGE_TOOL_CARRIES}:
 * so the sentence and the table cannot disagree, and the test holds the
 * table to the engine. `inPlaceWhenOnlyTurned` is Organize's: a plan that
 * keeps every page once, in order, is saved in place (`organizePages`), and
 * stamp() still rewrites its Producer, Creator and ModDate — the sentence said
 * it "keeps everything" until 2026-10-08 (tool-page-substance.test.ts runs
 * that plan and requires each rewritten entry to be named).
 */
export function pageToolKeeps(
  state: PageToolState,
  {
    inPlaceWhenOnlyTurned = false,
    attachmentsFirstPieceOnly = false,
  }: PageToolKeepsOptions = {},
): string {
  const carries = PAGE_TOOL_CARRIES[state];
  if (!carries.bookmarks || !carries.form) {
    throw new Error(
      `pageToolKeeps: no sentence for a ${state} export that drops bookmarks or the form`,
    );
  }
  // Split's pieces say where the attached files go in a sentence of their own.
  const firstPiece = attachmentsFirstPieceOnly && carries.attachments;
  const others = DOCUMENT_PARTS.filter(
    (p) =>
      p !== "bookmarks" && p !== "form" && !(firstPiece && p === "attachments"),
  );
  const kept = others
    .filter((p) => carries[p])
    .map((p) => DOCUMENT_PART_NAME[p]);
  const droppedParts = others.filter((p) => !carries[p]);
  const dropped = droppedParts.map((p) => DOCUMENT_PART_NAME[p]);
  // "Accessibility tags are", "the document language is".
  const plural =
    droppedParts.length > 1 ||
    droppedParts.some((p) => PLURAL_PART_NAMES.has(p));
  return [
    BOOKMARKS_AND_FORM[state],
    kept.length > 0 ? `The file also keeps ${listed(kept)}.` : "",
    dropped.length > 0
      ? `${capitalized(listed(dropped))} ${plural ? "are" : "is"} not carried.`
      : "",
    firstPiece ? FIRST_PIECE_ATTACHMENTS : "",
    inPlaceWhenOnlyTurned
      ? "If you only turn pages, the export is not rebuilt at all: the file is saved in place and keeps everything, attached files and tags included, except its Producer and Creator entries, which now name pdf.xyz, and its modification date, which becomes the time you exported."
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** The bookmarks question's answer for a page tool in `state`. */
export function pageToolKeepsAnswer(
  state: PageToolState,
  options: PageToolKeepsOptions = {},
): string {
  return `Yes. ${pageToolKeeps(state, options)}`;
}

/**
 * The bookmarks question, asked of every runner whose engine builds its
 * export through the page assembler.
 *
 * CHANGED 2026-10-06 (history kept). This answered "No. " + PAGE_REBUILD_KEEPS
 * — "the export is rebuilt from the pages alone, so the document's bookmarks
 * and its fillable form are not carried over" — on Organize, Delete, Merge,
 * Split and Extract, and in the Delete Pages guide. That was true when the
 * engines called `copyPages` into `PDFDocument.create()`, and wave 1's page
 * assembler made it false: a subset carries the bookmarks, the kept pages'
 * form, the title, author, page labels and language, and a merge every file's
 * bookmarks and form. The test meant to hold the sentence to the engine read
 * a fixture whose outline had no items, so "No" passed for every engine. The
 * answer is now composed from PAGE_TOOL_CARRIES, and
 * `tool-page-substance.test.ts` runs each runner's engine on a file with a
 * real bookmark, form, title and attachment and holds the table to it.
 */
function rebuildEntry(
  tool: Tool,
  state: PageToolState,
  options: PageToolKeepsOptions = {},
): ToolFaqEntry {
  return {
    question: `Does ${tool.name} keep bookmarks and form fields?`,
    answer: pageToolKeepsAnswer(state, options),
  };
}

/**
 * Names Split PDF gives two pieces of `report.pdf`, built by the same
 * `buildSplitParts` the runner calls — so the example cannot drift from the
 * names a reader actually downloads.
 */
export const SPLIT_NAME_EXAMPLES: readonly string[] = buildSplitParts(
  "report",
  [
    { start: 0, end: 2 },
    { start: 3, end: 3 },
  ],
).map((part) => part.name);

/**
 * Asked of the in-browser tools that read a PDF's text layer and nothing else
 * (`extractPdfText` performs no OCR, and says so by returning `hasText:false`).
 */
function scannedTextEntry(tool: Tool): ToolFaqEntry {
  return {
    question: `Does ${tool.name} work on a scanned PDF?`,
    answer: `Not on its own. ${tool.name} reads the text a PDF already contains, and a scanned page is a picture with no text inside it, so there is nothing to read. Run the scan through ${toolName("ocr-pdf")} first, then use the result here.`,
  };
}

/** A whole-number percentage of a 0–1 share, as the answers print it. */
const percent = (share: number) => Math.round(share * 100);

/** "Label (N DPI)" for each preset, the way the runners label their buttons. */
const dpiChoices = (presets: readonly { label: string; dpi: number }[]) =>
  listed(
    presets.map((p) => `${p.label} (${p.dpi} DPI)`),
    "or",
  );

/**
 * Questions only one runner can answer, keyed by the runner a tool mounts
 * (`getRunnerKind`) so the two tools sharing a runner cannot drift apart.
 * Every answer is either a constant the engine draws with or a behaviour a
 * test runs the engine to confirm — never a description of a UI nobody built.
 */
function runnerFaq(tool: Tool): ToolFaqEntry[] {
  switch (getRunnerKind(tool.slug)) {
    case "organize":
      return [
        {
          question: `Can I undo a change in ${tool.name}?`,
          answer:
            "Yes. “Undo” and “Redo” (Ctrl/⌘+Z and Ctrl/⌘+Shift+Z) step back and forward through your moves, rotations, duplicates and deletions before you export, and “Reset” returns the board to the file as you opened it. Your original file is never changed — the export is a new PDF.",
        },
        rebuildEntry(tool, "subset", { inPlaceWhenOnlyTurned: true }),
      ];
    case "delete-pages":
      return [
        rebuildEntry(tool, "subset"),
        {
          question: "How do I delete every other page?",
          answer: `Press “Even pages” to select pages 2, 4, 6 and so on, the blank backs of a double-sided scan, or “Odd pages” for 1, 3, 5 and so on; “Delete” then removes them. For any other pattern, type the pages as a list — for example ${EVERY_OTHER_PAGE_EXAMPLE} — and press “Select”.`,
        },
        {
          question: "Can I get a deleted page back?",
          answer:
            "Yes, from your original: it is never changed. The download is a new PDF, so every page you removed is still in the file on your device.",
        },
      ];
    case "rotate":
      return [
        {
          question: `Does rotating reduce the quality of my PDF?`,
          answer:
            "No. The turn is saved as each page's orientation setting in the file; the page's text, images and drawings are left as they are, not re-rendered.",
        },
        {
          question: "Is the rotation permanent?",
          answer:
            "Yes — it is saved in the PDF you download, so every viewer shows the pages the way you turned them.",
        },
      ];
    case "image-to-pdf":
      return [
        {
          question: `What page size does ${tool.name} use?`,
          answer: `${IMAGE_PAGE_FACT} To change it, pick another option before you create the PDF. ${IMAGE_PAGE_OPTIONS_FACT}`,
        },
        {
          question: "Can I get a separate PDF for each image?",
          answer: `Yes. Under Output, choose ${IMAGE_OUTPUTS.find((o) => o.id === "per-image")!.label}: each image becomes its own one-page PDF, named after the image (holiday.jpg becomes holiday.pdf), and when there is more than one image they download together as one ZIP.`,
        },
        {
          question: `Can I combine several images into one PDF?`,
          answer:
            "Yes — each image becomes one page, in the order shown. Drag an image onto another's place, or use “Move up” and “Move down”, to change it before you create the PDF.",
        },
        ...(tool.accept.includes("PNG")
          ? [
              {
                question: "What happens to transparent areas of a PNG?",
                answer:
                  "They show as white: each page is filled white before the image is drawn on it.",
              },
            ]
          : []),
      ];
    case "pdf-to-image": {
      const format = rasterFormatForSlug(tool.slug);
      const ext = format.toUpperCase();
      return [
        {
          question: `What resolution are the ${ext} images?`,
          answer: `You choose: ${RASTER_RESOLUTION_CHOICES}. Higher DPI gives sharper, larger files. ${CUSTOM_DPI_CEILING_SENTENCE} A larger page is rendered lower at the presets too.`,
        },
        {
          question: `Do I get one ${ext} or a ZIP?`,
          answer: `A one-page PDF downloads as a single ${ext} named after your file. When you render more than one page, they go into one ZIP, named in reading order — for example ${pageImageName("report.pdf", 2, 12, format)} — and the first ${RASTER_PREVIEW_LIMIT} pages can also be saved one by one from their previews.`,
        },
        {
          question: "Can I convert only some pages?",
          answer: `Yes. Choose “Select pages” and type the pages you want — for example 1-3, 5 for pages 1 to 3 and page 5. Each image keeps its page number from the PDF, so page 5 of a 12-page file is ${pageImageName("report.pdf", 4, 12, format)}, and a single page you pick downloads on its own.`,
        },
        {
          question: `Can I save the ${ext} images in black and white?`,
          // HISTORY: until the review of audit pdf-to-jpg#7 / pdf-to-png#3
          // (2026-12-06) both answers said "Yes. Choose Grayscale ...",
          // beside the new Black & white chip; raster-page-claims.test.ts
          // reads the served answer for the chip's label and its hint.
          answer:
            format === "jpg"
              ? `Yes. Choose Grayscale for shades of grey: each page is saved as a single-channel grayscale JPEG, which is also smaller than the colour version. Choose ${BLACK_WHITE_LABEL} for pure black and white. ${BLACK_WHITE_HINT.jpg}`
              : `Yes. Choose ${BLACK_WHITE_LABEL} for pure black and white. ${BLACK_WHITE_HINT.png} Choose Grayscale for shades of grey instead; that PNG keeps the browser's usual colour format, so it holds grey pixels rather than a single grey channel, and it is still lossless.`,
        },
      ];
    }
    case "text-to-pdf":
      return [
        {
          question: `What does the PDF from ${tool.name} look like?`,
          answer: `${TEXT_PAGE_FACT} The font cannot be changed.`,
        },
      ];
    case "markdown-to-pdf":
      return [
        {
          question: "Which Markdown does it support?",
          answer: MARKDOWN_SYNTAX_FACT,
        },
        {
          question: `What does the PDF from ${tool.name} look like?`,
          answer: `${MARKDOWN_PAGE_FACT} The margins and fonts cannot be changed.`,
        },
      ];
    /*
     * Below: the questions a searcher asks of each remaining in-browser tool
     * (audited at 67e8d0f, twenty-eight pages answered only the templated
     * upload / offline / size questions). `tool-faq-substance.test.ts` runs the
     * engine each answer describes and reads the answer off the served page.
     */
    case "merge":
      return [
        {
          question: "Can I merge PDFs with different page sizes?",
          answer:
            "Yes. Every page keeps its own size and orientation: nothing is resized or turned to match the others, so a Letter page and an A4 page sit side by side in the merged file, each as it was.",
        },
        {
          question: "Can I merge password-protected PDFs?",
          answer: `Yes, with the owner password. A password-protected or restricted PDF is turned away when you add it, with a note saying so and an Owner password field under it; type the owner password there (or, for a file whose author set no restrictions, the password that opens it) and the file joins the merge, checked in your browser. Or remove the password with ${toolName("unlock-pdf")} first, then add the unlocked copy.`,
        },
        rebuildEntry(tool, "merge"),
      ];
    case "split":
      return [
        {
          question: `How are the files from ${tool.name} named?`,
          answer: `After your file, then each piece's number and the pages it holds — for example ${listed(SPLIT_NAME_EXAMPLES)}. More than one piece downloads as a ZIP; a single piece saves as a PDF.`,
        },
        rebuildEntry(tool, "subset", { attachmentsFirstPieceOnly: true }),
      ];
    case "extract-pages":
      return [
        {
          question: `Can ${tool.name} change the order of the pages?`,
          answer: `No. The new PDF keeps the pages you pick in their original order, whatever order you pick them in. To put pages in a new order, use ${toolName("organize-pages")}.`,
        },
        rebuildEntry(tool, "subset"),
      ];
    case "compress":
      // A hybrid tool: the privacy answers above already split the two paths,
      // and these keep the same split — the browser step is lossless, and only
      // the worker step the user starts changes any pixel.
      return [
        {
          question: "Does compressing reduce the quality of my PDF?",
          answer: `Not in your browser: that step re-saves the same pages, packed more tightly, and every page looks exactly as before. Only the optional secure-server step changes quality — it lowers the resolution of colour and gray images sharper than the level you pick: ${dpiChoices(DEEP_COMPRESSION_PRESETS)}. On every level, black-and-white images are never taken below ${DEEP_MONO_MIN_DPI} DPI, so scanned text stays legible. Its Grayscale switch is off unless you tick it: ${DEEP_COMPRESSION_GRAYSCALE_HINT}`,
        },
        {
          question: "How much smaller will my PDF get?",
          answer: `That depends on what the file holds, so no figure is promised in advance. The in-browser step measures the exact saving before you download, and offers the download only when the file got smaller. Whenever images make up ${percent(IMAGE_HEAVY_SHARE)}% or more of the file, it points you to the secure-server step, which is where the images themselves are made smaller — even when the lossless repack also saves ${percent(LOSSLESS_MIN_RATIO)}% or more.`,
        },
      ];
    case "sign":
      return [
        {
          question: `Is a signature from ${tool.name} legally binding?`,
          answer: `That depends on the document, the law that governs it and the person who receives it — pdf.xyz cannot decide it for you. What ${tool.name} makes is a visible mark on the page: you ${listed(
            SIGNATURE_SOURCES.map((s) => SIGNATURE_SOURCE_FACT[s]),
            "or",
          )}. It is not a certificate-based digital signature — the file carries no certificate and nothing that would show a later change. Where a verifiable signature is required, use a certificate-based signing service.`,
        },
        {
          question: "Can I sign more than one page?",
          answer: `Yes. Once a signature is made, click on every page where it goes: each click places another copy, and each can be dragged and resized on its own. All of them are written into the file in one pass when you press Apply & download.`,
        },
      ];
    case "edit":
      return [
        {
          question: `Can ${tool.name} change the text already in my PDF?`,
          answer: `Yes, by the line or by the paragraph: choose Edit text, click a line and retype it, or choose Paragraph and retype one that gets a solid outline (plain left-aligned text in one style), which wraps inside its own width and does not move the text below. When you apply, the old words are removed from the file and the new ones are written where they began, in their own font when that font can write every character, otherwise in the closest standard font, or a Noto font for other alphabets. Text you did not edit is kept as it was, except that a line you make longer moves its last words along. A scanned page has no text to change, and the invisible text ${toolName("ocr-pdf")} adds is not offered either: to change a scan's words, use ${toolName("pdf-to-word")} with “${WORD_OCR_LABEL}” ticked. Text nested inside embedded objects is refused. The editor also places ${listed(
            EDITOR_KINDS.filter((k) => k !== "textedit").map(
              (k) => EDITOR_KIND_FACT[k],
            ),
          )}. To rework a whole document, convert the file with ${toolName("pdf-to-word")}.`,
        },
        {
          question: "How do I cover something up?",
          answer: `Draw a Whiteout box over it. That hides it on the page, but the text underneath is still in the file, where it can be selected, copied or searched. To remove it, draw a Redact box instead: the text and picture pixels under it are removed from the file when you apply.`,
        },
      ];
    case "annotate":
      return [
        {
          // WAS "No. Annotate PDF draws its … into the page itself rather
          // than adding comment objects" — true until #230 (2026-10-29) added
          // "Save markups as comments" beside Apply, and served false for a
          // day after it. Both halves are now derived from the kind lists.
          question: "Will my markup show up as comments in other PDF readers?",
          answer: `Not by default. Flatten into the page, the default beside Apply & download, draws ${tool.name}'s ${listed(
            MARKUP_KINDS.filter((k) => isCommentKind(k)).map(
              (k) => EDITOR_KIND_FACT[k],
            ),
          )} into the page itself, so a reader shows them as part of the page, not as comments. ${STICKY_STAYS_COMMENT} Choose Save markups as comments and they are written as standard PDF annotations instead, as are ${COMMENT_KINDS.filter(
            (k) => !(MARKUP_KINDS as readonly string[]).includes(k),
          )
            .map((k) => EDITOR_KIND_FACT[k])
            .join(
              ", and ",
            )}: other PDF apps list them as comments and can select, edit or delete them. The ${listed(
            MARKUP_KINDS.filter((k) => !isCommentKind(k)).map(
              (k) => EDITOR_KIND_FACT[k],
            ),
          )} are always drawn into the page, because a comment can be deleted by whoever opens the file. On a PDF whose author restricted changes, markups are always saved as comments, and only if the author allows comments, until the owner password is entered.`,
        },
        {
          question: "How do I place a highlight?",
          // WAS "A highlight is a see-through box, so it tints whatever lies
          // under it rather than following the words" until 2026-11-08,
          // when a press on text began selecting words (audit annotate-pdf#3).
          answer: `Highlight is the tool the editor opens on: press on a word and drag to the last word you want, and the highlight follows the selected text line by line; a click marks one word. Where there is no selectable text, such as a scanned page, the same drag draws a see-through box you can resize from its handles.`,
        },
      ];
    case "watermark":
      return [
        {
          question: "Can I use an image or logo as the watermark?",
          answer: `Yes: switch the Watermark type to Image and drop a PNG or JPEG. Image size sets its width as a share of the page width, and it takes the same opacity, angle, position and tiling as text. For a full letterhead kept as a PDF, ${toolName("overlay-pdf")} draws a page of that PDF on each of yours instead.`,
        },
        {
          question: "Can someone remove the watermark?",
          answer:
            "Not by switching it off: it is drawn into every page's content, not added as a layer or a comment a reader can hide. Anyone with a PDF editor can still delete drawn text, though, so a watermark labels a document; it does not lock it.",
        },
      ];
    case "page-numbers":
      return [
        {
          question: "Can I leave the cover page unnumbered?",
          answer:
            "Yes. Set “Start on page” to the first page that should carry a number — the pages before it are left as they are — and “First number” to the number that page should show. {total} is the last number printed: “First number” plus the count of numbered pages, minus one. Set “First number” to the same value as “Start on page” and the cover is counted, so {total} is the document's full page count. Ticking “Leave the cover unnumbered” does the same for a one-page cover: page 1 is counted but carries no number.",
        },
      ];
    case "header-footer":
      return [
        {
          question: "What can a header or footer show?",
          answer:
            "Any text you type, plus {n} for the page number, {total} for the number of pages and {date} for today's date, written the way your device writes dates — or, when that form has characters none of our fonts can draw beside your text, in Latin digits in the same order, or as YYYY-MM-DD. Each band has a left, a center and a right box, one line each, and can use all three at once.",
        },
        {
          question: "Can I leave the first page without a header or footer?",
          answer:
            "Yes. Open “Pages” under the footer and tick “Leave the cover page blank”: page 1 gets nothing but still counts as “First number”, so page 2 shows the number after it. To leave more pages bare, set “Start on page” to the first page that should carry the lines and “First number” to the {n} it shows; “Skip last pages” leaves pages at the end bare and uncounted. {total} is the last number printed.",
        },
      ];
    case "crop":
      return [
        {
          question: "Does cropping delete what is outside the crop?",
          answer: `No. ${tool.name} changes each page's visible area — the crop box every viewer and printer follows — so what lies outside it is hidden, not removed, and is still in the file. To take something out for good, use ${toolName("redact-pdf")}.`,
        },
        {
          question: "What units are the crop margins in?",
          answer: `Points, measured in from each edge — ${PT_PER_INCH} points to an inch. A page is never cropped smaller than ${MIN_CROP_DIMENSION} points in either direction.`,
        },
      ];
    case "flatten":
      return [
        {
          question: `What does ${tool.name} flatten?`,
          answer:
            "Each fillable form field — text boxes, checkboxes, radio buttons, dropdowns, list boxes and push buttons — is drawn into the page as it appears and removed as a field, unless it cannot be drawn: then it is left interactive and listed in the result with the reason. Signature fields are always left as signature fields.",
        },
        {
          question: "What if my PDF has no form fields?",
          answer:
            "Nothing is flattened: the file is re-saved as it is, and the result says no fillable form fields were found. A dynamic XFA form, whose fields exist only in Adobe's XFA layer, is refused instead, before anything is saved.",
        },
        {
          question: "Can every filled form be flattened?",
          answer:
            "Not every one. An answer that has to be redrawn and holds characters outside the basic PDF alphabet — Bengali, Chinese or Greek, for example — is drawn with a matching Noto font saved inside the PDF. A field whose answer no font we ship can draw, such as Arabic or Hebrew, is left interactive and listed with the reason, and the rest of the form is flattened. A dynamic XFA form is refused before anything is saved.",
        },
        {
          question: "Can a flattened form be edited again?",
          answer:
            "Not the fields that were flattened: each one is drawn into the page and removed as a field, so no PDF reader offers it for editing. Signature fields stay signature fields, and any field the result lists as left as-is is still editable. Keep your original if you might need to change an answer.",
        },
        {
          question: `Does ${tool.name} flatten comments and annotations too?`,
          answer:
            "Only if you tick Also flatten comments and markup. Without it, only fillable form fields are flattened: text boxes, checkboxes, radio buttons, dropdowns, list boxes and push buttons. Layers are never flattened.",
        },
      ];
    case "overlay":
      return [
        {
          // CHANGED 2026-11-17: said "its first page is drawn over every page
          // of your document", false of three paging modes and of Selected
          // pages. Served on /tools/overlay-pdf through factFaq (pageFaq
          // keeps it beside the authored FAQ), as a visible answer and in the
          // FAQPage JSON-LD.
          question: "Can I add a letterhead or logo to every page?",
          answer: `Yes. Save it as a PDF and add it as the overlay. A one-page overlay is drawn over every page of your document, or only the pages you list. With a multi-page overlay you choose how its pages map to yours: ${overlayPagingLabels}.`,
        },
        {
          question: "How is the overlay sized on each page?",
          answer: `${OVERLAY_FITS.map((f) => `${f.label}: ${f.hint}`).join(" ")} Your own pages keep their size either way.`,
        },
      ];
    case "grayscale":
      return [
        {
          question: "Can I still select and search the text after converting?",
          answer:
            "No. Every page is rendered to a grayscale image and the PDF is rebuilt from those images, so text, links and form fields become part of the picture. Keep your original for anything you need to search or copy.",
        },
        {
          question: `What resolution does ${tool.name} use?`,
          answer: `You choose: ${dpiChoices(GRAYSCALE_DPI_PRESETS)}. A higher setting gives sharper pages and a larger file.`,
        },
      ];
    case "fill-forms":
      return [
        {
          question:
            "Can I stop the answers being changed after I fill them in?",
          answer:
            "Yes. Tick “Flatten after filling”: the values are drawn into the page and the fields removed, so the download can no longer be edited as a form. Leave it unticked and the fields stay fillable.",
        },
        {
          question: `Why does ${tool.name} find no fields in my PDF?`,
          answer: `Because the PDF has no fillable form. A scanned form, or one with only printed lines and boxes, has nothing to fill. Add fields with ${toolName("create-forms")} first (its Find fields suggests some for you to check and add), or place text with ${toolName("edit-pdf")}. A form built only in XFA, an older dynamic format, is not read either.`,
        },
      ];
    case "create-forms":
      return [
        {
          question: `Can ${tool.name} add a signature field?`,
          answer: `No. It adds ${listed(
            NEW_FIELD_TYPES.map((t) => FIELD_TYPE_FACT[t]),
          )}. ${toolName("edit-pdf")} can: drag out a signature field onto the page with the tools in its ${EDITOR_FORMS_GROUP} group, or press Find fields there and check what it suggests, in your browser, ready for someone to sign. To sign a document yourself, use ${toolName("sign-pdf")}.`,
        },
        {
          question: "How do I place a field?",
          answer: `On the page preview: select the field, then click where its bottom-left corner belongs, drag its box, or move it with the arrow keys. Or type it: pick the “Page”, then set “X” and “Y” — points from the page's bottom-left corner, ${PT_PER_INCH} to an inch. Either way the field's card shows the numbers, and its “Width” and “Height” are typed there. Or press “Find fields”: a suggestion you check and add arrives as a card with all of its numbers filled in.`,
        },
      ];
    case "extract-images":
      return [
        {
          question: "Are the images extracted at full quality?",
          answer:
            "Yes. Each image is taken out of the file at its own resolution: a JPEG is saved byte for byte, and other images become lossless PNGs. A PNG differs from the stored picture in a few cases: CMYK and other print colours are converted to RGB, a JPEG 2000 image in calibrated colour (CalRGB or CalGray) is converted to plain RGB or gray, a JPEG 2000 image with more than 8 bits per channel is saved at 8, and a JPEG 2000 image too large for your browser is saved smaller. The results name each image this happened to.",
        },
        {
          question: "Why are some images skipped?",
          answer:
            "Some ways of storing an image are not read yet: spot-colour and Lab images stored as plain pixels, palette images built on them or on CMYK, black-and-white pictures stored as stencil masks, and images written inline in a page's drawing instructions. An image that cannot be decoded is skipped too. Each is listed as skipped, with the reason, instead of being guessed at. A damaged scan can still decode with part of the picture wrong, often with no warning. JPEG 2000, fax-style (CCITT and JBIG2) and CMYK images come out as PNGs.",
        },
      ];
    case "compare":
      return [
        {
          question: `What does ${tool.name} compare?`,
          answer:
            "The selectable text, line by line, plus the page count and the file size. Overlay pages also lays each page of the second file over the page with the same number in the first, in grayscale at about 150 dpi, and marks where the ink differs, so a moved image, a stamp or a pale watermark shows there; a colour change that keeps about the same lightness, or a difference smaller than a few pixels, does not, and a small change of shade in thin lines or small text may be missed.",
        },
        {
          question: `What counts as a change in ${tool.name}?`,
          answer:
            "A line of selectable text that is in one PDF and not the other. Lines only in the first PDF are listed as removed (-), and lines only in the second as added (+), each under the page it sits on in both files, and inside a line that was edited rather than replaced, the words that differ are marked. Extra spaces inside a line and blank lines are ignored.",
        },
        {
          question: `Can ${tool.name} compare scanned PDFs?`,
          answer: `Their text, not until it has a text layer: a scanned page is a picture with no text inside it, so run both files through ${toolName("ocr-pdf")} first, then compare the results. Their pages, yes: Compare pages visually overlays them and marks where the ink differs, though two separate scans of the same paper rarely line up exactly.`,
        },
      ];
    case "pdf-to-text":
      return [
        {
          question: `Does ${tool.name} keep the layout?`,
          answer:
            "No. You get the words as plain text — one block per page, with a blank line between pages — without fonts, images, columns or table layout.",
        },
        scannedTextEntry(tool),
      ];
    case "pdf-to-markdown":
      return [
        {
          question: `Does ${tool.name} keep headings, bold text and tables?`,
          answer: `Partly. A PDF stores text as positioned lines, not as headings or tables, so the converter infers structure from size and position. The file's name becomes the title, each page gets a "Page N" heading when there is more than one (unless you turn that off), short lines set at least ${PDF_TO_MARKDOWN_HEADING_PERCENT}% larger than the body text become headings, lines are joined into paragraphs, and lines that begin with a bullet (-, *, + or a character such as •) or a number stay list items. A table whose cells line up in columns becomes a Markdown table, and a link to a web page or an email address keeps its address. Words in a bold or italic font stay bold or italic. Images are left out. For the tables as CSV and Excel files, ${toolName("extract-tables")} detects them by their layout.`,
        },
        scannedTextEntry(tool),
      ];
    case "redact":
      // The two questions a searcher asks before trusting a redaction tool.
      // `redact-answers.test.ts` holds both to the file `assembleRedactedPdf`
      // writes.
      return [
        {
          question: "Can the redacted text be recovered?",
          answer: REDACT_RECOVERY_ANSWER,
        },
        {
          question: "Is the redacted PDF still searchable?",
          answer: REDACT_SEARCH_ANSWER,
        },
      ];
    default:
      return [];
  }
}

/** What each file in a signature-request package is for, keyed like the package. */
const REQUEST_PACKAGE_ROLE: Readonly<
  Record<keyof typeof REQUEST_PACKAGE_FILES, string>
> = {
  prepared: "the PDF with each signer's fields added",
  manifest:
    "a manifest recording the signers, their fields and the signing order",
  audit: "an audit trail holding the request's preparation event",
  readme: "a README explaining the package",
};

/** "a, b, c and d" (or "a, b or c"). */
function listed(
  items: readonly string[],
  conjunction: "and" | "or" = "and",
): string {
  return items.length <= 1
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} ${conjunction} ${items.at(-1)}`;
}

/** Does "Save markups as comments" write this kind as an annotation? */
function isCommentKind(kind: string): boolean {
  return (COMMENT_KINDS as readonly string[]).includes(kind);
}

/**
 * The question of PDF to Word's tables FAQ entry, whose answer lists every
 * layout in which a wrapped cell does NOT stay in its row. Read by that FAQ
 * entry (content/pdf-to-word.ts) and by `PDF_TO_WORD_WRAPS`, which points
 * readers to it by this text.
 */
export const PDF_TO_WORD_TABLES_QUESTION =
  "How are tables and multi-column pages handled?";

/**
 * What a paragraph of PDF to Word keeps of its place (2026-12-26, heartbeat
 * `docxParagraphLayout`; `workers/pdf-office-export/docx-placement.ts`),
 * served by the page's intro and FAQ and by `PDF_TO_WORD_KEEPS`. The FAQ
 * names where it is not kept. Held to the engine by
 * claims-vs-capability.test.ts ("the sentences about places"). The publish
 * workflow ships the worker image with the page, so it is stated plainly; a
 * worker rolled back past that key makes it false.
 */
export const PDF_TO_WORD_PLACES =
  "Each paragraph keeps its place where our reader can measure it: the page's left, right and top margins, its indent, its alignment (left, right, centre or justified), its tab stops and the space above it.";

/**
 * Audit wave 2 pdf-to-word#2 (2026-11-28): the tables WITHOUT a column of
 * figures that PDF to Word writes as Word tables (`isTextTable` in
 * `workers/pdf-text/table-grid.ts`; heartbeat `docxTextTables`). Its
 * numbers are held to `MIN_TEXT_TABLE_ROWS`, `MAX_TEXT_TABLE_CELL_WORDS`
 * and `MAX_TEXT_TABLE_LONG_CELL_WORDS` by table-grid.test.ts ("the copy's
 * numbers are the rule's"). CHANGED 2026-11-29 (second slice, heartbeat
 * `docxTextTablesLoose`): three rows, not four, and a last column of short
 * descriptions. Served by
 * `PDF_TO_WORD_KEEPS` and PDF to Word's intro and FAQ; the publish
 * workflow ships the worker image with the page, so it is stated plainly.
 */
export const PDF_TO_WORD_TEXT_TABLE =
  "at least three rows and three columns of short entries of up to three words each, such as a staff list of names, cities and roles, whose last column may also hold a short description of up to twelve words";

/**
 * The tables a page DRAWS (2026-12-27, heartbeat `docxDrawnTables`;
 * `workers/pdf-text/ruled.ts`), served by PDF to Word's intro and tables FAQ
 * and by `PDF_TO_WORD_KEEPS`. The FAQ names what does not come through. Held
 * to the engine by claims-vs-capability.test.ts ("tables with drawn
 * borders"). The publish workflow ships the worker image with the page, so it
 * is stated plainly; a worker rolled back past that key makes it false.
 */
export const PDF_TO_WORD_DRAWN_TABLES =
  "A table whose cells have drawn borders on all sides comes through as a Word table with its merged cells, line colours, column widths and cell colours. A page or chart drawn like such a grid can come through as one too.";

/**
 * The short wrapped-cell sentence, served by PDF to Word's intro and by
 * `PDF_TO_WORD_KEEPS` (so its keep FAQ answer and the convert guide). It is
 * definite and defers its limits to the tables FAQ entry by its question.
 * claims-vs-capability.test.ts ("a deferral to the FAQ covers the limits
 * only when …") counts the deferral as covering the limits only while that
 * entry exists on the PDF to Word page and its list names every one.
 *
 * CHANGED 2026-11-16 (plain-copy ruling): until then the intro, the tables
 * FAQ and this constant's home each served one 130-word sentence naming
 * all nine limits (kept verbatim in claims-vs-capability.test.ts as
 * `WRAPS_DEFINITE_ONE_SENTENCE`). The limits now live in the tables FAQ
 * alone, as four plain sentences, and this points there.
 *
 * It names the SAME PAGE itself: a wrap onto the next page comes through as
 * its own paragraph (S13), and that limit is checked on this sentence alone,
 * never through the pointer ("the same page is not deferrable").
 *
 * CHANGED 2026-12-27: it began "A cell whose text" until then. A table the
 * page draws keeps every cell in its row, whatever wraps in it.
 */
export const PDF_TO_WORD_WRAPS = `Without drawn borders, a cell whose text wraps onto further lines on the same page stays in its row as one paragraph, except in the layouts listed in the answer to “${PDF_TO_WORD_TABLES_QUESTION}” in the PDF to Word FAQ.`;

/**
 * What PDF to Word's DOCX holds. The catalogue and the guide said "preserving
 * layout and text flow" for the life of the product; `worker-tool-answers.test.ts`
 * decodes the DOCX the engine writes from REAL poppler output and holds each
 * clause of this sentence to it (and bans that one).
 *
 * Said "Each line of the PDF's selectable text becomes its own paragraph"
 * until the wave-1 L03 merge (2026-09-28), when the engine began reading
 * poppler's reading order (`workers/pdf-text/flow.ts`). The table clause is
 * limited to cells that fit on one line: flow.ts documents that a table whose
 * cells wrap is read in poppler's order instead. (Until 2026-11-16; since
 * then flow.ts rule 7 keeps a wrapped cell in its row in a column of text
 * other than the first, and the last sentence says so in the interim form
 * below.)
 *
 * CHANGED 2026-10-17, with the engine (`pdf-office-export/docx-layout.ts`):
 * it said "Images, tables, fonts, colors and the page layout are not carried
 * over", true until then. Every raster picture now comes through between the
 * paragraphs above and below it, at the size the page shows it, scaled down
 * only to fit the Word page's text area; `worker-tool-answers.test.ts` runs
 * a page with a picture and holds the picture clause to the .docx.
 *
 * CHANGED with the review of 2026-10-17: what the page draws over a picture
 * is drawn into it (so "drawings made of lines and shapes" are kept THERE,
 * and left behind elsewhere), and "each picture" has its exception — the
 * pictures past MAX_DOCX_PICTURES, one file's size or one conversion's time
 * are left out and counted. `claims-vs-capability.test.ts` holds both.
 *
 * CHANGED 2026-11-15 (backlog #28 slice 2, tables): it said a table "comes
 * through one row per line, its cells separated by tabs" and that "tables
 * … are not carried over", true until then. A table whose cells each fit on
 * one line is now a Word table, each value in its own column
 * (`pdf-office-export/docx-layout.ts`); a wrapped-cell table is not laid out
 * as one (measured on flow.ts's rules: the run holding a wrapped row is
 * refused, aligned rows around it can still form a smaller table). The live
 * answer is the heartbeat's `docxTables`.
 *
 * CHANGED 2026-11-15 (review round 2): "each value in its own column" became
 * "in the column it sits under" (a spanning heading's values share a cell),
 * a Word table now needs a column of figures (`wordTableDoubt` in
 * `pdf-text/table-grid.ts`), and the last sentence, two clauses spliced by a
 * comma around a colon, was split.
 *
 * CHANGED 2026-11-15 (backlog #28 slice 4, typeface by kind): it said "the
 * typeface, drawings made of lines and shapes elsewhere on the page, and the
 * page layout are not carried over", true until then. A matched word in the
 * Latin alphabet is now set in a font that comes with Windows or Office, of
 * the same kind as the PDF's (`pdf-office-export/typeface.ts`); no font is
 * embedded. The live answer is the heartbeat's `docxTypefaces`. Since
 * 2026-12-27 a word in the Greek, Cyrillic, Hebrew or Arabic alphabet is too.
 *
 * CHANGED 2026-11-16 (#28 slice 3, wraps; PR-1's INTERIM sentence): it said
 * "a table whose cells wrap onto a second line may come through partly as a
 * smaller table", which leaves out both the whole five-row table this engine
 * writes and the zero tables the image before it wrote for the long wrapped
 * fixture. It now names all three outcomes ("one Word table, each wrapped
 * cell kept in its row, or … a smaller table and lines of text, or … lines
 * of text alone"), so it is true of the worker image before slice 3 and
 * after it; the definite sentence waits for `docxTableWraps` to read true at
 * the wire (PR-2). The four measured outcomes are tabulated in
 * content/pdf-to-word.ts's CHANGED entry of the same date. Review
 * 2026-11-16: the clause first followed "Other tables come through as lines
 * of text", which already took in a wrapped table; it now comes first.
 *
 * CHANGED 2026-11-16 (#28 slice 3, wraps; PR-2's DEFINITE sentence), after
 * `docxTableWraps` was read true in production and a real invoice through
 * the live page came back as one Word table of 5 rows, each wrapped cell
 * in its row: the interim clause is replaced by the same definite sentence
 * as content/pdf-to-word.ts's intro and tables FAQ (its CHANGED entry of
 * this date lists the limits it names). Until then this said "A table
 * whose cells wrap onto further lines may come through as one Word table,
 * each wrapped cell kept in its row, or as a smaller table and lines of
 * text, or as lines of text alone" — now a DENIAL in
 * claims-vs-capability.test.ts. A worker rollback to an image without
 * `docxTableWraps` makes this sentence false; revert it in the same change.
 *
 * CHANGED 2026-11-16 (plain-copy ruling): the definite sentence is now
 * `PDF_TO_WORD_WRAPS`, one short sentence that points to the tables FAQ's
 * list of limits instead of naming all nine itself. The same rollback rule
 * applies to it and to that list.
 *
 * CHANGED 2026-11-28 (audit wave 2 pdf-to-word#2): it said a table comes
 * through as a Word table "with a column of figures such as amounts or
 * dates", true until then. A table of short entries with no figures, such
 * as a staff list of three columns, is now one too
 * (`PDF_TO_WORD_TEXT_TABLE`, heartbeat `docxTextTables`); a rollback to an
 * image without that key makes this sentence false — revert it with it.
 *
 * CHANGED 2026-12-26 (wave 10, heartbeat `docxParagraphLayout`): it said
 * "drawings made of lines and shapes elsewhere on the page, and the page
 * layout, are not carried over", true until then of every paragraph. The
 * places are kept now (`PDF_TO_WORD_PLACES`); what is left of the layout
 * that is not is named: shading, and columns side by side.
 *
 * CHANGED 2026-12-27 (heartbeat `docxDrawnTables`): it said that drawings made
 * of lines and shapes, and shading, are not carried over, with no exception.
 * A table with drawn borders has its lines and its cells' colours now
 * (`PDF_TO_WORD_DRAWN_TABLES`). Later that day, "and shading, are not carried
 * over" became the exception for words that cannot be read on white paper
 * (`workers/pdf-office-export/docx-shades.ts`).
 */
export const PDF_TO_WORD_KEEPS = `The text arrives as paragraphs in reading order: lines that wrap in the PDF are joined into one paragraph, a page set in two columns is read one column at a time, and a table whose cells each fit on one line comes through as a Word table, each value in the column it sits under, when it has a column of figures such as amounts or dates, or ${PDF_TO_WORD_TEXT_TABLE}. ${PDF_TO_WORD_DRAWN_TABLES} Each picture on a page, such as a photo, a screenshot or a scan, comes through on a line of its own between the paragraphs above and below it, at the size the page shows it, scaled down if it is wider or taller than the Word page, with anything the page draws over it, such as a box or an arrow, drawn into it. Past ${MAX_DOCX_PICTURES.toLocaleString("en-US")} pictures, or past the size of one file or the time one conversion may take, a document's remaining pictures are left out and counted in the note beside the download; the text still comes through whole. Each word keeps its bold, italics, size and color where they can be matched, and such a word in the Latin, Greek, Cyrillic, Hebrew or Arabic alphabet is set in a font that comes with Windows or Office, a substitute of the same kind as the PDF's font where our reader can tell its kind. Apart from the lines and cell colours of a table with drawn borders, drawings made of lines and shapes elsewhere on the page are not carried over, and shading only behind words that could not be read on white paper without it. ${PDF_TO_WORD_PLACES} Columns printed side by side come one after the other. ${PDF_TO_WORD_WRAPS} The letters of a table too wide for the Word page can come out smaller. Other tables come through as lines of text, their cells separated by tabs. The result is a document ready to edit — not a copy of the page.`;

/** Every language Translate PDF offers, named, from the list its panel renders. */
export const TRANSLATE_LANGUAGES_ANSWER = `${TRANSLATE_LANGUAGES.length} languages: ${listed(
  TRANSLATE_LANGUAGES.map((c) => LANGUAGE_NAMES[c]),
)}. The source language is detected automatically (“Auto-detect”), or you can pick it from the same list.`;

/**
 * What Repair PDF takes in and what it refuses to hand back — the input floor
 * (`looksRepairable`, via `acceptsDamagedPdf`) and the output check
 * (`looksLikePdf`) of `workers/pdf-structure/engine.ts`, which
 * `worker-tool-answers.test.ts` runs on a truncated file, a non-PDF and a
 * repair that returns rubble.
 */
export const REPAIR_TAKES =
  "Any file that starts like a PDF, including one that is truncated or whose internal structure is broken: our server rewrites what it can read into a new, well-formed PDF. If what comes back is still not a readable PDF, the job fails and you get no file rather than a broken one. A file that does not start like a PDF is refused.";

/**
 * What the warning list beside a repaired download means (`RepairWarnings`).
 *
 * CHANGED 2026-11-06 (audit #41): this said the list "names what had to be
 * reconstructed" and that "a file that needed no reconstruction comes back
 * without the list". Both overstated it: the list is qpdf's own stderr
 * diagnostics (bounded and sanitised), not an inventory of what was rebuilt,
 * and qpdf can exit 3 — rebuilt — with empty stderr, which shows no list
 * (`recoveredWithWarnings` is `warnings.length > 0`, pdf-structure/engine.ts).
 * The wording now matches the tool page's own (content/repair-pdf.ts).
 */
export const REPAIR_WARNINGS_ANSWER =
  "That qpdf found damage in the file's structure and rebuilt it. The repair succeeded, and the list under “This PDF was damaged and has been rebuilt.” holds qpdf's own messages about what it found and worked around, so you can check the parts they mention against your original. They are qpdf's diagnostics, not a full inventory of what was rebuilt. No list means no warning text came back from qpdf; it does not mean the file is guaranteed intact.";

/**
 * Addresses the URL check refuses, named in Webpage to PDF's answer —
 * exported so `worker-tool-answers.test.ts` can put each one through the
 * worker's own `isSafePublicHttpUrl` and require a refusal.
 */
export const PRIVATE_ADDRESS_EXAMPLES = ["localhost", "192.168.1.1"] as const;

/**
 * Questions only one secure-worker tool can answer. Each answer describes what
 * that tool's engine writes, and `worker-tool-answers.test.ts` RUNS the engine
 * — decoding the DOCX's paragraphs, the XLSX's cells, the PPTX's slides and
 * the signature-request package — to hold the served page to it.
 */
function workerFaq(tool: Tool): ToolFaqEntry[] {
  // The shared `scanned` answer ("Not directly. … Run the scan through OCR
  // PDF first, then export the result.") lost its last reader on 2026-11-08,
  // when PDF to Excel gained the OCR switch; each tool now answers its own.
  switch (tool.slug) {
    case "pdf-to-word":
      // CHANGED 2026-10-17: "Its selectable text, and nothing else." and the
      // shared `scanned` answer, whose "the scanned pages come through with
      // no text" left out that their pictures now come through.
      return [
        {
          question: `What does ${tool.name} keep from my PDF?`,
          answer: `Its selectable text and its pictures. ${PDF_TO_WORD_KEEPS}`,
        },
        {
          question: `Can ${tool.name} convert a scanned PDF?`,
          // CHANGED 2026-10-24: "Not into text. … Run the scan through OCR
          // PDF first, then export the result" — true until the panel could
          // run OCR in the same job.
          answer: `Yes, with “${WORD_OCR_LABEL}” turned on. On its own a scanned page is a picture with no selectable text: a PDF with none at all is refused, since a document of page pictures would have nothing to edit, and in a PDF that mixes the two, each scanned page comes through as its picture, with no editable words. With the switch on, our server runs ${toolName("ocr-pdf")}'s engine first, in the languages you pick, and converts its result in the same job: each page's scan then comes through as a picture, followed by its words as text — recognised lines are not always joined back into paragraphs, so a scanned line can arrive as a paragraph of its own.`,
        },
      ];
    case "pdf-to-excel":
      return [
        {
          question: `How does ${tool.name} lay out the spreadsheet?`,
          // CHANGED 2026-11-08 (audit pdf-to-excel#3): "By default" and the
          // option sentence. The option's label is not imported here, to
          // keep this module's client importers from carrying it.
          answer: `By default in one sheet, named “${XLSX_SHEET_NAME}”; its one option gives each page a sheet of its own instead. Each line of the PDF's selectable text becomes a row, split into cells at ${XLSX_CELL_BREAK_PHRASE}, and each cell goes in the column where its text sits on the line, so an empty cell stays empty. A comma never splits a cell, and an amount or a percentage, such as ${listed([...XLSX_NUMBER_EXAMPLES], "or")}, is stored as a number a formula can add up. A date written as ${XLSX_TEXT_EXAMPLE}, which reads differently from country to country, stays text, and nothing becomes a formula. ${XLSX_MERGE_CAVEAT}`,
        },
        {
          question: `Should I use ${tool.name} or ${toolName("extract-tables")}?`,
          answer: `For a table on its own, ${toolName("extract-tables")}: it looks for tables by where the text sits on the page and exports each one it finds. ${tool.name} puts every line of the PDF's text in one sheet, placing each value in the column it sits in, so it suits getting all of the text into a grid rather than pulling one table out.`,
        },
        {
          question: `Can ${tool.name} convert a scanned PDF?`,
          // CHANGED 2026-11-08 (audit pdf-to-excel#2): the shared `scanned`
          // answer, "Not directly. … Run the scan through OCR PDF first" —
          // true until the panel could run OCR in the same job.
          answer: `Yes, with “${WORD_OCR_LABEL}” turned on. On its own a scanned page is a picture with no selectable text: a PDF with none at all is refused rather than exported empty, and in a PDF that mixes the two, the scanned pages come through with no text. With the switch on, our server runs ${toolName("ocr-pdf")}'s engine first, in the languages you pick, and places the recognised words into cells in the same job. Check the figures against the scan, since recognition can misread them.`,
        },
      ];
    case "pdf-to-powerpoint":
      // CHANGED 2026-10-10 with the engine (`pdf-office-export/page-scan.ts`).
      // Until then: "Each slide holds that page's selectable text in a single
      // text box, one paragraph per line. Images, drawings and the page's
      // layout are not carried over, and a page with no selectable text
      // becomes an empty slide." — and the shared `scanned` answer, which
      // said such a PDF "is refused". Both were true of that engine and are
      // false of this one; worker-tool-answers.test.ts runs it to hold these.
      // CHANGED 2026-10-11: "Every picture on the page is a picture on the
      // slide" was not true of a stencil mask or a repeated tile (drawn into
      // the drawing pictures), nor of a picture too large or undecodable
      // (left out, then silently; now counted and named in the note).
      // CHANGED again 2026-10-11 (the second review): "a picture of its own"
      // and "a text box … in its size, weight and colour" were not true of a
      // page drawn as ONE picture past MAX_LAYERS_PER_PAGE layers, and "the
      // note … names its page" was not true of a picture over
      // MAX_DECODED_IMAGE_PIXELS on a page the reader cannot read ahead (an
      // encrypted or damaged file). claims-vs-capability.test.ts held the
      // page to neither: it read `toolFacts()`, which is empty for this
      // tool, and never this answer. Both exceptions are now stated, from
      // the constants, and that test reads what the page serves.
      // CHANGED 2026-12-23 (audit wave 2 pdf-to-powerpoint#5, #8): "every
      // line of selectable text is a text box", before a paragraph's lines
      // shared one and links were carried.
      // CHANGED again the same day (the second re-review): an encrypted
      // page is now read (`standard-security.ts`) and an unreadable one is
      // held to the page budget, so the note's exception names neither
      // encrypted files nor a size: a page the worker cannot read before
      // it is drawn, as in a damaged PDF.
      // CHANGED 2026-12-26: "the page's other drawing, such as lines, boxes,
      // backgrounds and stencilled images, comes as pictures", before plain
      // boxes and lines were shapes.
      return [
        {
          question: "What goes on each slide?",
          answer: `One slide per PDF page, in the same order, each the shape most of the pages share. A photo or screenshot on the page is a picture of its own on the slide, where the page shows it; selectable text is in text boxes at their places, in its size, weight and colour, with its font matched rather than copied, a paragraph in one text box when its lines clearly belong together and any other line in its own; web and email links stay links; many plain boxes, lines and circles become shapes; and a background of one colour becomes the slide's own. The page's other drawing, such as curves, gradients, logos and stencilled images, comes as pictures. A page whose drawing would take more than ${MAX_LAYERS_PER_PAGE.toLocaleString("en-US")} such pictures to stack in order becomes one picture of the page instead, with its text in invisible text boxes over it, selectable but not shown. A picture too large for our server, or one it cannot decode, is left out, and the note beside the download names its page, except on a page our server cannot read before it is drawn, as in a damaged PDF, where a picture can be left out with no note. A page with nothing on it becomes an empty slide.`,
        },
        {
          question: `Can ${tool.name} convert a scanned PDF?`,
          // CHANGED 2026-11-08 (audit pdf-to-powerpoint#4): "Run the scan
          // through OCR PDF first to have its words as text as well" — true
          // until the panel could run OCR in the same job.
          answer: `Yes, as pictures. A scanned page has no selectable text, only a picture of its words, so its slide carries the page as a picture and those words are not editable text; the note beside the download names those pages. Turn on “${WORD_OCR_LABEL}” to have its words as text as well: our server runs ${toolName("ocr-pdf")}'s engine first, in the languages you pick, and the converted slides then carry the words in invisible text boxes over each picture.`,
        },
      ];
    case "repair-pdf":
      return [
        {
          question: `Which damaged files can ${tool.name} take?`,
          answer: REPAIR_TAKES,
        },
        {
          question: "What does it mean when the repair lists warnings?",
          answer: REPAIR_WARNINGS_ANSWER,
        },
      ];
    case "pdf-to-pdfa":
      return [
        {
          question: "Is the PDF/A file validated?",
          answer: `No. Ghostscript converts the file to the level you pick (${PDF_A_STANDARD} unless you change it), but the result is not checked against the PDF/A specification, so treat it as a best-effort conversion rather than a certificate of compliance.`,
        },
        {
          question: "What does the conversion remove?",
          answer: `Whatever the PDF/A level cannot hold. Ghostscript drops it and reports it, and up to ${MAX_TOOL_NOTES} of its messages are listed with your download under “What PDF/A could not keep:”, followed by a count of any it leaves out. The most common line is about the original's document information; its ${CARRIED_DOCINFO_WORDS} are written into the copy separately. ${CARRIED_DOCINFO_RULE}`,
        },
      ];
    case "request-signatures": {
      const files = (
        Object.keys(
          REQUEST_PACKAGE_FILES,
        ) as (keyof typeof REQUEST_PACKAGE_FILES)[]
      ).map((k) => `${REQUEST_PACKAGE_FILES[k]} (${REQUEST_PACKAGE_ROLE[k]})`);
      return [
        {
          question: `Does ${tool.name} email my signers?`,
          answer: `No. It prepares the request: you add up to ${MAX_REQUEST_SIGNERS} signers, and our server adds a named, fillable field for each of them to the PDF and packages it for you to send. Nothing is sent from pdf.xyz, and nothing is signed until each signer fills in their fields.`,
        },
        {
          question: "What is in the download?",
          answer: `A ZIP holding ${listed(files)}.`,
        },
        {
          question: "How do my signers fill it in?",
          answer: `Each signer opens ${REQUEST_PACKAGE_FILES.prepared} and types into the fields named for them — in ${toolName("fill-forms")}, or in any PDF reader that fills form fields. They are text fields, not certified digital signatures.`,
        },
      ];
    }
    case "translate-pdf":
      return [
        {
          question: `Which languages can ${tool.name} translate into?`,
          answer: TRANSLATE_LANGUAGES_ANSWER,
        },
      ];
    case "webpage-to-pdf":
      return [
        {
          question: `Which pages can ${tool.name} convert?`,
          answer: `A public web page, by its http:// or https:// address. Addresses on a private network, such as ${listed(PRIVATE_ADDRESS_EXAMPLES, "or")}, are refused, and so is an address with a username or password written into it. The browser on our server has none of your cookies, so the page prints the way it looks to a first-time visitor — anything a site shows only to you will not be in it.`,
        },
      ];
    case "html-to-pdf":
      return [
        {
          question: "Will the images and styles my HTML links to appear?",
          answer:
            "Only those it can reach without other files from your computer: an .html file or pasted code is uploaded on its own, so an image, stylesheet or script it links by a relative path (such as images/logo.png) is missing from the PDF, unless, when our server can open ZIP files, you upload a ZIP of the page with those files. Styles written into the file itself, and files linked by a full web address, are loaded.",
        },
      ];
    case "protect-pdf":
      return [
        {
          question: `Which encryption does ${tool.name} use?`,
          answer: `AES only — the older RC4 cipher is never used. ${PDF_ENCRYPTION_LEVELS.map((level) => level.description).join(" ")} ${describePdfKeyLength(DEFAULT_PDF_KEY_LENGTH)} is the default. The password you set is the one needed to open the file.`,
        },
        {
          question: `Can ${tool.name} protect a PDF that already has a password?`,
          answer: `No — it is turned away rather than encrypted twice. That includes a PDF that opens without a password but has its printing, copying or editing locked by an owner (permissions) password. Remove the current password with ${toolName("unlock-pdf")} first — the one that opens the file, or that owner password — then protect the unlocked copy.`,
        },
        {
          question: "What if I forget the password?",
          answer: forgottenPasswordAnswer(),
        },
      ];
    case "unlock-pdf":
      return [
        {
          question: `Can ${tool.name} remove a password I don't know?`,
          answer:
            "No. You type the password that opens the PDF — or, if it opens without one, its owner (permissions) password; an empty one is refused — and our server uses it to decrypt the file. It does not guess or crack passwords, and nothing is recovered or bypassed. With a wrong password the job fails and no file is produced.",
        },
        {
          question: "What if my PDF has no password?",
          answer:
            "Then there is nothing to unlock: the job stops and says so, and no file is produced. A PDF that opens freely but locks printing, copying or editing does have one — an owner (permissions) password — and Unlock removes those restrictions only with it.",
        },
      ];
    case "optimize-web":
      return [
        {
          question: `What does ${tool.name} change?`,
          answer:
            "It linearizes the PDF (Fast Web View): the parts needed to show the first page are moved to the front, with an index, so a browser that loads a PDF in pieces can show page one while the rest is still downloading. What is on the pages — text and images — is not changed.",
        },
        {
          question: `Does ${tool.name} make my PDF smaller?`,
          answer: `Not reliably — linearizing is not compression, and reducing size is not what it is for. It rearranges the file rather than compressing it, and the whole file is rewritten, so its size can change in either direction. To make a PDF smaller, use ${toolName("compress-pdf")}.`,
        },
      ];
    case "extract-tables":
      return [
        {
          question: `What does ${tool.name} download?`,
          // CHANGED 2026-11-08 (audit extract-tables#2): "By default" and
          // the last sentence, when the panel gained its combine option. Its
          // label and file names are not imported here, to keep this module's
          // client importers from carrying them; the tool page names them.
          answer:
            "By default, a ZIP with one CSV file per table it found (table-1.csv, table-2.csv and so on) and tables.xlsx, an Excel workbook holding every table on its own sheet, named after the table's number and page. Its one option puts every table on a single sheet and in a single CSV instead.",
        },
        {
          question: `How does ${tool.name} find a table?`,
          answer:
            "By where the text sits: words set a normal space apart are joined into one cell, columns come from the white-space gutters that run down the rows, and a block is kept only where at least two columns hold values in two or more rows and one column holds short values rather than sentences. Ruled lines and cell borders are not read, so a table is found by its alignment alone.",
        },
        {
          question: `Can ${tool.name} read a scanned PDF?`,
          // CHANGED 2026-11-08 (audit extract-tables#3): "No. … Run the scan
          // through OCR PDF first, then extract from the result." — true until
          // the panel could run OCR in the same job.
          answer: `Yes, with “${WORD_OCR_LABEL}” turned on. On its own a scanned page is a picture with no selectable text, so the job stops and says so rather than guessing. With the switch on, our server runs ${toolName("ocr-pdf")}'s engine first, in the languages you pick, and looks for tables in the recognised text in the same job. Check the figures against the scan, since recognition can misread them.`,
        },
      ];
    case "bank-statement-to-excel":
      return [
        {
          question: `Can ${tool.name} read a scanned PDF?`,
          answer: `Yes, with “${WORD_OCR_LABEL}” turned on. A scan is a picture with no text, so without it the job stops and says so. Check every amount against the scan, since recognition can misread one.`,
        },
      ];
    case "summarize-pdf":
      return [
        {
          question: "Can I choose how long the summary is?",
          answer: `Yes. Pick a length — ${listed(SUMMARY_LENGTHS, "or")} — and a shape — ${listed(SUMMARY_FORMATS, "or")} — and, if you like, name what it should focus on.`,
        },
      ];
    case "chat-with-pdf":
      return [
        {
          question: `Does ${tool.name} remember my earlier questions?`,
          answer: `The recent ones. Each new question is sent with up to the last ${MAX_CONTEXT_EXCHANGES} questions and answers — fewer when they are long — and the panel says when older ones are left out or a long message is shortened.`,
        },
      ];
    case "ai-extract":
      return [
        {
          question: `What can ${tool.name} pull out of my PDF?`,
          answer: `What you ask for, in one of two ways: list the fields you want — up to ${MAX_EXTRACTION_FIELDS}, each a ${listed(EXTRACTION_FIELD_TYPES, "or")} — or describe it in a prompt. You download a ZIP with the extracted data as JSON, a readable Markdown version of it and a manifest recording how it was made.`,
        },
      ];
    default:
      return [];
  }
}

/**
 * Asked of every AI tool. The result is a model's reading of the text, and a
 * page that answered only where the file goes and what it costs never said so.
 */
function aiReliabilityFaq(tool: Tool): ToolFaqEntry[] {
  if (capabilityForMode(tool.processing) !== "ai") return [];
  return [
    {
      question: `Can ${tool.name} get things wrong?`,
      answer:
        "Yes. The result is written by an AI model from the PDF's selectable text, and a model can miss or misread details. Check anything you rely on against the document itself.",
    },
  ];
}

/**
 * The derived formats question, or `null` for a tool that has none. Exported
 * so `pageFaq` can skip it where the authored FAQ already answers it.
 */
export function officeInputFaqQuestion(tool: Tool): string | null {
  return OFFICE_TO_PDF_SLUGS.has(tool.slug)
    ? `Which files can ${tool.name} convert?`
    : null;
}

/**
 * Which files an Office → PDF tool takes, from its catalogue `accept` — which
 * `worker-tool-answers.test.ts` holds to the extension check the worker runs
 * (`supportsOfficeInput`) in both directions.
 */
function officeInputFaq(tool: Tool): ToolFaqEntry[] {
  const question = officeInputFaqQuestion(tool);
  if (question === null) return [];
  const extensions = tool.accept.map((f) => `.${f.toLowerCase()}`);
  return [
    {
      question,
      answer: `Files ending in ${listed(extensions, "or")}. Our server checks the extension before converting, and a file with any other extension is refused.`,
    },
  ];
}

/**
 * The tools that read only a PDF's EMBEDDED text — a scan gives them nothing.
 * Typed because this module must stay light (the worker engine that proves
 * membership for three of them imports JSZip), and CHECKED against the
 * derivation in `derived-tool-copy.test.ts` — the runners that call
 * `extractPdfText(`, plus the office engine run on a text-less PDF — in both
 * directions, so this list cannot drift from the tools it describes.
 *
 * Each of them is asked the scanned-PDF question. The runner and worker arms
 * above answer it in the words true of that tool; {@link scannedFallbackEntry}
 * answers it for a member that has no arm of its own, so joining this set is
 * enough to be asked.
 */
export const EMBEDDED_TEXT_ONLY: ReadonlySet<string> = new Set([
  "pdf-to-text",
  "pdf-to-markdown",
  "pdf-to-html",
  "pdf-to-epub",
  "compare-pdf",
  "pdf-to-word",
  "pdf-to-excel",
  // pdf-to-powerpoint left on 2026-10-10: it keeps a scan's pages as
  // pictures, so a scan does not give it nothing. Its own scanned answer
  // (`workerFaq`) says what it does instead.
]);

/** The scanned-PDF answer for an embedded-text tool with no answer of its own. */
function scannedFallbackEntry(tool: Tool): ToolFaqEntry {
  return {
    question: `Does ${tool.name} work on scanned PDFs?`,
    answer: `Only once the scan has a text layer. ${tool.name} reads the text already embedded in a PDF, and a scanned page is a picture with none. Run the file through ${toolName("ocr-pdf")} first, then use it here.`,
  };
}

/**
 * What a forgotten password costs, said once for both places that say it —
 * the Protect PDF page and the password guide.
 */
export function forgottenPasswordAnswer(): string {
  return `The password cannot be recovered through pdf.xyz. ${toolName("unlock-pdf")} removes a password from a PDF you can already open — you enter the password that works and download an unprotected copy — but it cannot recover or bypass a password you do not know. Store the password somewhere dependable before you share the protected file.`;
}

/** The Office → PDF tools; `worker-tool-answers.test.ts` checks this is the engine's set. */
export const OFFICE_TO_PDF_SLUGS: ReadonlySet<string> = new Set([
  "word-to-pdf",
  "excel-to-pdf",
  "powerpoint-to-pdf",
]);

/**
 * The whole derived FAQ: the mode template, then the per-tool facts. A page
 * with authored content (`page-copy.ts`) keeps the facts and drops the
 * template, whose questions its own FAQ answers in that tool's words.
 */
export function toolFaq(tool: Tool): readonly ToolFaqEntry[] {
  return [...modeFaq(tool), ...factFaq(tool)];
}

/**
 * The capability TEMPLATE: the same questions, with the tool's name swapped
 * in, on every tool of a capability — "Is my file uploaded when I use X?".
 * True everywhere, and identical everywhere, which is why a page that has
 * authored content does not repeat it.
 */
export function modeFaq(tool: Tool): readonly ToolFaqEntry[] {
  const capability = capabilityForMode(tool.processing);
  const entries: ToolFaqEntry[] = [];

  const retention = `the download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and stored copies are erased by a daily storage rule.`;

  /*
   * EXHAUSTIVE over the capability, so a new mode is a compile error here rather
   * than a silent fall into whichever arm is last. There used to be two arms —
   * in-browser, and `else` — and hybrid fell into the worker arm: Compress PDF's
   * only privacy answer, shipped as FAQPage JSON-LD, said "The file is processed
   * on an encrypted, isolated worker" of a tool whose default path never calls
   * the API. `hybrid-copy.test.ts` reads the served JSON-LD for it.
   */
  switch (capability) {
    case "in-browser": {
      entries.push({
        question: `Is my file uploaded when I use ${tool.name}?`,
        answer:
          "No. This tool runs entirely in your browser — the file stays on your device from start to finish.",
      });
      // The offline answer is a per-tool FACT, not template: see factFaq.
      break;
    }
    case "hybrid": {
      // The question a searcher asks, answered with both paths — the same
      // sentence the mode line and the capability descriptor carry.
      entries.push({
        question: `Is my file uploaded when I use ${tool.name}?`,
        answer: `Not by default. ${HYBRID_SUMMARY}`,
      });
      // The optional step's retention is a FACT from DEFAULT_RETENTION: see
      // factFaq.
      break;
    }
    case "secure-worker":
    case "ai": {
      // An AI tool's answer names where the TEXT goes. This answer ships as
      // FAQPage JSON-LD, and for the four AI tools it used to say only
      // "processed on an encrypted, isolated worker" — true of the extraction,
      // silent about the third-party provider that does the actual work
      // (privacy policy §3).
      if (getToolInputKind(tool.slug) === "url") {
        // No file: the question a URL tool's reader has is what we do with the
        // address. It used to be asked "What happens to my file", and answered
        // "The file is processed … Inputs are wiped", of a tool with no file.
        entries.push({
          question: `What happens when ${tool.name} runs?`,
          answer: `Nothing is uploaded from your device. A browser on our processing server loads the page from the internet — the site sees the request come from our server, not from you — and prints it to PDF; ${retention}`,
        });
      } else {
        const where =
          capability === "ai"
            ? "Our processing server extracts the PDF's selectable text and sends that text — not the file — to a third-party AI provider to produce the result."
            : "The file is processed on a secure server.";
        entries.push({
          question: `What happens to my file after ${tool.name} runs?`,
          answer: `${where} Inputs are wiped when the job finishes, ${retention}`,
        });
      }
      break;
    }
    default: {
      const unhandled: never = capability;
      throw new Error(`toolFaq: no answer for capability ${String(unhandled)}`);
    }
  }

  return entries;
}

/**
 * The derived size question. Exported so `pageFaq` can skip it where the
 * authored FAQ already asks the size and states the same ceiling.
 */
export const SIZE_FAQ_QUESTION = "How large can my file be?";

/**
 * The per-tool FACTS, each derived from the constant its engine enforces: the
 * file ceiling, the AI allowance and reading (or translating) ceiling, and
 * OCR's language count. These stay on every page, authored content or not —
 * the ceiling guards (`file-ceilings`, `ai-ceiling-surfaces`) hold them.
 */
export function factFaq(tool: Tool): readonly ToolFaqEntry[] {
  const capability = capabilityForMode(tool.processing);
  const entries: ToolFaqEntry[] = [];

  /*
   * Two answers that were in the mode template until the seo/content merge
   * and are FACTS of this tool, so they stay on a page with authored content:
   *
   *  - an in-browser tool's offline answer is composed from the fetches ITS
   *    runner reaches (`offlineAnswer`), and `offline-answer.test.ts` holds
   *    every in-browser page to serving it. Two earlier answers were each
   *    false: "a dropped connection does not interrupt work in progress"
   *    (fonts, decoders and character maps are fetched mid-run), and then
   *    the same with "One exception" (the font), which denied the pdfjs
   *    fetches.
   *  - a hybrid tool's retention is true of the optional worker step only, so
   *    it is asked of that step, from DEFAULT_RETENTION (`hybrid-copy.test.ts`
   *    reads it off the served FAQ).
   */
  if (capability === "in-browser") {
    entries.push({
      question: `Does ${tool.name} work offline?`,
      answer: `Not fully. ${offlineAnswer(tool.slug)}`,
    });
  }
  if (capability === "hybrid") {
    entries.push({
      question: `What happens to my file if I run the optional secure-server step?`,
      answer: `Only then does the file leave your device. Inputs are wiped when the job finishes, the download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and stored copies are erased by a daily storage rule.`,
    });
  }

  /*
   * The size question, asked of every tool that takes a file — and answered
   * from THAT tool's ceiling.
   *
   * It used to live inside the `else` above, answered from one global
   * `JOB_LIMITS.maxFileBytes`, which made it wrong in two directions at once.
   * It was never asked of an in-browser tool at all, and measured on the
   * rendered markup on 2026-08-22, twenty-five of the fifty tool pages stated
   * no ceiling anywhere a reader meets before picking a file; meanwhile the
   * number it did state was the worker's, so the moment a tool with a smaller
   * engine cap reached this branch the page would have advertised 100 MB
   * against a gate that refuses at 2 MB. Deriving it per tool
   * closes both: `toolFileCeilingMb` reads the constant the tool's own runner
   * (or the worker upload gate, or the lower engine cap behind it) compares
   * against, and returns `null` only for a
   * tool with no file input at all, whose page must not state a per-file cap.
   */
  const ceilingMb = toolFileCeilingMb(tool);
  if (ceilingMb !== null) {
    entries.push({
      question: SIZE_FAQ_QUESTION,
      answer: `Up to ${ceilingMb} MB per file.`,
    });
  }

  if (capability === "ai") {
    entries.push({
      question: `Is ${tool.name} free?`,
      // Per tool: the character figure is translate's alone. Summarize, Chat
      // and Extract declare no characters and are charged per run, and this
      // answer said "30,774 free characters" on all four pages.
      answer: `Yes. ${aiAllowanceFactFor(tool.slug)}`,
    });
    // The second limit these tools have, stated in the same place as the first.
    // "How large can my file be?" answered in megabytes only, and a 300-page
    // report is well under the size cap while being well over this one — so a
    // reader met the limit that would not stop them and never met the one that
    // would. The page range is derived from measured densities rather than
    // typed, because a page count is the form of this limit a reader can act
    // on and also the form that is easy to get wrong.
    //
    // PER TOOL, because exactly one of the four is not bound by the shared
    // reading cap. Until 2026-08-21 this entry quoted
    // `AI_INPUT_LIMITS.maxInputCharacters` unconditionally, so translate's FAQ
    // said 500,000 characters — 49x what its engine accepts — and shipped that
    // figure to crawlers as FAQPage JSON-LD. The panel had been fixed on
    // 2026-08-11; its guard (`translate-ceiling.test.ts`) named where the bug
    // was FOUND, not where it can APPEAR, and never reached this file. The
    // branch below cannot rot silently: `ai-ceiling-surfaces.test.ts`
    // classifies every AI engine's enforcement and fails any page whose stated
    // ceiling is not the one its engine honours, so a fifth AI tool landing in
    // the wrong arm here turns that guard red by name.
    if (tool.slug === "translate-pdf") {
      // Output-bound: the engine REFUSES over-ceiling documents
      // (`too_much_text`, before the provider is called) rather than reading
      // a prefix — so this answer must not promise the truncation behaviour
      // the read-bound tools have. Stated as `TRANSLATE_MAX_INPUT_CHARS` raw,
      // not min(it, shared cap): if the output budget ever lifts translate's
      // ceiling past the reading cap, the refusal story below becomes false
      // and the ceiling guard goes red loudly — a min() would keep the number
      // true while this sentence rotted silently.
      // CHANGED 2026-11-16 (audit #29 slice 6, D12): "The whole document is
      // charged" and "has to be split into smaller files" became false for a
      // run that chooses pages; rewritten true in both modes, naming no
      // remedy (slice 7 does, after the key is observed in production).
      // CHANGED 2026-11-17 (audit #29 slice 7): the remedy joined, with the
      // scan limit beside it (this answer ships alone as FAQPage JSON-LD),
      // after `translatePageRange` was observed in production.
      // CHANGED 2026-11-17 (review): "cannot be translated in a single day"
      // was false of a fixed window (two can sit back to back).
      entries.push({
        question: `How much of my PDF can ${tool.name} translate in one run?`,
        answer: `${TRANSLATE_MAX_INPUT_CHARS.toLocaleString("en-US")} characters of selectable text per pass — about ${translatePagesAtSparsest} sparsely-set ${pluralPages(translatePagesAtSparsest)}, or ${translatePagesAtDensest} ${pluralPages(translatePagesAtDensest)} of dense text. Translation writes roughly as much as it reads, so that ceiling is the model's output budget — far below the reading cap the other AI tools state. A longer document is not refused for length: it is split at page boundaries, translated a few pages at a time, then reassembled in order. A SINGLE page holding more than that many characters cannot be translated at all — it is skipped, and the result says so in place, at the point where that page was. The text sent for translation is charged against the free daily allowance when the job is created, so ${AI_ALLOWANCE_REFUSED_WHOLE} is refused before it runs, with nothing charged, rather than half translated; one needing more than ${AI_CHARACTER_ALLOWANCE_DELIVERED.toLocaleString("en-US")} characters, the whole daily allowance, is refused even when none of it has been used. ${TRANSLATE_OVER_ALLOWANCE_REMEDY} ${TRANSLATE_PAGES_NEED_TEXT} If our server finds more text or more pages than the job reserved, translation stops there and a notice in place names the untranslated pages and why, so nothing stops silently.`,
      });
    } else if (tool.slug === CHAT_TOOL_SLUG) {
      // PER QUESTION: every question is its own job, and since L08 (9ebe3e6)
      // the engine reads at most what one question is charged —
      // CHAT_MAX_CHARACTERS_PER_QUESTION, with the question and the carried
      // conversation paid out of it first. Until 2026-09-27 this answer fell
      // to the branch below and told readers (and FAQPage JSON-LD) the shared
      // 500,000 — twelve times what a question reads. Stated through
      // `aiReadLimitFor`, the figure derived from the route's pricing, as the
      // panel's Limit row and the page's own content state it.
      const read = aiReadLimitFor(tool.slug);
      const dense = aiReadPagesAtDensest(tool.slug);
      const sparse = aiReadPagesAtSparsest(tool.slug);
      entries.push({
        question: `How much of my PDF does ${tool.name} read?`,
        answer: `Up to ${read.toLocaleString("en-US")} characters for each question, the question and the conversation sent with it included — roughly ${dense} ${pluralPages(dense)} of dense text, or about ${sparse} of sparsely-set pages. The document gets what the conversation leaves; a longer one is sent ${CHAT_PAGE_SELECTION}, and a notice above the answer says that only part of it was read, naming the pages when it can, rather than treating the rest as absent. ${CHAT_SELECTION_MISS}`,
      });
    } else {
      // One run's read, derived from the route's pricing and the processor's
      // bound (`@/lib/jobs/ai-read-limit`), not the engine window on its own.
      // A tool that is not priced per call has no such figure, and lands here
      // only by mistake: `aiReadLimitFor` throws for it, loudly, at build.
      const read = aiReadLimitFor(tool.slug);
      const dense = aiReadPagesAtDensest(tool.slug);
      const sparse = aiReadPagesAtSparsest(tool.slug);
      entries.push({
        question: `How much of my PDF does ${tool.name} read?`,
        answer: `Up to ${read.toLocaleString("en-US")} characters of selectable text — roughly ${dense} ${pluralPages(dense)} of dense text, or about ${sparse} of sparsely-set pages. Longer documents are read up to that point only, and the tool tells you which page it reached rather than treating the rest as absent.`,
      });
    }
  }

  entries.push(...runnerFaq(tool));
  entries.push(...workerFaq(tool));
  entries.push(...officeInputFaq(tool));
  entries.push(...aiReliabilityFaq(tool));

  // Every embedded-text tool is asked about scans exactly once: in its own
  // words above when it has them, in the shared words otherwise.
  if (
    EMBEDDED_TEXT_ONLY.has(tool.slug) &&
    !entries.some((entry) => /\bscanned\b/i.test(entry.question))
  ) {
    entries.push(scannedFallbackEntry(tool));
  }

  if (tool.slug === "ocr-pdf") {
    entries.push({
      question: "Which languages can OCR recognize?",
      answer: `${OCR_LANGUAGES.length} languages are advertised, with up to ${MAX_OCR_LANGUAGES} selectable per job. Our server reports the packs it actually has installed, and the page's live status reflects that report.`,
    });
  }

  return entries;
}

/* ------------------------------------------------------------------ *
 *  HowTo steps, mode-true.
 * ------------------------------------------------------------------ */

/**
 * Steps that interpolate a runner constant, so they cannot live in the plain
 * catalogue (which may not import the engines). Consulted only when the tool
 * has no authored `how`.
 */
const DERIVED_STEPS: Record<string, readonly string[]> = {
  "grayscale-pdf": [
    "Pick your PDF — it stays on your device.",
    `Choose the output quality: ${grayscalePresetNames}.`,
    "Select Convert to grayscale — every page is rendered as a grayscale image in your browser.",
    "Download the grayscale PDF.",
  ],
  "page-numbers": [
    "Pick your PDF — it stays on your device.",
    "Choose a number format preset, or write your own with {n} and {total}.",
    `Pick one of ${STAMP_POSITIONS.length} positions. Set Start on page to skip a cover, and First number to choose where counting starts.`,
    "Select Add page numbers, then download the numbered PDF.",
  ],
  "watermark-pdf": [
    "Pick your PDF — it stays on your device.",
    "Type the watermark text, or switch to Image and add a PNG or JPEG, such as a logo.",
    `Set the opacity, angle and size, then a place: one of ${STAMP_POSITIONS.length} positions, or tiled across the page. Pages and layer limits it to the pages you list or draws it behind the content.`,
    "Select Add watermark, then download the watermarked PDF.",
  ],
  "overlay-pdf": [
    "Pick the base PDF you want to stamp — it stays on your device.",
    "Add the overlay PDF: a letterhead, stamp or template.",
    `Choose the scale — ${overlayFitLabels} — and the opacity. For a multi-page overlay, choose how its pages map to yours: ${overlayPagingLabels}. To stamp only some pages, choose ${OVERLAY_PAGE_SCOPES.find((o) => o.id === "some")!.label} and list them.`,
    "Download the overlaid PDF.",
  ],
  "protect-pdf": [
    "Upload your PDF over an encrypted connection.",
    "Type the password that will be needed to open it.",
    `Choose the encryption strength: ${encryptionLabels}. ${describePdfKeyLength(DEFAULT_PDF_KEY_LENGTH)} is the default.`,
    "Optionally, under Permissions, untick what readers may not do and set an owner password that differs from the open password.",
    "Our secure server encrypts the file and deletes the input when the job finishes.",
    `Download the protected PDF — the link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes.`,
  ],
  "ai-extract": [
    `Upload a PDF with selectable text over an encrypted connection — run ${toolName("ocr-pdf")} first for a scan.`,
    `Name each field you want with a type (${listed(EXTRACTION_FIELD_TYPES, "or")}), or describe what to extract in a prompt.`,
    "Download a ZIP with the extracted JSON, a readable Markdown version and a manifest.",
  ],
};

/**
 * Default steps per capability. The client default deliberately states that
 * the file never leaves the device — a HowTo for an in-browser tool that
 * said "upload" would ship a false claim as structured data.
 *
 * NO OPTIONS STEP. Both templates said "Choose your options." until
 * 2026-09-27, and a template is written blind: it reached Google as HowToStep 2
 * for html-to-pdf, pdf-to-text and every other tool with nothing to choose.
 * A tool with settings worth a step authors its own `how`
 * (`structured-steps.test.ts` pins that the defaults claim none).
 */
function defaultSteps(tool: Tool): readonly string[] {
  const capability = capabilityForMode(tool.processing);
  // "PPTX or PPT", not "PPTX, PPT": a step names the file a reader has.
  const formats = listed(tool.accept, "or");
  if (capability === "in-browser") {
    // Deliberately upload-free wording, including the denial: the structured-
    // steps guard bans the claiming form and cannot tell "never uploaded"
    // from "upload your file" — so the steps take the words-free move (the
    // TASK-09 resolution) and the never-leaves fact lives in the page's mode
    // line, where the account guard's idiom already protects it.
    // No "Choose your options." step, in any arm: it shipped as HowTo JSON-LD
    // on 39 pages, most of them runners with no options at all (Text to PDF,
    // PNG to PDF, Delete Pages). A tool with options says which in its own
    // authored `how`; a default cannot know, so it does not claim.
    return [
      `Open the tool and pick your ${formats} file — it stays on your device.`,
      "Run the tool in your browser.",
      "Save the result to your device.",
    ];
  }
  if (capability === "hybrid") {
    // Never the upload flow below: a hybrid tool's default path stays on the
    // device, and its worker step is one the user starts.
    return [
      `Open the tool and pick your ${formats} file — the main work runs in your browser.`,
      "Save the result to your device.",
      `Optionally, start the clearly labeled secure-server step — only then is the file uploaded, and its download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes.`,
    ];
  }
  if (getToolInputKind(tool.slug) === "url") {
    // A URL tool uploads nothing. This branch used to fall through to the
    // upload flow and tell webpage-to-pdf users to "Upload your URL file over
    // an encrypted connection" — beside a pipeline that said the same.
    return [
      "Paste the address of a public web page, or a list of addresses.",
      "A browser on our processing server loads the page and prints it to PDF.",
      `Download the result — the link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes.`,
    ];
  }
  return [
    `Upload your ${formats} file over an encrypted connection.`,
    "Our secure server processes the file and deletes the input when the job finishes.",
    `Download the result — the link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes.`,
  ];
}

/**
 * `authored` defaults to the tool's own steps in `catalog-how.ts`; a test
 * passes `null` to ask what the page would show without them.
 */
export function howToSteps(
  tool: Tool,
  authored: readonly string[] | null = TOOL_HOW[tool.slug] ?? null,
): readonly string[] {
  if (authored && authored.length > 0) return authored;
  return DERIVED_STEPS[tool.slug] ?? defaultSteps(tool);
}

/** Referenced by facts/FAQ builders below; exported for the page template. */
// Re-exported so existing importers keep working; the sentence itself lives
// in `@/lib/jobs/ai-allowance`, where the panels and the 429 can also reach
// it. It was defined here and used by ONE of its six call sites.
export { AI_ALLOWANCE_FACT };

export const OCR_ADVERTISED_LANGUAGES = OCR_LANGUAGES;
export const OCR_MAX_PICK = MAX_OCR_LANGUAGES;
