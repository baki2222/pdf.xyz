/**
 * The guides catalogue — every how-to article, as data.
 *
 * House rules for this file, enforced by the walls it is registered into
 * (copy-surface, the numbers census, legal-pages' overclaim scan,
 * capability-hedges, and its own catalog.test.ts):
 *
 *  - No hand-written figures. Every number with a unit is interpolated from
 *    the constant that governs the behavior, so the prose cannot go stale
 *    under a changed cap. No trailing unit comments either — only full-line
 *    comments are stripped by the copy walls.
 *  - Claims are grounded in the tools catalogue and tool-facts. Each guide
 *    was drafted from those sources and adversarially verified against them
 *    (two lenses per draft, plus a re-check after revision) before assembly.
 *  - Steps tell the truth about where the primary tool runs: in-browser
 *    guides never say upload; worker-backed guides always do.
 */
import {
  RIGHT_TO_LEFT_SLIDES,
  RIGHT_TO_LEFT_SLIDES_LIMITS,
} from "@/lib/tools/right-to-left-slides-copy";
import { PAGE_TEXT_LIMIT } from "@/components/tools/ai-result-limits";
import { getToolBySlug } from "@/lib/tools";
import { TEXT_STAYS_SELECTABLE } from "@/lib/pdf/letters-kept-copy";
import {
  PDFA_PICTURES_SENTENCE,
  TARGET_PICTURES_SENTENCE,
} from "@/lib/pdf/pictures-kept-copy";
import { STAMP_POSITIONS } from "@/lib/pdf/stamp";
import { SIGNATURE_INKS } from "@/lib/pdf/editor/signature-ink";
import {
  REPEAT_TARGETS,
  REPEAT_TARGET_LABEL,
} from "@/lib/pdf/editor/repeat-on-pages";
import { toolFileCeilingMb } from "@/lib/tools/file-ceilings";
import { MAX_IMAGE_MB, MAX_SOURCE_MB } from "@/lib/tools/limits";
import {
  IMAGE_PAGE_MARGIN_PT,
  US_LETTER_LABEL,
  inches,
} from "@/lib/pdf/page-geometry";
import { HYBRID_WORKER_STEP } from "@/lib/tools/processing";
import { DEFAULT_RETENTION } from "@/lib/jobs/types";
import { PDF_OPEN_PASSWORD_LABEL } from "@/lib/jobs/pdf-open-password";
import {
  OWNER_PASSWORD_LABEL,
  PDF_PASSWORD_LABEL,
} from "@/lib/pdf/owner-password-copy";
import { OCR_LANGUAGES, MAX_OCR_LANGUAGES } from "@/lib/jobs/ocr";
import {
  TRANSLATE_OCR_CHARGE_SENTENCE,
  TRANSLATE_OCR_SCOPE,
  TRANSLATE_SCAN_ROUTE,
} from "@/lib/jobs/translate-ocr";
import {
  AI_ALLOWANCE_REFUSED_WHOLE,
  aiAllowanceFactFor,
} from "@/lib/jobs/ai-allowance";
import {
  DEFAULT_SUMMARY_FORMAT,
  DEFAULT_SUMMARY_LENGTH,
  MAX_SUMMARY_FOCUS_CHARS,
  summaryOutputName,
  type SummaryFormat,
  type SummaryLength,
} from "@/lib/jobs/summarize-pdf";
import {
  EVERY_OTHER_PAGE_EXAMPLE,
  MARKDOWN_SYNTAX_FACT,
  PDF_TO_WORD_KEEPS,
  pageToolKeeps,
  pageToolKeepsAnswer,
  REDACT_FIND_FACT,
  REDACT_MECHANISM,
  REDACT_OUTPUT_FACT,
  REDACT_PRESET_CHOICES,
  REDACT_RECOVERY_ANSWER,
  REDACT_REMOVE_FACT,
  REDACT_SEARCH_ANSWER,
  REPAIR_TAKES,
  REPAIR_WARNINGS_ANSWER,
  IMAGE_PAGE_FACT,
  IMAGE_PAGE_OPTIONS_FACT,
  imageDefaultPaperCopy,
  MARKDOWN_PAGE_FACT,
  TEXT_PAGE_SETUP_SENTENCE,
  TEXT_TAB_PHRASE,
  TRANSLATE_LANGUAGES_ANSWER,
  countWord,
  forgottenPasswordAnswer,
  offlineAnswer,
  PRIVATE_ADDRESS_EXAMPLES,
} from "@/lib/tools/tool-facts";
import { TRANSLATE_LANGUAGES } from "@/lib/jobs/translate-pdf";
import {
  translatePdfCoverage,
  translatePdfCoverageSentence,
} from "@/lib/jobs/translate-pdf-coverage";
import {
  TRANSLATE_COLUMN_ORDER,
  TRANSLATE_PAGE_HEADINGS,
} from "@/lib/jobs/translate-reading-copy";
import {
  TRANSLATE_ONLY_CHOSEN_PAGES,
  TRANSLATE_OVER_ALLOWANCE_REMEDY,
  TRANSLATE_PAGES_NEED_TEXT,
} from "@/lib/tools/translate-page-choice";
import {
  DEFAULT_JPEG_QUALITY,
  DEFAULT_JPEG_QUALITY_ID,
  JPEG_QUALITY_LABEL,
  RASTER_BACKGROUNDS,
  RASTER_BACKGROUND_LABEL,
  RASTER_JPEG_QUALITIES,
  DEFAULT_RESOLUTION_ID,
  RASTER_MAX_DEVICE_PX,
  RASTER_PREVIEW_LIMIT,
  RASTER_RESOLUTION_CHOICES,
  RASTER_RESOLUTIONS,
  RASTER_COLORS,
  pageImageName,
  rasterCapInches,
  resolutionById,
  zipOutputName,
  type RasterResolution,
} from "@/lib/pdf/pdf-to-image";
import { MAX_EDIT_IMAGE_BYTES } from "@/lib/pdf/edit";
import {
  DEEP_COMPRESSION_PRESETS,
  EDITOR_FORMS_GROUP,
  DEEP_MONO_MIN_DPI,
  SIGNATURE_SOURCES,
  SIGNATURE_SOURCE_LABEL,
  HANDWRITING_STYLES,
  SIGNATURE_STYLE_LABEL,
  SIGNATURE_STYLES,
} from "@/lib/pdf/offered-kinds";
import { MAX_SAVED_SIGNATURES } from "@/lib/pdf/editor/saved-signatures";
import { IMAGE_QUALITY_LEVELS } from "@/lib/pdf/compress-image-quality";
import { STAMP_FONT_FAMILIES, STAMP_FONT_LABELS } from "@/lib/pdf/stamp";
import { LENGTH_UNITS } from "@/lib/pdf/length-units";
import { MIN_CROP_DIMENSION } from "@/lib/pdf/page-geometry";
import { AUTO_CROP_PAD_PT } from "@/lib/pdf/auto-crop";
import { MAX_HISTORY } from "@/components/tools/runner/organize-history";
import {
  CORNERS_APPLY_LABEL,
  CORNERS_LABEL,
  CORNERS_WHOLE_LABEL,
} from "@/components/tools/runner/scan-corners-copy";
import {
  TEXT_HEADING_LABEL,
  TEXT_SHOW_HEADING_LABEL,
} from "@/components/tools/runner/text-heading-copy";
import {
  DEFAULT_OCR_LANGUAGE,
  OCR_OUTPUT_MODES,
  PDF_TO_WORD_OCR_LANGUAGE_CODES,
  RTL_OCR_LANGUAGES,
  describeOcrLanguage,
  type OcrLanguage,
  type OcrOutputMode,
} from "@/lib/jobs/ocr";
import {
  WORD_OCR_HINT,
  WORD_OCR_LABEL,
  XLSX_CELL_BREAK_PHRASE,
  XLSX_MERGE_CAVEAT,
  XLSX_NUMBER_EXAMPLES,
  XLSX_SHEET_NAME,
  XLSX_TEXT_EXAMPLE,
} from "@/lib/jobs/pdf-office-export";
import {
  pageSheetName,
  SHEET_PER_PAGE_LABEL,
} from "@/lib/jobs/pdf-to-excel-options";
import {
  SHEET_DATE_RULE,
  SHEET_LAKH_EXAMPLE,
  SHEET_NEGATIVE_EXAMPLES,
  SHEET_NOTE_MARK_EXAMPLE,
} from "@/lib/jobs/sheet-number-examples";
import {
  COMBINE_TABLES_LABEL,
  COMBINED_CSV_NAME,
  COMBINED_SHEET_NAME,
} from "@/lib/jobs/extract-tables-options";
import {
  HTML_LAYOUT_STEP,
  htmlLayoutAnswer,
} from "@/lib/tools/html-layout-copy";
import {
  WEBPAGE_CAPTURE_SENTENCE,
  WEBPAGE_OVERLAY_ANSWER,
  WEBPAGE_PRINT_STYLES_SENTENCE,
  WEBPAGE_OUTLINE_SENTENCE,
  WEBPAGE_SCROLL_SENTENCE,
  WEBPAGE_STAMP_SENTENCE,
} from "@/lib/tools/webpage-capture-copy";
import { WEBPAGE_CAPTURE_LABELS } from "@/lib/jobs/webpage-capture-options";
import { PASTED_HTML_FILENAME } from "@/lib/workers/html-render/pasted-html";
import {
  HTML_ZIP_MAX_ENTRIES,
  HTML_ZIP_MAX_ENTRY_BYTES,
  HTML_ZIP_PAGE_CHOICE_SENTENCES,
  HTML_ZIP_MAX_UNPACKED_BYTES,
} from "@/lib/workers/html-render/zip-config";
import {
  MAX_SCAN_SIDE_PX,
  SCAN_MARGINS,
  SCAN_ORIENTATIONS,
  SCAN_PAGE_SIZES,
} from "@/lib/pdf/scan-to-pdf";
import { SCAN_ENHANCEMENTS } from "@/lib/pdf/scan-enhance";
import { METADATA_DATE_FIELDS, METADATA_TEXT_FIELDS } from "@/lib/pdf/metadata";
import {
  MAX_RESIZE_SIDE_PT,
  MIN_RESIZE_SIDE_PT,
  RESIZE_MODES,
  RESIZE_ORIENTATIONS,
  RESIZE_SIZES,
} from "@/lib/pdf/resize";
import {
  HANDOUT_COUNTS,
  HANDOUT_LABEL,
  HANDOUT_LINED_COUNT,
  handoutCountLabel,
} from "@/lib/pdf/deck-handout-options";
import {
  N_UP_BORDER_PT,
  N_UP_COUNTS,
  N_UP_MARGINS,
  N_UP_ORDERS,
  N_UP_ORIENTATIONS,
  N_UP_RTL_LABEL,
  N_UP_SHEETS,
  type NUpCount,
} from "@/lib/pdf/n-up";
import { PT_PER_INCH } from "@/lib/pdf/page-geometry";
import {
  BATES_MAX_DIGITS,
  DEFAULT_BATES_DIGITS,
  NUMBER_STYLES,
  batesFormat,
  previewPageNumber,
  type NumberStyle,
} from "@/lib/pdf/page-numbers";
import { MERGE_MODE_LABEL, MERGE_SORT_LABEL } from "@/lib/pdf/merge-order";
import {
  DECODED_IMAGE_LABELS,
  REFUSED_IMAGE_LABELS,
  TIFF_IMAGE_LABEL,
  imagePdfOutputName,
} from "@/lib/pdf/image-to-pdf";
import { TRANSCODE_JPEG_QUALITY } from "@/lib/pdf/image-transcode";
import {
  MAX_TIFF_PAGES,
  MAX_TIFF_PAGE_PIXELS,
  TIFF_COMPRESSIONS,
  tiffRefusal,
} from "@/lib/pdf/tiff-limits";
import {
  KB as TARGET_KB,
  TARGET_EXAMPLE,
  TARGET_SIZE_LABELS,
  TARGET_SIZE_PRESETS,
  targetOutcome,
} from "@/lib/pdf/compress-target";
import { sizeLabel } from "@/lib/pdf/size-presets";
import {
  COMPRESS_TABLE_SIZES,
  LIMIT_TABLE_SIZES,
  OFF_PRESET_BYTES,
  OFF_PRESET_SMALL_BYTES,
  SIZE_PARAM,
  decimalBytes,
  portalSafeKb,
  sizeSpelling,
} from "@/lib/pdf/size-targets";
import { SPLIT_SIZE_LABEL } from "@/lib/pdf/split-size";
import {
  splitPortalSafeMb,
  splitTypedMb,
  typeableInSplit,
} from "@/lib/pdf/split-size-guide";
import { SPLIT_MODE_LABEL } from "@/lib/pdf/offered-kinds";
import { modeUploadsFiles } from "@/lib/tools/processing-split";
import type { GuideSizeTable } from "./types";
import {
  LIMIT_EXAMPLE,
  LIMIT_TIME_BUDGET_MS,
  MAX_LIMIT_ATTEMPTS,
  MAX_SIZE_LABELS,
  MAX_SIZE_PRESETS,
  MIN_LONG_EDGE_PX,
  REENCODE_LADDER,
  limitOutcome,
} from "@/lib/pdf/image-size-limit";
import {
  DEFAULT_IMAGE_PAGE_OPTIONS,
  IMAGE_MARGINS,
  IMAGE_OUTPUTS,
  IMAGE_PAGE_SIZES,
  MAX_PAGE_SIDE_PT,
  imagePageLayout,
} from "@/lib/pdf/image-page-layout";
import { TEXT_PAGE_SETUP_LABELS } from "@/lib/pdf/text-page-options";
import {
  ADDRESS_LIST_FAILURE_SENTENCE,
  ADDRESS_LIST_PAGE_SENTENCE,
} from "@/lib/batch/webpage-copy";
import { COMBINE_PDFS_LABEL } from "@/lib/batch/worker-copy";
import { A4_SCAN_SETUP_COPY, IGNORED_DPI_COPY } from "@/lib/pdf/image-density";
import {
  SMALL_IMAGES_CHOICES,
  SMALL_IMAGES_LABELS,
} from "@/lib/pdf/image-enlarge";

/** "Enlarge to fit", the Small images choice that scales an image up. */
const ENLARGE_LABEL = SMALL_IMAGES_CHOICES.find(
  (c) => c.id === "enlarge",
)!.label;
import { RETENTION_WINDOWS } from "@/lib/retention-windows";
import {
  bengaliScanPack,
  pairGetsReflowedPdf,
  translatePairNames,
} from "./bangla-facts";
import { OCR_START_SENTENCE } from "@/lib/jobs/ocr-start-copy";
import { PDF_A_STANDARD } from "@/lib/jobs/pdfa-results";
import {
  FIT_COLUMNS_TO_WIDTH_LABEL,
  ONE_PAGE_PER_SHEET_LABEL,
  ORIENTATION_CHOICE_WORDS,
  ORIENTATION_LABEL,
} from "@/lib/workers/office-conversion/sheet-layout";
import { WORD_PDF_TYPE_LABEL } from "@/lib/workers/office-conversion/word-export";
import {
  CSV_CHARSET_LABEL,
  CSV_DELIMITER_LABEL,
} from "@/lib/workers/office-conversion/csv-import";
import {
  PDFA_LEVEL_LABEL,
  PDFA_LEVEL_NAMES,
} from "@/lib/workers/pdf-archive/levels";
import {
  CARRIED_DOCINFO_RULE,
  CARRIED_DOCINFO_WORDS,
} from "@/lib/workers/pdf-archive/docinfo-words";
import { PDFA_COLOUR_NOTE } from "@/lib/workers/pdf-archive/colour";
import {
  PDFA_EXPECTED_CONFORMANCE,
  PDFA_EXPECTED_PART,
} from "@/lib/workers/pdf-archive/pdfa-markers";
import { pdfaOutputName } from "@/lib/workers/processor/pdf-archive";
import { LARGE_RASTER_PAGES, naturalOrder } from "@/lib/intent/defaults";
import { textOutputName } from "@/lib/pdf/text";
import {
  GRAYSCALE_DPI_PRESETS,
  GRAYSCALE_GREW_NOTE,
  grayscaleOutputName,
  grayscalePresetById,
  grayscaleTitle,
} from "@/lib/pdf/grayscale";
import { annotatedOutputName } from "@/lib/pdf/annotate";
import { DEFAULT_HIGHLIGHT } from "@/lib/pdf/editor/model";
import { INITIAL_DEFAULTS } from "@/components/tools/runner/editor/editor-state";
import {
  MAX_QUESTION_CHARS,
  chatAnswerOutputName,
} from "@/lib/jobs/chat-with-pdf";
import { MAX_CONTEXT_EXCHANGES } from "@/lib/workers/chat-with-pdf-conversation";
import {
  CHAT_PAGE_SELECTION,
  CHAT_SELECTION_MISS,
} from "@/lib/tools/chat-page-selection";
import {
  SUMMARIZE_PAGE_CHOICE,
  SUMMARIZE_SECTIONS_NEED_BOOKMARKS,
} from "@/lib/tools/summarize-page-choice";
import {
  PAGE_HEADINGS_HINT as MD_PAGE_HEADINGS_HINT,
  REPEATED_LINES_HINT as MD_REPEATED_HINT,
} from "@/lib/tools/pdf-to-markdown-options";
import { tableExtractOutputName } from "@/lib/workers/processor/table-extract";
import { LONG_CELL_WORDS } from "@/lib/workers/pdf-text/flow";
import { MAX_SIGNIFICANT_DIGITS } from "@/lib/workers/ooxml/sheet-cells";
import {
  HEADING_MAX_CHARS,
  HEADING_SIZE_RATIO,
  MARKDOWN_LINK_SCHEMES,
  PARAGRAPH_GAP_RATIO,
  markdownOutputName,
} from "@/lib/pdf/pdf-to-markdown";

import {
  SUPPORTED_SCRIPTS,
  UNSUPPORTED_SCRIPTS,
  monospaceClaimSentence,
} from "@/lib/pdf/font-packs";
import {
  DEFAULT_HEADER_FOOTER_SIZE,
  HEADER_FOOTER_MARGIN_LABELS,
  HEADER_FOOTER_SIZES,
  headerFooterOutputName,
} from "@/lib/pdf/header-footer";
import { textPdfOutputName } from "@/lib/pdf/text-to-pdf";
import {
  MAX_REQUEST_FIELDS,
  MAX_REQUEST_SIGNERS,
  REQUEST_PACKAGE_FILES,
  signatureRequestOutputName,
} from "@/lib/jobs/request-signatures";
import {
  EXTRACTION_FIELD_TYPES,
  MAX_EXTRACTION_FIELDS,
  MAX_EXTRACTION_PROMPT_CHARS,
  MAX_FIELD_DESCRIPTION_CHARS,
  MAX_FIELD_NAME_CHARS,
  extractionOutputName,
} from "@/lib/jobs/ai-extract";
import {
  AI_EXTRACT_NOT_NULL_WARNING,
  AI_EXTRACT_NULL_CELL_LEGEND,
  AI_EXTRACT_NULL_CSV_LEGEND,
  AI_EXTRACT_NULL_INSTRUCTION,
  AI_EXTRACT_NULL_MEANING,
  AI_EXTRACT_NULL_PAST_CUT,
  AI_EXTRACT_UNRETURNED_NULL,
} from "@/lib/jobs/ai-extract-null-meaning";
import { AI_EXTRACT_CSV_SHAPE } from "@/lib/workers/ai-extract-package";
import {
  OVERLAY_FITS,
  OVERLAY_LAYERS,
  OVERLAY_PAGE_SCOPES,
  OVERLAY_PAGINGS,
  overlayOutputName,
  type OverlayLayer,
} from "@/lib/pdf/overlay";
import { webOptimizedOutputName } from "@/lib/workers/processor/pdf-structure";
import {
  SPLIT_DIRECTIONS,
  SPLIT_HALF_RUN_LABEL,
  BOOKLET_ORDER,
  ONLY_WIDER_LABELS,
  SPLIT_POSITION,
  SPLIT_ORDERS,
  SPLIT_ORDER_CHOICES,
  splitHalfOutputName,
} from "@/lib/pdf/split-half";
import {
  DEFAULT_HTML_RENDER_OPTIONS,
  HTML_MARGINS,
} from "@/lib/jobs/html-render-options";
import { OUTCOME_LABEL as SIGNATURE_OUTCOME } from "@/lib/pdf/signature-check/copy";
import { STATEMENT_TEXT_CELLS } from "./statement-cells";
import type { Guide } from "./types";

/**
 * Sign PDF's counts, from the lists the runner offers. The guide used to say
 * "five ways to make a signature", counting the typed signature once per font
 * style and naming a "print-and-scan style" the runner does not have.
 */
/** Verify PDF Signatures' answers, as its cards word them. */
const signatureAnswers = new Intl.ListFormat("en", {
  type: "disjunction",
}).format(Object.values(SIGNATURE_OUTCOME).map((label) => `“${label}”`));
const signatureWays = countWord(SIGNATURE_SOURCES.length);
/** Sign PDF's ink swatches, as the panel names them (audit sign-pdf#2). */
const signatureInks = new Intl.ListFormat("en", { type: "disjunction" }).format(
  SIGNATURE_INKS.map((i) => i.label),
);

/** Compress PDF's Target size presets, labelled as its panel labels them. */
const TARGET_PRESET_LABELS = TARGET_SIZE_PRESETS.map((p) => p.label);
function targetPreset(bytes: number): string {
  const preset = TARGET_SIZE_PRESETS.find((p) => p.bytes === bytes);
  if (!preset) {
    throw new Error(
      `a guide names a target of ${bytes} that the panel does not offer`,
    );
  }
  return preset.label;
}
const KB_BYTES = TARGET_KB;
const TARGET_PRESET_100 = targetPreset(100 * KB_BYTES);
/** The ladder's floor and the panel's default Quality, by their own labels. */
const TARGET_FLOOR_LABEL = DEEP_COMPRESSION_PRESETS[0].label;
/**
 * The ladder's last JPEG level, by its chip's label: since audit
 * compress-pdf#4 (2026-11-08) the ladder lowers image quality after the
 * resolution floor (`target-ladder.ts`).
 */
const TARGET_LOWEST_QUALITY_LABEL =
  IMAGE_QUALITY_LEVELS[IMAGE_QUALITY_LEVELS.length - 1]!.label;
const TARGET_DEFAULT_QUALITY_LABEL = (() => {
  const preset = DEEP_COMPRESSION_PRESETS.find((p) => p.dpi === 150);
  if (!preset) throw new Error("the guide's default Quality is not offered");
  return preset.label;
})();
/**
 * A size people search for that is not a preset (2 MB), by label and as the
 * Custom box takes it, in whole KB. The bytes live in `size-targets.ts`,
 * beside the table lists and the `?size=` parser that read them.
 */
const OFF_PRESET_LABEL = sizeLabel(OFF_PRESET_BYTES);
const OFF_PRESET_KB = OFF_PRESET_BYTES / KB_BYTES;
/** A smaller off-preset size for the JPG guide's Max file size (300 KB). */
const OFF_PRESET_SMALL_LABEL = sizeLabel(OFF_PRESET_SMALL_BYTES);
const OFF_PRESET_SMALL_KB = OFF_PRESET_SMALL_BYTES / KB_BYTES;
/** The panel's own sentence for a met target, from the function it calls. */
const TARGET_EXAMPLE_SENTENCE = targetOutcome({
  ...TARGET_EXAMPLE,
  appliedTargetBytes: TARGET_EXAMPLE.targetBytes,
  grayscale: false,
}).text;

/** The raster preset selected when PDF to JPG / PNG opens, by its label. */
const DEFAULT_RESOLUTION_LABEL = resolutionById(DEFAULT_RESOLUTION_ID).label;
/** The typed signature's styles, as the panel names them. */
const signatureStyles = new Intl.ListFormat("en", {
  type: "disjunction",
}).format(SIGNATURE_STYLES.map((s) => SIGNATURE_STYLE_LABEL[s]));
const handwritingStyles = new Intl.ListFormat("en", {
  type: "conjunction",
}).format(HANDWRITING_STYLES.map((s) => SIGNATURE_STYLE_LABEL[s]));

/**
 * The per-file cap a guide states, read from the SAME source the tool's own
 * page answers "How large can my file be?" from. A guide never types the
 * number; it names the tool, and the figure follows the constant.
 */
function ceilingMb(slug: string): number {
  const tool = getToolBySlug(slug);
  const mb = tool ? toolFileCeilingMb(tool) : null;
  if (mb === null) {
    throw new Error(
      `a guide states a per-file cap for "${slug}", which has no file ceiling`,
    );
  }
  return mb;
}

/**
 * A tool's CURRENT catalogue name. A guide that names a neighbour by a typed
 * string went stale the day three tools were renamed; this one cannot.
 */
function nameOf(slug: string): string {
  const tool = getToolBySlug(slug);
  if (!tool) throw new Error(`a guide names unknown tool "${slug}"`);
  return tool.name;
}

/**
 * A render-resolution preset a guide describes, by id — read from the list the
 * PDF-to-image runner offers. Throws rather than falling back: a guide that
 * describes "Print" must not silently describe the default instead.
 */
function rasterPreset(id: string): RasterResolution {
  const preset = RASTER_RESOLUTIONS.find((r) => r.id === id);
  if (!preset) {
    throw new Error(
      `a guide describes raster preset "${id}", which is not offered`,
    );
  }
  return preset;
}

const presetText = (r: RasterResolution) => `${r.label} (${r.dpi} DPI)`;

/** Edit PDF's per-image cap, in MB — the same arithmetic its image picker shows. */
const EDIT_IMAGE_MB = Math.round(MAX_EDIT_IMAGE_BYTES / (1024 * 1024));

const listAnd = (items: readonly string[]) =>
  new Intl.ListFormat("en", { type: "conjunction" }).format(items);
const listOr = (items: readonly string[]) =>
  new Intl.ListFormat("en", { type: "disjunction" }).format(items);
/**
 * The panels' size presets for a TITLE: "100 KB, 200 KB, 500 KB or 1 MB",
 * without the serial comma, so the size guides' titles fit the 65-character
 * results-page ceiling (size-guide-titles.test.ts measures them).
 */
const titleSizes = (labels: readonly string[]) =>
  `${labels.slice(0, -1).join(", ")} or ${labels.at(-1)}`;

/** Add Watermark's Font choices, as its runner labels them. */
const WATERMARK_FONTS = listOr(
  STAMP_FONT_FAMILIES.map((family) => STAMP_FONT_LABELS[family]),
);

/** Crop PDF's unit buttons, as the runner offers them. */
const CROP_UNITS = listOr(LENGTH_UNITS);

/** An OCR output mode's label, by id — throws rather than describe another. */
function ocrModeLabel(id: OcrOutputMode): string {
  const mode = OCR_OUTPUT_MODES.find((entry) => entry.id === id);
  if (!mode) throw new Error(`a guide names unknown OCR output mode "${id}"`);
  return mode.label;
}

/**
 * The OCR language menu, by label, from the allowlist the job API accepts
 * and the worker image's packs are tested against.
 */
const OCR_LANGUAGE_NAMES = listAnd(OCR_LANGUAGES.map((l) => l.label));
/** Example scripts a guide names; each is a typed `OcrLanguage`, so a withdrawn one fails the build. */
const OCR_EXAMPLES: readonly OcrLanguage[] = ["ben", "hin", "ara", "tam"];
const OCR_EXAMPLE_NAMES = listAnd(OCR_EXAMPLES.map(describeOcrLanguage));
/** The OCR menu's name for Bengali, as the Bangla guide writes it. */
const BN = describeOcrLanguage("ben");
/**
 * The English-Bangla guides' facts (audit search-demand#10), each read
 * through `bangla-facts.ts`, which throws here if one stops being true.
 */
const BANGLA_PAIR = translatePairNames();
const BANGLA_SCAN_PACK = bengaliScanPack();
const BANGLA_OCR_TEXT_MODE = ocrModeLabel("text");
const BANGLA_OCR_PDF_MODE = ocrModeLabel("searchable-pdf");
/**
 * Which languages get a reflowed PDF is the CI-proven set; the panel's
 * "You get" line is the runtime authority, so the sentence points at it.
 */
const BANGLA_PDF_SENTENCE = pairGetsReflowedPdf()
  ? `For ${BANGLA_PAIR.english} and ${BANGLA_PAIR.bengali} alike, a reflowed PDF of the translated text is made too, set on new pages and not the original design; the tool's “You get” line shows whether your target is offered one before you start, and the result says so if it could not be drawn.`
  : `A reflowed PDF of the translated text is not offered for ${BANGLA_PAIR.english} and ${BANGLA_PAIR.bengali} both, and never the original design; the tool's “You get” line shows what your target gets before you start.`;
/**
 * Copying Bangla out of that PDF depends on the viewer (measured 2026-12-06
 * on a real production job, `src/tests/fixtures/bangla-text/translate-job-bn.pdf`):
 * Chromium stores the shaped glyphs in drawn order with the right text in
 * `/ActualText`. Xpdf's pdftotext 4.00 reads all 131 Bengali characters back
 * exactly; pdf.js, which Firefox's viewer and many web viewers copy from,
 * reads 116: vowel signs in drawn order or lost, parts of joined letters
 * lost, and stray spaces inside words (19 of 27 words wrong). Hence "may
 * not be exact" and "some PDF viewers". `bangla-guides.test.ts` re-reads the
 * fixture and turns red the day pdf.js gets it right by itself (pdf.xyz's own
 * tools read the /ActualText since 2026-12-26; other viewers need not), and holds the fixture
 * to an age limit, so this caveat is not left standing.
 */
const BANGLA_PDF_COPY_SENTENCE = pairGetsReflowedPdf()
  ? " The PDF made from it carries its own Bengali font, so it looks right on any computer, but copying from it may not be exact: in some PDF viewers, vowel signs come out in the wrong order or go missing, parts of joined letters go missing, and stray spaces split words. Copy text you want to reuse from the .txt or .md file instead."
  : "";
/** The right-to-left languages PDF to Word's OCR option withholds. */
const RTL_OCR_NAMES = listAnd(RTL_OCR_LANGUAGES.map(describeOcrLanguage));

/** PDF to Excel's amount examples, as the engine stores them as numbers. */
const XLSX_AMOUNTS = listOr(XLSX_NUMBER_EXAMPLES);

/**
 * A control's on-screen label, by id, from the list the runner draws its
 * buttons from. Throws rather than describe a choice the runner dropped.
 */
function labelOf<T extends { id: string; label: string }>(
  list: readonly T[],
  id: T["id"],
): string {
  const found = list.find((entry) => entry.id === id);
  if (!found) throw new Error(`a guide names unknown choice "${id}"`);
  return found.label;
}

/** Scan to PDF's Clean-up and Page size choices, as its runner labels them. */
const SCAN_CLEANUPS = listOr(SCAN_ENHANCEMENTS.map((e) => e.label));
const SCAN_SIZES = listOr(SCAN_PAGE_SIZES.map((s) => s.label));
const SCAN_DOCUMENT = labelOf(SCAN_ENHANCEMENTS, "document");
const SCAN_BW = labelOf(SCAN_ENHANCEMENTS, "bw");
const SCAN_ORIGINAL = labelOf(SCAN_ENHANCEMENTS, "original");
const SCAN_FIT = labelOf(SCAN_PAGE_SIZES, "fit");
const SCAN_FIXED_SIZES = listAnd(
  SCAN_PAGE_SIZES.filter((s) => s.id !== "fit").map((s) => s.label),
);
const SCAN_LONG_SIDE = MAX_SCAN_SIDE_PX.toLocaleString("en-US");
const SCAN_NO_MARGIN = labelOf(SCAN_MARGINS, "none");
const SCAN_SOME_MARGIN = listOr(
  SCAN_MARGINS.filter((m) => m.id !== "none").map((m) => m.label),
);
const SCAN_AUTO = labelOf(SCAN_ORIENTATIONS, "auto");
const SCAN_FIXED_TURNS = listOr(
  SCAN_ORIENTATIONS.filter((o) => o.id !== "auto").map((o) => o.label),
);

/** Edit PDF Metadata's fields, as its Document properties section labels them. */
const METADATA_TEXT_NAMES = listAnd(METADATA_TEXT_FIELDS.map((f) => f.label));
const METADATA_DATE_NAMES = listAnd(METADATA_DATE_FIELDS.map((f) => f.label));

/** Resize PDF's choices, as its runner labels them. */
const RESIZE_SIZE_NAMES = listOr(RESIZE_SIZES.map((s) => s.label));
const RESIZE_UNITS = listOr(LENGTH_UNITS);
const RESIZE_FIT = labelOf(RESIZE_MODES, "fit");
const RESIZE_CANVAS = labelOf(RESIZE_MODES, "canvas");
const RESIZE_MATCH = labelOf(RESIZE_ORIENTATIONS, "match");
const RESIZE_FIXED_ORIENTATIONS = listOr(
  RESIZE_ORIENTATIONS.filter((o) => o.id !== "match").map((o) => o.label),
);
const RESIZE_A4 = labelOf(RESIZE_SIZES, "a4");
const RESIZE_LETTER = labelOf(RESIZE_SIZES, "letter");
const RESIZE_MIN_IN = MIN_RESIZE_SIDE_PT / PT_PER_INCH;
const RESIZE_MAX_IN = MAX_RESIZE_SIDE_PT / PT_PER_INCH;

/** Multiple Pages per Sheet's choices, as its runner labels them. */
const N_UP_COUNT_NAMES = listOr(N_UP_COUNTS.map(String));
const N_UP_SHEET_NAMES = listOr(N_UP_SHEETS.map((s) => s.label));
const N_UP_ORDER_NAMES = listOr(N_UP_ORDERS.map((o) => o.label));
const N_UP_ACROSS = labelOf(N_UP_ORDERS, "across");
const N_UP_DOWN = labelOf(N_UP_ORDERS, "down");
const N_UP_AUTO = labelOf(N_UP_ORIENTATIONS, "auto");
const N_UP_FIXED_ORIENTATIONS = listOr(
  N_UP_ORIENTATIONS.filter((o) => o.id !== "auto").map((o) => o.label),
);
const N_UP_MARGIN_NAMES = listOr(
  N_UP_MARGINS.map((m) =>
    m.points > 0 ? `${m.label} (${m.points} points)` : m.label,
  ),
);
/** "2-up": a count the runner offers, or the build fails. */
function upName(count: NUpCount): string {
  if (!N_UP_COUNTS.includes(count)) {
    throw new Error(`a guide names ${count} per sheet, which is not offered`);
  }
  return `${count}-up`;
}

/** Add Page Numbers' Numbering style buttons, by value, as the runner labels them. */
function numberStyleLabel(value: NumberStyle): string {
  const found = NUMBER_STYLES.find((style) => style.value === value);
  if (!found)
    throw new Error(`a guide names unknown numbering style "${value}"`);
  return found.label;
}
const BATES_STYLE = numberStyleLabel("bates");
const PAGES_STYLE = numberStyleLabel("pages");
const BATES_PREFIX = "ACME-";
/** The label page `n` carries in the Bates style at the default digit count. */
const batesAt = (n: number) =>
  previewPageNumber(batesFormat(BATES_PREFIX, DEFAULT_BATES_DIGITS), n, n);

/** Merge PDF's Page order buttons, as its runner labels them. */
const MERGE_ALTERNATE = MERGE_MODE_LABEL.alternate;
const MERGE_APPEND = MERGE_MODE_LABEL.append;
const MERGE_ARRANGE = MERGE_MODE_LABEL.pages;

/** The images JPG / PNG to PDF decode and re-encode, and the ones refused. */
const DECODED_NAMES = listAnd(DECODED_IMAGE_LABELS);
const DECODED_NAMES_OR = listOr(DECODED_IMAGE_LABELS);
const REFUSED_NAMES = listAnd(REFUSED_IMAGE_LABELS);
/**
 * Every image the two tools take beyond JPG and PNG: the decoded three and,
 * since 2026-11-04, TIFF — the list a guide names when it says what the tool
 * takes (guide-format-claims.test.ts holds such a list to `accept`).
 */
const OTHER_TAKEN = [...DECODED_IMAGE_LABELS, TIFF_IMAGE_LABEL];
const OTHER_NAMES = listAnd(OTHER_TAKEN);
const OTHER_NAMES_OR = listOr(OTHER_TAKEN);
const TRANSCODE_QUALITY_PCT = Math.round(TRANSCODE_JPEG_QUALITY * 100);

/**
 * JPG / PNG to PDF's Max file size (2026-10-31), every figure and label from
 * the panel's own constants (`image-size-limit.ts`): the presets are
 * Compress PDF's list itself, so the two guides name the same sizes.
 */
function limitPreset(bytes: number): string {
  const preset = MAX_SIZE_PRESETS.find((p) => p.bytes === bytes);
  if (!preset) {
    throw new Error(
      `a guide names a limit of ${bytes} that the panel does not offer`,
    );
  }
  return preset.label;
}
const LIMIT_100 = limitPreset(100 * KB_BYTES);
const LIMIT_PRESET_LABELS = MAX_SIZE_PRESETS.map((p) => p.label);
const LIMIT_MET_SENTENCE = limitOutcome({
  ...LIMIT_EXAMPLE,
  reencoded: false,
  flattened: false,
  images: 1,
}).text;
const LIMIT_TOP_QUALITY_PCT = Math.round(REENCODE_LADDER[0]!.quality * 100);

/**
 * The size guides' tables (audit #2, 2026-11-17): one row per size, built
 * from the list the tool's `?size=` link also accepts, so a row and its link
 * cannot disagree, and no row is typed by hand. A preset is chosen by its
 * chip; any other size through "Custom". The last column is what to type for
 * a form that counts 1 KB as 1,000 bytes (`portalSafeKb`).
 */
const DECIMAL_KB = decimalBytes(KB_BYTES).toLocaleString("en-US");
function sizeTable(tool: "compress-pdf" | "jpg-to-pdf"): GuideSizeTable {
  const [sizes, labels, presets] =
    tool === "compress-pdf"
      ? [COMPRESS_TABLE_SIZES, TARGET_SIZE_LABELS, TARGET_SIZE_PRESETS]
      : [LIMIT_TABLE_SIZES, MAX_SIZE_LABELS, MAX_SIZE_PRESETS];
  return {
    caption: `Sizes for “${labels.heading}” in ${nameOf(tool)}`,
    columns: [
      "Size",
      "How to choose it",
      `If the form counts 1 KB as ${DECIMAL_KB} bytes`,
    ],
    rows: sizes.map((bytes) => {
      const label = sizeLabel(bytes);
      const spelling = sizeSpelling(label);
      return {
        bytes,
        label,
        anchor: `size-${spelling}`,
        choose: presets.some((p) => p.bytes === bytes)
          ? `Choose ${label}`
          : `Choose “${labels.custom}” and type ${bytes / KB_BYTES}`,
        portal: `Choose “${labels.custom}” and type ${portalSafeKb(bytes)}`,
        href: `/tools/${tool}?${SIZE_PARAM}=${spelling}`,
        linkText: `Open ${nameOf(tool)} set to ${label}`,
      };
    }),
  };
}

/**
 * The Compress size guide's long-documents section says splitting does not
 * upload the file, so the catalogue refuses to build if Split PDF stops
 * running in the browser (the same guard as `content/split-pdf.ts`).
 */
const splitForSizes = getToolBySlug("split-pdf");
if (!splitForSizes || modeUploadsFiles(splitForSizes.processing)) {
  throw new Error(
    "the Compress size guide says splitting does not upload, but split-pdf is not processing: client",
  );
}
/** The table sizes Split PDF's MB box can be given exactly: 1 MB and 2 MB. */
const SPLIT_SIZES = COMPRESS_TABLE_SIZES.filter(typeableInSplit);
const SPLIT_SIZE_LABELS = listOr(SPLIT_SIZES.map(sizeLabel));
const LIMIT_LOW_QUALITY_PCT = Math.round(REENCODE_LADDER.at(-1)!.quality * 100);
const LIMIT_LOW_SCALE_PCT = Math.round(REENCODE_LADDER.at(-1)!.scale * 100);
const LIMIT_BUDGET_S = LIMIT_TIME_BUDGET_MS / 1000;
const PER_IMAGE_OUTPUT = IMAGE_OUTPUTS.find((o) => o.id === "per-image")!.label;

/**
 * Summarize PDF's choices, by the words its panel's selects show (a Record,
 * so a new length or format fails the build here; the label TEXT is held to
 * the panel by guide-ui-labels.test.ts, which reads the panel's options).
 */
const SUMMARY_LENGTH_LABEL: Record<SummaryLength, string> = {
  brief: "Brief",
  standard: "Standard",
  detailed: "Detailed",
};
const SUMMARY_FORMAT_LABEL: Record<SummaryFormat, string> = {
  paragraphs: "Paragraphs",
  bullets: "Bullet points",
  outline: "Section outline",
};
const SUMMARY_FORMAT_NAMES = listOr(Object.values(SUMMARY_FORMAT_LABEL));
const SUMMARY_FOCUS_CHARS = MAX_SUMMARY_FOCUS_CHARS.toLocaleString("en-US");
/** The download name the panel shows, from the function the worker uses. */
const SUMMARY_EXAMPLE_ZIP = summaryOutputName("report.pdf");

/**
 * PDF to PDF/A (2026-10-31). The prose explains conformance level b and the
 * engine's PDF/A-2 setting, so a change of target stops the build here
 * rather than shipping sentences true of the old one (the tool page's guard,
 * `content/pdf-to-pdfa.ts`, repeated where this guide's sentences are).
 */
if (PDF_A_STANDARD !== "PDF/A-2b") {
  throw new Error(
    `the PDF/A guide is written for PDF/A-2b; the engine now targets ${String(PDF_A_STANDARD)}`,
  );
}
/** The download name, from the function the worker names the output with. */
const PDFA_EXAMPLE_OUT = pdfaOutputName("report.pdf");

/**
 * PDF to PNG's choices (2026-10-31), by the labels its runner draws from the
 * same lists. The page-size cap is the one the Print chip's tooltip states.
 */
const PNG_COLOUR = labelOf(RASTER_COLORS, "color");
const PNG_GRAY = labelOf(RASTER_COLORS, "gray");
const PNG_BW = labelOf(RASTER_COLORS, "bw");
const PNG_SCREEN = rasterPreset("screen");
const PNG_PRINT = rasterPreset("print");
const PNG_PRINT_CAP_IN = rasterCapInches(PNG_PRINT.dpi, RASTER_MAX_DEVICE_PX);
const PNG_MAX_PX = RASTER_MAX_DEVICE_PX.toLocaleString("en-US");
const PNG_EXAMPLE_PAGES = 120;
const PNG_EXAMPLE_ZIP = zipOutputName("manual.pdf", "png");
const PNG_EXAMPLE_FIRST = pageImageName(
  "manual.pdf",
  0,
  PNG_EXAMPLE_PAGES,
  "png",
);
const PNG_EXAMPLE_PAGE_7 = pageImageName(
  "manual.pdf",
  6,
  PNG_EXAMPLE_PAGES,
  "png",
);
const PNG_EXAMPLE_SINGLE = pageImageName("logo.pdf", 0, 1, "png");

/** PDF to Text's download name, from the function its runner calls. */
const TEXT_EXAMPLE_OUT = textOutputName("report.pdf");
/** OCR PDF's plain-text output, by the label its panel shows. */
const OCR_TEXT_MODE = ocrModeLabel("text");
const OCR_PDF_MODE = ocrModeLabel("searchable-pdf");

/**
 * Grayscale PDF's Output quality choices (2026-10-31), as its runner labels
 * them. The runner opens on "print" (`useState("print")`, a literal the
 * module does not export), so the guide resolves that same id.
 */
const GRAY_SCREEN = grayscalePresetById("screen");
const GRAY_PRINT = grayscalePresetById("print");
const GRAY_FINE = grayscalePresetById("fine");
const GRAY_DPIS = listOr(GRAYSCALE_DPI_PRESETS.map((p) => String(p.dpi)));
const GRAY_PRESET_CHOICES = listOr(
  GRAYSCALE_DPI_PRESETS.map((p) => `${p.label} (${p.dpi} DPI)`),
);
const GRAY_EXAMPLE_OUT = grayscaleOutputName("report.pdf");
const GRAY_EXAMPLE_TITLE = grayscaleTitle("Annual report", "report.pdf");

/**
 * Annotate PDF's Highlight (2026-10-31): the opacity a new highlight starts
 * at, from the editor's own defaults, and the download name from the
 * function its runner names the file with. The guide calls the default
 * colour yellow, so a different default stops the build here.
 */
const HIGHLIGHT_OPACITY_PCT = Math.round(
  INITIAL_DEFAULTS.highlight.opacity * 100,
);
if (DEFAULT_HIGHLIGHT !== "#facc15") {
  throw new Error(
    `the highlight guide calls the default highlight yellow; it is now ${DEFAULT_HIGHLIGHT}`,
  );
}
const ANNOTATED_EXAMPLE_OUT = annotatedOutputName("report.pdf");

/** Chat with PDF (2026-10-31), from its job contract and conversation module. */
const CHAT_QUESTION_CHARS = MAX_QUESTION_CHARS.toLocaleString("en-US");
const CHAT_EXAMPLE_ZIP = chatAnswerOutputName("lease.pdf");

/** Extract Tables (2026-10-31): the worker's own names and detector bound. */
const TABLES_EXAMPLE_ZIP = tableExtractOutputName("report.pdf", "zip");

/** PDF to Markdown (2026-10-31), from the converter's own constants. */
const MD_HEADING_PCT = Math.round((HEADING_SIZE_RATIO - 1) * 100);
/** "http:, https: or mailto:": the link addresses PDF to Markdown keeps. */
const MD_LINK_SCHEMES = `${MARKDOWN_LINK_SCHEMES.slice(0, -1).join(", ")} or ${MARKDOWN_LINK_SCHEMES.at(-1)}`;
const MD_EXAMPLE_OUT = markdownOutputName("report.pdf");

/**
 * The scripts the shipped font packs draw, and the ones a stamp or a text
 * PDF refuses by name (2026-10-31), from `font-packs.ts` itself. A guide
 * that names an example refusal checks the list still holds it.
 */
const DRAWN_SCRIPTS = listAnd(SUPPORTED_SCRIPTS);
const REFUSED_SCRIPT_NAMES = UNSUPPORTED_SCRIPTS.map((s) => s.name);
const RTL_REFUSED = listAnd(
  UNSUPPORTED_SCRIPTS.filter((s) => /right to left/i.test(s.reason)).map(
    (s) => s.name,
  ),
);
const NO_FACE_EXAMPLES = ["Thai", "Tamil"] as const;
if (
  !NO_FACE_EXAMPLES.every((name) => REFUSED_SCRIPT_NAMES.includes(name)) ||
  !REFUSED_SCRIPT_NAMES.includes("emoji") ||
  !["Arabic", "Hebrew"].every((name) => REFUSED_SCRIPT_NAMES.includes(name))
) {
  throw new Error(
    "a guide names Arabic, Hebrew, Thai, Tamil and emoji as refused; font-packs no longer lists them all",
  );
}
if (
  !["Bengali", "Hiragana", "Han"].every((s) => SUPPORTED_SCRIPTS.includes(s))
) {
  throw new Error(
    "a guide refuses a Japanese header over a Bengali footer as two faces; font-packs no longer draws both",
  );
}

/** PDF Header & Footer (2026-10-31): the download name from its own helper. */
const HF_EXAMPLE_OUT = headerFooterOutputName("report.pdf");
/** Its style choices (2026-11-07), named from the lists the controls draw. */
const HF_SIZES = `${HEADER_FOOTER_SIZES.min} to ${HEADER_FOOTER_SIZES.max} pt`;
const HF_MARGINS = listOr(Object.values(HEADER_FOOTER_MARGIN_LABELS));
const HF_FONTS = listOr(Object.values(STAMP_FONT_LABELS));

/** Text to PDF (2026-10-31): download names, as its runner names them. */
const TXT_EXAMPLE_OUT = textPdfOutputName("notes.txt");
/** Pasted text carries the runner's default source name, "text.txt". */
const TXT_PASTED_OUT = textPdfOutputName("text.txt");

/** Request Signatures (2026-10-31), from its job contract. */
const SIGN_REQUEST_EXAMPLE_ZIP = signatureRequestOutputName("contract.pdf");
const SIGN_REQUEST_FILES = listAnd(Object.values(REQUEST_PACKAGE_FILES));

/** AI Data Extraction (2026-10-31), from its job contract. */
const EXTRACT_FIELD_TYPES = listOr(EXTRACTION_FIELD_TYPES);
const EXTRACT_PROMPT_CHARS =
  MAX_EXTRACTION_PROMPT_CHARS.toLocaleString("en-US");
const EXTRACT_EXAMPLE_ZIP = extractionOutputName("invoice.pdf");

/**
 * PNG to PDF (2026-10-31). The screenshot's page sizes are the engine's own
 * layout (`imagePageLayout`, one point per pixel) for a screenshot of the
 * stated size; the download name is the runner's (`imagePdfOutputName`).
 * The numbered-screenshot example is run through the runner's own ordering
 * (`naturalOrder`), so a rule that stops sorting those names fails here.
 */
const PNG_FIT_LABEL = labelOf(IMAGE_PAGE_SIZES, "fit");
const PNG_DEFAULT_MARGIN_IN = inches(
  IMAGE_MARGINS.find((m) => m.id === DEFAULT_IMAGE_PAGE_OPTIONS.margin)!.points,
);
const PNG_SHOT_W = 1920;
const PNG_SHOT_H = 1080;
const PNG_SHOT_PX = PNG_SHOT_W.toLocaleString("en-US");
const inchesOf = (pt: number) => (pt / PT_PER_INCH).toFixed(1);
const PNG_SHOT_ON_PAPER_IN = inchesOf(
  imagePageLayout(PNG_SHOT_W, PNG_SHOT_H, {
    ...DEFAULT_IMAGE_PAGE_OPTIONS,
    pageSize: "letter",
  }).width,
);
/**
 * The same screenshot on A4 (audit jpg-to-pdf#1, 2026-11-07): the runner
 * starts on A4 unless the browser is set to a Letter country, so the guide
 * gives both widths rather than calling Letter "the default page".
 */
const PNG_SHOT_ON_A4_IN = inchesOf(
  imagePageLayout(PNG_SHOT_W, PNG_SHOT_H, {
    ...DEFAULT_IMAGE_PAGE_OPTIONS,
    pageSize: "a4",
  }).width,
);
const PNG_SHOT_FIT_PAGE_IN = inchesOf(
  imagePageLayout(PNG_SHOT_W, PNG_SHOT_H, {
    ...DEFAULT_IMAGE_PAGE_OPTIONS,
    pageSize: "fit",
    // What the tool shows there until a margin is chosen (2026-12-28).
    margin: "none",
  }).pageWidth,
);
const PNG_MAX_PAGE_IN = MAX_PAGE_SIDE_PT / PT_PER_INCH;
const PNG_SHOT_NAMES = [
  "Screenshot (1).png",
  "Screenshot (2).png",
  "Screenshot (10).png",
];
if (!naturalOrder([...PNG_SHOT_NAMES].reverse())) {
  throw new Error(
    "the PNG guide says numbered screenshots are put in number order; the runner no longer orders these names",
  );
}
const PNG_EXAMPLE_OUT = imagePdfOutputName("png", "chart.png");

/** Overlay PDF (2026-10-31), by the labels its Placement controls draw. */
function overlayLayerLabel(id: OverlayLayer): string {
  return labelOf(OVERLAY_LAYERS, id);
}
const OVERLAY_ON_TOP = overlayLayerLabel("front");
const OVERLAY_BEHIND = overlayLayerLabel("back");
const OVERLAY_MULTIPLY = overlayLayerLabel("multiply");
const OVERLAY_FIT = labelOf(OVERLAY_FITS, "fit");
const OVERLAY_STRETCH = labelOf(OVERLAY_FITS, "stretch");
const OVERLAY_ACTUAL = labelOf(OVERLAY_FITS, "actual");
const OVERLAY_EXAMPLE_OUT = overlayOutputName("letter.pdf");
const OVERLAY_FIRST_ON_ALL = labelOf(OVERLAY_PAGINGS, "repeat");
const OVERLAY_CYCLE = labelOf(OVERLAY_PAGINGS, "cycle");
const OVERLAY_REPEAT_LAST = labelOf(OVERLAY_PAGINGS, "last");
const OVERLAY_ONCE = labelOf(OVERLAY_PAGINGS, "once");
const OVERLAY_SELECTED_PAGES = labelOf(OVERLAY_PAGE_SCOPES, "some");

/** Split PDF Pages in Half's choices, as its runner labels them. */
const HALF_LEFT_RIGHT = labelOf(SPLIT_DIRECTIONS, "left-right");
const HALF_TOP_BOTTOM = labelOf(SPLIT_DIRECTIONS, "top-bottom");
const HALF_LEFT_FIRST = labelOf(SPLIT_ORDERS, "left-first");
const HALF_RIGHT_FIRST = labelOf(SPLIT_ORDERS, "right-first");
const HALF_TOP_FIRST = labelOf(SPLIT_ORDER_CHOICES["top-bottom"], "left-first");
const HALF_BOTTOM_FIRST = labelOf(
  SPLIT_ORDER_CHOICES["top-bottom"],
  "right-first",
);
const HALF_EXAMPLE_OUT = splitHalfOutputName("book.pdf");

/** Optimize PDF for Web (2026-10-31): the download name the worker gives. */
const WEB_EXAMPLE_IN = "catalogue.pdf";
const WEB_EXAMPLE_OUT = webOptimizedOutputName(WEB_EXAMPLE_IN);

/**
 * HTML to PDF (2026-10-31): the margin an untouched layout prints with, from
 * the option list the panel draws and the worker validates.
 */
const HTML_DEFAULT_MARGIN = HTML_MARGINS.find(
  (m) => m.id === DEFAULT_HTML_RENDER_OPTIONS.margin,
)!;

/**
 * TIFF to PDF (2026-11-05), for JPG / PNG to PDF's TIFF reader (#273, and the
 * Orientation tag, #276). Every ceiling, compression name and refusal is read
 * from `tiff-limits.ts`, the leaf the reader itself refuses by, so the page
 * states the number that refuses. The guide is ABOUT fax scans by its title,
 * so a reader that stops reading CCITT fails the build here, not in a review.
 */
const TIFF = TIFF_IMAGE_LABEL;
const TIFF_READ_NAMES = [...new Set(Object.values(TIFF_COMPRESSIONS))];
const TIFF_FAX_NAMES = TIFF_READ_NAMES.filter((n) => n.startsWith("CCITT"));
if (TIFF_FAX_NAMES.length === 0)
  throw new Error("the TIFF guide is about fax scans, and no CCITT is read");
const TIFF_PACKED_NAMES = TIFF_READ_NAMES.filter((n) => n !== "uncompressed");
const TIFF_READS_RAW = TIFF_READ_NAMES.length > TIFF_PACKED_NAMES.length;
const TIFF_PAGE_CAP = MAX_TIFF_PAGES.toLocaleString("en-US");
const TIFF_PAGE_MP = MAX_TIFF_PAGE_PIXELS / 1_000_000;
/** A page over the pixel ceiling by construction, so the example stays true. */
const TIFF_BIG_W = 12_000;
const TIFF_BIG_H =
  (Math.floor(MAX_TIFF_PAGE_PIXELS / TIFF_BIG_W / 1000) + 1) * 1000;
const TIFF_TOO_LARGE = tiffRefusal.tooLarge(
  "poster.tif",
  1,
  TIFF_BIG_W,
  TIFF_BIG_H,
);
/**
 * 34712 is JPEG 2000's TIFF code: the reader names it in its refusal, and the
 * guide names it as refused, so the day the reader learns it, this throws.
 */
const TIFF_JPEG2000 = 34712;
if (TIFF_JPEG2000 in TIFF_COMPRESSIONS)
  throw new Error("the TIFF guide says JPEG 2000 is refused, and it is read");
const TIFF_UNREAD = tiffRefusal.compression("fax.tif", 2, TIFF_JPEG2000);
const TIFF_DAMAGED = tiffRefusal.damaged("scan.tif", 2);
const TIFF_FIT = labelOf(IMAGE_PAGE_SIZES, "fit");
const TIFF_NO_MARGIN = labelOf(IMAGE_MARGINS, "none");

export const guides: Guide[] = [
  {
    slug: "how-to-merge-pdf-files",
    title: "How to merge PDF files",
    description:
      "Combine two or more PDFs into one file, right in your browser. Drag to set the order, then merge — your files stay on your device. No account needed.",
    tools: ["merge-pdf", "split-pdf", "organize-pages"],
    keywords: [
      "how to merge pdf files",
      "merge pdf",
      "combine pdf files into one",
      "join pdfs",
      "merge pdf in browser",
    ],
    intro: [
      "To merge PDF files, open the Merge PDF tool, add two or more PDFs, and drag them into the order you want. The tool combines them into a single PDF that you save straight to your device.",
      "What makes this approach different is where the work happens. Merge PDF runs entirely in your browser, so your files stay on your device from start to finish — there is no server step in the middle. There is also no account: open the page, add your files, and merge.",
      "By default the combined PDF follows your list from top to bottom, so a stack of scans, chapters, or exhibits comes out exactly as you arranged it. If you later need the reverse operation, Split PDF breaks one document into separate files by page range, fixed intervals, or one file per page, and Organize Pages rearranges pages inside a single document.",
    ],
    steps: [
      "Open the Merge PDF tool.",
      "Add two or more PDF files — they stay on your device the entire time.",
      "Drag files into the order you want; the combined PDF follows your list from top to bottom.",
      "Use each row's move buttons to shift a file up or down instead of dragging.",
      "Double-check the order — the file at the top of the list becomes the opening pages of the result.",
      "Merge, then save the combined PDF to your device.",
    ],
    sections: [
      {
        id: "get-the-order-right",
        heading: "Get the order right before you merge",
        body: [
          "By default the merged document is built from your list, top to bottom: the first file in the list becomes the first pages of the output, and every file after it is appended in sequence. Drag files into position to set that order, or use the move buttons on each row if you prefer clicking to dragging.",
          `It is worth a final glance at the list before you merge. Reordering happens before the merge runs, so arranging the list correctly the first time saves you a second pass. For finer control before you merge, choose ${MERGE_ARRANGE} under Page order and move single pages, even between files. To duplicate pages or add blank ones afterwards, Organize Pages lets you reorder, rotate, duplicate, and delete pages on a visual page board.`,
          `Scans and statements often have names that say nothing about when they were made. ${MERGE_SORT_LABEL["modified-asc"]} and ${MERGE_SORT_LABEL["modified-desc"]}, beside the name sorts, order the list by each file's last-modified date instead, as your browser reports it; files with the same date keep the order you added them in.`,
        ],
      },
      {
        id: "add-a-contents-page",
        heading: "Start the merged PDF with a contents page",
        body: [
          "Tick “Add a contents page” before you merge and the combined PDF opens with a page headed Contents: one line per file, its name and the page it starts on, and clicking a line jumps to that page. The numbers count the contents page itself, so they match the page numbers your PDF reader shows.",
          "The contents follow your list from top to bottom and the pages you picked for each file, so a file you took only three pages of starts where those three pages are. A long list continues onto a second contents page. Bookmarks, including the ones “Add a bookmark for each file” writes, still open the right pages.",
        ],
      },
      {
        id: "printing-the-merged-pdf",
        heading: "Printing the merged PDF",
        body: [
          "Printed on both sides, a file with an odd number of pages ends on the front of a sheet, so the next file starts on its back. Tick “Add a blank page after files with an odd page count” before you merge: each such file gets one blank page the size of its last page, so every file starts on a fresh sheet. The last file gets none, and the contents page numbers and bookmarks count the blanks.",
          "For an exhibit bundle or a pack of statements, tick “Print each file's name at the foot of its pages”: each page carries the name of the file it came from, without the .pdf ending, in small text at the bottom left, so a loose printed page can be traced. A name too long for the page is shortened with an ellipsis. Blank and contents pages get none.",
        ],
      },
      {
        id: "where-the-merge-runs",
        heading: "Where the merge actually runs",
        body: [
          "Merge PDF is an in-browser tool. The processing runs on your own device, and your files stay there from start to finish — they are never sent to a server as part of the merge. That also means there is no account: the browser you already have does the work.",
          `One honest nuance: the tool is not fully offline. ${offlineAnswer("merge-pdf")}`,
        ],
      },
      {
        id: "formats-and-limits",
        heading: "Inputs, output, and limits",
        body: [
          `Merge PDF accepts PDF files and produces a single PDF. Each file you add can be up to ${ceilingMb("merge-pdf")} MB, and you need at least two files for a merge to make sense — the tool is built around combining several documents into one.`,
          "If the combined document ends up heavier than you would like, Compress PDF can follow up: its lossless structural repack always runs in your browser, with deep image compression available as an optional, clearly labeled secure-server step.",
        ],
      },
    ],
    faq: [
      {
        question: "Do my files get sent to a server when I merge PDFs?",
        answer:
          "No. Merge PDF runs entirely in your browser, and your files stay on your device from start to finish.",
      },
      {
        question: "How large can each PDF file be?",
        answer: `Each PDF you add can be up to ${ceilingMb("merge-pdf")} MB.`,
      },
      {
        question: "Can I merge PDF files without an account?",
        answer:
          "Yes. No account is required — open the tool, add two or more PDFs, set the order, and merge.",
      },
      {
        question: "Does merging PDFs work offline?",
        answer: `Not fully. ${offlineAnswer("merge-pdf")}`,
      },
      {
        question: "How do I control the page order in the combined PDF?",
        answer: `By default the output follows your file list from top to bottom. Drag files into position before merging, or use each row's move buttons. To put single pages in any order, even mixing files, choose ${MERGE_ARRANGE} under Page order before you merge. To rearrange pages inside the result afterward, Organize Pages handles reordering, rotating, duplicating, and deleting pages on a visual page board.`,
      },
    ],
    published: "2026-09-17",
    updated: "2026-11-17",
  },
  {
    slug: "how-to-split-a-pdf",
    title: "How to split a PDF into separate files",
    description:
      "Split a PDF by page range, fixed intervals, one file per page, file size, bookmarks or a word on the page — right in your browser. No account needed.",
    tools: ["split-pdf", "extract-pages", "merge-pdf"],
    keywords: [
      "how to split a pdf",
      "split pdf into separate files",
      "extract a page range from a pdf",
      "split pdf every n pages",
      "separate pdf pages",
    ],
    intro: [
      "To split a PDF into separate files, open the Split PDF tool, pick your document, and choose how to divide it: custom page ranges, every N pages, one file per page, a maximum file size, its bookmarks, or every page that contains a word you type. The split runs immediately; a single piece saves as a PDF, and several pieces download together as one ZIP.",
      "What sets this approach apart is where the work happens. Split PDF runs entirely in your browser, so the file stays on your device from start to finish — nothing is sent anywhere to be processed. There is no account to create and nothing to install; you pick a file, split it, and save the results.",
      "This guide walks through each split mode, what the output looks like, and the limits worth knowing before you start — including when a neighboring tool like Extract Pages is the better fit for the job.",
    ],
    steps: [
      "Open the Split PDF tool.",
      "Pick the PDF you want to split — it stays on your device the whole time.",
      "Choose a split mode: custom page ranges, every N pages, one file per page, by file size, by bookmarks or by text.",
      "Define the split: for ranges, list the page spans that should become separate files, or press the scissors under a page's thumbnail to cut after it; for the every-N-pages rule, set how many pages each piece should hold. One file per page splits at every page boundary — each page of the document becomes its own PDF. For by text, type the word or phrase that marks where each new file should start.",
      "Run the split — the processing happens in your browser, not on a server.",
      "Download the result. When there is more than one piece they arrive together as a ZIP, and a single piece saves as a plain PDF. Every piece is a complete, standard PDF.",
    ],
    sections: [
      {
        id: "choose-a-split-mode",
        heading: "Choose the right split mode",
        body: [
          "Split PDF offers seven ways to divide a document, and picking the right one saves rework. Custom page ranges fit documents with a known structure: give each chapter, exhibit, or section its own range and each becomes its own file. The every-N-pages rule fits uniform documents — batch scans, multi-page statements, anything that repeats at a fixed length — because you set the interval once and the tool cuts at every boundary. One file per page is the blunt instrument: every single page becomes its own PDF, useful when each page must stand alone. By file size packs pages into each file until the next one would take it over the limit you set, by bookmarks starts a file at each top-level bookmark and names it after the bookmark, and odd and even pages puts pages 1, 3, 5 and so on in one file and 2, 4, 6 and so on in another, which pulls apart the fronts and backs of a double-sided scan.",
          "By text is for documents that announce their own boundaries: a batch of invoices where each begins with “Invoice number”, or statements that each open with “Account summary”. Every page whose text contains the phrase starts a new file, and pages before the first one form a file of their own. Line breaks inside the phrase do not matter, and capitals only count when Match case is ticked. It reads the PDF's own text, so a scanned page without a text layer cannot start a file; the tool names any such pages, and OCR PDF can add the missing text first.",
          "If what you actually want is a handful of specific pages combined into one new document — rather than the whole file divided into pieces — the Extract Pages tool is the closer fit. It lets you pick pages by clicking thumbnails or typing a range like 1-3, 5, then exports them as a brand-new PDF, also right in your browser.",
        ],
      },
      {
        id: "what-you-get",
        heading: "What the output looks like",
        body: [
          "Every piece the split produces is a complete, standard PDF that opens in any reader — no special format, no wrapper. When the split produces more than one piece, the results download together as a single ZIP, so they arrive as one download instead of a scatter of separate saves; unzip it and each range, interval, or page is there as its own file. A split that produces only one piece saves it as a plain PDF, with no archive around it. If you later need some pieces back together as one document, the Merge PDF tool combines PDFs into one, in any order — also in your browser.",
        ],
      },
      {
        id: "where-the-split-runs",
        heading: "Where the split happens",
        body: [
          "Split PDF is an in-browser tool. The processing runs entirely on your device, and the file never leaves it — there is no server step in the path from picking a file to saving the result. That also means no account: nothing about the flow requires identifying yourself.",
          `One honest nuance: the tool is not fully offline. ${offlineAnswer("split-pdf")}`,
        ],
      },
      {
        id: "limits-to-know",
        heading: "Limits to know",
        body: [
          `The tool accepts PDF input up to ${ceilingMb("split-pdf")} MB per file. Because the work happens on your device, that ceiling is the main constraint to plan around — there is no queue and no transfer to wait on. The cap applies to the input PDF you pick: a file over it is refused before any work starts, so an over-cap document cannot be split here. If you control the source, export a smaller PDF from the original application and split that.`,
        ],
      },
    ],
    faq: [
      {
        question: "Does Split PDF send my file to a server?",
        answer:
          "No. The tool runs entirely in your browser — the file stays on your device from start to finish, and the split output is produced and saved locally.",
      },
      {
        question: "How large can the PDF be?",
        answer: `Up to ${ceilingMb("split-pdf")} MB per file. The cap applies to the input PDF you pick.`,
      },
      {
        question: "Can I split a PDF so every page becomes its own file?",
        answer:
          "Yes. Choose the one-file-per-page mode and each page of the document becomes its own PDF. When the document has more than one page, the results download together as a ZIP so you get everything in one save.",
      },
      {
        question: "Does Split PDF work offline?",
        answer: `Not fully. ${offlineAnswer("split-pdf")}`,
      },
      {
        question: "What if I only need a few specific pages?",
        answer:
          "Use Extract Pages instead: pick pages by clicking thumbnails or typing a range like 1-3, 5, and export them as one brand-new PDF. It runs in your browser too, so that file also stays on your device. Split PDF is for dividing the whole document into multiple output files.",
      },
    ],
    published: "2026-09-17",
    updated: "2026-11-08",
  },
  {
    slug: "how-to-compress-a-pdf",
    title: "How to compress a PDF",
    description:
      "Compress a PDF with a lossless repack that runs in your browser, or send image-heavy files through deep image compression on a secure, auto-deleting server.",
    tools: ["compress-pdf", "optimize-web"],
    keywords: [
      "compress pdf",
      "reduce pdf file size",
      "shrink pdf online",
      "make a pdf smaller",
      "compress pdf without losing quality",
      "pdf size reducer",
    ],
    intro: [
      "To compress a PDF, open the Compress PDF tool, add your file, and download the lossless-optimized copy it produces right in your browser. Alongside that copy, the tool shows you a size breakdown so you can see exactly what is inflating the file — before you decide whether the optional deep image compression step is worth it.",
      "What sets this approach apart is that it keeps two very different kinds of compression explicitly separate. The analysis and the lossless repack run entirely in your browser, so on that path your PDF stays on your device from start to finish. Deep image compression — the step that downsamples images in image-heavy files — is optional and clearly labeled, and it runs on a secure, auto-deleting server. The page checks that a server is available before anything leaves your device.",
      "There is no account to create: add a PDF, read the breakdown, and save the result.",
    ],
    steps: [
      "Open the Compress PDF tool.",
      "Add your PDF. The analysis runs privately, right in your browser — the file stays on your device while it is inspected.",
      "Review the size breakdown to see exactly what is inflating your PDF.",
      "Download the lossless-optimized copy. The repack runs entirely in your browser, and because it is lossless, the document's content is left as it was.",
      "For image-heavy files, choose the deep image compression step. It is optional and clearly labeled: your PDF is uploaded to a secure, auto-deleting server that downsamples the images.",
      "Before anything leaves your device, the page checks that a server is available — the deep step starts only after that check passes.",
      `Download the compressed result. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and stored copies are erased by a daily storage rule.`,
    ],
    sections: [
      {
        id: "lossless-repack-vs-deep-compression",
        heading: "Lossless repack vs. deep image compression",
        body: [
          "The lossless structural repack always runs in your browser. It rewrites the file's internal structure without touching the content, so it is the safe default: run it on any PDF, and if the result is small enough, you are done. The breakdown comes first, so you can see what is inflating the PDF before deciding whether the lossless pass alone will get you where you need to be.",
          "Deep image compression is the second path, and it exists for image-heavy files. It needs a native engine, so it runs as an optional, clearly labeled secure-server step rather than in the browser: your PDF is uploaded to our server, images are downsampled, and you download a smaller PDF. Nothing routes you there silently — you choose the step yourself, and the page confirms a server is available before anything leaves your device.",
        ],
      },
      {
        id: "where-your-file-is-processed",
        heading: "Where your file is processed",
        body: [
          `Compress PDF is a hybrid tool, and the two paths have different privacy stories — both stated plainly. The size analysis and the lossless repack happen on your device: for that path, your PDF never leaves your browser. The optional deep image compression step is different: there, your file is uploaded to a secure server, and inputs are wiped when the job finishes. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and stored copies are erased by a daily storage rule.`,
          "Because the availability check runs first, nothing is sent to a server that is not there to receive it.",
        ],
      },
      {
        id: "when-compression-is-not-the-job",
        heading: "When compression is not the job",
        body: [
          `${nameOf("optimize-web")} is often mistaken for compression, and it is not: it linearizes the file so a viewer that loads a PDF in pieces can show the first page while the rest downloads. It is not meant to reduce size: the whole file is rewritten, so its size can change in either direction. Use it when the goal is a faster first page on the web, and ${nameOf("compress-pdf")} when the goal is a lighter file.`,
          `${nameOf("grayscale-pdf")} converts a PDF to shades of gray, or to pure black and white, for printing, right in your browser. Every page becomes an image, so text is no longer selectable or searchable — a trade worth knowing before you reach for it to save space.`,
        ],
      },
      {
        id: "output-and-limits",
        heading: "What you get, and the limits",
        body: [
          `Both paths produce a PDF. The lossless copy is a repack of the same content; the deep path returns a PDF whose images have been downsampled to save space. The size breakdown you reviewed at the start is your guide: it shows exactly what is inflating the file, so you can judge whether the in-browser pass is enough or the file is image-heavy enough to justify the deep step. The per-file cap is ${ceilingMb("compress-pdf")} MB.`,
        ],
      },
    ],
    faq: [
      {
        question: "Does compressing a PDF reduce its quality?",
        answer:
          "Not on the default path. The lossless repack restructures the file without altering its content — that is what lossless means here. Deep image compression does change images: it downsamples them to save more space, which is why it is a separate, clearly labeled optional step rather than part of the default pass.",
      },
      {
        question: "Is my PDF uploaded when I compress it?",
        // The worker sentence is the tool page's own (HYBRID_WORKER_STEP): the
        // page and this guide answer the same question, so they share the words.
        answer: `Not for the analysis or the lossless repack — both run in your browser, and on that path the file stays on your device. The exception is deep image compression. ${HYBRID_WORKER_STEP}`,
      },
      {
        question: "How large can my PDF be?",
        answer: `Up to ${ceilingMb("compress-pdf")} MB per file.`,
      },
      {
        question: "What happens to my file after deep image compression runs?",
        answer: `The job runs on a secure server, and inputs are wiped when the job finishes. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and stored copies are erased by a daily storage rule.`,
      },
      {
        question: "Will a smaller PDF also open faster on a website?",
        // Named the tool "Optimize for Web" in plain text until 2026-11-01, so
        // the optimize-web size guard (tool-page-content.test.ts), which finds
        // guide lines by the tool's name, never held this one to it.
        answer: `Size is only part of it. If the PDF will be read in a browser, run ${nameOf("optimize-web")} on the compressed copy: it linearizes the file with qpdf on a secure server, so the first page can render while the rest still downloads, and the input is deleted after the job. Linearizing reorders the file for streaming; it is not a compression step, and the size can move in either direction, so compare the result with the copy ${nameOf("compress-pdf")} gave you.`,
      },
      {
        question: "Do I need an account to compress a PDF?",
        answer:
          "No account is needed. Open the tool, add your PDF, review the breakdown, and save the result.",
      },
    ],
    published: "2026-09-17",
    updated: "2026-11-29",
  },
  {
    slug: "how-to-convert-pdf-to-word",
    title: "How to convert a PDF to an editable Word document",
    description:
      "Convert a PDF into an editable Word (DOCX) file on a secure server that deletes the input when the job finishes. No account needed.",
    tools: ["pdf-to-word", "ocr-pdf", "word-to-pdf"],
    keywords: [
      "convert pdf to word",
      "pdf to word converter",
      "pdf to docx",
      "pdf to editable word document",
      "how to convert pdf to word",
      "turn a pdf into word",
    ],
    intro: [
      "To convert a PDF into an editable Word document, open the PDF to Word tool, upload your PDF, and download the result as a DOCX file. The conversion carries the PDF's selectable text into Word as paragraphs in reading order, each word keeping its bold, italics, size and colour where they can be matched and set in a font that comes with Windows or Office, a substitute of the same kind as the PDF's where its kind can be told, so you edit the words instead of retyping them. Paragraphs keep their indents and alignment where they can be measured. The letters of a table too wide for the Word page can come out smaller.",
      `PDF to Word is a server tool: your PDF travels over an encrypted connection to a secure server, and our server deletes the input when the job finishes. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and stored copies are erased by a daily storage rule.`,
      `There is no account to create. Pick a PDF up to ${ceilingMb("pdf-to-word")} MB, let our server convert it, and save the DOCX before the link expires.`,
    ],
    steps: [
      "Open the PDF to Word tool.",
      `Upload the PDF you want to convert — it travels over an encrypted connection, and files up to ${ceilingMb("pdf-to-word")} MB are accepted.`,
      "Start the conversion.",
      "Wait while our secure server converts the PDF into a Word document. Our server deletes the input when the job finishes.",
      `Download the DOCX. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, so save it right away.`,
      "Open the downloaded DOCX in Word and finish the formatting — the words arrive as paragraphs in reading order, with their bold, italics, sizes and colours where they could be matched, each set in a font that comes with Windows or Office, a substitute of the same kind as the PDF's where its kind can be told.",
    ],
    sections: [
      {
        id: "what-you-get",
        heading: "What to expect from the converted document",
        body: [
          `The output is a DOCX file, the standard editable Word format. ${PDF_TO_WORD_KEEPS}`,
          "Headings keep their bold and size but not a Word heading style, lists arrive as lines of text, and a table comes through as a Word table when its cells have drawn borders on all sides, and otherwise only when it has at least three rows and one of its columns holds figures, or at least three rows and three columns of short entries such as names, places and roles; in a table without those borders a cell that wraps onto further lines may stay in its row as one paragraph or come through as a row or a line of its own, as it does in the table's first column, where the wrap ends the table, so expect to restyle the document: the conversion saves you the retyping, not all of the formatting.",
          "That makes PDF to Word the right tool when you need the words back to rework them — rewrite a paragraph, fix a date, reuse a section — and the wrong one when the look of the page is what matters. For that, keep the PDF itself.",
        ],
      },
      {
        id: "where-it-runs",
        heading: "Where the conversion runs",
        body: [
          `PDF to Word runs on a secure server, not in your browser. Your file is uploaded over an encrypted connection, our server processes it, and the input is deleted when the job finishes. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and stored copies are erased by a daily storage rule.`,
          "You do not need an account to run the conversion — open the page, pick the file, and download the result.",
        ],
      },
      {
        id: "limits",
        heading: "Size limit and link expiry",
        body: [
          `Two limits matter here. Each PDF can be up to ${ceilingMb("pdf-to-word")} MB per file.`,
          `The other limit is time. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and stored copies are erased by a daily storage rule, so treat the download as part of the job: save the DOCX as soon as the conversion finishes rather than leaving the tab open for later.`,
        ],
      },
      {
        id: "scanned-pdfs",
        heading: "Scanned PDFs and neighboring tools",
        body: [
          // CHANGED 2026-11-07 (audit search-demand#5): told a reader with a
          // scan to run OCR PDF first, stale since 2026-10-24, when PDF to
          // Word gained its own OCR switch (scanned-pdf-to-word.test.ts).
          `If your PDF is a scan — photographed or scanned pages rather than typed text — tick “${WORD_OCR_LABEL}” before you press Export DOCX. Our server then recognises the text in the scanned pages and converts the result in the same job, so there is real text to carry into Word. ${nameOf("ocr-pdf")}, listed beside it, is for when you want a searchable PDF instead of a Word file.`,
          "If you want the same text as a plain .txt file rather than a DOCX, PDF to Text pulls it out right in your browser. And when the editing is done, Word to PDF converts your finished document back in the other direction.",
        ],
      },
    ],
    faq: [
      {
        question: "Does PDF to Word upload my file?",
        answer:
          "Yes. PDF to Word is a server tool: your PDF is uploaded over an encrypted connection and processed on a secure server. Our server deletes the input when the job finishes.",
      },
      {
        question: "What happens to my PDF after the conversion runs?",
        answer: `The file is processed on a secure server, and the input is deleted when the job finishes. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and stored copies are erased by a daily storage rule.`,
      },
      {
        question: "How large can my PDF be?",
        answer: `Up to ${ceilingMb("pdf-to-word")} MB per file.`,
      },
      {
        question: "Do I need an account to convert a PDF to Word?",
        answer:
          "No account is needed. Open the PDF to Word tool, upload the PDF, and download the DOCX — that is the whole flow.",
      },
      {
        question: "Will the Word document look like my original PDF?",
        answer: `Partly. It holds the PDF's words and pictures and each word's bold, italics, size and colour where they can be matched, in standard Office fonts. ${PDF_TO_WORD_KEEPS} If your PDF is a scanned image rather than typed text, tick “${WORD_OCR_LABEL}” so there is recognised text to convert.`,
      },
    ],
    published: "2026-09-17",
    updated: "2026-12-27",
  },
  {
    slug: "how-to-convert-jpg-to-pdf",
    title: "How to convert JPG to PDF",
    description:
      "Combine JPG photos into one PDF right in your browser — your files never leave your device. One photo per A4 or Letter page, in the order you set.",
    tools: ["jpg-to-pdf", "png-to-pdf", "pdf-to-jpg"],
    keywords: [
      "jpg to pdf",
      "convert jpg to pdf",
      "jpeg to pdf",
      "combine photos into one pdf",
      "image to pdf converter",
      "turn pictures into pdf",
    ],
    intro: [
      "To turn JPG photos into a single PDF, open the JPG to PDF tool on pdf.xyz, pick your images, put them in order, and create the PDF right in your browser. Each photo becomes one page of the finished file.",
      "What sets this converter apart is where the work happens: entirely in your own browser. Nothing is sent to a server, so your photos stay on your device from the moment you pick them to the moment you save the finished PDF — and no account is needed.",
      `Each image can be up to ${MAX_IMAGE_MB} MB, and the output is one PDF assembled on your device. That makes the tool a natural fit for photographed receipts, scanned pages saved as JPGs, or any batch of pictures that belongs together in a single file.`,
    ],
    steps: [
      "Open the JPG to PDF tool.",
      // Was "Pick the JPG or JPEG photos" — one format of the five the tool
      // takes since #236; guide-format-claims.test.ts holds this list to
      // the tool's `accept`.
      `Pick the JPG, PNG, ${OTHER_NAMES_OR} images you want in the PDF — they stay on your device the whole time.`,
      // The arrows are icons: "Move up" / "Move down" are their tooltips,
      // never drawn (guide-ui-labels.test.ts reads `title` as not visible).
      "Put them in page order by dragging a photo onto the place you want, or with the up and down arrows on each photo.",
      "Create the PDF — it is assembled in your browser, not on a server.",
      "Save the finished PDF to your device.",
    ],
    sections: [
      {
        id: "what-each-page-looks-like",
        heading: "What each page looks like",
        body: [
          // HISTORY: this section was "Page size, orientation, and margins"
          // over a tool with none of the three, then (from 67e8d0f) "the page
          // is fixed". The settings arrived 2026-10-24; both sentences are
          // now the tool-facts ones, built from the runner's chip tables and
          // held to the engine by claims-vs-capability.test.ts.
          IMAGE_PAGE_FACT,
          `${IMAGE_PAGE_OPTIONS_FACT} The same setup applies to every photo, which keeps a stack of mismatched pictures reading as one document. A phone photo stored sideways with a rotation tag is turned upright, the way your browser shows it.`,
        ],
      },
      {
        id: "where-it-runs",
        heading: "Your photos never leave your device",
        body: [
          "JPG to PDF is an in-browser tool. The conversion runs on your own machine, and your files stay on your device from start to finish — there is no server step in the path, and no account is needed.",
          `One honest caveat: the tool is not fully offline. ${offlineAnswer("jpg-to-pdf")}`,
        ],
      },
      {
        id: "limits-and-related-tools",
        heading: "Limits, formats, and where to go next",
        body: [
          `The tool accepts JPG and JPEG files, and PNG, ${OTHER_NAMES} images as well, and produces a PDF. A multi-page TIFF gives one PDF page per TIFF page, in order. Each image can be up to ${MAX_IMAGE_MB} MB, and unless you choose One PDF per image, everything you add is assembled into one PDF on your device.`,
          // Was "If your images are PNGs — transparent ones included — use
          // the PNG to PDF tool": a redirect for a format this tool takes
          // itself since #236 (guide-format-claims.test.ts, rule redirect).
          `${nameOf("png-to-pdf")} takes the same files and builds the same PDF, so either page works. Going the other direction, PDF to JPG turns PDF pages back into images. And once you have several PDFs, Merge PDF combines them into one.`,
        ],
      },
    ],
    faq: [
      {
        question: "Does my photo leave my device when I convert JPG to PDF?",
        answer:
          "No. The tool runs entirely in your browser, so your files stay on your device from start to finish.",
      },
      {
        question: "Can I combine multiple JPG photos into one PDF?",
        answer:
          "Yes — that is exactly what the tool does. Each photo becomes one page of a single PDF, in the order you set with the up and down arrows on each photo.",
      },
      {
        question: "Does JPG to PDF have page size or margin settings?",
        // Was "No." — true until 2026-10-24. Said the page was US Letter for
        // everyone until the review of 2b60fd4c (2026-11-07).
        answer: `Yes. ${IMAGE_PAGE_OPTIONS_FACT} If you change nothing, every image goes on a portrait page with a ${inches(IMAGE_PAGE_MARGIN_PT)} in margin, scaled down to fit if it is larger than that space, and the page is ${imageDefaultPaperCopy()}.`,
      },
      {
        question: "How large can my JPG files be?",
        answer: `Up to ${MAX_IMAGE_MB} MB per file. The images are combined into one PDF right on your device.`,
      },
      {
        question: "Does JPG to PDF work offline?",
        answer: `Not fully. ${offlineAnswer("jpg-to-pdf")}`,
      },
      {
        question: "Can I convert PNG images with this tool?",
        // Was "This tool accepts JPG and JPEG files." — false since PNG and
        // JPG were taken on both image tools, and again since 2026-10-30
        // added WebP, GIF and BMP (image-to-pdf.ts).
        answer: `Yes. ${nameOf("jpg-to-pdf")} takes PNG images too, transparent ones included, alongside your JPGs in the same PDF, and ${OTHER_NAMES} images as well. ${nameOf("png-to-pdf")} accepts the same files and works the same way.`,
      },
    ],
    published: "2026-09-17",
    updated: "2026-12-28",
  },
  {
    // ONE guide for the intent, from two lanes: L07 wrote this slug for the
    // top query ("pdf to jpg"), L04 wrote how-to-convert-pdf-to-jpg-or-png for
    // the same two tools. Folded here: L04's interpolated presets, pixel cap,
    // preview limit and file names; L07's per-preset advice, JPEG quality and
    // the embedded-images section. L07's offline paragraph said "a dropped
    // connection does not interrupt work already in progress" — false for a
    // renderer that fetches image decoders and character maps mid-run — so
    // the offline answer is the tool page's own.
    slug: "how-to-convert-pdf-to-jpg",
    title: "How to convert a PDF to JPG or PNG images",
    description:
      "Turn PDF pages into JPG or PNG images right in your browser — your file never leaves your device. Pick the pages, colour and resolution; several arrive as one ZIP.",
    tools: ["pdf-to-jpg", "pdf-to-png", "extract-images"],
    keywords: [
      "pdf to jpg",
      "convert pdf to jpg",
      "pdf to jpeg",
      "pdf to png",
      "pdf to image",
      "save pdf pages as images",
    ],
    intro: [
      "To convert a PDF to JPG, open the PDF to JPG tool — or PDF to PNG for lossless images — add your PDF, choose a resolution, and render. Each page (or the pages you choose, for one PDF) becomes its own image, drawn right in your browser. A single page downloads as one image; several pages arrive as one ZIP with an image for each page.",
      "The rendering happens on your own device. The tool draws each page with pdf.js, a PDF renderer bundled with the site, and encodes it in the browser, so your PDF stays on your device from start to finish. There is no account to create.",
      `That makes it a quick way to share a page in a chat or on a slide, to drop a page into a document that only takes images, or to show a PDF on a device with no viewer. Each PDF can be up to ${ceilingMb("pdf-to-jpg")} MB.`,
    ],
    steps: [
      "Open the PDF to JPG tool, or PDF to PNG for lossless images.",
      "Add your PDF. It is read in your browser, and the file stays on your device.",
      `Under Resolution, pick ${RASTER_RESOLUTION_CHOICES}.`,
      `Under Pages, keep All pages, or click Select pages and type the pages you want, such as 1-3, 5, or press them on the thumbnails drawn below the box. Under Colour, keep ${PNG_COLOUR} or pick ${PNG_GRAY} or ${PNG_BW}.`,
      "Render the pages. A progress count shows each page as it is drawn.",
      `Download the result: a single page saves as one image, and several pages save as one ZIP with an image for each page. Each of the first ${RASTER_PREVIEW_LIMIT} pages can also be saved on its own from its preview.`,
    ],
    sections: [
      {
        id: "choosing-a-resolution",
        heading: "Choosing a resolution",
        body: [
          `DPI is how many image pixels each inch of the page becomes. ${presetText(rasterPreset("screen"))} is enough for a page read on a monitor or in a chat. ${presetText(rasterPreset("high"))} is a sharper all-rounder. ${presetText(rasterPreset("print"))} is for printing, or for zooming in on small text. Every step up draws more pixels per page, so the images get larger and take longer to render.`,
          `${DEFAULT_RESOLUTION_LABEL} is selected the first time you use the tool. After that, this browser remembers the resolution and colour you last rendered with, and a PDF of more than ${LARGE_RASTER_PAGES} pages opens at ${PNG_SCREEN.label}, with a note saying why. You can still pick another resolution before you render.`,
          `Neither side of a rendered page may exceed ${RASTER_MAX_DEVICE_PX.toLocaleString("en-US")} pixels, which keeps the memory a page needs in check. A very large page, such as a poster or an engineering drawing, is rendered below the preset rather than failing.`,
        ],
      },
      {
        id: "jpg-or-png",
        heading: "JPG or PNG?",
        body: [
          `JPG files are smaller and suit photographs and scanned pages. PDF to JPG's ${JPEG_QUALITY_LABEL} choice sets how hard each page is compressed: ${RASTER_JPEG_QUALITIES.map((q) => `${q.label} (${Math.round(q.quality * 100)}%)`).join(", ")}, with ${RASTER_JPEG_QUALITIES.find((q) => q.id === DEFAULT_JPEG_QUALITY_ID)!.label} (${Math.round(DEFAULT_JPEG_QUALITY * 100)}%) selected at the start; a lower one gives a smaller file. PNG is lossless — every pixel is kept exactly — which suits text, line art and screenshots, at the cost of larger files.`,
          `JPG pages are always rendered on a white background, since JPEG cannot store transparency. PDF to PNG renders on white too, unless you pick ${RASTER_BACKGROUNDS.find((b) => b.id === "transparent")!.label} under ${RASTER_BACKGROUND_LABEL}.`,
        ],
      },
      {
        id: "what-you-download",
        heading: "What you download",
        body: [
          `A one-page PDF downloads as a single image named after your file. With more than one page, every page goes into one ZIP, named in reading order with zero-padded page numbers — ${pageImageName("report.pdf", 2, 12, "png")} — so the images sort correctly in any file browser. The first ${RASTER_PREVIEW_LIMIT} pages also get a preview with their own download button.`,
        ],
      },
      {
        id: "pages-or-embedded-images",
        heading: "Page images, or the images inside the PDF?",
        body: [
          "PDF to JPG draws each whole page — text, drawings, and pictures together — as one image, the way a screen shows it. If you want the photos embedded in the PDF at their original resolution instead of pictures of whole pages, use Extract Images: it saves embedded JPEGs as they are, rebuilds RGB and grayscale images as PNGs, and skips formats it cannot read.",
          "If an image inside the PDF cannot be decoded, the page is still rendered, and the result tells you how many images could not be decoded rather than handing back a page with a silent gap.",
        ],
      },
      {
        id: "where-it-runs",
        heading: "Your PDF never leaves your device",
        body: [
          "PDF to JPG is an in-browser tool. The PDF is read, drawn, and encoded on your own machine, and the images are saved straight from the browser — there is no server step in the path, and no account is needed.",
          `One honest caveat about working offline: ${offlineAnswer("pdf-to-jpg")}`,
        ],
      },
    ],
    faq: [
      {
        question: "Is my PDF sent anywhere when I convert it to JPG?",
        answer:
          "No. The pages are drawn and encoded in your browser, so the file stays on your device from start to finish.",
      },
      {
        question: "Why did I get a ZIP file?",
        answer:
          "Because the PDF has more than one page. Each page becomes its own image, named with its page number so the files sort in reading order, and when there is more than one page the images are bundled into one ZIP so they download together. A one-page PDF downloads as a single image.",
      },
      {
        question: "Can I convert just one page?",
        answer:
          "Yes. Under Pages, click Select pages and type that page's number, such as 7; only the pages you list are rendered. The image keeps the page's number from the document in its name.",
      },
      {
        question: "How do I get PNG images instead?",
        answer:
          "Use PDF to PNG. It renders pages the same way, at the same resolutions, but saves lossless PNGs — usually larger files, with no JPEG compression around sharp text.",
      },
      {
        question: "How large can my PDF be?",
        answer: `Up to ${ceilingMb("pdf-to-jpg")} MB per file.`,
      },
    ],
    published: "2026-09-27",
    updated: "2026-12-06",
  },
  {
    slug: "how-to-rotate-a-pdf",
    title: "How to rotate pages in a PDF",
    description:
      "Rotate every page of a PDF, or only the pages you pick — left, right, or upside down — right in your browser, so the file stays on your device.",
    tools: ["rotate-pdf", "organize-pages", "crop-pdf"],
    keywords: [
      "rotate pdf",
      "rotate pdf pages",
      "turn pdf pages",
      "fix a sideways pdf",
      "rotate one page in a pdf",
      "landscape pdf",
    ],
    intro: [
      "To rotate a PDF, open the Rotate PDF tool, add your file, turn the pages that need it, and download the result. You can turn every page at once or only the ones you select, and each page's thumbnail shows its new orientation before anything is applied.",
      "Rotate PDF runs entirely in your browser, so your PDF stays on your device and no account is needed. The rotation is written into each page as a setting rather than redrawn, so text stays selectable and images keep their quality.",
      `It is the quick fix for a scan that came out sideways, a landscape table stuck in a portrait report, or a page someone photographed upside down. Each PDF can be up to ${ceilingMb("rotate-pdf")} MB.`,
    ],
    steps: [
      "Open the Rotate PDF tool.",
      "Add your PDF. It opens in your browser, and the file stays on your device.",
      "Choose the pages to turn. Every page starts selected; click Clear, then click pages to pick them, Shift-click to take a range, or use Invert.",
      "Turn them with Left, Right, or 180°, or use the arrows on one page's thumbnail to turn just that page.",
      "Check the thumbnails. Reset puts every page back the way it was.",
      "Apply the rotation and download the rotated PDF.",
    ],
    sections: [
      {
        id: "every-page-or-some",
        heading: "Turning every page, or only some",
        body: [
          "Every page starts selected, so one click on Left, Right, or 180° turns the whole document — the usual fix for a scan that came out sideways. To turn only some pages, clear the selection and pick the ones you want: click a page to select it, Shift-click another to select everything in between, or Invert to swap what is selected. With nothing selected at all, a turn applies to every page.",
          "For a single odd page, skip the selection and use the arrows on that page's thumbnail. Pages that were already rotated in the original start from their current angle, so a turn adds to what is there, and Apply stays unavailable until at least one page differs from the original.",
        ],
      },
      {
        id: "what-rotating-changes",
        heading: "What rotating changes, and what it leaves alone",
        body: [
          "A PDF stores each page's rotation as a setting, and this tool changes that setting instead of redrawing the page. Text stays selectable and searchable, images keep their original quality, and no page is turned into a picture.",
          "If you also need to reorder, duplicate, or delete pages, use Organize Pages, which does all of that and rotation in one pass on a visual page board, in your browser too. If a page is the right way up but carries too much margin, Crop PDF trims it.",
        ],
      },
      {
        // OCR PDF's "Turn pages upright" (#265): --rotate-pages at threshold
        // 5, proven on production 2026-11-01 (worker 9741e2931768) — a page
        // scanned upside down came back at /Rotate 180, the right way up and
        // searchable; with the box off it stayed upside down.
        id: "turned-automatically",
        heading: "A long scan with pages facing every which way",
        body: [
          `When a scanned document has pages sideways or upside down scattered through it, picking them out one by one is slow. ${nameOf("ocr-pdf")} can find them for you: tick “Turn pages upright” and it checks which way up each scanned page reads, turns the ones that are wrong, and makes the whole file searchable in the same run. Like this tool, it turns a page by its rotation setting rather than redrawing it.`,
          "It works differently from Rotate PDF in two ways. It runs on our secure server, so the PDF leaves your device for that step and is deleted when the job ends, and it only looks at scanned pages that have no text yet; a page with only a line or two of text may be left as it is. For those, or for a document that is not a scan, turn the pages here by hand.",
        ],
      },
      {
        id: "where-it-runs",
        heading: "Your PDF never leaves your device",
        body: [
          "Rotate PDF is an in-browser tool. The file is opened, turned, and saved on your own machine — there is no server step in the path, and no account is needed.",
          `One honest caveat about working offline: ${offlineAnswer("rotate-pdf")}`,
        ],
      },
    ],
    faq: [
      {
        question:
          "Can pdf.xyz turn sideways pages the right way up automatically?",
        answer: `For a scan, yes: ${nameOf("ocr-pdf")} has a “Turn pages upright” option that turns each scanned page the right way up while it makes the file searchable. It runs on our secure server and looks only at pages with no text yet. Rotate PDF, here in your browser, turns the pages you choose.`,
      },
      {
        question: "Can I rotate just one page of a PDF?",
        answer:
          "Yes. Use the arrows on that page's thumbnail, or select only that page and use Left, Right, or 180°. The other pages stay as they were.",
      },
      {
        question: "Does rotating a PDF reduce its quality?",
        answer:
          "No. The tool changes each page's rotation setting instead of redrawing the page, so text stays selectable and images keep their quality.",
      },
      {
        question: "Does my PDF leave my device when I rotate it?",
        answer:
          "No. Rotate PDF runs entirely in your browser, so the file stays on your device from start to finish.",
      },
      {
        question: "Can I rotate and reorder pages at the same time?",
        answer:
          "Use Organize Pages for that. It reorders, rotates, duplicates, and deletes pages in one pass, and it runs in your browser too.",
      },
      {
        question: "How large can my PDF be?",
        answer: `Up to ${ceilingMb("rotate-pdf")} MB per file.`,
      },
    ],
    published: "2026-09-27",
    updated: "2026-11-01",
  },
  {
    slug: "how-to-add-text-to-a-pdf",
    title: "How to add text, images, and shapes to a PDF",
    description:
      "Click on a PDF page to add text, images, signatures, shapes and notes in your browser, so the file stays on your device, and see what Edit PDF can and cannot change.",
    tools: ["edit-pdf", "annotate-pdf", "redact-pdf"],
    keywords: [
      "edit pdf",
      "add text to pdf",
      "type on a pdf",
      "insert image in pdf",
      "add a logo to a pdf",
      "draw a box on a pdf",
    ],
    intro: [
      "To add text to a PDF, open the Edit PDF tool, add your file, choose Text, click on the page where the words should go and type. Pictures, signatures, rectangles, ellipses, lines, arrows, whiteout, highlights, freehand drawing and notes go on the same way: pick the tool, click or drag on the page. When everything is in place, press Apply & download.",
      "Edit PDF runs entirely in your browser, so your PDF stays on your device and no account is needed. New content is written into the page as real text, shapes, and images, and the original pages are kept as they are rather than turned into pictures, so their own text stays selectable.",
      `One thing to know before you start: Edit PDF adds new content on top of the page, and its Edit text tool retypes the file's own text, by the line or by the paragraph. Text below a retyped paragraph does not move. Each PDF can be up to ${ceilingMb("edit-pdf")} MB.`,
    ],
    steps: [
      "Open the Edit PDF tool.",
      "Add your PDF. Its pages appear in your browser, and the file stays on your device.",
      "Choose a tool: Text, Image, Sign, a shape, Whiteout, Highlight, Draw or Note.",
      "Click on the page where it should go — or drag, for a shape — and type, for text.",
      "Select anything you placed to drag it, resize it from its handles, or change its font, colour or opacity. Undo and Redo step back and forward.",
      "Press Apply & download to save the edited PDF.",
    ],
    sections: [
      {
        id: "placing-content",
        heading: "Placing text, images, and shapes",
        body: [
          "Every page of the PDF is shown as it looks in a viewer, and you place things by clicking on it. A text box opens for typing where you click; long lines wrap inside the box, and dragging its handles makes it wider, narrower or taller (never shorter than its words). Font (Helvetica, Times or Courier), size, colour, bold, italic, alignment and line height are set in the panel beside the page.",
          `Rectangles and ellipses can have an outline, a fill, or both, with an adjustable opacity; lines can end in an arrowhead. Images must be PNG or JPG files of up to ${EDIT_IMAGE_MB} MB each; they keep their proportions when you resize them from a corner. A signature can be drawn, typed, or taken from a picture of one.`,
          "Selected items can be dragged, nudged with the arrow keys, copied, pasted, duplicated and deleted, and they snap to the page's edges and centre lines, and to other items' edges and centres, as you move them. You can place items on as many pages as you like before you apply.",
        ],
      },
      {
        id: "what-it-changes",
        heading: "What Edit PDF changes, and what it leaves alone",
        body: [
          "Edit PDF adds, and with Edit text it retypes the PDF's own text, by the line or by the paragraph: what you retype is removed from the page and written anew, and the rest of the page stays where it is. Only the words that come after a longer one on the same line move along. A retyped paragraph wraps inside its own width; the text below it does not move. The pages are kept, not redrawn, so the original text stays selectable just as it was.",
          "When you apply your edits, text, pictures, shapes and marks are written into the page itself. In the downloaded file they are part of the page, not a comment or a separate object that someone can move or delete in their PDF viewer. Links and form fields are the exception: they are saved as real links and fillable fields, so a reader can click and fill them.",
          "Highlights, drawings, notes, shapes and lines can be the exception too: choose Save markups as comments beside Apply & download, and each is saved as a standard PDF annotation that other PDF apps list as a comment and let you select, edit or delete. Whiteout and redaction are always written into the page, because a cover saved as a comment could simply be deleted.",
          "The page list beside the pages turns, inserts, deletes and reorders pages; everything placed on a page moves with it. Pages you do not change there keep their order, size and rotation.",
          "Pages are shown the way your viewer shows them, after any rotation setting and with only their visible area, and what you place lands exactly there in the downloaded file, reading upright.",
        ],
      },
      {
        // From L05's guide for the same intent (folded in here): the tool for
        // the job this one cannot do.
        id: "changing-existing-text",
        heading: "Changing the text that is already there",
        body: [
          `To fix a line or a paragraph, use Edit text. To rework the whole document, convert the file with ${nameOf("pdf-to-word")}: it exports the PDF's selectable text as an editable Word document, in reading order, each word keeping its bold, italics, size and colour where our reader matches it, with each picture between the paragraphs. A table whose cells have drawn borders on all sides comes through as a Word table with its lines and cell colours; other drawn lines, most other shading and columns side by side are not recreated. Words are set in standard Office fonts, and of the tables without such borders only one with at least three rows and a column of figures, or at least three rows and three columns of short entries such as names, places and roles, comes through as a Word table (a cell in it that wraps onto further lines may stay in its row or come through as a row or a line of its own, and in the table's first column the wrap ends the table), so it suits documents where the words matter more than the look. The letters of a table too wide for the Word page can come out smaller.`,
        ],
      },
      {
        id: "covering-versus-removing",
        heading: "Covering something is not the same as removing it",
        body: [
          "A whiteout box can cover a word, a number, or an old date, and the printed page will look clean. But whatever is underneath is still in the file: it can still be selected and copied, and anyone who removes the box in another editor sees it again.",
          "When information must actually be gone, use Redact PDF instead. It covers the areas you choose and then rebuilds every page as a flattened image, so the text and drawings underneath are removed rather than hidden. The trade-off is that no text in the redacted copy can be selected any more.",
          "For review marks on their own — highlights, outlines, notes, and arrows — Annotate PDF runs in your browser too, and offers the same choice: markups flattened into the page, or saved as comments.",
        ],
      },
      {
        id: "where-it-runs",
        heading: "Your PDF never leaves your device",
        body: [
          "Edit PDF is an in-browser tool. The PDF and any images you insert are read, edited, and saved on your own machine — there is no server step in the path, and no account is needed.",
          "Text in English and the other Western European languages uses a font built into the engine. For any other script — Greek, Cyrillic, Bengali, Chinese, and the rest — the tool downloads a matching font the first time it is needed. If your text has characters none of its fonts can draw, or mixes in one box scripts that no single one of its fonts covers, it tells you before changing anything rather than leaving blanks in the page.",
          `One honest caveat about working offline: ${offlineAnswer("edit-pdf")} The font download carries none of your document; it is the same file for everyone.`,
        ],
      },
    ],
    faq: [
      {
        question: "Can I change the existing text in my PDF?",
        answer: `Yes, by the line or by the paragraph. In ${nameOf("edit-pdf")}, choose Edit text, click a line and retype it, or choose Paragraph to retype one that gets a solid outline, which is plain left-aligned text in one style: the old words are removed from the file and yours are written where they stood. A scanned page has no text to edit, and the invisible text ${nameOf("ocr-pdf")} adds is not offered either: to change a scan's words, use ${nameOf("pdf-to-word")} with “Recognise text in scans (OCR)”. To rework a whole document, convert the file with ${nameOf("pdf-to-word")}. A whiteout box only hides something; if the information must really be gone, draw a Redact box, or use ${nameOf("redact-pdf")}.`,
      },
      {
        question: "Can I add an image or a logo to a PDF?",
        answer: `Yes. Choose Image, pick a PNG, JPG or WebP of up to ${EDIT_IMAGE_MB} MB, then tap or click the page where it should go. Drag it to move it, resize it from a corner, and set its opacity in the panel beside the page.`,
      },
      {
        question: "Can I add content to more than one page?",
        answer:
          "Yes. Scroll to any page and place items on it; everything you place, on every page, is written in one pass when you press Apply & download.",
      },
      {
        question: "Does my PDF leave my device when I edit it?",
        answer:
          "No. Edit PDF runs entirely in your browser, so the PDF and any images you add stay on your device from start to finish.",
      },
      {
        question: "How large can my PDF be?",
        answer: `Up to ${ceilingMb("edit-pdf")} MB per file.`,
      },
    ],
    published: "2026-09-27",
    updated: "2026-12-28",
  },
  {
    slug: "how-to-create-a-fillable-pdf-form",
    title: "How to create a fillable PDF form",
    description:
      "Turn a PDF into a fillable AcroForm with text fields, checkboxes, dropdowns, radio groups, and lists — built right in your browser, no account needed.",
    tools: ["create-forms", "fill-forms", "sign-pdf"],
    keywords: [
      "create fillable PDF form",
      "make a PDF fillable",
      "PDF form creator",
      "add form fields to PDF",
      "fillable form maker",
      "AcroForm builder",
    ],
    intro: [
      "To create a fillable PDF form, open the Create Fillable Forms tool, place fields on the pages where answers belong, and save the result. You get a reusable fillable AcroForm PDF — real form fields that anyone can complete on a screen instead of printing and writing.",
      "The difference is where the work happens. This is a client-side tool: it builds the form in your browser, so the document stays on your device from the moment you pick it to the moment you save the finished file. There is no account to create — open the page and start placing fields.",
      "The output is built to be reused. Because the fields are genuine AcroForm fields, the same PDF can be sent out and completed again and again, and it pairs naturally with the Fill Forms tool for the people on the receiving end.",
    ],
    steps: [
      "Open the Create Fillable Forms tool and pick the PDF you want to make fillable — it stays on your device.",
      "Choose the field type you need: text, checkbox, dropdown, radio, or list — the five field types the builder supports.",
      "Place the field by position on the page, right where the answer belongs — a text field over a blank answer line, a checkbox beside each item.",
      "Or press Find fields to have fields suggested, then check each suggestion and add the ones that are right — nothing is added until you add it.",
      "Repeat for every answer the form collects, mixing field types as the document calls for: radio groups where exactly one choice applies, dropdowns and lists where the answers are known in advance.",
      "Run the tool in your browser to build the fields into the PDF as a real AcroForm.",
      "Save the finished fillable PDF to your device — it is ready to send out and reuse.",
    ],
    sections: [
      {
        id: "choose-the-right-field-type",
        heading: "Choose the right field type",
        body: [
          "The builder supports five field types: text, checkbox, dropdown, radio, and list. Text fields take free-form answers — names, dates, addresses, comments. Checkboxes suit independent yes-or-no items, where any number of them can be checked at once. A radio group is for a question with exactly one acceptable answer out of several: place the group where the question is answered, and it keeps the choice to a single answer.",
          "Reach for a dropdown or a list when the acceptable answers are known in advance — departments, countries, product names — so the person completing the form picks from your set instead of typing. Matching the field type to the question is most of the work of a good form: it makes the answers cleaner and the form faster to complete.",
        ],
      },
      {
        id: "where-the-work-happens",
        heading: "Where the work happens",
        body: [
          "Create Fillable Forms is a client-side tool. The processing runs in your browser, not on a server — the PDF you pick stays on your device from start to finish. That is also why no account is required: there is nothing to set up before you start placing fields.",
          `One honest note: the tool is not fully offline. ${offlineAnswer("create-forms")}`,
        ],
      },
      {
        id: "output-and-limits",
        heading: "What you get, and the limits",
        body: [
          "The tool accepts a PDF and produces a PDF — specifically a reusable, fillable AcroForm document. The tool is in beta — the five field types above are the supported set. Because the fields are genuine form fields rather than flat marks on the page, one saved copy can be distributed and completed over and over, with each person entering their own answers.",
          `Each PDF can be up to ${ceilingMb("create-forms")} MB. When it is time to complete the form, the Fill Forms tool handles the other half of the job: it fills a PDF's existing AcroForm fields — text, checkboxes, radio buttons, dropdowns, and lists — right in the browser. And when a form needs a signature to finish it, the Sign PDF tool adds one.`,
          `Each field is placed by the numbers on its card, which you can type or set on a preview of the page: click where the field's bottom-left corner belongs, drag its box, or nudge it with the arrow keys; a suggestion from Find fields only fills them in, once you check it and add it. Find fields can miss a field or suggest a wrong one, and it does not search a page that is only a picture, such as a scan with no text in it, so check the page as well before you add the rest by hand. To add an empty signature field for someone to sign later, use ${nameOf("edit-pdf")}: the tools in its ${EDITOR_FORMS_GROUP} group drag out text fields, checkboxes, dropdowns, radio groups and signature fields, saved as real form fields, also in your browser.`,
        ],
      },
    ],
    faq: [
      {
        question: "Is my PDF sent to a server when I create a fillable form?",
        answer:
          "No. Create Fillable Forms runs entirely in your browser — the file stays on your device from start to finish. There is also no account to create.",
      },
      {
        question: "What kinds of form fields can I add to a PDF?",
        answer:
          "Five field types: text, checkbox, dropdown, radio, and list. Fields are placed by position, so each one sits exactly where its answer belongs on the page.",
      },
      {
        question: "How large can my PDF be?",
        answer: `Up to ${ceilingMb("create-forms")} MB per file.`,
      },
      {
        question: "Can I create a fillable PDF offline?",
        answer: `Not fully. ${offlineAnswer("create-forms")}`,
      },
      {
        question: "How do people fill out the form I made?",
        answer:
          "The result is a standard fillable AcroForm PDF. Anyone can complete it with the Fill Forms tool, which fills a PDF's existing fields — text, checkboxes, radio buttons, dropdowns, and lists — right in the browser and saves the completed copy as a PDF.",
      },
    ],
    published: "2026-09-17",
    updated: "2026-11-29",
  },
  {
    slug: "how-to-fill-out-a-pdf-form",
    title: "How to fill out a PDF form",
    description:
      "Fill out a PDF form's text fields, checkboxes, and dropdowns right in your browser — the file stays on your device, and no account is needed.",
    tools: ["fill-forms", "create-forms", "sign-pdf"],
    keywords: [
      "fill out a pdf form",
      "pdf form filler",
      "how to fill in a pdf form",
      "type into a pdf form",
      "complete a pdf form online",
      "fill a pdf form in your browser",
    ],
    intro: [
      "To fill out a PDF form, open the Fill Forms tool in your web browser, pick the PDF, and work straight through its fields — text boxes, checkboxes, radio buttons, dropdowns, and lists. When you run the tool, your answers are written into the PDF and the completed file saves back to your device.",
      "What sets this approach apart is where the work happens: on your own device. Fill Forms is an in-browser tool — it runs entirely in your browser, so the form you picked and everything you type into it stays on your device from start to finish. That matters for forms in particular, because forms are where names, addresses, and other personal details go. There is nothing to install and no account to create — the tool runs in your web browser.",
      "Fill Forms completes the interactive fields the PDF already contains — its AcroForm fields. The steps below walk through filling a form from start to finish, then cover which field kinds the tool fills, what to do when a PDF has no fields at all, and how signing and locking the finished form fit in.",
    ],
    steps: [
      "Open the Fill Forms tool.",
      "Pick the PDF form from your device. It stays there — the tool runs in your browser, and the file never leaves your device.",
      "Type your answers into the form's text fields. The page beside them marks the box you are filling.",
      "Set the choice fields: check the checkboxes that apply, pick one option in each radio group, and choose values from any dropdowns and lists.",
      "Run the tool in your browser to write your answers into the PDF.",
      "Save the completed PDF to your device.",
    ],
    sections: [
      {
        id: "which-fields-it-fills",
        heading: "Which fields Fill Forms can fill",
        body: [
          "Fill Forms completes a PDF's existing AcroForm fields — the interactive fields the document's author built in. Five kinds are covered: text fields for typed answers, checkboxes, radio buttons for pick-one groups, dropdowns, and list fields. If the form has all of these, you can complete the whole thing in one pass and save a single finished PDF.",
          "If the PDF opens with no interactive fields at all, there is nothing for Fill Forms to complete. In that case, start with Create Fillable Forms (currently in beta): it adds text fields, checkboxes, dropdowns, radio groups, and lists by position, turning the flat PDF into a reusable fillable AcroForm — then bring the result back here and fill it.",
        ],
      },
      {
        id: "where-the-work-happens",
        heading: "Where the work happens",
        body: [
          "Fill Forms is an in-browser tool. It runs entirely on your device, and your PDF stays on your device from start to finish. The finished form does not pass through a server on its way back to you — you save the completed file straight to your device.",
          `The tool is not fully offline. ${offlineAnswer("fill-forms")} No account is needed at any point.`,
        ],
      },
      {
        id: "sign-and-lock-after-filling",
        heading: "Signing and locking the finished form",
        body: [
          "Many forms want a signature once the blanks are done. The Sign PDF tool creates one by drawing, typing, or picking a signature image, and lets you place it precisely on the page — so the natural order is fill first, then add the signature to the completed file.",
          "When the answers are final, Flatten PDF locks the fillable fields into the page itself so their values can no longer be edited, while comments and other annotations are kept as-is unless you tick Also flatten comments and markup. That is the right last step before sending a form whose field values you do not want edited. Sign PDF and Flatten PDF both take a PDF and return a PDF, and both run in the browser the same way Fill Forms does.",
        ],
      },
      {
        id: "limits-and-output",
        heading: "Limits and what you get back",
        body: [
          `Fill Forms takes a PDF and outputs a PDF, up to ${ceilingMb("fill-forms")} MB per file. The output is your original document with the field values you entered written into it.`,
          "The tool fills the fields the document already has; it does not add new ones — that is Create Fillable Forms' job — and it does not edit the page content around the fields. Keeping those jobs separate is what lets each one run entirely on your device.",
        ],
      },
    ],
    faq: [
      {
        question: "Does my PDF leave my device when I fill out a form?",
        answer:
          "No. Fill Forms runs entirely in your browser, and the file stays on your device from start to finish.",
      },
      {
        question: "Can I fill out a PDF form offline?",
        answer: `Not fully. ${offlineAnswer("fill-forms")}`,
      },
      {
        question: "How large can the PDF form be?",
        answer: `Up to ${ceilingMb("fill-forms")} MB per file.`,
      },
      {
        question: "What if my PDF has no fillable fields?",
        answer:
          "Fill Forms completes existing AcroForm fields only, so a PDF without any has nothing to fill. Open Create Fillable Forms (currently in beta) first — it adds text fields, checkboxes, dropdowns, radio groups, and lists by position to build a fillable AcroForm PDF — then fill the result with this tool.",
      },
      {
        question: "Do I need an account to fill out a PDF form?",
        answer:
          "No account is needed. Open the tool, pick your PDF, fill the fields, and save the completed file back to your device.",
      },
    ],
    published: "2026-09-17",
    updated: "2026-12-28",
  },
  {
    slug: "how-to-sign-a-pdf",
    title: "How to sign a PDF",
    description:
      "Sign a PDF by drawing, typing, or picking a signature image — right in your browser, so the file never leaves your device. No account needed.",
    tools: ["sign-pdf", "request-signatures", "fill-forms"],
    keywords: [
      "how to sign a pdf",
      "add signature to pdf",
      "electronic signature pdf",
      "draw signature on pdf",
      "esign pdf",
      "sign pdf without account",
    ],
    intro: [
      "To add a signature to a PDF, open the Sign PDF tool, create your signature by drawing it, typing it, or picking a signature image, and place it exactly where the document needs it. Export the result and you have a signed PDF ready to send.",
      "What sets this approach apart is where the work happens. Sign PDF runs entirely in your browser, so the PDF and the signature you create stay on your device from start to finish. No account is needed — open the page, make your mark, and export.",
      `You also get more range than a single scribble box. There are ${signatureWays} ways to make a signature — draw it, type it in one of ${countWord(SIGNATURE_STYLES.length)} styles, or pick an image of the signature you already use — so the result can be as personal or as formal as the document calls for.`,
    ],
    steps: [
      "Open the Sign PDF tool.",
      "Pick the PDF you need to sign — the file stays on your device the entire time.",
      "Create your signature: draw it, type it, or pick a signature image you already have.",
      `If you type it, pick the look: ${signatureStyles}.`,
      `If you draw or type it, pick the ink: ${signatureInks}. Blue ink makes the original easy to tell from a copy.`,
      "Place the signature exactly where the document needs it — the tool is built for precise placement.",
      `Need it on more than one page, such as initials on every page of a contract? Select what you placed and use Repeat on: ${new Intl.ListFormat("en", { type: "disjunction" }).format(REPEAT_TARGETS.map((t) => REPEAT_TARGET_LABEL[t]))}. Each copy lands at the same spot.`,
      "Export your signed PDF and save it to your device.",
    ],
    sections: [
      {
        id: "ways-to-make-a-signature",
        heading: `${signatureWays[0]!.toUpperCase()}${signatureWays.slice(1)} ways to make a signature`,
        body: [
          `Sign PDF offers ${signatureWays} ways to make a signature: draw it, type it, or pick an image. Drawing produces a mark that looks like your handwriting and suits documents where a personal touch matters. Typing is the fastest option, and it comes in ${countWord(SIGNATURE_STYLES.length)} styles — ${countWord(HANDWRITING_STYLES.length)} handwriting faces (${handwritingStyles}), which give a typed name a handwritten look in a real handwriting font embedded in the PDF; ${SIGNATURE_STYLE_LABEL.signature}, which sets a name written in the Western European alphabet in an italic serif face; and ${SIGNATURE_STYLE_LABEL.print}, a plain printed name. A name with a letter a handwriting face lacks is set as ${SIGNATURE_STYLE_LABEL.signature} sets it, and a name in any other script is set in the same upright face whichever style you pick. If you already keep a scanned signature as a PNG or JPG image, pick that image and reuse the mark you have always used.`,
          "Whichever you choose, the rest works the same way: position the signature precisely on the page, then export.",
        ],
      },
      {
        id: "your-file-stays-on-your-device",
        heading: "Your file stays on your device",
        body: [
          "Sign PDF is an in-browser tool. It runs entirely in your browser, which means the contract, lease, or offer letter you open never leaves your device — the file stays local from the moment you pick it to the moment you export. For the kind of paperwork that usually carries a signature, that is the difference that matters most.",
          `One honest nuance: the tool is not fully offline. ${offlineAnswer("sign-pdf")}`,
        ],
      },
      {
        id: "output-and-limits",
        heading: "What you get, and the limits",
        body: [
          `The tool accepts PDF input and produces a PDF: your original document with the signature placed where you put it. The per-file ceiling is ${ceilingMb("sign-pdf")} MB.`,
        ],
      },
      {
        id: "when-someone-else-needs-to-sign",
        heading: "When someone else needs to sign",
        body: [
          "Sign PDF covers self-signing: you create and place your own signature on a document you already have. When the signature you need is someone else's, Request Signatures prepares the document for them: it adds a named, fillable field for each signer and packages the PDF with a manifest and an audit trail, for you to send. It does not send the request or collect the signatures itself.",
          "And when the document is a form as much as it is a contract, pair signing with Fill Forms, which completes a PDF's existing AcroForm fields — text, checkboxes, radio buttons, dropdowns, and lists — right in your browser. Fill the fields in Fill Forms and export the completed PDF, then open that file in Sign PDF to add your signature.",
        ],
      },
    ],
    faq: [
      {
        question: "Do I need an account to sign a PDF?",
        answer:
          "No account is needed. Open the Sign PDF tool, create a signature, place it, and export the signed file.",
      },
      {
        question: "Does my PDF leave my device when I sign it?",
        answer:
          "No. Sign PDF runs entirely in your browser, so the file stays on your device from start to finish.",
      },
      {
        question: "Does Sign PDF work offline?",
        answer: `Not fully. ${offlineAnswer("sign-pdf")}`,
      },
      {
        question: "How large can the PDF be?",
        answer: `Up to ${ceilingMb("sign-pdf")} MB per file.`,
      },
      {
        question: "Can I collect signatures from other people?",
        answer:
          "Sign PDF handles your own signature. For signatures from others, Request Signatures prepares the PDF with a named, fillable field for each signer and packages it for you to send — pdf.xyz does not send it to them or collect the signatures.",
      },
    ],
    published: "2026-09-17",
    updated: "2026-11-09",
  },
  {
    slug: "how-to-make-a-scanned-pdf-searchable",
    title: "How to make a scanned PDF searchable",
    description:
      "OCR a scanned PDF so its text becomes searchable and selectable — processed on an auto-deleting server, no account needed.",
    tools: ["ocr-pdf", "pdf-to-text", "extract-tables"],
    keywords: [
      "how to make a scanned pdf searchable",
      "ocr pdf online",
      "convert scanned pdf to searchable pdf",
      "copy text from scanned pdf",
      "recognize text in pdf",
    ],
    intro: [
      "To make a scanned PDF searchable, run it through the OCR PDF tool. Optical character recognition reads the page images and adds a searchable, copyable text layer, so the file you download responds to search and lets you select and copy text like any other document.",
      "This tool runs on a secure server rather than in your browser. Your file uploads over an encrypted connection, the job runs there, and the input is deleted when the job finishes. There is no account step anywhere in the flow — open the page, add the file, download the result.",
      "Scans on paper are not the only input, either. A JPG or PNG — a photo of a contract, a screenshot of a form — goes in the same way and comes out as a searchable PDF or as plain text.",
    ],
    steps: [
      "Open the OCR PDF tool.",
      "Add your scanned PDF, JPG, or PNG — it uploads over an encrypted connection to an isolated server.",
      `Pick the recognition languages that appear in your document — up to ${MAX_OCR_LANGUAGES} per job. The page's live status shows which language packs our server reports as installed.`,
      "Start the job. Our server runs optical character recognition, adds the text layer, and deletes the input when the job finishes.",
      `Download the result. The link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, so save the result promptly.`,
      "Open the downloaded PDF and try a search, or select and copy a passage. Both now work because the text layer is in place.",
    ],
    sections: [
      {
        id: "pick-the-right-languages",
        heading: "Pick the right recognition languages",
        body: [
          `Recognition is language-aware. The tool advertises ${OCR_LANGUAGES.length} recognition languages, and you can select up to ${MAX_OCR_LANGUAGES} of them for a single job — so a document that mixes languages can name up to ${MAX_OCR_LANGUAGES} of the languages it contains in a single job.`,
          "The advertised list and the installed list are treated as two different claims, deliberately. Our server reports which language packs it actually has installed, and the page's live status reflects that report — what you can run is governed by what our server says is really there, not by a static list.",
        ],
      },
      {
        // The two scan-cleanup boxes, #262 and #265, both proven on
        // production 2026-11-01 (deskew 3.5° -> 0.09°; upside down ->
        // /Rotate 180, read). Limits as the tool states them.
        id: "crooked-or-sideways-scans",
        heading: "Crooked or sideways scans",
        body: [
          "A page fed through the scanner at a slight angle, or scanned sideways or upside down, is read badly or not at all. Two boxes in the tool fix that in the same run: tick “Straighten crooked pages” to level pages that went in at an angle, and “Turn pages upright” to turn pages that face the wrong way. Both work on PDF pages that have no text yet, and on a JPG or PNG, which your browser first puts on a PDF page.",
          "A scan covered in specks needs a third box: tick “Clean up noisy scans” and our server reads the words from a cleaned copy of each page. The page in your file keeps every mark as it was scanned.",
          "A page or photo with a shadow, dark corners or a stain needs no box. Our server evens the light in the copy it reads, and leaves the page in your file as it was. Blurred or very small print, and letters washed out by glare, are not helped by this, so scan such a page again if you can.",
          "None of these makes the paper itself white. If you want that, open the scan in Grayscale PDF first, choose “Black and white”, and run OCR on the file you get. Used after OCR, Grayscale PDF would remove the searchable text, because it turns every page into a picture.",
        ],
      },
      {
        id: "what-you-get-back",
        heading: "What you get back",
        body: [
          "The tool's outputs are PDF and TXT. The searchable PDF keeps your scanned pages and adds a searchable, copyable text layer, so search, text selection, and copying all start working. The TXT output is the recognized text on its own — the right choice when you want the words and not the page images.",
          "If the goal is text you can reuse elsewhere, the PDF to Text tool is the natural next step once a PDF has a text layer; and for documents built around tables, Extract Tables is the related tool aimed at exactly that.",
        ],
      },
      {
        id: "where-your-file-goes",
        heading: "Where your file goes",
        body: [
          "OCR PDF does its work on a secure server: your file uploads over an encrypted connection and is processed there. The input is deleted when the job finishes.",
          `The result is held only briefly. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and stored copies are erased by a daily storage rule. No account is involved at any point.`,
        ],
      },
      {
        id: "limits-worth-knowing",
        heading: "Limits worth knowing",
        body: [
          `Each file can be up to ${ceilingMb("ocr-pdf")} MB. Accepted inputs are PDF, JPG, and PNG; outputs are PDF and TXT. A single job recognizes up to ${MAX_OCR_LANGUAGES} languages, chosen from the ${OCR_LANGUAGES.length} advertised — with our server's own live report deciding which packs are installed and ready. And because the download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, treat the result as something to save right away rather than a stored copy to come back for.`,
        ],
      },
    ],
    faq: [
      {
        question: "Can I OCR a photo or screenshot instead of a PDF?",
        answer:
          "Yes. The tool accepts JPG and PNG alongside PDF, so a photographed page or a screenshot of a document works the same way — and comes back as a searchable PDF or as plain TXT.",
      },
      {
        question: "What happens to my file after OCR runs?",
        answer: `The job runs on a secure server, and the input is deleted when the job finishes. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and stored copies are erased by a daily storage rule.`,
      },
      {
        question: "Which languages can the OCR recognize?",
        answer: `${OCR_LANGUAGES.length} languages are advertised, with up to ${MAX_OCR_LANGUAGES} selectable per job. Our server reports the packs it actually has installed, and the page's live status reflects that report.`,
      },
      {
        question: "How large can my scanned PDF be?",
        answer: `Up to ${ceilingMb("ocr-pdf")} MB per file, whether the input is a PDF, a JPG, or a PNG.`,
      },
      {
        question: "Do I need an account to make a scanned PDF searchable?",
        answer:
          "No account is needed. Open the OCR PDF tool, add your file, run the job, and download the searchable result.",
      },
    ],
    published: "2026-09-17",
    updated: "2026-12-27",
  },
  {
    slug: "how-to-password-protect-a-pdf",
    title: "How to password-protect a PDF",
    description:
      "Password-protect a PDF with real AES encryption. Your file goes to an auto-deleting server, and no account is needed.",
    tools: ["protect-pdf", "unlock-pdf", "redact-pdf"],
    keywords: [
      "password protect pdf",
      "encrypt pdf with password",
      "add password to pdf",
      "lock pdf with password",
      "secure pdf online",
    ],
    intro: [
      "To password-protect a PDF, open the Protect PDF tool on pdf.xyz, add your file, and set a password. The tool applies real AES encryption with qpdf, so only people who have the password can open the resulting PDF.",
      `Protect PDF is a server tool: encryption runs on an auto-deleting secure server rather than in your browser. Your file uploads over an encrypted connection, and our server deletes the input when the job finishes. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and stored copies are erased by a daily storage rule.`,
      "No account is needed — open the tool, pick a file, choose a password, and download the encrypted copy. If you later need to remove the protection from a copy you can open, the Unlock PDF tool reverses the process using the password you know.",
    ],
    steps: [
      "Open the Protect PDF tool.",
      "Add the PDF you want to protect — it uploads over an encrypted connection to our secure server.",
      "Set the password that will be required to open the document. Anyone without it will not be able to open the protected copy.",
      "Run the tool. Our secure server applies AES encryption with qpdf and deletes the input when the job finishes.",
      `Download the protected PDF. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, so save the file right away.`,
      "Confirm the protection: open the downloaded copy in your PDF viewer and check that it asks for the password before showing the document.",
    ],
    sections: [
      {
        id: "what-the-password-does",
        heading: "What the password actually does",
        body: [
          "Protect PDF adds a password and real AES encryption, applied with qpdf. The document itself is encrypted, which means the password is not a polite request — only people who have it can open the file. You start with a PDF and get back a PDF — one that simply refuses to open without the password.",
          "Because the protection is encryption rather than a setting, it cuts both ways: the file is genuinely locked to anyone without the password, and it is just as locked to you if the password is lost. Read the limits below before you protect the only copy of something important.",
        ],
      },
      {
        id: "where-your-file-is-processed",
        heading: "Where your file is processed",
        body: [
          `Protect PDF runs on the server side, because the encryption uses qpdf on an auto-deleting secure server. Your PDF travels over an encrypted connection, our isolated server applies the encryption, and the input is deleted when the job finishes. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and stored copies are erased by a daily storage rule.`,
          "No account is needed at any step. Because the link is deliberately short-lived, download the protected file as soon as the job completes and keep your own copy.",
        ],
      },
      {
        id: "limits-worth-knowing",
        heading: "Limits worth knowing",
        body: [
          `Each file can be up to ${ceilingMb("protect-pdf")} MB. The tool accepts PDF input and produces PDF output — it does not convert other formats.`,
          "The most important limit is the one you set yourself: the password. If it is lost, the Unlock PDF tool cannot help — it removes a password from a PDF you can already open, by entering the password that works, and it cannot recover or bypass a password nobody knows. Choose a password you can retrieve later, and record it somewhere dependable before you share the protected file.",
        ],
      },
      {
        id: "when-a-password-is-not-enough",
        heading: "When a password is not enough",
        body: [
          "A password controls who can open the document; it does not change what is inside it. Once someone opens the file with the password, everything in it is readable.",
          "If specific content needs to be gone from the document itself — ID numbers, names, anything sensitive — use Redact PDF first. It covers the sensitive areas with solid boxes, then rebuilds each page as a flattened image so the text and vectors underneath are removed rather than hidden. Protect the redacted copy with a password afterward, and the two protections stack: the content is gone from the document, and the document only opens for people you gave the password to.",
        ],
      },
    ],
    faq: [
      {
        question: "Does password-protecting a PDF upload my file?",
        answer:
          "Yes. Protect PDF runs on a secure server rather than in the browser, because the AES encryption is applied with qpdf. The file travels over an encrypted connection, our server is isolated, and it deletes the input when the job finishes.",
      },
      {
        question: "How long does my protected PDF stay available?",
        answer: `The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and stored copies are erased by a daily storage rule. Download the result as soon as the job completes and keep your own copy.`,
      },
      {
        question: "What kind of encryption does Protect PDF use?",
        answer:
          "Real AES encryption, applied with qpdf. The output is an encrypted PDF that only opens for someone who has the password.",
      },
      {
        question: "How large can my file be?",
        answer: `Up to ${ceilingMb("protect-pdf")} MB per file.`,
      },
      {
        question: "What if I forget the password later?",
        // One sentence for both places that say it (tool-facts owns it).
        answer: forgottenPasswordAnswer(),
      },
    ],
    published: "2026-09-17",
    updated: "2026-10-30",
  },
  {
    slug: "how-to-translate-a-pdf",
    title: "How to translate a PDF into another language",
    // CHANGED 2026-11-15 (audit #29 slice 2), and the four sentences below
    // marked so: the guide said the output was Markdown and plain text "rather
    // than a re-laid-out PDF" — true until the worker printed a reflowed PDF.
    // Which languages get one is DERIVED (`translatePdfCoverage`) from the set
    // CI makes the worker image prove, never typed here. Was: "Translate a PDF
    // into another language with AI. Get Markdown and plain text back; our
    // secure server wipes inputs at job end. No account needed."
    description: `Translate a PDF with AI into ${TRANSLATE_LANGUAGES.length} languages. Markdown and text come in a ZIP, plus a reflowed PDF for ${translatePdfCoverage().scopeOfThem}, not the original layout. Inputs wiped; no account.`,
    tools: ["translate-pdf", "ocr-pdf", "summarize-pdf"],
    keywords: [
      "translate pdf",
      "pdf translation",
      "translate pdf to english",
      "ai pdf translator",
      "translate pdf online",
      "translate a pdf document",
    ],
    intro: [
      `To translate a PDF into another language, open the Translate PDF tool on pdf.xyz, pick your file, and choose the language you want. AI translates the PDF's selectable text and returns it as translated Markdown and plain text in a ZIP, with a reflowed PDF of the same text for ${translatePdfCoverage().scope}, ready to download.`,
      `Translate PDF is one of the AI tools, so the work does not happen in your browser: your PDF uploads over an encrypted connection to our processing server, which extracts its selectable text and sends that text — not the file — to a third-party AI provider to translate. Inputs are wiped when the job finishes. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and stored copies are erased by a daily storage rule. No account is needed at any point.`,
      "Know what you are getting before you start: a text translation, not a page-by-page rebuild. The output is the document's words in the new language: Markdown and plain text always, and a reflowed PDF where the target language allows it, with none of the original's design redrawn. That focus on the text is also what lets long documents be handled sensibly — split at page boundaries, translated in ordered passes, and reassembled rather than refused.",
    ],
    steps: [
      "Open the Translate PDF tool.",
      `Pick the PDF you want translated. ${TRANSLATE_SCAN_ROUTE}`,
      "Upload your PDF — it travels over an encrypted connection to our secure server that runs the job.",
      `In “Translate into”, pick one of the ${TRANSLATE_LANGUAGES.length} languages offered, and leave “Source language” on “Auto-detect” or set it yourself.`,
      "Start the translation. A long document is not refused: it is split at page boundaries, translated a few pages at a time, and reassembled in order. Our server deletes the input when the job finishes.",
      `Download the result — translated Markdown and plain text, packaged together as a ZIP, and, when the tool offered one, the reflowed PDF, whose button comes first. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, so save it to your device.`,
    ],
    sections: [
      {
        id: "what-you-get-back",
        heading: "What you get back",
        body: [
          // Was "…, delivered together as a single ZIP." (until 2026-11-16):
          // the text alone as the whole output, read sentence by sentence.
          "Every translation arrives as a Markdown file and a plain-text file in a single ZIP, the one download every job gets whether or not a PDF comes with it. Markdown keeps the translation usable as a document — read it as-is, convert it, or paste it wherever the text needs to go. Plain text is the same words with nothing else attached.",
          // CHANGED 2026-11-16 (audit #29 slice 5): the page-heading
          // sentence joined, after `translatePageMap` was observed live.
          `${translatePdfCoverageSentence()} That PDF is the translated text reflowed onto new pages, not the original redesigned: fonts, columns, and positioning from the original are not reconstructed in the new language. ${TRANSLATE_PAGE_HEADINGS} If the goal is the same PDF in a different language, plan on taking the translated text into your own layout — this tool's job is getting the words right. If what you need from a long document is the gist rather than a full translation, Summarize PDF works from the same selectable text.`,
        ],
      },
      {
        id: "long-documents-and-limits",
        heading: "Long documents, oversized pages, and the allowance",
        body: [
          "Each translation pass carries a bounded amount of selectable text, because translation writes roughly as much as it reads. The exact character figures, and the approximate page ranges they work out to, are stated on the Translate PDF page itself. A longer document is not refused: it is split at page boundaries, translated a few pages at a time, and reassembled in order, so the result reads front to back like the original.",
          // CHANGED 2026-11-17 (audit #29 slice 7). Was "Two limits can still
          // show up in the output, and both announce themselves. … A document
          // longer than the allowance covers is translated as far as the
          // allowance reaches, with the rest marked in place and the reason
          // named — nothing stops silently." That was false (the route
          // refuses a charge that does not fit, whole, before any job
          // exists; the tool page's FAQ was corrected on 2026-10-07 and this
          // guide was not), and the page-choice remedy joined beside the
          // true sentence after `translatePageRange` was observed live.
          `Two limits still apply. A single page holding more text than one pass can carry cannot be translated at all — it is skipped, and the result says so in place, right where that page was. And the amount translated in a day is bounded by the free allowance. ${aiAllowanceFactFor("translate-pdf")} ${AI_ALLOWANCE_REFUSED_WHOLE.charAt(0).toUpperCase()}${AI_ALLOWANCE_REFUSED_WHOLE.slice(1)} is refused before it runs, with nothing charged, rather than half translated. ${TRANSLATE_OVER_ALLOWANCE_REMEDY} ${TRANSLATE_PAGES_NEED_TEXT} ${TRANSLATE_ONLY_CHOSEN_PAGES} Files themselves are capped at ${ceilingMb("translate-pdf")} MB.`,
        ],
      },
      {
        id: "where-your-file-goes",
        heading: "Where your file goes",
        body: [
          `Translate PDF is one of the AI tools, so processing does not run in your browser. Your PDF uploads over an encrypted connection to our processing server. The server extracts the PDF's selectable text and sends that text to a third-party AI provider, which writes the translation — the PDF file itself is not sent to the provider. Inputs are wiped when the job finishes. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and stored copies are erased by a daily storage rule. Section 3 of our privacy policy covers the provider's side.`,
          "No account is needed for any of this. Open the tool, translate, and download the result.",
        ],
      },
      {
        // The id stays (links point at it). CHANGED 2026-11-09 (audit
        // translate-pdf#3): headed "Scanned PDFs need OCR first", and said
        // to run every scan through OCR PDF first. Translate can now
        // recognise a scan itself when the running worker can. The heading
        // was then "Scanned PDFs are recognised first" — false while the
        // running worker publishes no translateOcr (review finding), so it
        // names the subject and leaves the claim to the body, which states
        // both states.
        id: "scanned-pdfs-need-ocr-first",
        heading: "Scanned PDFs",
        body: [
          `The tool translates a PDF's text — the kind you can highlight and copy. ${TRANSLATE_SCAN_ROUTE} ${TRANSLATE_OCR_SCOPE} ${TRANSLATE_OCR_CHARGE_SENTENCE}`,
          `OCR PDF advertises ${OCR_LANGUAGES.length} recognition languages, with up to ${MAX_OCR_LANGUAGES} selectable per job, and its page's live status shows which language packs are actually installed.`,
        ],
      },
    ],
    faq: [
      {
        question: "Can I translate a PDF for free?",
        // CHANGED 2026-11-17 (audit #29 slice 7). Was "… If a document needs
        // more than the allowance has left, it is translated as far as the
        // allowance reaches, and the untranslated remainder is marked in
        // place with the reason named." False: it is refused whole.
        answer: `Yes, with no account. ${aiAllowanceFactFor("translate-pdf")} If a document needs more than the allowance has left, it is refused before it runs, with nothing charged. ${TRANSLATE_OVER_ALLOWANCE_REMEDY} ${TRANSLATE_PAGES_NEED_TEXT}`,
      },
      {
        question: "What happens to my PDF after it is translated?",
        answer: `Our processing server extracts its selectable text and sends that text — not the file — to a third-party AI provider for translation. Inputs are wiped when the job finishes. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and stored copies are erased by a daily storage rule.`,
      },
      {
        question: "Which languages can I translate a PDF into?",
        answer: TRANSLATE_LANGUAGES_ANSWER,
      },
      {
        question: "Will the translation look like the original PDF?",
        // Was: "No. The output is translated Markdown and plain text, not a
        // re-laid-out PDF. …" (2026-11-15, audit #29 slice 2), then "No. You
        // always get a ZIP of translated Markdown and plain text. …" (until
        // 2026-11-16), which read alone named the text as the whole output.
        answer: `No. You always get a ZIP of translated Markdown and plain text, and a reflowed PDF of the same text where your target language has one. ${translatePdfCoverageSentence()} Neither redraws the original's design around the words; take the text into your own document if you need it typeset like the original.`,
      },
      {
        question: "How much of a PDF can be translated in one run?",
        // CHANGED 2026-11-17 (audit #29 slice 7). Ended "And the free daily
        // allowance: the run translates as far as the allowance reaches,
        // with the rest marked in place and the reason named." False: a
        // document over what is left is refused whole, before it runs.
        answer: `Each pass carries a bounded amount of selectable text — the exact figures are stated on the Translate PDF page. A longer document is split at page boundaries, translated pass by pass, and reassembled in order. Two things bound one run. A single page holding more text than a pass can carry cannot be translated at all — it is skipped, and the result notes it in place. And the free daily allowance: a document needing more than it has left is refused before it runs, with nothing charged. ${TRANSLATE_OVER_ALLOWANCE_REMEDY} ${TRANSLATE_PAGES_NEED_TEXT}`,
      },
      {
        question: "Can I translate a scanned PDF?",
        // CHANGED 2026-11-09 (audit translate-pdf#3): "Not directly — a scan
        // has no selectable text. Use OCR PDF to recognize the text first,
        // then translate the output."
        answer: TRANSLATE_SCAN_ROUTE,
      },
      {
        // Added 2026-11-16 (audit #29 slice 5), after `translateReadingOrder`
        // was observed live and a real two-column job came back in column
        // order. The guide said nothing about columns before.
        question: "How are two-column pages translated?",
        answer: TRANSLATE_COLUMN_ORDER,
      },
    ],
    published: "2026-09-17",
    updated: "2026-12-23",
  },
  {
    slug: "how-to-delete-pages-from-a-pdf",
    title: "How to delete pages from a PDF",
    description:
      "Remove unwanted pages from a PDF by clicking thumbnails or typing a range — right in your browser, so the file never leaves your device. No account needed.",
    tools: ["remove-pages", "extract-pages", "organize-pages"],
    keywords: [
      "delete pages from pdf",
      "remove pages from pdf",
      "delete a page in a pdf",
      "trim pdf pages",
    ],
    intro: [
      "To delete pages from a PDF, open the Delete Pages tool, pick your file, select the pages you want gone, and download the trimmed copy. Every page appears as a thumbnail, so you can see exactly what you are removing before anything changes.",
      "The work happens in your browser: the PDF stays on your device from start to finish, and there is no account to create. Your original file is never changed — the download is a new PDF without the pages you removed.",
      "This guide covers the ways to select pages, what the trimmed file keeps, and when Extract Pages or Organize Pages is the better fit.",
    ],
    steps: [
      "Open the Delete Pages tool.",
      "Pick the PDF you want to trim — it stays on your device the whole time.",
      "Click each page you want to delete. Hold Shift and click to select a whole run of pages at once.",
      "Or type the pages as a list, such as 1-3, 5: they are ticked as you type.",
      "Delete the selected pages. At least one page has to stay, so the tool will not remove every page.",
      "Download the trimmed PDF.",
    ],
    sections: [
      {
        id: "selecting-pages",
        heading: "Three ways to select pages",
        body: [
          "Clicking a thumbnail selects that page, and clicking it again deselects it. Holding Shift while you click selects every page between the one you touched last and this one — the quick way to clear out a run of pages at the end of a scan. When a thumbnail is too small to tell a blank page or a repeat from its neighbours, the enlarge button in the tile's top corner opens the page large, with Previous page and Next page to step through and Select page to mark it.",
          `Typing is faster in a long document. Enter single pages and ranges separated by commas — 1-3, 5 selects pages one to three and page five — and they are ticked as you type. A range can be left open: 10- runs from page ten to the end. To delete every other page, press Even pages for 2, 4, 6 and so on, or Odd pages for 1, 3, 5 and so on.`,
          "Select all, Clear, Invert, Odd pages and Even pages work on the whole selection. Invert flips it — every selected page becomes unselected and every other page becomes selected — which helps when it is easier to pick the pages you want to keep.",
        ],
      },
      {
        id: "what-the-file-keeps",
        heading: "What the trimmed file keeps",
        body: [
          pageToolKeeps("subset"),
          "Your original is never modified. Deleting pages produces a new PDF, and the file you started from stays exactly as it was on your device — so a page removed by mistake is still there to go back to.",
        ],
      },
      {
        id: "related-tools",
        heading: "When another tool fits better",
        body: [
          "If you want to keep a few pages rather than remove a few, Extract Pages is the mirror image: select the pages to keep and export them as a new PDF. Organize Pages lets you delete, reorder, rotate and duplicate pages on one board in a single pass.",
          `Both run in your browser as well. Delete Pages accepts PDFs up to ${ceilingMb("remove-pages")} MB per file.`,
        ],
      },
    ],
    faq: [
      {
        question: "Is my PDF sent to a server when I delete pages?",
        answer:
          "No. Delete Pages runs entirely in your browser, and the file stays on your device from start to finish.",
      },
      {
        question: "Can I get a deleted page back?",
        answer:
          "Yes, from your original: it is never changed. The download is a new PDF, so every page you removed is still in the file on your device.",
      },
      {
        question: "Does the trimmed PDF keep bookmarks and form fields?",
        answer: pageToolKeepsAnswer("subset"),
      },
      {
        question: "How do I delete every other page?",
        answer: `Press Even pages to select pages 2, 4, 6 and so on, or Odd pages for 1, 3, 5 and so on, and Delete removes them. For another pattern, type the pages as a list — for example ${EVERY_OTHER_PAGE_EXAMPLE} — and they are ticked as you type.`,
      },
      {
        question: "How large can the PDF be?",
        answer: `Up to ${ceilingMb("remove-pages")} MB per file.`,
      },
    ],
    published: "2026-09-27",
    updated: "2026-12-28",
  },
  {
    slug: "how-to-convert-markdown-to-pdf",
    title: "How to convert Markdown to PDF",
    description:
      "Paste Markdown or pick a .md file and get a typeset PDF — headings, lists, quotes, code and tables — made in your browser, so nothing leaves your device.",
    tools: ["markdown-to-pdf", "text-to-pdf", "pdf-to-markdown"],
    keywords: [
      "markdown to pdf",
      "md to pdf",
      "convert markdown to pdf",
      "readme to pdf",
      "markdown pdf converter",
    ],
    intro: [
      "To turn Markdown into a PDF, open the Markdown to PDF tool, paste your Markdown or pick a .md file, and create the PDF. Headings, lists, quotes, code blocks and tables are typeset into pages right in your browser.",
      "Nothing is sent to a server: the text stays on your device from start to finish, and there is no account to create.",
      "This guide lists the Markdown the tool supports, what the finished page looks like, and when Text to PDF is the simpler choice.",
    ],
    steps: [
      "Open the Markdown to PDF tool.",
      "Paste your Markdown into the editor, or pick a .md file — it stays on your device.",
      "Create the PDF — it is typeset in your browser.",
      "Download the PDF.",
    ],
    sections: [
      {
        id: "supported-markdown",
        heading: "The Markdown it supports",
        body: [
          MARKDOWN_SYNTAX_FACT,
          "Headings run from # to ######, lists can be bulleted or numbered, and code inside triple-backtick fences is set in a fixed-width font with its line breaks kept.",
        ],
      },
      {
        id: "the-page",
        heading: "What the PDF looks like",
        body: [
          `${MARKDOWN_PAGE_FACT} The margins and fonts cannot be changed.`,
          `Sources can be up to ${MAX_SOURCE_MB} MB. For plain notes without any Markdown, Text to PDF paginates the text as it is; to go the other way, PDF to Markdown turns a PDF's selectable text back into Markdown.`,
        ],
      },
    ],
    faq: [
      {
        question: "Is my Markdown sent to a server?",
        answer:
          "No. Markdown to PDF runs entirely in your browser, and the text stays on your device from start to finish.",
      },
      {
        question: "Does it support tables?",
        answer:
          "Yes. A GFM table — a header row, then a divider row of dashes — prints as a grid, keeping each column's alignment and wrapping long cells to fit the page width.",
      },
      {
        question: "Can I choose the page size?",
        answer: `Yes. ${MARKDOWN_PAGE_FACT}`,
      },
      {
        question: "Does Markdown to PDF work offline?",
        answer: `Not fully. ${offlineAnswer("markdown-to-pdf")}`,
      },
    ],
    published: "2026-09-27",
    updated: "2026-12-28",
  },
  {
    slug: "how-to-redact-a-pdf",
    title: "How to redact a PDF permanently",
    description:
      "Redact a PDF so the text under each box is gone, not hidden: find words, detect personal data, then flatten or remove — in your browser. No account needed.",
    tools: ["redact-pdf", "ocr-pdf", "protect-pdf"],
    keywords: [
      "redact pdf",
      "how to redact a pdf",
      "black out text in pdf",
      "redact text in a pdf",
      "remove sensitive information from pdf",
      "redact pdf in browser",
    ],
    intro: [
      "To redact a PDF, open the Redact PDF tool, find the words that have to go — or let it detect email addresses, phone numbers, card numbers, IBANs and dates of birth — tick the matches in the review list, and download the result. The box is not drawn on top of the text: what was underneath no longer exists in the file.",
      `That is the whole difference between redacting and covering, and it has a cost worth knowing before you start. ${REDACT_OUTPUT_FACT}`,
      "Redact PDF runs in your browser, so the document you are redacting stays on your device. No account is needed.",
    ],
    steps: [
      "Open the Redact PDF tool.",
      "Pick the PDF you need to redact — it stays on your device the entire time.",
      "Under “Find text to redact”, type a name or number and press “Find”, or tick the kinds of personal data under “Detect personal data” and press “Detect”. Untick any match in the review list that should stay.",
      "For anything the text search cannot reach, such as a signature or a photo, enter its “Page” and its position and size in PDF points, measured from the bottom-left corner of the page, then press “Add area”.",
      `Choose the “Method” — “Flatten every page” or “Remove text under boxes” — and the “Redaction fill”, “Black” or “White”. When flattening, choose the output quality too: ${REDACT_PRESET_CHOICES}, and tick “Flatten only pages with boxes” to keep the text of the pages without a box.`,
      "Press “Redact PDF” and save the new file to your device. Your original file is not changed.",
    ],
    sections: [
      {
        id: "redacting-is-not-covering",
        heading: "Redacting is not the same as covering",
        body: [
          "A black rectangle drawn over text in a PDF editor hides it from view and nothing more. The text is still in the file, and anyone can select it, copy it or find it with a search — which is how redacted documents leak.",
          `Redact PDF removes it instead. ${REDACT_MECHANISM}`,
        ],
      },
      {
        id: "every-page-becomes-an-image",
        heading: "Flatten every page, or remove only the text",
        body: [
          REDACT_OUTPUT_FACT,
          REDACT_REMOVE_FACT,
          "If you flattened and the rest of the document needs to be searchable again, run the redacted file through OCR PDF afterwards. OCR recognizes the text that is still visible on the pages; the text under a box is gone, so there is nothing there for it to find.",
          `When flattening, choose the resolution before you run: ${REDACT_PRESET_CHOICES}. A higher resolution keeps small print legible and makes a larger file.`,
        ],
      },
      {
        id: "find-every-instance",
        heading: "Find every instance before you redact",
        body: [
          REDACT_FIND_FACT,
          "Detection matches patterns and checksums, not meaning: it does not know a name from any other word, and it can miss a number written in a format it does not expect. Treat the list as a starting point, search for the names yourself, and read the list before you redact.",
        ],
      },
      {
        id: "your-file-stays-on-your-device",
        heading: "Your file stays on your device",
        body: [
          "Redact PDF is an in-browser tool: your browser renders the pages and rebuilds the file, so the document you are redacting never leaves your device. That matters most for exactly the files people redact — contracts, statements and records with personal details in them.",
          `It is not fully offline. ${offlineAnswer("redact-pdf")}`,
        ],
      },
      {
        id: "before-you-share-it",
        heading: "Before you share it",
        body: [
          "Open the downloaded PDF and check that each box sits where you meant it to before you send the file anywhere: an area typed in by position that sits a little off leaves the edge of a word readable.",
          "Redaction removes content; it does not lock the file. If the redacted PDF should also need a password to open, run it through Protect PDF afterwards.",
        ],
      },
    ],
    faq: [
      {
        question: "Can redacted text be recovered?",
        answer: REDACT_RECOVERY_ANSWER,
      },
      {
        question: "Is a redacted PDF still searchable?",
        answer: REDACT_SEARCH_ANSWER,
      },
      {
        question: "Does my PDF leave my device when I redact it?",
        answer:
          "No. Redact PDF runs entirely in your browser, so the file stays on your device from start to finish.",
      },
      {
        question: "Does Redact PDF work offline?",
        answer: `Not fully. ${offlineAnswer("redact-pdf")}`,
      },
      {
        question: "How large can the PDF be?",
        answer: `Up to ${ceilingMb("redact-pdf")} MB per file.`,
      },
    ],
    published: "2026-09-27",
    updated: "2026-12-24",
  },
  {
    slug: "how-to-repair-a-damaged-pdf",
    title: "How to repair a damaged or corrupted PDF",
    description:
      "Rebuild a damaged PDF with qpdf on a secure server that deletes the input when the job finishes, and read what qpdf reported working around. No account needed.",
    tools: ["repair-pdf", "unlock-pdf", "ocr-pdf"],
    keywords: [
      "repair pdf",
      "fix corrupted pdf",
      "repair damaged pdf",
      "pdf file is damaged",
      "recover a broken pdf",
      "repair pdf online",
    ],
    intro: [
      "To repair a damaged PDF, open the Repair PDF tool, upload the file, and download the rebuilt copy. Our server runs the file through qpdf, which reads what it can of the damaged structure and writes it out as a new, well-formed PDF.",
      `Repair PDF is a server tool: your file travels over an encrypted connection to a secure server, which deletes the input when the job finishes. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and stored copies are erased by a daily storage rule. No account is needed.`,
    ],
    steps: [
      "Open the Repair PDF tool.",
      `Upload the damaged PDF — it travels over an encrypted connection, and files up to ${ceilingMb("repair-pdf")} MB are accepted. It only has to start like a PDF, so a truncated file is taken in.`,
      "Press “Repair on our secure server”. qpdf rewrites the file's structure on our secure server, which deletes the input when the job finishes.",
      // CHANGED 2026-11-06 (audit #41): said the list "names what was
      // reconstructed"; it holds qpdf's diagnostics, and can be absent.
      "If a notice appears above the download, read qpdf's messages in it: they say what qpdf found and worked around. No notice does not mean the file is guaranteed intact.",
      `Download the repaired PDF. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, so save it right away.`,
    ],
    sections: [
      {
        id: "what-it-can-take",
        heading: "Which files Repair PDF can take",
        body: [
          REPAIR_TAKES,
          "How much comes back depends on what survived. The repair rebuilds the file around the content it can still read; it cannot recreate content that is no longer in the file.",
        ],
      },
      {
        id: "reading-the-warnings",
        heading: "Reading the warnings",
        body: [
          REPAIR_WARNINGS_ANSWER,
          "Compare those parts against the original, or against another copy of the document if you have one, before you rely on the repaired file.",
        ],
      },
      {
        id: "where-the-repair-runs",
        heading: "Where the repair runs",
        body: [
          `Repair PDF runs on a secure server, not in your browser. Your file is uploaded over an encrypted connection, qpdf rebuilds it there, and the input is deleted when the job finishes. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and stored copies are erased by a daily storage rule.`,
        ],
      },
      {
        id: "when-it-is-not-damage",
        heading: "When the problem is not damage",
        body: [
          "A PDF that asks for a password is locked, not broken. If you know the password, Unlock PDF removes it and gives you an unprotected copy; it cannot recover a password you do not know.",
          "A scanned document that opens but has no text you can select is not damaged either — its pages are pictures. OCR PDF recognizes the text in them.",
        ],
      },
    ],
    faq: [
      {
        question: "Which damaged PDFs can be repaired?",
        answer: REPAIR_TAKES,
      },
      {
        question: "What do the warnings after a repair mean?",
        answer: REPAIR_WARNINGS_ANSWER,
      },
      {
        question: "What happens to my PDF after the repair runs?",
        answer: `The file is processed on a secure server, and the input is deleted when the job finishes. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and stored copies are erased by a daily storage rule.`,
      },
      {
        question: "How large can the PDF be?",
        answer: `Up to ${ceilingMb("repair-pdf")} MB per file.`,
      },
      {
        question: "Do I need an account to repair a PDF?",
        answer:
          "No account is needed. Open Repair PDF, upload the file, and download the repaired copy.",
      },
    ],
    published: "2026-09-27",
    updated: "2026-11-06",
  },
  {
    slug: "how-to-add-page-numbers-to-a-pdf",
    title: "How to add page numbers to a PDF",
    description: `Add page numbers to a PDF in your browser: pick a format and one of ${STAMP_POSITIONS.length} positions, skip the cover, and choose the first number. No account needed.`,
    tools: ["page-numbers", "header-footer", "merge-pdf"],
    keywords: [
      "how to add page numbers to a pdf",
      "add page numbers to pdf",
      "number pdf pages",
      "pdf page numbering",
      "skip cover page numbering",
    ],
    intro: [
      `To add page numbers to a PDF, open ${nameOf("page-numbers")}, pick your file, choose a number format and a position, and download the numbered copy. The numbers are drawn right in your browser, so the file stays on your device.`,
      "Two settings do most of the work on real documents. Start on page leaves a cover or title page unnumbered, and First number sets the number counting starts from — useful when a document continues from an earlier one.",
    ],
    steps: [
      `Open the ${nameOf("page-numbers")} tool and pick your PDF — it stays on your device.`,
      "Choose a number format preset, or write your own template with {n} for the page number and {total} for the last number.",
      `Pick one of the ${STAMP_POSITIONS.length} positions for the number.`,
      "Set Start on page to skip a cover, and First number to choose where counting starts.",
      "Check the preview beside the format — it shows the label the first numbered page will carry.",
      "Select Add page numbers, then download the numbered PDF.",
    ],
    sections: [
      {
        id: "choosing-a-format",
        heading: "Choosing a format",
        body: [
          "The presets cover the common styles, “Page 1 of N” among them, and the template field takes anything else: {n} becomes the page number and {total} the last number printed, so “{n} / {total}” and “Page {n}” both work.",
        ],
      },
      {
        id: "skipping-the-cover",
        heading: "Skipping the cover and choosing the first number",
        body: [
          "Pages before Start on page get no number at all. First number is the number printed on the first numbered page, and every page after it counts up from there.",
          "{total} follows the same count: it is the last number that will be printed, so a skipped cover is not included in it. With a cover and four pages after it, Start on page 2 and First number 1 turn the default “Page {n} of {total}” into “Page 1 of 4” through “Page 4 of 4”.",
        ],
      },
      {
        id: "position-and-rotated-pages",
        heading: "Position, and pages that are rotated",
        body: [
          `The number can sit in any of ${STAMP_POSITIONS.length} positions: each corner, the middle of each edge, or the center. On a page that carries a rotation, the number still lands in the spot you picked as the page is viewed, and it reads upright.`,
        ],
      },
      {
        id: "before-and-beyond-numbers",
        heading: "Before numbering, and beyond it",
        body: [
          `If the document is still in several files, combine them first with ${nameOf("merge-pdf")}, so the numbering runs across the whole thing. To keep the files apart, add them all at once and tick Continue from file to file; left off, each file starts again at First number.`,
          `If you need more than a number — a title, a date, a confidentiality line — ${nameOf("header-footer")} adds a header and footer with your own text, plus {n}, {total} and {date} fields.`,
        ],
      },
    ],
    faq: [
      {
        question: "Can I leave the cover page unnumbered?",
        answer:
          "Yes. Set Start on page to 2 and the cover gets no number; leave First number at 1, and the page after the cover is numbered 1.",
      },
      {
        question: "Can numbering start at a number other than 1?",
        answer:
          "Yes. First number sets it: set it to 5, and the first numbered page shows 5.",
      },
      {
        question: "Does my PDF leave my device?",
        answer: `No. ${nameOf("page-numbers")} runs entirely in your browser, and the file stays on your device from start to finish.`,
      },
      {
        question: "How large can my PDF be?",
        answer: `Up to ${ceilingMb("page-numbers")} MB per file.`,
      },
    ],
    published: "2026-09-27",
    updated: "2026-12-23",
  },
  {
    slug: "how-to-flatten-a-pdf-form",
    title: "How to flatten a filled PDF form",
    description:
      "Flatten a filled PDF form in your browser, so its answers become part of the page and can't be edited — before you send it, print it or lock it with a password.",
    tools: ["flatten-pdf", "fill-forms", "protect-pdf"],
    keywords: [
      "how to flatten a pdf form",
      "flatten pdf",
      "flatten pdf form",
      "lock pdf form fields",
      "make pdf form not editable",
    ],
    intro: [
      `To flatten a PDF form, open ${nameOf("flatten-pdf")}, pick the filled PDF and select Flatten form fields. Each field's current value is drawn into the page and the field itself is removed, so the answers can no longer be changed in a PDF viewer. It runs in your browser, so the file stays on your device.`,
      `Flattening is the last step of a form's life. Fill it in first — ${nameOf("fill-forms")} completes a PDF's existing form fields in your browser — then flatten the copy you are about to send.`,
    ],
    steps: [
      `Open the ${nameOf("flatten-pdf")} tool and pick your filled PDF — it stays on your device.`,
      "Check that the answers are final — the flattened copy has no fields left to change.",
      "Select Flatten form fields.",
      "Read the result: it says how many form fields were flattened, or that none were found.",
      "Download the flattened PDF, and keep the original if you may need to edit the answers again.",
    ],
    sections: [
      {
        id: "what-gets-flattened",
        heading: "What gets flattened",
        body: [
          "Every fillable form field — text boxes, checkboxes, radio buttons, dropdowns and list boxes — is drawn into the page with its current value and removed as a field. Comments and layers are not form fields, and they are re-saved unchanged.",
          "A PDF with no form fields is re-saved as it is, and the result says no fillable form fields were found — so a file that only looks like a form, such as a scanned paper form, is not changed.",
          "To leave nothing selectable or editable at all, choose Flatten to images instead: every page is saved as one picture at the resolution you pick, with the answers drawn as they show. The text can then no longer be selected or searched, and the copy is larger.",
        ],
      },
      {
        id: "answers-in-other-alphabets",
        heading: "Answers in other alphabets",
        body: [
          "A text field whose answer has to be redrawn — one with no saved look, or on a form that asks readers to redraw its fields — is redrawn with the form's own font when the answer uses only Western European letters. An answer in Bengali, Chinese or Greek, for example, is drawn with a matching Noto font that is saved inside the PDF. A field whose answer no shipped font can draw, such as Arabic or Hebrew, is left as it was, still fillable, and listed by name, while the rest of the form is flattened. An answer that is already drawn, as Fill Forms draws one, is flattened as it is.",
        ],
      },
      {
        id: "after-flattening",
        heading: "After flattening",
        body: [
          `Flattening stops the answers being edited, but anyone who has the file can still open and read it. If it should only open for certain people, ${nameOf("protect-pdf")} adds a password with AES encryption. That step runs on a secure server rather than in your browser.`,
        ],
      },
    ],
    faq: [
      {
        question: "Why flatten a filled PDF form?",
        answer:
          "So the answers you send are the answers that are read. A flattened copy has no fields left for anyone to change, and its values are part of the page rather than something a viewer draws on top of it.",
      },
      {
        question: "Can I undo flattening?",
        answer:
          "Not in the flattened copy — its fields are gone. The file you picked is not changed, so keep it if you may need to edit the answers again.",
      },
      {
        question: "What if my PDF has no form fields?",
        answer:
          "Nothing is flattened: the file is re-saved as it is, and the result says no fillable form fields were found.",
      },
      {
        question: "Does my PDF leave my device?",
        answer: `No. ${nameOf("flatten-pdf")} runs entirely in your browser, and the file stays on your device from start to finish.`,
      },
      {
        question: "How large can my PDF be?",
        answer: `Up to ${ceilingMb("flatten-pdf")} MB per file.`,
      },
    ],
    published: "2026-09-27",
    updated: "2026-11-29",
  },
  {
    slug: "how-to-compare-two-pdf-files",
    title: "How to compare two PDF files",
    description:
      "Compare two PDF versions in your browser: page count, file size and every changed line, as text or an HTML redline, or overlay the pages to see where ink differs.",
    tools: ["compare-pdf", "ocr-pdf", "pdf-to-text"],
    keywords: [
      "how to compare two pdf files",
      "compare pdf",
      "pdf diff",
      "find differences between two pdfs",
      "compare pdf versions",
    ],
    intro: [
      `To compare two PDF files, open ${nameOf("compare-pdf")}, pick the two versions, and select Compare PDFs. You get their page counts, the size difference and every line of text that was added or removed, each under the page it sits on in both files, plus a text report and an HTML redline to download. It runs in your browser, so both files stay on your device.`,
      "The comparison reads the text in each PDF, line by line. That makes it good at the question most people are asking — what changed in the wording. For changes that are only visual, Overlay pages lays each page of one file over the same page of the other and marks where the ink differs.",
    ],
    steps: [
      `Open the ${nameOf("compare-pdf")} tool.`,
      "Pick two PDFs — the first is treated as the original, the second as the revised version. Both stay on your device.",
      "Select Compare PDFs.",
      "Read the summary: the page counts, the size difference and the number of changed lines.",
      "Review the lines marked removed (-) and added (+), each headed with its page in both files, with the changed words marked.",
      "Select Show changes on the pages to see both files side by side with the changes marked on the pages.",
      "Select Overlay pages to lay each page of the second file over the same page of the first, with the differences in the ink outlined and numbered.",
      "Download the comparison report, a .txt file listing only the changes with their page numbers, or Download redline (HTML) for the same changes as a web page.",
    ],
    sections: [
      {
        id: "what-counts-as-a-change",
        heading: "What counts as a change",
        body: [
          "A line of selectable text that is in one PDF and not the other. Lines only in the first PDF are listed as removed, and lines only in the second as added. Extra spaces inside a line and blank lines are ignored, so reflowed spacing does not flood the report.",
          "Because the first file is the original, the order you pick them in matters: swap them and every addition becomes a removal.",
        ],
      },
      {
        id: "scanned-pdfs",
        heading: "Comparing scanned PDFs",
        body: [
          `The list of changes reads the text already embedded in each PDF. A scanned page is a picture with no text in it, so two scans compare as having no selectable text at all. To compare their words, run each one through ${nameOf("ocr-pdf")} first — it adds a searchable text layer on a secure server — then compare the results.`,
          "Their pages can still be compared without OCR: Compare pages visually lays one scan over the other in your browser and marks where the ink differs. Two separate scans of the same paper rarely line up exactly, so expect much of the page to be marked.",
        ],
      },
      {
        id: "what-it-does-not-compare",
        heading: "What it does not compare",
        body: [
          "The list of changes compares text only. Overlay pages compares the pages in grayscale at about 150 dpi, so a colour change that keeps about the same lightness, a difference smaller than a few pixels, a form value with no saved appearance and a hidden layer do not show in either, and a small change of shade in thin lines or small text may be missed. Pages are paired by number, so one inserted page makes every later pair differ.",
          `To read one file's text on its own, ${nameOf("pdf-to-text")} extracts it as a plain .txt file.`,
        ],
      },
    ],
    faq: [
      {
        question: "Does the order of the two files matter?",
        answer:
          "Yes. The first file is treated as the original and the second as the revised version: lines only in the first are listed as removed, and lines only in the second as added.",
      },
      {
        question: "Why does it say no selectable text was found?",
        answer: `Both PDFs are most likely scans, which carry pictures of text rather than text. To compare their words, run them through ${nameOf("ocr-pdf")} first, then compare the results. To compare the pages without OCR, select Compare pages visually, which lays one over the other and marks where the ink differs.`,
      },
      {
        question: "Do my files leave my device?",
        answer: `No. ${nameOf("compare-pdf")} runs entirely in your browser, and both files stay on your device from start to finish.`,
      },
      {
        question: "How large can each PDF be?",
        answer: `Up to ${ceilingMb("compare-pdf")} MB per file.`,
      },
    ],
    published: "2026-09-27",
    updated: "2026-11-15",
  },
  {
    slug: "how-to-remove-a-password-from-a-pdf",
    title: "How to remove a password from a PDF",
    description:
      "Remove the password from a PDF you can open: type the password that works and download an unprotected copy. Runs on an auto-deleting server.",
    tools: ["unlock-pdf", "protect-pdf"],
    keywords: [
      "how to remove a password from a pdf",
      "remove password from pdf",
      "unlock pdf",
      "decrypt pdf",
      "remove pdf password",
    ],
    intro: [
      `To remove a password from a PDF, open ${nameOf("unlock-pdf")}, add the protected file, type the password that opens it, and download an unprotected copy. Anyone can then open that copy without a password.`,
      `${nameOf("unlock-pdf")} runs on a secure server rather than in your browser, because decryption uses the native qpdf engine. Your file uploads over an encrypted connection, and our server deletes the input when the job finishes. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and stored copies are erased by a daily storage rule.`,
      "It is not a password cracker. It needs the password that currently opens the file, and it cannot recover, guess or bypass a password nobody knows.",
    ],
    steps: [
      `Open the ${nameOf("unlock-pdf")} tool.`,
      "Add the password-protected PDF — it uploads over an encrypted connection to our secure server.",
      "Type the password that currently opens the file.",
      "Run the tool. Our secure server removes the encryption and deletes the input when the job finishes.",
      `Download the unlocked copy. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, so save it right away.`,
      "Open the downloaded copy to confirm it no longer asks for a password.",
    ],
    sections: [
      {
        id: "what-unlocking-does",
        heading: "What unlocking does",
        body: [
          "Unlocking decrypts the file with the password you type and writes a copy with the encryption removed. The pages themselves are not changed: it is the same document, without the lock.",
        ],
      },
      {
        id: "the-password-you-need",
        heading: "You need the password that opens it",
        body: [
          "An empty password is refused before the job starts, and a password that does not open the file ends the job without an output. Nothing is guessed or tried on your behalf.",
        ],
      },
      {
        id: "putting-the-lock-back",
        heading: "Putting a password back",
        body: [
          `If you only needed the lock off to make a change, put it back afterwards: ${nameOf("protect-pdf")} encrypts a PDF with AES so it only opens with a password, and it runs on the same kind of secure server.`,
        ],
      },
    ],
    faq: [
      {
        question: "Can I remove a password I do not know?",
        answer: `No. ${nameOf("unlock-pdf")} needs the password that currently opens the file. It does not guess, recover or bypass passwords.`,
      },
      {
        question: "Is my PDF uploaded when I unlock it?",
        answer:
          "Yes. Unlocking runs on a secure server rather than in the browser. The file travels over an encrypted connection, and our server deletes the input when the job finishes.",
      },
      {
        question: "How long is the unlocked copy available?",
        answer: `The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and stored copies are erased by a daily storage rule. Download it as soon as the job completes.`,
      },
      {
        question: "How large can my file be?",
        answer: `Up to ${ceilingMb("unlock-pdf")} MB per file.`,
      },
    ],
    published: "2026-09-27",
    updated: "2026-10-30",
  },
  {
    slug: "how-to-edit-text-in-a-pdf",
    title: "How to edit the existing text in a PDF",
    description:
      "Retype a line or a paragraph of a PDF, or find and replace words on every page, in your browser. The old words are removed from the file, not covered up.",
    tools: ["edit-pdf", "pdf-to-word", "ocr-pdf"],
    keywords: [
      "how to edit text in a pdf",
      "edit pdf text",
      "edit a paragraph in a pdf",
      "change text in pdf",
      "find and replace in pdf",
      "replace a word in a pdf",
      "fix a typo in a pdf",
    ],
    intro: [
      `To edit the text in a PDF, open ${nameOf("edit-pdf")}, add your file, choose Edit text and click the line you want to change. Retype it, press Apply & download, and the old words are removed from the page and yours are written where they stood.`,
      "To change the same word or name everywhere at once, use Find & replace (Ctrl+F): it searches the text of every page and replaces through the same edit, so the old words leave the file rather than being hidden under a box.",
      `${nameOf("edit-pdf")} runs in your browser tab, so your PDF stays on your device and there is no account to create. Files up to ${ceilingMb("edit-pdf")} MB open. Edit text changes one line at a time, or one paragraph at a time when you choose Paragraph; for rewriting a whole document, ${nameOf("pdf-to-word")} is the better tool.`,
    ],
    steps: [
      `Open the ${nameOf("edit-pdf")} tool and add your PDF. Its pages appear in your browser, and the file stays on your device.`,
      "Choose Edit text in the toolbar. The PDF's own text is outlined on the page.",
      "Click the line you want to change and retype it. To retype a paragraph, choose Paragraph above the pages, or above the toolbar on a phone, and click one with a solid outline. While you type, the editor names the font your words will be written in.",
      "To change a word everywhere, open Find & replace with Ctrl+F, type the words in Find and the new ones in Replace with, then press Replace or Replace all.",
      "Press Apply & download. The edited copy downloads with -edited before the .pdf.",
    ],
    sections: [
      {
        id: "what-edit-text-changes",
        heading: "What Edit text changes in the file",
        body: [
          "Edit text works on the text the PDF really contains. When you apply, the line or paragraph you retyped is taken out of the page's content and your words are drawn where it began, so a search or a copy of the saved file finds the new words, not the old ones. Text you did not touch stays selectable.",
          "Words that are longer than the old ones move the rest of their line along, on the page you see and in the saved file. The next column of a table stays where it is. When the line has no room, nothing moves, and the editor tells you that your words run over the ones after them, so you can shorten them before you apply. An underline that the file draws as a line of its own does not move with the words over it.",
          "Your words are set in the text's own font when that font can write every character you typed. When it cannot, the closest standard font is used instead, or a Noto font for other alphabets, and the editor tells you which one while you type, so changed text can look slightly different from its neighbours.",
          "A retyped line stays one line, so keep it close to the length of what it replaces, or retype the paragraph instead.",
        ],
      },
      {
        id: "retype-a-paragraph",
        heading: "Retyping a whole paragraph",
        body: [
          "With Edit text chosen, switch from Line to Paragraph. Paragraphs that can be retyped as a whole get a solid outline. Click one, and all of its text opens in a box as wide as the paragraph is. Your text wraps inside that width; Enter starts a new line, and Esc or a click outside the box finishes. The lines you then see on the page break where the lines of the saved file break.",
          "The lines above the first one that changes are left as they are in the file. From there on the paragraph is written anew. If its own font can't write everything you typed, all of those new lines are set in the closest standard font, or a Noto font for other alphabets. A paragraph that is only partly in such a font, or that had one line changed by itself, may not be offered whole when you open the saved file again. Its lines still are.",
          "The text below does not move. A paragraph that gets longer uses the free space under it, and the editor warns you when it runs over the text below. A paragraph that would run off the page is refused when you apply, until you make it shorter.",
          "Only plain left-aligned paragraphs in one style, one size and one colour can be retyped as a whole. A justified or centred paragraph, a list item, and a paragraph with an indented first line, a line that ends in a hyphen, a bold word or a link in it keep the dashed outlines of their lines. So does a paragraph where the editor can't be sure which lines belong to it. You retype those lines one by one.",
        ],
      },
      {
        id: "find-and-replace",
        heading: "Find and replace across every page",
        body: [
          "Find & replace searches the words of every page as they currently read, so an edit you have already made is searched as edited. Match case narrows the search to the exact capitalisation, and the arrows step to the previous or next match.",
          "Replace changes the match you are on; Replace all changes every match. Either is a normal Edit text edit, so the old words are removed from the file when you apply, and each Replace, or one Replace all, is a single step that Undo takes back.",
          "A longer replacement moves the rest of its line along. If some lines have no room for it, a note above Apply & download counts them and takes you to each one.",
        ],
      },
      {
        id: "what-it-cannot-edit",
        heading: "Scans and text it cannot edit",
        body: [
          `A scanned page is a picture of words, so Edit text has nothing to offer there, and the page says it has no editable text. Running ${nameOf("ocr-pdf")} does not change that for this tool: the recognised words are an invisible layer under the picture, and Edit text does not offer that layer, because the words you see are still part of the picture.`,
          `To rework the words of a scan, use ${nameOf("pdf-to-word")} with “${WORD_OCR_LABEL}” ticked: it recognises the text first and gives you a Word document to edit. That tool runs on a secure server rather than in your browser.`,
          "Text the editor cannot change safely, such as vertical text or text nested deep inside an embedded object, is refused with a message rather than half-changed. So is new text in a script the editor cannot draw, such as Arabic, Hebrew or Thai.",
          "Many PDFs store Bengali, Hindi and other Indian text as shapes, not as the letters you read. Retyping such a line would damage its words, so the editor says that and does not open it. Put a Whiteout box over the line and type the new words with the Text tool instead. The Text tool can't write some scripts, such as Tamil and Telugu: there, place a picture of the new words with the Image tool. The old text stays in the file under the box; the Redact tool removes it.",
        ],
      },
    ],
    faq: [
      {
        question: "Is the old text really gone, or just covered?",
        answer:
          "It is gone. When you apply, the line you edited is removed from the page's content and the new words are written in its place, so searching or copying the saved file finds only the new words. A Whiteout box is different: it only covers what is underneath, and the covered text stays in the file.",
      },
      {
        question: "Why does my edited line use a different font?",
        answer:
          "The PDF's own font is used when it can write every character you typed. Many PDFs embed only the letters they used, so a new letter can be missing from it; then the closest standard font is used instead, and the editor names it while you type. A Bengali or Hindi line that can be retyped is always redrawn in a Noto font, because its letters change shape beside each other and the PDF's font table does not say how.",
      },
      {
        question: "Can I edit the text of a scanned PDF?",
        answer: `Not with Edit text. A scan holds a picture of its words, and the text ${nameOf("ocr-pdf")} adds is an invisible layer that Edit text does not offer. To edit a scan's words, convert it with ${nameOf("pdf-to-word")} and tick “${WORD_OCR_LABEL}”, which recognises the text and hands you an editable Word document.`,
      },
      {
        question: "Can I replace a word on every page at once?",
        answer:
          "Yes. Open Find & replace with Ctrl+F, type the word and its replacement, and press Replace all. Every match on every page is replaced, the old words are removed from the file when you apply, and one Undo takes the whole replacement back.",
      },
      {
        question: "Does my PDF leave my device while I edit it?",
        answer: `No. ${nameOf("edit-pdf")} reads and writes the PDF inside your browser tab. When your words need a script outside the basic Western set, the page fetches a matching Noto font from pdf.xyz; that request asks for a font by name and carries nothing from your document.`,
      },
    ],
    published: "2026-10-29",
    updated: "2026-12-28",
  },
  {
    slug: "how-to-add-a-watermark-to-a-pdf",
    title: "How to add a watermark to a PDF",
    description:
      "Stamp CONFIDENTIAL, DRAFT or your logo on a PDF in your browser: any position or tiled, on the pages you pick, over or behind the content.",
    tools: ["watermark-pdf", "header-footer", "page-numbers"],
    keywords: [
      "how to add a watermark to a pdf",
      "watermark pdf",
      "add logo watermark to pdf",
      "confidential stamp pdf",
      "draft watermark pdf",
      "tile watermark pdf",
    ],
    intro: [
      `To add a watermark to a PDF, open ${nameOf("watermark-pdf")}, add your file, type your text or pick a PNG or JPEG picture, choose where it goes, and press Add watermark. The download is a copy of your PDF with the mark drawn on every page you chose.`,
      `By default the mark is the word CONFIDENTIAL, set diagonally in the middle of every page. The position grid moves it to any of ${STAMP_POSITIONS.length} spots, Tile across the page repeats it in rows, and Pages and layer limits it to the pages you list or puts it behind the page's content instead of over it.`,
      `The stamping runs in your browser tab, so your PDF and your picture stay on your device and no account is needed. ${nameOf("watermark-pdf")} takes PDFs of up to ${ceilingMb("watermark-pdf")} MB each, and several at once as a batch, with one watermark for them all.`,
    ],
    steps: [
      `Open the ${nameOf("watermark-pdf")} tool and drop your PDF onto the box, or browse for it. The file stays on your device.`,
      "In the Watermark section, replace CONFIDENTIAL in the Text field with your own wording, or switch the type to Image and add a PNG or JPEG.",
      `Under Appearance, set Opacity, Rotation and Max font size, and for text pick ${WATERMARK_FONTS} and a colour. A picture has Image size instead of Max font size.`,
      `Under Placement, click one of the ${STAMP_POSITIONS.length} cells, or tick Tile across the page to repeat the mark across each page.`,
      "To stamp only some pages, open Pages and layer, choose Selected pages and type a list such as 1-3, 5. Choose Behind content there to draw the mark under the page's text and pictures.",
      "Press Add watermark, then Download watermarked PDF. The copy is named after yours, with -watermarked added.",
    ],
    sections: [
      {
        id: "text-or-image",
        heading: "A text watermark or a logo",
        body: [
          `A text mark is real text drawn into each page. Western European text, accents included, is set in the font you pick (${WATERMARK_FONTS}); letters beyond that set, and many other scripts, make the page fetch a matching Noto font from pdf.xyz first, drawn in its regular weight. Right-to-left scripts are refused with a message rather than stamped with their letters reversed.`,
          "A picture mark takes a PNG or a JPEG, such as your logo. Image size sets its width as a share of the page width, and Opacity lets the page show through it, so a small logo in a bottom corner at low opacity brands every page without covering the text.",
        ],
      },
      {
        id: "position-tile-pages",
        heading: "Position, tiling and pages",
        body: [
          `The position grid has ${STAMP_POSITIONS.length} cells: the four corners, the middle of each edge, and the centre. Tile across the page repeats the mark in rows over the whole page, drawing only copies that fit whole, so a smaller size gives you more of them.`,
          "Each page is measured on its own, so in a document that mixes portrait and landscape sheets, each mark lands where it should on its page. Max font size and Image size are upper limits: on a page too small for the mark, it is drawn at the largest size that fits, and the result panel says on how many pages that happened.",
          "Selected pages takes a list such as 1-3, 5, or an open range such as 4- for page 4 to the end. The pages you leave out are not changed.",
          `For a line of text along the top or bottom edge of every page, ${nameOf("header-footer")} is made for that, and ${nameOf("page-numbers")} numbers the pages.`,
        ],
      },
      {
        id: "behind-content",
        heading: "Over or behind the content",
        body: [
          "Over content, the default, draws the mark on top of the page. Behind content draws it first, so the page's own text and pictures sit on top of it and stay fully readable.",
          "Anything opaque hides a mark drawn behind it. A scanned page is one picture covering the sheet, so a mark behind it disappears; on scans, keep Over content and lower the Opacity instead.",
        ],
      },
    ],
    faq: [
      {
        question: "Can I watermark only some pages?",
        answer:
          "Yes. Open Pages and layer, choose Selected pages, and type the pages as a list such as 1-3, 5, or 4- for page 4 to the end. Only those pages are stamped; the rest are left as they were.",
      },
      {
        question: "Can I use my logo as a watermark?",
        answer:
          "Yes. Switch the Watermark type to Image and add a PNG or JPEG. Image size sets how wide it is as a share of the page, Opacity how faint, and the position grid or Tile across the page where it goes.",
      },
      {
        question: "Can someone remove the watermark?",
        answer:
          "Not with a viewer's switch: the mark is written into the page content, not added as a comment or an optional layer. But a text mark is selectable text, and a PDF editor can delete text or a picture from a page, so treat a watermark as a label and a deterrent, not as protection.",
      },
      {
        question: "Why did my watermark come out smaller than I set?",
        answer:
          "Max font size and Image size are ceilings. On a page too small for the mark at that size, it is drawn at the largest size that fits on the part of the page a reader sees, and the result panel tells you on how many pages that happened. For a larger text mark, shorten the text.",
      },
      {
        question: "Is my PDF sent anywhere when I add a watermark?",
        answer: `No. ${nameOf("watermark-pdf")} stamps the PDF inside your browser tab, so the PDF and any picture you add stay on your device. The only thing the page may fetch is a Noto font from pdf.xyz, when your text needs one; that request carries nothing from your document.`,
      },
    ],
    published: "2026-10-29",
    updated: "2026-11-08",
  },
  {
    slug: "how-to-crop-a-pdf",
    title: "How to crop a PDF and trim its margins",
    description:
      "Trim PDF margins evenly or side by side, in points, millimetres or inches, or let Auto find the white margins for you. Runs in your browser, no account.",
    tools: ["crop-pdf", "rotate-pdf", "compress-pdf"],
    keywords: [
      "how to crop a pdf",
      "crop pdf",
      "trim pdf margins",
      "remove white margins from pdf",
      "auto crop pdf",
      "crop pdf pages",
    ],
    intro: [
      `To crop a PDF, open ${nameOf("crop-pdf")}, add your file, and set how much to trim under Crop margins: one value for all four sides, a separate value for each side, or Auto, which finds the white margins around each page's content for you. Then press Crop PDF and download the result.`,
      `You can measure in ${CROP_UNITS}, crop every page or only the pages you list, and check the result in the Crop preview before anything is cropped. ${nameOf("crop-pdf")} runs in your browser tab, so your PDF stays on your device; it takes files of up to ${ceilingMb("crop-pdf")} MB each, several at once as a batch.`,
      "Cropping hides the edges rather than deleting them: the tool shrinks each page's visible area, and the content outside it stays in the file, out of view. Selectable text stays selectable, because nothing is redrawn.",
    ],
    steps: [
      `Open the ${nameOf("crop-pdf")} tool and drag your PDF into the drop area, or click it to choose the file. It stays on your device.`,
      `In the Crop margins section, choose Uniform for one All sides slider, or Per side for separate Top, Right, Bottom and Left sliders, and pick ${CROP_UNITS} as the unit. You can drag a slider or type a value in the box beside it.`,
      "For automatic margins, choose Auto and press Find white margins. The tool says how many pages it found content on and names any blank page, which it leaves uncropped.",
      "In the Pages section, keep All pages, choose Odd pages or Even pages, or choose Selected pages and type a list such as 2-4, 7.",
      "Check the Crop preview, which draws each page under a dashed box, with Previous page and Next page to step through them; in Uniform and Per side you can drag the box's edges to set the margins by eye. Then press Crop PDF and Download cropped PDF.",
    ],
    sections: [
      {
        id: "manual-margins",
        heading: "Set the margins yourself",
        body: [
          `Uniform trims the same amount from every edge with one All sides slider. Per side gives Top, Right, Bottom and Left their own sliders, so you can take a footer strip off the bottom and leave the other three edges alone. The unit buttons switch between ${CROP_UNITS}; a value you type is read in the unit you chose.`,
          `Margins are measured on the page as your viewer shows it, so Top always trims the edge you see at the top, even on a page that is stored turned and only displayed upright. No page may end up narrower or shorter than ${MIN_CROP_DIMENSION} points: margins that would do that stop the run, and the message names the first page that failed.`,
        ],
      },
      {
        id: "auto-crop",
        heading: "Let Auto find the white margins",
        body: [
          `Auto renders each page in your browser at a low resolution, finds the area that holds anything darker than near-white, such as text, lines, images or a scanner's grey edge, and proposes margins that keep it with ${AUTO_CROP_PAD_PT} points of white on every side. A page with nothing on it is named and left uncropped.`,
          "With content on more than one page you choose between Each page its own box and Same box on every page. Same box on every page uses, for each edge, the smallest margin any page needs, so no page loses content. In Auto, the Crop preview shows the page itself under the proposed box, with Previous page and Next page to check each one.",
          "A scan with a grey or speckled background has no white to find, so Auto may crop little or nothing there. Set the margins yourself instead.",
        ],
      },
      {
        id: "what-cropping-keeps",
        heading: "What cropping keeps",
        body: [
          `The page content itself is not changed: the crop box, the region a PDF viewer shows, gets smaller, and whatever sits outside it is still in the file. That makes cropping a poor way to hide private information; for that, use a redaction tool. It also means the file does not reliably get smaller, so use ${nameOf("compress-pdf")} when size is the goal.`,
          `Margins are measured from the page's current visible area, so cropping an already-cropped file trims further. If a page is on its side, turn it upright with ${nameOf("rotate-pdf")} first, so the edges you see are the edges you name.`,
        ],
      },
    ],
    faq: [
      {
        question: "Can I crop each side of a PDF by a different amount?",
        answer:
          "Yes. Under Crop margins, switch from Uniform to Per side and four sliders appear: Top, Right, Bottom and Left. Setting only Bottom, for instance, removes a footer strip and leaves the other edges alone.",
      },
      {
        question: "Can it remove white margins automatically?",
        answer: `Yes. Choose Auto and press Find white margins. Each page is checked for content, and the proposed crop keeps it with ${AUTO_CROP_PAD_PT} points of white around it; a blank page is named and left uncropped. Check each page in the preview before you press Crop PDF.`,
      },
      {
        question: "Can I set the margins in millimetres or inches?",
        answer: `Yes. Pick ${CROP_UNITS} beside the sliders. Each slider shows its value in that unit as you drag, and the box beside it takes a typed value in the same unit.`,
      },
      {
        question: "Does cropping delete the content outside the margins?",
        answer:
          "No. Cropping shrinks each page's visible area; the content outside it stays in the file, out of view. Nothing on the page is redrawn, so selectable text stays selectable.",
      },
      {
        question: "Why is the Crop PDF button greyed out?",
        answer:
          "It stays off while every slider sits at 0, because there is nothing to crop, and in Auto until Find white margins has found content on at least one page. A Pages list that is empty, backwards or past the last page is rejected with a message.",
      },
    ],
    published: "2026-10-29",
    updated: "2026-11-22",
  },
  {
    slug: "how-to-convert-pdf-to-excel",
    title: "How to convert a PDF to Excel",
    description:
      "Export a PDF's text to an Excel XLSX sheet, one row per line with each value in its column and amounts as numbers. A secure server deletes your PDF after.",
    tools: ["pdf-to-excel", "extract-tables", "ocr-pdf"],
    keywords: [
      "how to convert pdf to excel",
      "pdf to excel",
      "pdf to xlsx",
      "pdf to spreadsheet",
      "export pdf to excel",
    ],
    intro: [
      `To convert a PDF to Excel, open ${nameOf("pdf-to-excel")}, add your PDF, press Export XLSX, and download the workbook. Each line of the PDF's text becomes a row of a sheet named “${XLSX_SHEET_NAME}”, split into cells at ${XLSX_CELL_BREAK_PHRASE}, and each value lands in the column it sits in on the page.`,
      `It is layout placement, not table detection. When you want only the tables out of a page, each on its own, ${nameOf("extract-tables")} is the tool built for that.`,
      `${nameOf("pdf-to-excel")} runs on a secure server, not in your browser: your PDF, up to ${ceilingMb("pdf-to-excel")} MB, travels over an encrypted connection, and our server deletes it when the job finishes. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and a daily storage rule erases the stored workbook.`,
    ],
    steps: [
      `Open the ${nameOf("pdf-to-excel")} tool.`,
      `Add your PDF by dragging it onto the box or clicking browse. Files up to ${ceilingMb("pdf-to-excel")} MB are accepted.`,
      "Press Export XLSX. Your PDF uploads over an encrypted connection, and the button follows the job until the workbook is back in the page.",
      `When “Your XLSX file is ready.” appears, press Download. The link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, so save the workbook right away.`,
      "Open the sheet and tidy it: delete rows that came from page headers and footers, and check dates and codes that stayed text.",
    ],
    sections: [
      {
        id: "how-rows-and-columns-work",
        heading: "How each line becomes a row",
        body: [
          `Every non-empty line of the PDF's text becomes one row, and a line breaks into cells at ${XLSX_CELL_BREAK_PHRASE}; a single space or a comma never starts a new cell. Rows that line up are treated as one table, so a blank cell stays blank and the values after it stay under their own headings. ${XLSX_MERGE_CAVEAT}`,
          `By default, pages follow one another in the one sheet with no blank row between them, so page headers, footers and page numbers printed as text end up among the data rows; tick ${SHEET_PER_PAGE_LABEL} before you export to give each page a sheet of its own, named ${pageSheetName(1)}, ${pageSheetName(2)} and so on. Ruling lines and cell borders are ignored, merged cells are not rebuilt, and fonts, colours and images are not carried over.`,
        ],
      },
      {
        id: "numbers-stay-numbers",
        heading: "Amounts arrive as numbers",
        body: [
          `An amount or a percentage written like ${XLSX_AMOUNTS} is stored as a number, so SUM adds a column up without converting anything, and the comma inside an amount never splits it. So is an amount in Indian lakh grouping such as ${SHEET_LAKH_EXAMPLE} and an accounting negative such as ${SHEET_NEGATIVE_EXAMPLES[0]} or ${SHEET_NEGATIVE_EXAMPLES[1]}. ${SHEET_DATE_RULE}. A date written as ${XLSX_TEXT_EXAMPLE}, which reads differently from country to country, a European-style 1.250,00, a bare bracketed number such as ${SHEET_NOTE_MARK_EXAMPLE} and a code with leading zeros stay text, so convert those columns before you calculate with them.`,
        ],
      },
      {
        id: "scans-and-tables",
        heading: "Scanned PDFs and table-only exports",
        body: [
          `A scanned page holds a picture of its words, so on its own it has no text to export. Tick “${WORD_OCR_LABEL}” before you press Export XLSX and pick the languages printed on the page: our server recognises the words first and places them into cells in the same job. Without it, a fully scanned PDF is refused, and if only some pages are scans, the export succeeds and the result says which pages had no text. ${nameOf("ocr-pdf")}, listed beside it, is for when you want a searchable PDF instead of a workbook.`,
          `${nameOf("extract-tables")} looks for tables by where the words sit, keeps only the regions that read as a grid of values, and hands back a CSV per table plus one workbook with a sheet for each. Choose it when you want the tables alone, without the headings and paragraphs around them.`,
        ],
      },
    ],
    faq: [
      {
        question: "Will my table's rows and columns line up in Excel?",
        answer: `Usually, when the rows line up on the page: each value goes in the column it sits in, so a blank cell stays blank. A cell whose text wraps onto a second printed line gives you two rows, and two columns printed only one space apart stay in a single cell. ${XLSX_MERGE_CAVEAT}`,
      },
      {
        question: "Will SUM work on the numbers?",
        answer: `For amounts and percentages written like ${XLSX_AMOUNTS}, yes: each is stored as a number, and so is an amount in Indian lakh grouping such as ${SHEET_LAKH_EXAMPLE} and an accounting negative such as ${SHEET_NEGATIVE_EXAMPLES[0]} or ${SHEET_NEGATIVE_EXAMPLES[1]}. ${SHEET_DATE_RULE}. A date written as ${XLSX_TEXT_EXAMPLE}, which reads differently from country to country, European-style 1.250,00, a bare bracketed number such as ${SHEET_NOTE_MARK_EXAMPLE} and codes with leading zeros stay text.`,
      },
      {
        question: "Can I convert a scanned PDF to Excel?",
        answer: `Yes. Tick “${WORD_OCR_LABEL}” and pick the languages printed on the page: our server runs OCR first and converts the result in the same job. A wrong language does not fail, it gives plausible-looking gibberish, so choose every language on the page, and check the figures.`,
      },
      {
        question: "Does PDF to Excel upload my file?",
        answer: `Yes. The text is read by a native program a browser cannot run, so your PDF is uploaded over an encrypted connection to a secure server, which deletes it when the job finishes. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and a daily storage rule erases the stored workbook.`,
      },
      {
        question: "How large can my PDF be?",
        answer: `Up to ${ceilingMb("pdf-to-excel")} MB, one PDF per run.`,
      },
    ],
    published: "2026-10-29",
    updated: "2026-12-22",
  },
  {
    slug: "how-to-convert-pdf-to-powerpoint",
    title: "How to convert a PDF to PowerPoint",
    description:
      "Turn each PDF page into a slide in a .pptx file, with pictures where the page shows them, text in text boxes and web links kept. Runs on an auto-deleting server.",
    tools: ["pdf-to-powerpoint", "powerpoint-to-pdf", "ocr-pdf"],
    keywords: [
      "how to convert pdf to powerpoint",
      "pdf to powerpoint",
      "pdf to pptx",
      "pdf to slides",
      "turn a pdf into a presentation",
    ],
    intro: [
      `To convert a PDF to PowerPoint, open ${nameOf("pdf-to-powerpoint")}, add your PDF, press Export PPTX, and download the .pptx file. Each page becomes one slide, in page order, and the slides take the size and shape most of the pages share.`,
      "On each slide, a photo or screenshot from the page sits where the page shows it, as a picture of its own. Selectable text becomes text boxes at their places, in its size, weight and colour, set in a font matched to the PDF's. Many plain boxes, lines and circles become PowerPoint shapes you can recolour and move, and a background of one colour becomes the slide's own. Curves, gradients, shadows, logos, dashed lines and very detailed drawing stay pictures, and so can a box that overlaps them. The words on a box are a text box of their own: select both to move them together. Everything is stacked in the order the page paints it.",
      `${nameOf("pdf-to-powerpoint")} runs on a secure server rather than in your browser. Your PDF, up to ${ceilingMb("pdf-to-powerpoint")} MB, travels over an encrypted connection, and our server deletes it when the job finishes. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes.`,
    ],
    steps: [
      `Open the ${nameOf("pdf-to-powerpoint")} tool.`,
      `Drop a PDF on the box, or browse for it. Files up to ${ceilingMb("pdf-to-powerpoint")} MB are accepted, Remove takes back a wrong pick, and two or more PDFs open a batch list.`,
      "Press Export PPTX. Your PDF uploads over an encrypted connection to our secure server, and the button follows the job while the slides are assembled.",
      `When “Your PPTX file is ready.” appears, press Download. The link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, so save the file right away.`,
      "Open the .pptx and check it against the PDF, which is the reference for fonts and drawing.",
    ],
    sections: [
      {
        id: "what-each-slide-holds",
        heading: "What each slide holds",
        body: [
          "Pictures arrive as separate pictures where the page shows them, cut to the shape the page shows them through. A paragraph becomes one text box that wraps where the page does, when its lines clearly belong together. Other lines, such as most list items and table cells, have a text box each, and a page set in two columns keeps its columns apart.",
          `${RIGHT_TO_LEFT_SLIDES} ${RIGHT_TO_LEFT_SLIDES_LIMITS}`,
          "Fonts are matched, not copied. A font that comes with Windows or Office keeps its name; others become a close standard font by style, so a line can run a little longer or shorter than on the page. Many plain boxes, lines and circles are PowerPoint shapes, and a background of one colour is the slide's own; other drawing is pictures. Links to web pages and email addresses stay links; links from one page of the PDF to another do not come across.",
          "A page whose drawing is too intricate to stack in order becomes one picture of the page, with its text in invisible text boxes over it: you can select and search that text, but not see or restyle it.",
        ],
      },
      {
        id: "scanned-pages",
        heading: "Scanned pages",
        body: [
          `A scanned page holds a picture of its words, so its slide carries the page as a picture and those words are not text. Tick “${WORD_OCR_LABEL}” before you press Export PPTX and pick the languages printed on the page: our server recognises the words first and converts the result in the same job, so its slides also carry the recognised words, in invisible text boxes over each picture. The note beside the download names any pages that had no selectable text. ${nameOf("ocr-pdf")}, listed beside it, is for when you want a searchable PDF instead of a deck.`,
        ],
      },
      {
        id: "what-has-been-checked",
        heading: "What has been checked",
        body: [
          "Decks made by this tool's export code were opened read-only by PowerPoint for Windows and saved back to PDF, and every page matched its source closely. On 26 December 2026 PowerPoint also recoloured and moved boxes and changed a background in one test deck. Other editing, and opening a downloaded file with a double-click, have not been tested, so keep the PDF beside you as the reference while you work on the deck.",
          `Going the other way, ${nameOf("powerpoint-to-pdf")} turns a .pptx, .ppt, .odp, .ppsx, .pps, .potx or .pot into a PDF, one slide per page, on the same kind of secure server.`,
        ],
      },
    ],
    faq: [
      {
        question: "Will the slides look like my PDF?",
        answer:
          "Closely, in layout and pictures: each picture sits where the page shows it, and text is in text boxes at their places. Fonts are matched rather than copied, so a line can come out a little wider or narrower, and curves, gradients, shadows and logos arrive as pictures rather than shapes.",
      },
      {
        question: "What happens to a scanned PDF?",
        answer: `It is converted, as pictures: each scanned page lands on its slide as a picture, and its words are not text. Tick “${WORD_OCR_LABEL}” to have the recognised words in invisible text boxes over each picture, in the same job; choose every language printed on the page, since OCR in the wrong language gives plausible-looking gibberish rather than an error.`,
      },
      {
        // INVERTED 2026-12-23: was "Why is a paragraph split into separate
        // text boxes?", answered "a wrapped paragraph arrives as one box per
        // line".
        question: "Can some paragraphs still arrive line by line?",
        answer:
          "Yes. A paragraph is put in one text box only when its lines share a left edge, a size and an even spacing, look wrapped because the next word did not fit, and read as sentences. A paragraph cut short by the end of a column, one with words struck through, centred text, and text outside the Latin, Greek and Cyrillic alphabets can keep one text box per line.",
      },
      {
        question: "Does the conversion upload my PDF?",
        answer: `Yes. Your PDF is uploaded over an encrypted connection to a secure server, which deletes it when the job finishes. The .pptx can be fetched for ${DEFAULT_RETENTION.outputTtlMinutes} minutes; after that the link no longer works, and a daily storage rule erases the stored copy.`,
      },
      {
        question: "Can I convert a password-protected PDF?",
        answer: `Yes, if you know its password. Add the PDF on its own and type the password in the ${PDF_OPEN_PASSWORD_LABEL} field that appears; the presentation has no password. If the field does not appear, remove the password with ${nameOf("unlock-pdf")} first, then convert the unlocked copy.`,
      },
    ],
    published: "2026-10-29",
    updated: "2026-12-28",
  },
  {
    slug: "how-to-convert-word-to-pdf",
    title: "How to convert a Word document to PDF",
    description:
      "Convert a .docx, .doc, .odt or .rtf file to PDF with LibreOffice on a secure server that deletes it after the job. Excel and PowerPoint files convert the same way.",
    tools: ["word-to-pdf", "excel-to-pdf", "powerpoint-to-pdf"],
    keywords: [
      "how to convert word to pdf",
      "word to pdf",
      "docx to pdf",
      "doc to pdf",
      "odt to pdf",
      "rtf to pdf",
      "save word as pdf",
      "excel to pdf",
      "powerpoint to pdf",
    ],
    intro: [
      `To convert a Word document to PDF, open ${nameOf("word-to-pdf")}, add your .docx, .doc, .odt or .rtf file, press Convert to PDF, and download the result. The PDF is named after your file, and its typed text stays text you can search, select and copy.`,
      "The pages are laid out by LibreOffice, not by Microsoft Word, following the page size, margins, headers and footers set in the document. A font our server lacks is replaced by a stand-in, which can move a line or page break, so check the pages before you send them.",
      `${nameOf("word-to-pdf")} runs on a secure server. Your document, up to ${ceilingMb("word-to-pdf")} MB, travels over an encrypted connection and is deleted when the job ends; the download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes. Spreadsheets and presentations go through ${nameOf("excel-to-pdf")} and ${nameOf("powerpoint-to-pdf")} the same way.`,
    ],
    steps: [
      `Open the ${nameOf("word-to-pdf")} tool.`,
      "Drag your .docx, .doc, .odt or .rtf onto the box that says “Add your document, or browse”, or click it to choose the file. Remove swaps it for another.",
      "Press Convert to PDF. The document uploads over an encrypted connection, and the button follows the job while LibreOffice converts it.",
      `When “Your PDF is ready.” appears, press Download. The link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, so save the PDF before you close the tab.`,
      "Open the PDF and look for moved page breaks, a changed font or a shifted image before you send it.",
    ],
    sections: [
      {
        id: "how-it-is-laid-out",
        heading: "How the PDF is laid out",
        body: [
          "LibreOffice reads Word's formats, but it is not Microsoft Word, so differences tend to show in fonts and floating objects. A font the document names that our server does not have is replaced by a substitute whose letter widths may differ, which can push the last lines of a page onto the next; text boxes and wrapped images may land slightly elsewhere.",
          "Documents built with styles, tables and pictures set in line with text give it the least to reinterpret. If something drifted, fix it in the Word file, for example by setting a floating image in line with text, and convert again.",
        ],
      },
      {
        id: "links-bookmarks-and-tags",
        heading: "Links, bookmarks and tagged PDFs",
        body: [
          "Headings made with Word's heading styles become the PDF's bookmarks. Links on text in Word's Hyperlink style stay clickable, except a link to the top of the document, so link to a heading instead. Word applies that style when you make a link. A .docx can lose its links if it came from another program or the link text's formatting was cleared, so click one in the PDF to check. A link on a drawn shape is lost. From a presentation, links to web pages work and each slide becomes a bookmark. A link to a slide picked by name works too, unless it points to a hidden slide or past one. Words linked to an action such as First Slide, Last Slide, Next Slide or Previous Slide do nothing.",
          `${nameOf("word-to-pdf")} also has a ${WORD_PDF_TYPE_LABEL} list. Leave it on Standard PDF unless you were asked for something else. Tagged PDF marks which text is a heading, a paragraph or a link, for screen readers. PDF/A-2b is for archives that ask for PDF/A, and is tagged too. The file declares PDF/A-2b, but no validator is run on it.`,
        ],
      },
      {
        id: "excel-and-powerpoint",
        heading: "Excel and PowerPoint files",
        body: [
          `${nameOf("excel-to-pdf")} takes an Excel workbook, a CSV file or an OpenDocument spreadsheet and has LibreOffice print it to PDF. There is no sheet picker. If columns split across pages, tick ${FIT_COLUMNS_TO_WIDTH_LABEL} for an .xlsx, or tick ${ONE_PAGE_PER_SHEET_LABEL} to make each sheet a single page sized to fit.`,
          `${nameOf("powerpoint-to-pdf")} takes a .pptx, .ppt, .odp, .ppsx, .pps, .potx or .pot and writes one slide per page. Tick Include speaker notes to add a notes page for each slide after all the slides, or Include hidden slides to print the slides marked hidden.`,
        ],
      },
      {
        id: "files-and-limits",
        heading: "Accepted files and limits",
        body: [
          `${nameOf("word-to-pdf")} accepts Word's .docx and the older .doc format, OpenDocument text (.odt) and Rich Text Format (.rtf), one document per conversion, up to ${ceilingMb("word-to-pdf")} MB. Other formats, such as .pages or .docm, are turned away rather than guessed at, and so is an .odt or .rtf whose contents are something else.`,
          "A file that needs a password to open cannot be converted, because the page has no password field. Remove the password in Word, save a copy, and convert the copy.",
        ],
      },
    ],
    faq: [
      {
        question: "Why do the page breaks differ from what Word shows me?",
        answer:
          "Because LibreOffice, not Microsoft Word, decides where each line and page ends. If the document names a font our server does not have, a substitute is used, and a slightly wider one can push lines onto the next page. Typed text stays selectable either way.",
      },
      {
        question: "Does Word to PDF upload my document?",
        answer: `Yes. Your file is uploaded over an encrypted connection to a secure server, which deletes it once the conversion job is finished. The PDF's download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and a daily storage rule erases the stored copy.`,
      },
      {
        question: "Which file types can I convert?",
        answer: `${nameOf("word-to-pdf")} takes .docx, .doc, .odt and .rtf. ${nameOf("excel-to-pdf")} takes .xlsx, .xls, .csv and .ods, and ${nameOf("powerpoint-to-pdf")} takes .pptx, .ppt, .odp, .ppsx, .pps, .potx and .pot.`,
      },
      {
        question: "How big can the document be?",
        answer: `Up to ${ceilingMb("word-to-pdf")} MB, one document per conversion. Add two or more and they convert in turn, as a batch.`,
      },
      {
        question: "Can I convert a password-protected Word file?",
        answer:
          "No. The page passes no password to LibreOffice, so a file that needs one to open fails with an error. Clear the password in Word, save a copy, and convert that.",
      },
    ],
    published: "2026-10-29",
    updated: "2026-12-23",
  },
  {
    slug: "how-to-ocr-a-pdf-in-other-languages",
    title: `How to OCR a PDF in ${OCR_EXAMPLES.slice(0, 3).map(describeOcrLanguage).join(", ")} and more`,
    description: `OCR a scanned PDF in any of ${OCR_LANGUAGES.length} languages, including ${OCR_EXAMPLE_NAMES}, up to ${MAX_OCR_LANGUAGES} per job. Get a searchable PDF, text, or a Word file.`,
    tools: ["ocr-pdf", "pdf-to-word"],
    keywords: [
      "ocr pdf in other languages",
      "bengali ocr pdf",
      "hindi ocr pdf",
      "arabic ocr pdf",
      "tamil ocr",
      "multilingual ocr",
      "ocr non english pdf",
    ],
    intro: [
      `To OCR a PDF in a language other than English, open ${nameOf("ocr-pdf")}, select every language printed on the page under Languages, add your scan, and press Recognize text. ${OCR_LANGUAGES.length} languages are offered, including ${OCR_EXAMPLE_NAMES}, and one job can combine up to ${MAX_OCR_LANGUAGES}.`,
      `Choosing the language is the step that decides the result. ${OCR_START_SENTENCE}, and a page read in the wrong language does not fail: the engine returns fluent-looking nonsense in the alphabet it was given, with no error.`,
      `${nameOf("ocr-pdf")} runs on a secure server. Your scan, up to ${ceilingMb("ocr-pdf")} MB, travels over an encrypted connection and is deleted when the job finishes, and the download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes.`,
    ],
    steps: [
      `Open the ${nameOf("ocr-pdf")} tool.`,
      `Under Languages, select every language the document uses, up to ${MAX_OCR_LANGUAGES}. The languages are listed by region, and “Find a language” takes a language's English name or its own. ${OCR_START_SENTENCE}; deselect any the page does not use.`,
      `Under Output, choose ${ocrModeLabel("searchable-pdf")}, ${ocrModeLabel("text")} for a .txt file, or ${ocrModeLabel("both")}.`,
      "Drop a PDF, JPG or PNG into the Add a scan to OCR area and press Recognize text. Add two or more files at once and they open as a batch, every file read in the same languages, one job after another. Each file uploads over an encrypted connection only after you press the button.",
      `Download the result. The link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, so save it right away.`,
      "Search the PDF or read the text to check it. If it looks like gibberish, change the language selection and run the job again.",
    ],
    sections: [
      {
        id: "the-language-list",
        heading: "The languages on offer",
        body: [
          `The menu offers ${OCR_LANGUAGES.length} languages: ${OCR_LANGUAGE_NAMES}. The job API accepts only languages on this list and refuses any other rather than guessing.`,
          `If our server ever lacks the pack for a language you selected, the job stops before recognition starts and the error names that language, rather than blaming your file.`,
        ],
      },
      {
        id: "mixed-languages",
        heading: "Documents in more than one language",
        body: [
          `A form printed in ${describeOcrLanguage("ben")} with English headings, or a ${describeOcrLanguage("hin")} letter with an English address block, needs every language on the page selected. Up to ${MAX_OCR_LANGUAGES} can be combined in one job; to swap one out at the limit, deselect a language first.`,
          "Select only the languages that are really there: each one you add is more recognition work for the job.",
        ],
      },
      {
        id: "straight-to-word",
        heading: "Straight to an editable Word document",
        body: [
          `${nameOf("pdf-to-word")} can run the OCR in the same job: tick “${WORD_OCR_LABEL}”, pick the languages, and our server recognises the scan first and converts the result into a DOCX. Its picker offers ${PDF_TO_WORD_OCR_LANGUAGE_CODES.length} of the ${OCR_LANGUAGES.length} languages.`,
          `${RTL_OCR_NAMES} are not offered for ${nameOf("pdf-to-word")}'s OCR: written right to left, their recognised words come out of the conversion out of order. ${nameOf("ocr-pdf")} reads them in order, so for those languages use ${nameOf("ocr-pdf")} and take its searchable PDF or its text.`,
        ],
      },
    ],
    faq: [
      {
        question: "Which languages can the OCR read?",
        answer: `${OCR_LANGUAGES.length}: ${OCR_LANGUAGE_NAMES}. Up to ${MAX_OCR_LANGUAGES} can be combined in one job.`,
      },
      {
        question: "Why does my OCR result look like gibberish?",
        answer: `Usually the selected language does not match the page. ${describeOcrLanguage("ben")} read as English, for example, comes back as Latin letters that look plausible and mean nothing, with no error. Select the language the page is printed in and run the job again; a blurry, skewed, speckled or sideways scan causes the same symptom.`,
      },
      {
        question: `Can I OCR ${listOr(RTL_OCR_LANGUAGES.map(describeOcrLanguage))}?`,
        answer: `Yes, with ${nameOf("ocr-pdf")}, which reads them in order in its searchable PDF and its text. ${RTL_OCR_NAMES} are not offered for ${nameOf("pdf-to-word")}'s OCR, because their recognised words come out of that conversion out of order.`,
      },
      {
        question: "Can I turn a scan straight into an editable Word document?",
        answer: `Yes, for ${PDF_TO_WORD_OCR_LANGUAGE_CODES.length} of the ${OCR_LANGUAGES.length} languages. In ${nameOf("pdf-to-word")}, tick “${WORD_OCR_LABEL}” and pick the languages; our server recognises the text first and converts the result in the same job.`,
      },
      {
        question: "Is my scan uploaded?",
        answer: `Yes. Recognition needs a native OCR engine, so your file is uploaded over an encrypted connection to a secure server, which deletes the input when the job finishes. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and a daily storage rule erases the stored result.`,
      },
    ],
    published: "2026-10-29",
    updated: "2026-12-23",
  },
  {
    slug: "how-to-convert-a-webpage-to-pdf",
    title: "How to save a web page as a PDF",
    description:
      "Paste a public link and get the page as a PDF with selectable text, rendered by Chromium on a secure server. Choose page size, margins or one long page.",
    tools: ["webpage-to-pdf", "html-to-pdf"],
    keywords: [
      "how to convert a webpage to pdf",
      "webpage to pdf",
      "url to pdf",
      "save web page as pdf",
      "website to pdf",
    ],
    intro: [
      `To save a web page as a PDF, open ${nameOf("webpage-to-pdf")}, paste the page's full address, choose a page layout if you want one, and press Render PDF. A copy of Chromium, the engine behind Chrome and Edge, loads the page, lets its scripts run, and prints it to a PDF whose text you can search and copy.`,
      `The page is fetched by pdf.xyz's secure server, not by your browser. The job carries only the address you typed, sent over an encrypted connection, and the site sees a signed-out visitor with none of your cookies, so members-only pages and paywalls come out as a stranger would see them.`,
      `For an HTML file on your computer rather than a live address, ${nameOf("html-to-pdf")} renders it with the same engine and the same layout options. Either way, the download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes.`,
    ],
    steps: [
      `Open the ${nameOf("webpage-to-pdf")} tool.`,
      "Select everything in the address field, which starts with https://, and paste the full link from your browser's address bar over it. Only http and https links are accepted. For several pages, paste the list instead, one address on each line.",
      HTML_LAYOUT_STEP.body,
      WEBPAGE_CAPTURE_SENTENCE,
      "Press Render PDF. The address is uploaded to our secure server over an encrypted connection, and Chromium opens and prints the page.",
      `When “Your PDF is ready.” appears, press Download. The link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, so save the PDF right away.`,
    ],
    sections: [
      {
        id: "page-layout",
        heading: "Page size, margins, screen width and one long page",
        body: [
          htmlLayoutAnswer("site"),
          "One long page suits a long article or a receipt you want to scroll through without page breaks; a screen width suits a site whose print layout hides things you want: for a webpage, untick “Use the site's print styles” as well, and it lays the page out as on that screen and scales it to fit the paper. While that box is ticked, a site whose print styles set a text size, a width or a paper size prints them at the paper's width.",
        ],
      },
      {
        id: "what-gets-printed",
        heading: "What ends up in the PDF",
        body: [
          `${WEBPAGE_STAMP_SENTENCE} ${WEBPAGE_OUTLINE_SENTENCE} Backgrounds are printed. ${WEBPAGE_PRINT_STYLES_SENTENCE} Words a site draws as a picture or on a canvas stay pictures.`,
          `Its scripts run within a fixed budget of time. ${WEBPAGE_SCROLL_SENTENCE} Ads shown to a new visitor can appear too, though ticking ${WEBPAGE_CAPTURE_LABELS.hideAds} leaves out common ones, and so can cookie notices and pop-ups, though ticking ${WEBPAGE_CAPTURE_LABELS.hideOverlays} removes the common ones.`,
        ],
      },
      {
        id: "several-pages",
        heading: "Saving several web pages in one PDF",
        body: [ADDRESS_LIST_PAGE_SENTENCE, ADDRESS_LIST_FAILURE_SENTENCE],
      },
      {
        id: "html-files",
        heading: "Converting an HTML file instead",
        body: [
          `${nameOf("html-to-pdf")} takes an .html or .htm file, or pasted HTML code, instead of an address. Drag the file onto the drop zone or paste the code, set the same Page layout options, and press Render PDF; the PDF is named after your file. Choose “As the page sets it” under Page size and a CSS @page rule in your file decides the paper.`,
        ],
      },
    ],
    faq: [
      {
        question: "Can I convert a members-only or paywalled page?",
        answer:
          "No. Our server receives only the address, never your cookies, so a members-only or paywalled page comes out as the screen a signed-out stranger gets, or as an error. For those, open the page yourself and use your browser's Print dialog with Save as PDF.",
      },
      {
        question: "Can I choose the page size, margins or orientation?",
        answer: htmlLayoutAnswer("site"),
      },
      {
        question: "Can I hide cookie notices, pop-ups or ads?",
        answer: WEBPAGE_OVERLAY_ANSWER,
      },
      {
        question: "Is the text in the PDF selectable?",
        answer:
          "Yes. It is a printed PDF, not a screenshot, so words can be selected, copied and found with Ctrl+F. Words a site draws as a picture or on a canvas stay pictures.",
      },
      {
        question: "Why was my address refused?",
        answer: `It must begin with http:// or https://. Addresses on your own computer or a private network, such as ${listOr(PRIVATE_ADDRESS_EXAMPLES)}, are refused, and while rendering our server fetches only public addresses, so a link that leads into a private network ends with an error instead of a PDF.`,
      },
      {
        question: "How do I convert an HTML file on my computer?",
        answer: `Use ${nameOf("html-to-pdf")}: drop one .html or .htm file or paste the code, choose the layout, and press Render PDF. It runs on the same secure server, which deletes your file when the job finishes.`,
      },
    ],
    published: "2026-10-29",
    updated: "2026-12-28",
  },
  {
    slug: "how-to-extract-images-from-a-pdf",
    title: "How to extract images from a PDF",
    description:
      "Save the pictures embedded in a PDF at their original resolution: JPEGs byte for byte, scans and other images as PNGs, right in your browser.",
    tools: ["extract-images", "pdf-to-jpg", "pdf-to-png"],
    keywords: [
      "how to extract images from a pdf",
      "extract images from pdf",
      "save pictures from pdf",
      "get images out of a pdf",
      "pdf image extractor",
    ],
    intro: [
      `To extract the images from a PDF, open ${nameOf("extract-images")}, add your file, and press Extract images. Each picture embedded in the PDF comes back as its own file at its stored resolution, with no page, text or margin around it. When more than one is found, you can download them one at a time or all together as a ZIP.`,
      "The tool reads the PDF's image objects directly instead of photographing the page. JPEG images are written out byte for byte, so nothing is compressed a second time, and raw RGB, grayscale and black-and-white images are rebuilt as lossless PNGs at their native size. Scans stored as JPEG 2000 or as fax-style black and white are decoded and saved as PNGs too.",
      `It runs in your browser, so your PDF stays on your device and no account is needed. Files up to ${ceilingMb("extract-images")} MB are accepted.`,
    ],
    steps: [
      `Open the ${nameOf("extract-images")} tool and drop your PDF where it says Drop your PDF here, or click browse. It stays on your device.`,
      "Press Extract images. The button reads Scanning for images… while each page's images are read in your browser.",
      "Review the grid: each preview shows the image's width, height and format, and a skipped box lists any images that could not be extracted, with the reason.",
      "When more than one image was found, press Download ZIP for all of them in one archive, or use a preview's own button for a single image; with only one, press Download image.",
    ],
    sections: [
      {
        id: "what-comes-out",
        heading: "What you get for each image",
        body: [
          "JPEG images, CMYK JPEGs included, are saved as .jpg files exactly as the PDF stored them. RGB and grayscale images, black-and-white images and palette images over RGB or gray become lossless PNGs at native size. JPEG 2000 pictures, the fax formats scanners use for black-and-white pages (CCITT and JBIG2) and CMYK pixel images are decoded and saved as PNGs as well; the first of these also downloads a decoder from our site, so it needs a connection. A picture reused on several pages is saved once, and each file's name gives its page and its order on that page, so the files list in page order.",
          "When a PDF stores transparency as a mask beside a picture, that mask becomes the PNG's transparency, so a cut-out logo comes out cut out. A JPEG cannot carry a mask, so a masked JPEG comes out on a solid background.",
        ],
      },
      {
        id: "skipped-images",
        heading: "Images it skips",
        body: [
          "Some kinds of image are not recovered yet, among them spot-colour and Lab images stored as plain pixels, stencil masks (some scanners store a black-and-white page that way) and images written inline in a page's drawing instructions. Each is counted under its reason in the skipped list rather than guessed at.",
          "An image that cannot be decoded is skipped too. A damaged scan can still decode, though, with part of the picture wrong or missing and often no warning, so look at each page of a scan that matters.",
          `Images used as fill patterns or inside annotations are not scanned. When a picture is skipped, or when you need the whole page as an image, ${nameOf("pdf-to-jpg")} and ${nameOf("pdf-to-png")} render pages instead.`,
        ],
      },
      {
        id: "quality",
        heading: "Quality and what the page did to the picture",
        body: [
          "JPEGs keep the PDF's own bytes, and RGB, grayscale and black-and-white images keep their exact pixels. A few images change on the way, and the results name each one under a caveat: CMYK and other print colours are converted to RGB, a JPEG 2000 image in calibrated colour (CalRGB or CalGray) is converted to plain RGB or gray, a JPEG 2000 image with more than 8 bits per channel is saved at 8, and one too large for your browser is saved smaller.",
          "If the author shrank a photo before making the PDF, that smaller version is all the file has. The page's drawing instructions are not applied either: an image the page crops, rotates or flips is saved whole, in the orientation it was stored, and a colour profile the PDF assigns is not written into the saved file.",
        ],
      },
    ],
    faq: [
      {
        question: "Will the extracted images keep their original quality?",
        answer:
          "In most cases, yes. JPEGs are copied byte for byte, and RGB, grayscale and black-and-white images become lossless PNGs at native size. CMYK and other print colours are converted to RGB, and some JPEG 2000 images have their colours converted or are saved at 8 bits per channel or at a smaller size; the results name each image this happened to. If the author shrank an image before making the PDF, that smaller version is all the file holds.",
      },
      {
        question:
          "What is the difference between Extract Images and PDF to JPG?",
        answer: `${nameOf("extract-images")} saves the pictures embedded in the PDF as they were stored, with no page around them. ${nameOf("pdf-to-jpg")} and ${nameOf("pdf-to-png")} render whole pages, text and all, as images.`,
      },
      {
        question: "Why were no images found?",
        answer:
          "The pages may hold only text and vector drawings, which are not images. Images used as fill patterns or inside annotations are not scanned, and images written inline in a page's drawing instructions are listed as skipped.",
      },
      {
        question: "Does my PDF leave my device?",
        answer: `No. The file is read and the images are rebuilt in your browser, and when there is more than one, the ZIP is assembled there too. The whole PDF is held in your browser's memory while you work, which is why a file over ${ceilingMb("extract-images")} MB is turned away.`,
      },
      {
        question: "Can I extract images from a password-protected PDF?",
        answer: `With its owner password, yes. A PDF that needs a password to open is refused with an Owner password field under the message, and its owner password opens it here, in your browser, as does the password that opens it when its author allows copying its content; ${nameOf("unlock-pdf")} can remove the password instead, on a secure server. A PDF that opens without a password but whose author restricted it opens here when its author allows copying its content, and its images are read in your browser; if the author withholds that, the owner password, typed in the same field, lifts it.`,
      },
    ],
    published: "2026-10-29",
    updated: "2026-12-23",
  },
  {
    slug: "how-to-reorder-pages-in-a-pdf",
    title: "How to reorder pages in a PDF",
    description:
      "Drag PDF pages into a new order, turn, copy or delete them, and add blank pages, right in your browser. Undo any step. No account needed.",
    tools: ["organize-pages", "edit-pdf", "rotate-pdf"],
    keywords: [
      "how to reorder pages in a pdf",
      "rearrange pdf pages",
      "reorder pdf pages",
      "move pages in a pdf",
      "change page order in pdf",
    ],
    intro: [
      `To reorder the pages of a PDF, open ${nameOf("organize-pages")}, add your file, and drag the page tiles into the order you want. Press Apply & export, then Download organized PDF.`,
      "Every page appears as a thumbnail tile on a board. Besides dragging, each tile has buttons to move it one place, turn it a quarter turn clockwise, duplicate it, delete it, or insert a blank page before or after it. Above the board, Reverse flips the whole order and Reset brings back the order the file arrived with.",
      `It runs in your browser tab, so your PDF stays on your device; files up to ${ceilingMb("organize-pages")} MB open, and Undo walks back up to ${MAX_HISTORY} edits. If you are already editing the file in ${nameOf("edit-pdf")}, its page list can reorder pages too.`,
    ],
    steps: [
      `Open the ${nameOf("organize-pages")} tool and drop your PDF onto the box, or click it to choose the file. It stays on your device.`,
      "Drag a tile to its new place, or use its arrow buttons to move it one place at a time.",
      "Use the buttons on a tile to turn it, duplicate it, delete it, or insert a blank page before or after it. Reverse flips the whole order.",
      "Each tile shows its new position and its original page number, so check what moved. Undo and Redo step through your edits.",
      "Press Apply & export, then Download organized PDF. The copy is named after yours, with -organized added.",
    ],
    sections: [
      {
        id: "the-board",
        heading: "Working on the page board",
        body: [
          "Each tile carries two numbers: a corner badge for its new position and a label for its original page, so you can see at a glance what moved. By keyboard, focus a tile's handle, press Enter or Space to grab it, move it with the arrow keys, Home or End, and press Enter or Space again to drop it.",
          "An inserted blank page shows as a plain white tile labelled Blank page and takes the size and orientation of the page beside it, which is handy when the next chapter should start on a right-hand page in two-sided printing. The delete button is disabled on the last page left from your PDF, since the export needs at least one.",
        ],
      },
      {
        id: "what-the-export-keeps",
        heading: "What the reordered file keeps",
        body: [
          `Each page is copied across, not re-rendered, so its content is untouched and selectable text stays selectable. ${pageToolKeeps("subset", { inPlaceWhenOnlyTurned: true })}`,
        ],
      },
      {
        id: "in-the-editor",
        heading: "Reordering pages while you edit",
        body: [
          `${nameOf("edit-pdf")} has a page list of its own: beside the pages on a wide screen, or under Pages on a smaller one. Each thumbnail can be turned a quarter, followed by a new blank page, or deleted, and dragged or moved with its arrows into a new order. What you placed on a page moves with it, and each change can be undone.`,
          `When the only problem is pages on their side, ${nameOf("rotate-pdf")} turns the pages you pick, or the whole document, without touching the order.`,
        ],
      },
    ],
    faq: [
      {
        question: "Does reordering pages send my PDF to a server?",
        answer:
          "No. The reordered copy is assembled inside your browser tab, so the document stays on your device. Closing the tab before downloading discards the edit.",
      },
      {
        question: "Can I add a blank page between two pages?",
        answer:
          "Yes. Use Insert blank page before or Insert blank page after on the tile next to where it should go. The blank page takes that page's size and orientation.",
      },
      {
        question: "How do I reverse the page order?",
        answer:
          "Press Reverse above the board. It flips the whole order in one step, which suits a stack a scanner read last page first; Undo takes it back.",
      },
      {
        question: "Does the reordered PDF keep its bookmarks and form fields?",
        answer: pageToolKeepsAnswer("subset", { inPlaceWhenOnlyTurned: true }),
      },
      {
        question: "Can I reorder pages in the PDF editor?",
        answer: `Yes. In ${nameOf("edit-pdf")}, drag a thumbnail in the page list, or use its arrows, to move a page; anything you placed on that page moves with it.`,
      },
    ],
    published: "2026-10-29",
    updated: "2026-12-06",
  },
  {
    slug: "how-to-scan-documents-to-pdf-with-your-phone",
    title: "How to scan documents to PDF with your phone camera",
    description:
      "Photograph paper pages with your phone's camera and save them as one PDF, straightened and with the paper made white. Made in your browser, no app needed.",
    tools: ["scan-to-pdf", "ocr-pdf", "jpg-to-pdf"],
    keywords: [
      "how to scan documents to pdf with phone",
      "scan to pdf",
      "phone camera to pdf",
      "scan paper to pdf without an app",
      "pdf scanner online",
      "turn photos of pages into a pdf",
    ],
    intro: [
      `To scan paper to a PDF with your phone, open ${nameOf("scan-to-pdf")} in your phone's browser and press Take photo. Your phone's camera opens; photograph the first page, then press the button again for each page after it. Choose a clean-up, press Create PDF, and download one PDF with a page for every photo.`,
      `There is no app to install. On a phone the button asks the browser for a photo the same way a page asks for any file, and your phone's own camera takes it. On a computer with a webcam it shows a live camera view instead, and each press of Capture page adds a page; without a camera it offers the file picker, so you can also use photos you took earlier. Everything after that happens in your browser tab, so your photos stay on your device.`,
      `The clean-up is what makes a photo look like a scan: ${SCAN_DOCUMENT} turns a dim, grey photo of paper into white paper with dark text, and ${SCAN_BW} reduces it to pure black and white for the smallest file.`,
    ],
    steps: [
      `Open the ${nameOf("scan-to-pdf")} tool on your phone and press Take photo. Lay the page flat in good light, on a darker surface if you can, and keep all four corners in the picture.`,
      "Press Take photo of the next page for each page after the first. To use photos you already have, drop JPG, PNG, WebP, GIF or BMP files where it says Drop photos here, or click browse.",
      "Check the Pages list. Each photo is a page with a preview; use its buttons to rotate it a quarter turn, move it up or down, or remove it.",
      `If a page leans or the table shows around it, press ${CORNERS_LABEL} on that page, drag the four handles onto the corners of the paper and press ${CORNERS_APPLY_LABEL}.`,
      `Under Clean-up choose ${SCAN_CLEANUPS}, and under Page size choose ${SCAN_SIZES}. The previews change to match.`,
      "Press Create PDF, then Download PDF. The file is named scan- followed by today's date.",
    ],
    sections: [
      {
        id: "good-photos",
        heading: "Taking photos that scan well",
        body: [
          "Lay the page on a flat surface, hold the phone straight above it, and let the page fill most of the frame with all four corners in it. A darker table under white paper helps the tool find the page's edges. Daylight from a window works well; stand so your own shadow does not fall across the paper.",
          "Phones record which way up each photo was taken, and the tool uses that to turn every page upright. Some apps drop that note when they save or share a picture, so if a preview still shows a page on its side, press its rotate button until it reads the right way up.",
        ],
      },
      {
        id: "crop-and-straighten",
        heading: "Crop and straighten a page",
        body: [
          `Press ${CORNERS_LABEL} on a page to open its photo with a handle on each corner. When the photo clearly shows a whole light page on a darker surface, the handles start on the page's corners; check each one, because it is a suggestion, and the edge of a hard shadow can be taken for the edge of the page. When it does not, they start at the edges of the photo and you drag them in. A corner outside the photo cannot be set, so take that photo again from further back. With a keyboard, Tab to a handle and use the arrow keys, holding Shift for bigger steps.`,
          `Press ${CORNERS_APPLY_LABEL} and the part inside the handles becomes the whole page: the table is gone, and edges that leaned are straight. ${CORNERS_WHOLE_LABEL} takes the crop off again. It works on a flat sheet; it does not flatten a curled or folded one. The page's proportions are worked out for a phone's main camera, so use that lens, not the wide one or the zoom, and stay close to straight above.`,
        ],
      },
      {
        id: "clean-up",
        heading: `${SCAN_ORIGINAL}, ${SCAN_DOCUMENT} or ${SCAN_BW}`,
        body: [
          `${SCAN_ORIGINAL} keeps the photo's colours, which suits a page with a coloured stamp, a photo or highlighter you need to see. ${SCAN_DOCUMENT} is the starting choice: it makes the page grayscale, lifts the shaded parts and stretches the contrast, so off-white paper and paper in a light shadow become white and faint print becomes dark, while keeping the grey tones of a pencil note or a signature.`,
          `${SCAN_BW} turns every pixel pure black or pure white and gives the smallest file, which makes it the best choice for typed text. Each pixel is compared with the brightness of the area around it rather than with one fixed level, so a shadow across one corner of the paper still reads as paper instead of turning black.`,
          `The Clean-up choice sets every page. Each page in the Pages list also has its own Clean-up list, so a page with a coloured stamp can stay ${SCAN_ORIGINAL} among pages of typed text; pressing a Clean-up choice again sets every page once more.`,
        ],
      },
      {
        id: "page-size",
        heading: "Page size and sharpness",
        body: [
          `On ${SCAN_FIXED_SIZES} each photo is scaled to fill the space inside the margin, centred, with its proportions kept. Margin starts at ${SCAN_NO_MARGIN}, so the photo reaches the edge of the page; ${SCAN_SOME_MARGIN} leaves white space around it. Orientation starts at ${SCAN_AUTO}, which turns the page landscape for a wide photo; ${SCAN_FIXED_TURNS} makes every page the same. ${SCAN_FIT} gives each page the photo's own shape instead, with the margin around it.`,
          `Each photo is scaled so its long side is at most ${SCAN_LONG_SIDE} pixels before it is saved. That is sharp enough to read and print a full page, and it keeps a many-page scan small enough to send by email. Photos up to ${ceilingMb("scan-to-pdf")} MB each are accepted.`,
        ],
      },
      {
        id: "other-tools",
        heading: "When another tool is the better fit",
        body: [
          `The pages of the PDF are pictures, so their text cannot be searched or copied. To add a searchable text layer, run the finished PDF through ${nameOf("ocr-pdf")}; unlike this tool, it runs on pdf.xyz's secure server.`,
          `If you are turning ordinary photos into a PDF rather than scanning paper, such as holiday pictures or screenshots, ${nameOf("jpg-to-pdf")} keeps them as they are, where this tool cleans up the light so each photo looks like a scanned page.`,
        ],
      },
    ],
    faq: [
      {
        question: "Do I need to install a scanner app?",
        answer:
          "No. The tool runs in your phone's web browser. Take photo opens the phone's own camera, and the PDF is made in the browser tab, so there is nothing to install and no account to make.",
      },
      {
        question: "Are my photos sent to a server?",
        answer:
          "No. The photos are read, cleaned up and saved into the PDF inside your browser tab, and the download is made on your device. The page itself loads from pdf.xyz, but the pictures you take or pick are not sent to us.",
      },
      {
        question:
          "Does it straighten the page or crop the edges automatically?",
        answer: `It suggests the corners, and you apply them. Press ${CORNERS_LABEL} on a page: when the photo clearly shows a whole light page on a darker surface the handles start on its corners, and otherwise at the edges of the photo. Nothing is cropped until you press ${CORNERS_APPLY_LABEL}.`,
      },
      {
        question: "Can I search or copy the text in the scanned PDF?",
        answer: `Not on its own, because each page is a picture. ${nameOf("ocr-pdf")} adds a searchable, selectable text layer; it runs on pdf.xyz's secure server rather than in your browser.`,
      },
      {
        question: "Which photos can I add?",
        answer: `JPG, PNG, WebP, GIF and BMP photos, up to ${ceilingMb("scan-to-pdf")} MB each. Another kind of image, such as HEIC or TIFF, is turned away with a note to choose JPG, PNG, WebP, GIF or BMP photos.`,
      },
    ],
    published: "2026-10-30",
    updated: "2026-12-28",
  },
  {
    slug: "how-to-edit-pdf-metadata",
    title: "How to edit PDF metadata (title, author, keywords)",
    description:
      "See and change a PDF's title, author, subject, keywords and dates, or remove them all, XMP included, right in your browser. No account needed.",
    tools: ["edit-pdf-metadata", "redact-pdf", "unlock-pdf"],
    keywords: [
      "how to edit pdf metadata",
      "change pdf title",
      "change pdf author",
      "remove metadata from pdf",
      "pdf properties editor",
      "add keywords to pdf",
    ],
    intro: [
      `To edit a PDF's metadata, open ${nameOf("edit-pdf-metadata")}, add your file, and type over the values it shows: ${METADATA_TEXT_NAMES}, plus the ${METADATA_DATE_NAMES} dates. Press Save metadata and download the copy. To strip all of it before you share a file, choose Remove all metadata instead.`,
      "Metadata is the document information a PDF carries beside its pages. Many readers show the title in the window or tab instead of the file name, search tools index it, and anyone who opens the file's properties can read the author, which is often your name, filled in by the app that made the file.",
      `It runs in your browser, so your PDF stays on your device. It takes files of up to ${ceilingMb("edit-pdf-metadata")} MB each, several at once as a batch, and the pages themselves are not changed.`,
    ],
    steps: [
      `Open the ${nameOf("edit-pdf-metadata")} tool and drop your PDF where it says Drop your PDF here, or click browse. It stays on your device.`,
      "Wait for the Document properties fields to fill in with what the file holds now. A field that reads Not set has no value.",
      `Type over any field, or empty it to remove that entry. ${METADATA_DATE_NAMES} take a date and time in your device's time zone.`,
      "Under Other fields, check the extra entries the file holds, such as Company. Change a name or a value, press Remove beside one to drop it, or press Add a field to add your own.",
      "To remove everything instead, switch What to do from Edit values to Remove all metadata.",
      "Press Save metadata, or Remove metadata when removing. Check the values read back from the saved copy, then press Download PDF; the copy's name ends in -metadata.",
    ],
    sections: [
      {
        id: "the-fields",
        heading: "What each field is for",
        body: [
          "Title is what many readers show in place of the file name, and the line a search engine may use for the file. Author names the person or company behind it. Subject is a one-line summary, and Keywords are words a desktop search or a document library can find the file by; separate them with commas.",
          "Creator is the app the document was made in, such as a word processor, and Producer is the program that wrote the PDF. Created and Modified are the dates the file states for itself. A scanned or converted file often carries the date it was converted rather than the date of the document, and you can correct either one.",
        ],
      },
      {
        id: "xmp",
        heading: "The second copy, XMP",
        body: [
          "Many PDFs keep the same information twice: once in the document information entries and again in an XMP packet, a block of XML that Acrobat and other readers prefer when it is there. A tool that changed only the first copy would leave those readers showing the old title.",
          "So when a file has XMP, a note beside Document properties says so, and saving replaces the packet with a fresh one holding the same values as the fields. A PDF/A or PDF/UA identification in the old packet is carried over, so an archive file still declares itself one; anything else the old packet held is not kept. A file with no XMP packet does not get one.",
        ],
      },
      {
        id: "remove-all",
        heading: "What Remove all metadata takes out, and what it leaves",
        body: [
          `Remove all metadata deletes the ${METADATA_TEXT_NAMES} entries, both dates, any other fields such as Company, and the XMP packet, along with each page's own XMP packet, the private data apps such as Illustrator and Office keep on pages (PieceInfo), and any earlier copy of those entries an earlier save left in the file. Every page is kept as it was.`,
          `It does not touch what is on the pages, or the comments, form fields, bookmarks, attached files and the metadata inside embedded images. If the private details are in the text or pictures on a page, use ${nameOf("redact-pdf")} to remove them from the page itself.`,
        ],
      },
      {
        id: "limits",
        heading: "Files it cannot change",
        body: [
          `An encrypted PDF cannot be opened here, even one that only limits printing or copying. ${nameOf("unlock-pdf")} can remove the encryption with a password you know; it runs on a secure server, not in your browser.`,
          "A PDF carrying a digital signature can be edited, but the copy is a changed file, so the signature in it will no longer verify. Keep the signed original if the signature matters.",
        ],
      },
    ],
    faq: [
      {
        question: "How do I change the title of a PDF?",
        answer:
          "Open the file, type the new title into the Title field, press Save metadata and download the copy. The file name is a separate thing: rename the downloaded file in your folder if you want that changed too.",
      },
      {
        question: "Why does my PDF reader still show the old title?",
        answer:
          "Make sure you opened the downloaded copy, not the original. Some readers show the file name rather than the title unless the PDF asks them to, and a reader may remember what it showed last time. When the file had XMP metadata, the copy's XMP holds the new title too.",
      },
      {
        question: "How do I remove my name from a PDF before sharing it?",
        answer:
          "Empty the Author field and save, or choose Remove all metadata to clear every entry at once. A name typed on the pages themselves is not metadata; it stays until you remove it from the page.",
      },
      {
        question: "Is my PDF sent to a server to change its metadata?",
        answer:
          "No. The file is opened, changed and saved in your browser tab. The page loads from pdf.xyz, but the PDF you pick is not sent to us.",
      },
      {
        question: "Can I type a title in any language?",
        answer:
          "Yes. The values are stored as Unicode, so Bengali, Chinese, Arabic or any other script is saved exactly as typed and read back by other PDF readers.",
      },
    ],
    published: "2026-10-30",
    updated: "2026-11-29",
  },
  {
    slug: "how-to-resize-pdf-pages",
    title: "How to resize PDF pages to A4 or Letter",
    description: `Change a PDF's pages to ${RESIZE_A4}, ${RESIZE_LETTER}, ${labelOf(RESIZE_SIZES, "a3")}, ${labelOf(RESIZE_SIZES, "tabloid")} or a custom size, scaling the content to fit or changing only the canvas. Runs in your browser.`,
    tools: ["resize-pdf", "crop-pdf", "n-up-pdf"],
    keywords: [
      "how to resize pdf pages",
      "resize pdf to a4",
      "convert letter pdf to a4",
      "change pdf page size",
      "scale pdf to fit a4",
      "a4 to letter pdf",
    ],
    intro: [
      `To resize the pages of a PDF, open ${nameOf("resize-pdf")}, add your file, and pick the new page size: ${RESIZE_SIZE_NAMES}, or a custom width and height. Choose ${RESIZE_FIT} so nothing is cut off, press Resize PDF, and download the copy.`,
      `The usual reason is paper. A document laid out on ${RESIZE_LETTER} has to print on ${RESIZE_A4} in most of the world, or the other way round, and a printer left to sort it out may cut the edges off or shrink the page by its own rules. Resizing the file settles the size once, for every printer and reader.`,
      `It runs in your browser, so your PDF stays on your device. It takes files of up to ${ceilingMb("resize-pdf")} MB each, several at once as a batch.`,
    ],
    steps: [
      `Open the ${nameOf("resize-pdf")} tool and drop your PDF where it says Drop your PDF here, or click browse. It stays on your device.`,
      `Under New page size, pick ${RESIZE_SIZE_NAMES}, or pick Custom and type a Width and Height in ${RESIZE_UNITS}.`,
      `Under Orientation, keep ${RESIZE_MATCH} so each page stays portrait or landscape as it was, or choose ${RESIZE_FIXED_ORIENTATIONS} for every page.`,
      `Under How to resize, choose ${RESIZE_FIT} or ${RESIZE_CANVAS}.`,
      "Under Pages, keep All pages, or choose Selected pages and type a list such as 1-3, 5, or press the pages on the thumbnails below the box, each labelled with its size.",
      "Press Resize PDF, then Download resized PDF. The copy is named after yours, with -resized added.",
    ],
    sections: [
      {
        id: "two-ways",
        heading: "Scale the content, or change only the canvas",
        body: [
          `${RESIZE_FIT} gives each page the new size and scales what is on it, up or down, to fit inside, centred and with its proportions kept, so nothing is cut off and nothing is stretched. When the old and new shapes differ, a blank band appears at two opposite edges.`,
          `${RESIZE_CANVAS} keeps the content at the size it was and moves the page edges around it, centred. A bigger size adds blank margin, which leaves room for binding, hole punching or notes. A smaller size hides whatever falls outside the new edges; it is hidden, not deleted, much as ${nameOf("crop-pdf")} hides it.`,
        ],
      },
      {
        id: "letter-and-a4",
        heading: `${RESIZE_LETTER} to ${RESIZE_A4}, and back`,
        body: [
          `${RESIZE_A4} is a little narrower and taller than ${RESIZE_LETTER}. Scaled to fit, a ${RESIZE_LETTER} page shrinks slightly to the new width and gains a thin blank band at the top and bottom; an ${RESIZE_A4} page made ${RESIZE_LETTER} shrinks to the new height and gains bands at the left and right. Either way every line stays on the page.`,
          `A page that a reader shows turned, such as one rotated in ${nameOf("rotate-pdf")}, gets the new size the way it is shown, so a landscape page becomes a landscape ${RESIZE_A4} page with ${RESIZE_MATCH}. A custom size can be anything from ${RESIZE_MIN_IN} to ${RESIZE_MAX_IN} inches on each side.`,
        ],
      },
      {
        id: "what-it-keeps",
        heading: "What resizing keeps",
        body: [
          `Text stays text and images are not re-compressed: the page's own drawing is kept and only drawn at a different size, so nothing turns blurry. With ${RESIZE_FIT}, links, comments and form fields move and scale with the content, so they stay on the words they belong to.`,
          `If what you want is a smaller file rather than a smaller page, use ${nameOf("compress-pdf")}. To fit several pages onto one sheet of paper, use ${nameOf("n-up-pdf")}; to trim white margins off the pages, use ${nameOf("crop-pdf")}.`,
        ],
      },
    ],
    faq: [
      {
        question: "How do I change a PDF from Letter to A4?",
        answer: `Open the file, pick ${RESIZE_A4} under New page size, keep ${RESIZE_MATCH} and ${RESIZE_FIT}, and press Resize PDF. The content shrinks slightly to fit the narrower page, so nothing is cut off when it prints.`,
      },
      {
        question: "Will resizing cut off the edges of my pages?",
        answer: `Not with ${RESIZE_FIT}: the content is scaled to fit inside the new page. With ${RESIZE_CANVAS} and a smaller size, what falls outside the new edges is hidden, though it is still in the file.`,
      },
      {
        question: "Will the text get blurry?",
        answer:
          "No. Text and drawings stay sharp and images are not re-encoded; the page is only drawn at a different size, the way a printer's fit-to-page setting does it. Scaling a page down does make small text smaller.",
      },
      {
        question: "Can I resize only some pages?",
        answer:
          "Yes. Under Pages choose Selected pages and type the pages, such as 2, 4-6. The pages you leave out keep their size, so the copy can mix sizes.",
      },
      {
        question: "Is my PDF sent to a server to resize it?",
        answer:
          "No. The pages are resized in your browser tab and the copy is saved on your device; the PDF is not sent to pdf.xyz.",
      },
    ],
    published: "2026-10-30",
    updated: "2026-12-06",
  },
  {
    slug: "how-to-print-multiple-pages-per-sheet",
    title: `How to print multiple pages per sheet (${upName(2)}, ${upName(4)})`,
    description: `Put up to ${N_UP_COUNTS.at(-1)} PDF pages on each sheet, ${labelOf(N_UP_SHEETS, "a4")}, ${labelOf(N_UP_SHEETS, "letter")}, ${labelOf(N_UP_SHEETS, "a3")} or another size, in the order you pick, with margins and borders. Runs in your browser.`,
    tools: ["n-up-pdf", "booklet-pdf", "organize-pages"],
    keywords: [
      "how to print multiple pages per sheet",
      "multiple pages per sheet pdf",
      "2 pages per sheet pdf",
      "4 pages per sheet",
      "n-up pdf",
      "print slides as handouts",
    ],
    intro: [
      `To put several pages of a PDF on one sheet, open ${nameOf("n-up-pdf")}, add your file, and choose ${N_UP_COUNT_NAMES} per sheet. Press Create sheets and download a new PDF whose every page holds that many of the original pages, shrunk to fit.`,
      "It does what a print dialog's pages-per-sheet setting does, but saves the result as a file. You can check it on screen before printing, send it to someone else to print, or print it on a printer whose settings you cannot find; print it at one page per sheet, since the pages are already laid out.",
      `It runs in your browser, so your PDF stays on your device. It takes files of up to ${ceilingMb("n-up-pdf")} MB each, several at once as a batch.`,
    ],
    steps: [
      `Open the ${nameOf("n-up-pdf")} tool and drop your PDF where it says Drop your PDF here, or click browse. It stays on your device.`,
      `Under Pages per sheet, choose ${N_UP_COUNT_NAMES} per sheet. Beside the heading, the tool shows how many sheets that makes.`,
      `Under Sheet size choose ${N_UP_SHEET_NAMES}, and under Orientation keep ${N_UP_AUTO} or choose ${N_UP_FIXED_ORIENTATIONS}.`,
      `Under Order choose ${N_UP_ORDER_NAMES}, and under Margin choose ${N_UP_MARGIN_NAMES}. Tick Draw a thin border around each page for an outline you can cut along, and tick ${N_UP_RTL_LABEL} for a document read from right to left.`,
      `Press Create sheets, then Download PDF. The copy is named after yours, with the count added, such as -${upName(4)}.`,
    ],
    sections: [
      {
        id: "layout",
        heading: "How the pages are laid out",
        body: [
          `${N_UP_AUTO} picks portrait or landscape, whichever draws the most common page shape largest, so a landscape cover does not turn a portrait document's sheets: two portrait pages sit side by side on a landscape sheet, and four fill a portrait sheet in a grid. Each page is scaled to fit its place with its proportions kept, so a landscape page among portrait ones is simply drawn smaller. ${labelOf(N_UP_SHEETS, "source")} makes each sheet the size of your first page, turned the way Orientation says; one ${labelOf(N_UP_SHEETS, "a3")} sheet holds four ${labelOf(N_UP_SHEETS, "a4")} pages at their full size.`,
          `${N_UP_ACROSS} fills each row from left to right and then moves down, the way you read. ${N_UP_DOWN} fills each column from top to bottom and then moves right, like newspaper columns. With ${N_UP_RTL_LABEL} ticked, both run from the right instead, so page two sits to the left of page one. When the last sheet is not full, its remaining places are left empty. The margin keeps the same space at the sheet's edges and between pages, and the border is a ${N_UP_BORDER_PT}-point line.`,
        ],
      },
      {
        id: "what-the-sheets-keep",
        heading: "What the sheets keep",
        body: [
          "Each page is placed as a drawing, not a picture, so text stays sharp and selectable however far you zoom in. What shrinks is the printed size: at the higher counts, body text becomes small, so print a test sheet before a long run.",
          "Filled form fields and stamps show on the sheets as they look, but links and form fields stop being clickable or editable there. The title, author, subject, keywords and document language come across, and each bookmark opens the sheet its page landed on, at that page's place. Keep the original for anything that has to stay interactive.",
        ],
      },
      {
        id: "related-jobs",
        heading: "When another tool is the better fit",
        body: [
          `Pages go onto the sheets in their own order. For a booklet you fold and staple, use ${nameOf("booklet-pdf")} instead: it puts the pages two to a side in the order that reads correctly once the sheets are printed on both sides and folded. To change the order first, such as moving a cover page or dropping blank pages, use ${nameOf("organize-pages")} and then make the sheets.`,
          `For a PowerPoint deck you still have as a .pptx, .ppt or .odp, ${nameOf("powerpoint-to-pdf")} makes the handout as it converts, and its ${HANDOUT_LINED_COUNT} to a sheet has ruled lines beside each slide.`,
          `To print one page per sheet on different paper, such as a ${RESIZE_LETTER} document on ${RESIZE_A4}, use ${nameOf("resize-pdf")} instead.`,
        ],
      },
    ],
    faq: [
      {
        question: "How do I print two pages on one sheet of paper?",
        answer: `Choose ${N_UP_COUNTS[0]} per sheet, keep Orientation on ${N_UP_AUTO}, and press Create sheets. Two portrait pages land side by side on a landscape sheet. Download the PDF and print it at one page per sheet.`,
      },
      {
        question: "Is the text still sharp and searchable?",
        answer:
          "Yes. Each page is placed as a scaled-down drawing, not turned into an image, so text stays selectable and sharp when you zoom in. Only its printed size changes.",
      },
      {
        question: "Do links and form fields still work on the sheets?",
        answer:
          "They show as they looked, but they stop being interactive: a link on a sheet does not open and a field cannot be edited. Keep the original file for anything that has to stay clickable.",
      },
      {
        question: "Can it make a folded booklet?",
        answer: `Not this tool: it fills the sheets in the pages' own order, ${N_UP_ACROSS.toLowerCase()} or ${N_UP_DOWN.toLowerCase()}. ${nameOf("booklet-pdf")} makes the booklet: it puts the pages in folding order, two side by side on each side of a sheet, adds blank pages to reach a multiple of 4, and turns the backs for a printer that flips on the long edge.`,
      },
      {
        question: "Is my PDF sent to a server?",
        answer:
          "No. The sheets are made in your browser tab and saved on your device; the PDF is not sent to pdf.xyz.",
      },
    ],
    published: "2026-10-30",
    updated: "2026-12-27",
  },
  {
    slug: "how-to-add-bates-numbers-to-a-pdf",
    title: "How to add Bates numbers to a PDF",
    description: `Stamp Bates numbers such as ${batesAt(1)} on every page of a PDF: pick a prefix and a digit count, and carry on from the last batch. Runs in your browser.`,
    tools: ["page-numbers", "merge-pdf"],
    keywords: [
      "how to add bates numbers to a pdf",
      "bates numbering pdf",
      "bates stamp pdf",
      "add bates numbers online",
      "legal page numbering pdf",
      "zero padded page numbers pdf",
    ],
    intro: [
      `To add Bates numbers to a PDF, open ${nameOf("page-numbers")}, add your file, and choose ${BATES_STYLE} under Format. Type a prefix, pick how many digits the number has, and press Add page numbers. Every page gets the prefix and a number padded with zeros, starting from ${batesAt(1)}.`,
      "Bates numbering is how legal, insurance and audit work labels pages: every page in a set of documents gets its own reference, and the references never repeat. Because the number always has the same count of digits, the references sort in order and anyone can point to one page by quoting it.",
      `It runs in your browser, so your PDF stays on your device. It takes files of up to ${ceilingMb("page-numbers")} MB each.`,
    ],
    steps: [
      `Open the ${nameOf("page-numbers")} tool and drop your PDF where it says Drop your PDF here, or click browse. It stays on your device.`,
      `Under Format, choose ${BATES_STYLE} in place of ${PAGES_STYLE}.`,
      `Type a Prefix, such as ${BATES_PREFIX}, and set Digits to how long the number should be, from 1 to ${BATES_MAX_DIGITS}. The preview beside the Format heading shows the first page's label.`,
      "Under Placement, pick where the number goes, and set First number to the number the first page should carry.",
      "Press Add page numbers, then Download numbered PDF. The copy is named after yours, with -numbered added.",
    ],
    sections: [
      {
        id: "prefix-and-digits",
        heading: "The prefix and the digits",
        body: [
          `The prefix is printed exactly as you type it, before the number, so it can be a case name, a client code or a party's initials, with a dash or a space to separate it. Leave it empty for a bare number. Digits sets how wide the number is: with ${DEFAULT_BATES_DIGITS} digits, the first page reads ${batesAt(1)} and page 250 reads ${batesAt(250)}.`,
          `A number that grows past the width is printed in full, never cut short, so choose enough digits for the whole set at the start. The number is drawn on the page as real text in the font you pick, so it can be searched for and copied in any PDF reader.`,
        ],
      },
      {
        id: "several-files",
        heading: "Numbering a set of several files",
        body: [
          `Add all the files to ${nameOf("page-numbers")} at once and choose ${BATES_STYLE}. One sequence then runs through every file, in the order of the list. Drag a row, or press its move buttons, to change the order. Each row shows the first and last number that file will get, so you can check them before you press Number.`,
          "A file that is locked or cannot be read takes no numbers. The page names it before you run, and the next file carries on without a gap, so take that file out or unlock it first if it belongs in the set. If a file fails during the run, the other files keep the numbers you saw and the page says which numbers are in no file. Retry failed tries that file again with the same numbers.",
          `When the run ends, the page shows the next number in the sequence, and Number more files starts your next set there. To hand over one PDF rather than several, combine the files with ${nameOf("merge-pdf")} before you number them.`,
        ],
      },
      {
        id: "every-page",
        heading: "Making sure no page is skipped",
        body: [
          "A Bates number usually goes on every page, the cover and the blank pages included. So keep Start on page at 1, and under Pages, font and color, leave Leave the cover unnumbered unticked and Skip last pages at zero: both of those leave pages without a number.",
          "The number is drawn on top of what is already on the page. If a footer or a page number already sits in that spot, choose another position under Placement or a larger Margin, and check the preview of the downloaded copy before you send it.",
        ],
      },
    ],
    faq: [
      {
        question: "What is a Bates number?",
        answer: `A unique reference printed on every page of a document set, made of a prefix and a number with a fixed count of digits, such as ${batesAt(1)}. Lawyers and auditors use it to refer to a single page without ambiguity.`,
      },
      {
        question: "Can I continue numbering from a previous batch?",
        answer: `Yes. Set First number to the number after the last one you used. If the last batch ended on ${batesAt(250)}, set First number to 251 and the first page reads ${batesAt(251)}.`,
      },
      {
        question: "Can I Bates number several PDFs in one go?",
        answer: `Yes. Add them together and choose ${BATES_STYLE}: if the first file has three pages it gets ${batesAt(1)} to ${batesAt(3)}, and the second starts at ${batesAt(4)}. Each file comes back as its own PDF.`,
      },
      {
        question: "Can I write my own Bates template?",
        answer: `Yes. With ${PAGES_STYLE} chosen, type into the Custom format field: {n:${DEFAULT_BATES_DIGITS}} prints the number padded to ${DEFAULT_BATES_DIGITS} digits, so ${BATES_PREFIX}{n:${DEFAULT_BATES_DIGITS}} gives the same labels as the ${BATES_STYLE} style, and you can add your own text around it.`,
      },
      {
        question: "Is my PDF sent to a server?",
        answer:
          "No. The numbers are drawn in your browser tab and the copy is saved on your device; the PDF is not sent to pdf.xyz.",
      },
    ],
    published: "2026-10-30",
    updated: "2026-12-23",
  },
  {
    slug: "how-to-combine-double-sided-scans-into-one-pdf",
    title: "How to combine double-sided scans into one PDF",
    description: `Scanned the fronts and the backs of a stack as two PDFs? Interleave them into one in reading order, and reverse the backs if needed. Runs in your browser.`,
    tools: ["merge-pdf", "remove-pages", "organize-pages"],
    keywords: [
      "how to combine double sided scans into one pdf",
      "merge front and back scans pdf",
      "interleave two pdfs",
      "alternate pages from two pdfs",
      "collate odd and even pages pdf",
      "double sided scanning without duplex",
    ],
    intro: [
      `A scanner without a two-sided feeder scans one side at a time: you feed the stack for the fronts, turn it over and feed it again for the backs, and end up with two PDFs. To put them back in reading order, open ${nameOf("merge-pdf")}, add the fronts file and then the backs file, and set Page order to ${MERGE_ALTERNATE}. The merged PDF takes one page from each file in turn.`,
      "When you turn the stack over, the last sheet is usually scanned first, so the backs file runs backwards. Tick Reverse page order on that file and its pages are turned round before they are paired.",
      `It runs in your browser, so your scans stay on your device. Each PDF can be up to ${ceilingMb("merge-pdf")} MB.`,
    ],
    steps: [
      `Open the ${nameOf("merge-pdf")} tool and drop the PDF of front sides and the PDF of back sides where it says Drop your PDF here, or click browse. They stay on your device.`,
      "Check the list: the fronts file should be at the top. Drag a row, or use its arrow buttons, to move it.",
      `Under Page order, choose ${MERGE_ALTERNATE} in place of ${MERGE_APPEND}.`,
      "If the backs were scanned last sheet first, tick Reverse page order on the backs file's row.",
      "Press Merge 2 PDFs, then Download merged PDF. The copy is named after the top file, with -merged added.",
    ],
    sections: [
      {
        id: "how-pairing-works",
        heading: "How the pages are paired",
        body: [
          `With ${MERGE_ALTERNATE}, page 1 of the top file comes first, then page 1 of the next file, then page 2 of each, and so on. Fronts 1, 2 and 3 with backs 1, 2 and 3 come out as front 1, back 1, front 2, back 2, front 3, back 3.`,
          "If one file is longer, its extra pages go at the end in their own order. The same works for more than two files: one page from each in turn, top file first.",
        ],
      },
      {
        id: "reverse-page-order",
        heading: "When to tick Reverse page order",
        body: [
          `Reverse page order appears on each file's row once ${MERGE_ALTERNATE} is chosen, and turns that file's pages round before they are paired. To tell whether the backs need it, open the backs file and look at its first page: if it shows the back of the last sheet, tick it.`,
          "Each row's Pages box still works in this mode. The pages you type are taken in the file's own order first, and only then turned round.",
        ],
      },
      {
        id: "what-the-merge-keeps",
        heading: "Bookmarks, blank backs and fixing the order later",
        body: [
          `A bookmark for each file and a contents page are not offered with ${MERGE_ALTERNATE}, because each file's pages are spread through the result. Bookmarks already in your files are kept and still open the right pages.`,
          `Sheets printed on one side only leave blank backs in the merged PDF. Keep them while merging, because every back has to stay next to its front for the pairs to line up, and take them out afterwards with ${nameOf("remove-pages")}. If a page still lands in the wrong place, ${nameOf("organize-pages")} lets you drag it to where it belongs.`,
        ],
      },
    ],
    faq: [
      {
        question: "How do I merge front and back scans into one PDF?",
        answer: `Add the fronts file first and the backs file second, choose ${MERGE_ALTERNATE} under Page order, and merge. The result takes front 1, back 1, front 2, back 2, and so on.`,
      },
      {
        question: "Why are the back pages in the wrong order?",
        answer:
          "The stack was turned over to scan the backs, so the last sheet went through first. Tick Reverse page order on the backs file's row and merge again.",
      },
      {
        question: "What if the two files have different numbers of pages?",
        answer:
          "The extra pages of the longer file go at the end. A page missing from the middle of one file moves every pair after it, so check that both files hold one page per sheet, blank backs included.",
      },
      {
        question: "Can I still add bookmarks or a contents page?",
        answer: `Not with ${MERGE_ALTERNATE}: a file's pages are spread through the result, so there is no one page for its bookmark to open. With ${MERGE_APPEND}, both options are offered.`,
      },
      {
        question: "Are my scans sent to a server?",
        answer:
          "No. The PDFs are read and merged in your browser tab and the copy is saved on your device; they are not sent to pdf.xyz.",
      },
    ],
    published: "2026-10-30",
    updated: "2026-10-30",
  },
  {
    slug: "how-to-convert-webp-gif-or-bmp-to-pdf",
    title: `How to convert ${DECODED_NAMES_OR} images to PDF`,
    description: `Turn ${DECODED_NAMES} images into one PDF, mixed with JPGs and PNGs, one image per page. Your browser converts them, and no account is needed.`,
    tools: ["jpg-to-pdf", "png-to-pdf", "compress-pdf"],
    keywords: [
      "webp to pdf",
      "convert webp to pdf",
      "gif to pdf",
      "bmp to pdf",
      "webp images to one pdf",
      "convert image to pdf online",
    ],
    intro: [
      `To turn ${DECODED_NAMES} images into a PDF, open ${nameOf("jpg-to-pdf")}, add the images, put them in order and press Create PDF. Each image becomes one page of the PDF, and you can mix them with JPG and PNG files in the same document. ${nameOf("png-to-pdf")} takes the same files and works the same way.`,
      `A PDF can hold JPEG and PNG pictures but not the other formats as they are, so each ${DECODED_NAMES_OR} image is first decoded by your browser and saved again: as a JPEG at ${TRANSCODE_QUALITY_PCT}% quality when it has no transparent areas, and as a PNG when it has any.`,
      `It runs in your browser, so your images stay on your device. Each image can be up to ${MAX_IMAGE_MB} MB.`,
    ],
    steps: [
      `Open the ${nameOf("jpg-to-pdf")} tool and drop your images on the box at the top of the page, or click it to pick them. ${DECODED_NAMES} files are taken alongside JPG and PNG.`,
      // Was "press Remove": the button is an X icon whose only text is its
      // `title` tooltip — guide-ui-labels.test.ts, the screen-reader rule.
      "Put the pages in order with the up and down arrows on each image, and press the cross on an image to take it out.",
      "Choose the Page size, Orientation and Margin, or keep the ones shown.",
      "Under Output, keep One PDF, or choose One PDF per image (ZIP) to get several PDFs, one for each image.",
      "Press Create PDF, then Download PDF. With several images and a PDF per image, the button downloads them together as a ZIP instead.",
    ],
    sections: [
      {
        id: "saved-again",
        heading: "Why the image is saved again, and what that changes",
        body: [
          "A JPEG or PNG is copied into the PDF as it is. The other formats have to be redrawn first, and that is a second save of the picture, which has two costs worth knowing about.",
          "A WebP photo saved again as a JPEG can come out a little softer, or a little larger in bytes, than the file you had, because WebP often compresses better than JPEG. And what the image file carried beside its pixels, such as the camera details and the date it was taken, is not kept. Keep the original file if you need either.",
        ],
      },
      {
        id: "gif-and-bmp",
        heading: "GIF and BMP",
        body: [
          "An animated GIF gives its first frame only: one image, on one page. To keep a later frame, save that frame as an image of its own first.",
          "A BMP is stored without compression, so it is usually much larger than the same picture as a JPEG or PNG; once saved into the PDF, it usually takes far less room. A picture with transparent areas keeps them, and the white page shows through.",
        ],
      },
      {
        id: "other-formats",
        heading: "Formats that are turned away",
        body: [
          `${REFUSED_NAMES} images are not taken: browsers do not all have a decoder for them. Such a file is turned away when you add it, with a note naming its real format, so save or export it as a JPG or PNG first.`,
          `Each file is judged by its contents, not its name, so a WebP saved with a .jpg name still goes in as a WebP. If the finished PDF is larger than you want, ${nameOf("compress-pdf")} can make it smaller.`,
        ],
      },
    ],
    faq: [
      {
        question: "How do I convert a WebP image to PDF?",
        answer: `Open ${nameOf("jpg-to-pdf")}, drop the WebP file on the box, and press Create PDF. The image is decoded in your browser and saved into the PDF as a JPEG, or as a PNG if it has transparent areas.`,
      },
      {
        question: "Does an animated GIF keep its animation?",
        answer:
          "No. A PDF page holds a still picture, so only the GIF's first frame goes into the PDF.",
      },
      {
        question: "Will the image lose quality?",
        answer: `A little, possibly. A ${DECODED_NAMES_OR} image is saved again before it goes into the PDF, as a JPEG at ${TRANSCODE_QUALITY_PCT}% quality when it has no transparency, which can soften fine detail slightly. With transparency it is saved as a PNG, which does not soften detail.`,
      },
      {
        question: `Can I convert ${REFUSED_NAMES} images?`,
        answer:
          "No. They are turned away when you add them, with a note naming the format. Save or export them as JPG or PNG first, then add those.",
      },
      {
        question: "Are my images sent to a server?",
        answer:
          "No. The images are decoded and the PDF is made in your browser tab; the files are not sent to pdf.xyz.",
      },
    ],
    published: "2026-10-30",
    updated: "2026-11-04",
  },
  // Added 2026-11-05 for the TIFF reader (#273) and its Orientation tag
  // (#276). Every claim was checked against `tiff.ts`, `tiff-limits.ts`,
  // `addTiffPages` in `image-to-pdf.ts`, `image-size-fit.ts` and the runner,
  // and agrees with the JPG to PDF page's own TIFF answers.
  {
    slug: "how-to-convert-tiff-to-pdf",
    title: `How to convert ${TIFF} to PDF (multi-page and fax scans)`,
    description: `Turn a ${TIFF} into a PDF, every page of a multi-page ${TIFF} in order, fax scans included, without loss. It runs in your browser.`,
    tools: ["jpg-to-pdf", "png-to-pdf", "ocr-pdf"],
    keywords: [
      "tiff to pdf",
      "convert tiff to pdf",
      "multi-page tiff to pdf",
      "tif to pdf",
      "fax tiff to pdf",
      "convert scanned tiff to pdf",
    ],
    intro: [
      `To convert a ${TIFF} file to PDF, open ${nameOf("jpg-to-pdf")}, add the ${TIFF} and press Create PDF. Every page of a multi-page ${TIFF} becomes a page of the PDF, in the ${TIFF}'s own order, and you can add several ${TIFF}s, or mix them with JPG and PNG images, in the same document. ${nameOf("png-to-pdf")} takes the same files and works the same way.`,
      `The black-and-white pages that fax software and document scanners save (${listAnd(TIFF_FAX_NAMES)}) are read as well as gray, colour and palette pages, and every page goes into the PDF without loss: a fax page stays a black-and-white image rather than becoming a JPEG.`,
      `The ${TIFF} is read in your browser, so your files stay on your device. Each file can be up to ${MAX_IMAGE_MB} MB, with up to ${TIFF_PAGE_CAP} pages, and each page up to ${TIFF_PAGE_MP} megapixels.`,
    ],
    steps: [
      `Open the ${nameOf("jpg-to-pdf")} tool and drop your ${TIFF} files on the box at the top of the page, or click it to pick them. Each ${TIFF} is one entry in the list, and the line under its name says which pages of the PDF it becomes, such as Pages 3–4.`,
      `Put the files in order with the up and down arrows on each one, and press the cross on a file to take it out. A ${TIFF}'s own pages stay together, in the order the ${TIFF} has them.`,
      `Choose ${TIFF_FIT} under Page size and ${TIFF_NO_MARGIN} under Margin to give each page the size the scan had on paper, or pick a paper size. Set the Orientation, or keep the one shown.`,
      `Under Output, keep One PDF, or choose One PDF per image (ZIP) to get a PDF for each file, which with more than one file arrives as a ZIP. A multi-page ${TIFF} is still one PDF with all its pages.`,
      "Press Create PDF, then Download PDF. With several files and a PDF per image, the button downloads them together as a ZIP instead.",
    ],
    sections: [
      {
        id: "what-it-reads",
        heading: `Which ${TIFF} files it reads`,
        body: [
          `The tool reads ${TIFF_READS_RAW ? "uncompressed pages and " : ""}pages compressed with ${listAnd(TIFF_PACKED_NAMES)}. That covers fax and document-scanner output as well as gray, colour and palette images, and a page with transparency keeps it, so the white page shows through.`,
          "A reduced-size preview that the scanning software saves beside a page is skipped rather than made a page of its own.",
          `A ${TIFF} the tool cannot read is turned away when you add it, with a note naming the page, for example: ${TIFF_UNREAD} The same happens to a page that is too large, such as ${TIFF_TOO_LARGE} A BigTIFF is turned away as well. A page that turns out to be damaged stops Create PDF with a note naming it: ${TIFF_DAMAGED}`,
        ],
      },
      {
        id: "without-loss",
        heading: "Stored without loss",
        body: [
          "Each page goes into the PDF as its pixels are, compressed losslessly and never turned into a JPEG, so a one-bit fax page stays a one-bit image: sharp, and small. The one change is that a page with sixteen bits per sample is brought down to eight.",
          `With ${MAX_SIZE_LABELS.heading} left at ${MAX_SIZE_LABELS.none}, nothing else happens to it. If you choose a ${MAX_SIZE_LABELS.heading} and the PDF is over it, a ${TIFF} page is saved as a JPEG only where that comes out smaller than the page kept without loss, so a black-and-white scan page usually stays as it is.`,
        ],
      },
      {
        id: "page-size",
        heading: "Page size and orientation",
        body: [
          `A ${TIFF} records how large it was on paper, as its resolution in dots per inch, and each page is laid out at that size. With ${TIFF_FIT} under Page size and ${TIFF_NO_MARGIN} under Margin, a scan of an A4 sheet becomes an A4 page. On a paper size, a page larger than the space inside the margin is shrunk to fit, and a smaller one keeps its size unless you choose ${ENLARGE_LABEL} under ${SMALL_IMAGES_LABELS.heading}. A page that records no usable resolution is laid out at one pixel per point. Under ${TIFF_FIT}, JPG and PNG images now follow the same rule, laid out at the resolution they record unless it is ${IGNORED_DPI_COPY}.`,
          `A ${TIFF} page's Orientation tag is read and applied, so a page saved sideways with that tag comes out upright, its pixels left as they are. If a page is still sideways, the scanner saved the wrong tag or none, and ${nameOf("rotate-pdf")} can turn that page.`,
        ],
      },
      {
        id: "searchable",
        heading: "Making the scan searchable",
        body: [
          `A fax or scanned page is a picture of text, so the PDF has no text you can select or search. ${nameOf("ocr-pdf")} adds a searchable text layer to it. That step runs on our secure server rather than in your browser.`,
        ],
      },
    ],
    faq: [
      {
        question: `How do I convert a multi-page ${TIFF} to PDF?`,
        answer: `Open ${nameOf("jpg-to-pdf")}, drop the ${TIFF} on the box, and press Create PDF. Each page of the ${TIFF} becomes a page of the PDF, in the same order.`,
      },
      {
        question: `Will a fax ${TIFF} lose quality?`,
        answer: `No. The pages are stored without loss, and a black-and-white fax page stays a black-and-white image. Only a ${MAX_SIZE_LABELS.heading} you choose can save a page again as a JPEG, and then only where that is smaller.`,
      },
      {
        question: `Why was my ${TIFF} turned away?`,
        answer: `It has more than ${TIFF_PAGE_CAP} pages, a page over ${TIFF_PAGE_MP} megapixels, or a page stored in a way the tool cannot read, such as JPEG 2000. The note below the box says which, naming the page where there is one. A ${TIFF} with too many pages can be split into smaller ${TIFF}s first.`,
      },
      {
        question: `Can I turn a PDF into a ${TIFF}?`,
        answer: `Yes, with ${nameOf("pdf-to-tiff")}. It makes one multi-page ${TIFF}, or a ${TIFF} for each page, in your browser.`,
      },
      {
        question: "Are my files sent to a server?",
        answer: `No. The ${TIFF} is read and the PDF is made in your browser tab; the files are not sent to pdf.xyz.`,
      },
    ],
    published: "2026-11-06",
    updated: "2026-12-23",
  },
  // Added 2026-10-31 with the deep step's Target size. Every label is read
  // from the panel's constants (`compress-target.ts`, `offered-kinds.ts`),
  // the retention windows from the code the privacy page reads, and the
  // KB arithmetic from the same KB the panel compares with.
  // CHANGED 2026-11-07 (audit search-demand#2): titled "…to 100 KB (or 200
  // KB)" until then, though the panel offers every preset; the title now
  // names them all, and size-guide-titles.test.ts holds it to the list.
  // CHANGED 2026-12-06 (audit search-demand#2 re-measure): the title names
  // 2 MB too, the whole-MB size its table reaches through Custom, so the
  // "compress pdf to 2 mb" search meets a page titled for it; "How to" was
  // dropped to keep it inside the 65-character ceiling.
  {
    slug: "how-to-compress-a-pdf-to-100-kb",
    title: `Compress a PDF to ${titleSizes([...TARGET_PRESET_LABELS, OFF_PRESET_LABEL])}`,
    description: `Make a PDF fit an upload limit of ${listOr([...TARGET_PRESET_LABELS, OFF_PRESET_LABEL])}: pick a target size, and our server shrinks the images until it fits or can go no smaller.`,
    tools: ["compress-pdf", "split-pdf", "remove-pages"],
    keywords: [
      ...TARGET_PRESET_LABELS.map((l) => `compress pdf to ${sizeSpelling(l)}`),
      `compress pdf to ${sizeSpelling(OFF_PRESET_LABEL)}`,
      "reduce pdf size to 100 kb",
      "make a pdf smaller for an upload form",
      "compress pdf to a specific size",
      "pdf size for online application",
    ],
    intro: [
      `To compress a PDF to ${TARGET_PRESET_100}, open ${nameOf("compress-pdf")}, add the file, and in the “Deep image compression (secure server)” panel choose a “${TARGET_SIZE_LABELS.heading}” of ${TARGET_PRESET_100} — or ${listOr(TARGET_PRESET_LABELS.slice(1))}, or “${TARGET_SIZE_LABELS.custom}” for a number of KB of your own. Then press Compress images on our server. Our server starts at your Quality setting, lowers the resolution of the images step by step, as far as ${TARGET_FLOOR_LABEL}, then lowers their JPEG quality, as far as “${TARGET_LOWEST_QUALITY_LABEL}”, and gives back the highest-quality version that fits.`,
      `Whether a file can get that small depends on what is in it. A colour or gray scan, or a phone photo of a page, is mostly picture, and picture resolution and JPEG quality are what this lowers, so such files often shrink a long way. A scan made in black-and-white mode shrinks less: black-and-white images are never taken below ${DEEP_MONO_MIN_DPI} DPI, so scanned text stays legible. A PDF that is mostly typed text, or whose size comes from its fonts, may hardly shrink at all; then the panel tells you the smallest file it could make, and you can still download it.`,
      `This step uploads your file to our server; the size breakdown and the lossless copy on the same page run in your browser. Our privacy policy says the uploaded file is deleted when the job ends, the result can be downloaded for ${RETENTION_WINDOWS.outputLink}, and the stored copy is erased by a daily storage rule some time after it is ${RETENTION_WINDOWS.outputStorageRule} old.`,
    ],
    steps: [
      `Open the ${nameOf("compress-pdf")} tool and drop your PDF on the box, or click it to pick one. Its size breakdown appears first.`,
      `In the “Deep image compression (secure server)” panel, keep the Quality at ${TARGET_DEFAULT_QUALITY_LABEL} or pick another. It is the best quality our server will try; with a target it only goes down from there.`,
      `Under “${TARGET_SIZE_LABELS.heading}”, choose ${listOr(TARGET_PRESET_LABELS)}, or choose “${TARGET_SIZE_LABELS.custom}” and type a whole number of KB. A size your file is already under cannot be chosen.`,
      "Press Compress images on our server, which uploads your file. A run with a target can take longer, because each step down is another run.",
      `Read the line on the result. “${TARGET_EXAMPLE_SENTENCE}” means it fits: press Download compressed PDF.`,
      `If the line says the file is above your target, tick “Grayscale” and run again, or make the document shorter with ${nameOf("split-pdf")} or ${nameOf("remove-pages")} first.`,
    ],
    sections: [
      {
        id: "sizes",
        heading: "Pick the size your form asks for",
        body: [
          `Every size on this page counts 1 KB as ${KB_BYTES.toLocaleString("en-US")} bytes. Find the size the form asks for and choose it as the table shows. A size your file is already under cannot be chosen.`,
          `Each link opens ${nameOf("compress-pdf")} with that size set for you once you add a file, as long as our server is available and your file is not already under it.`,
        ],
        table: sizeTable("compress-pdf"),
      },
      {
        id: "how-the-target-is-reached",
        heading: "How the target is reached",
        body: [
          `Our server makes the file at your Quality setting first, then at each lower resolution in turn, as far as ${TARGET_FLOOR_LABEL}, then at ${TARGET_FLOOR_LABEL} with each lower JPEG quality, as far as “${TARGET_LOWEST_QUALITY_LABEL}”, and stops at the first one at or under the target: the sharpest version that fits. If none fits, it gives you the smallest file it made, with a line saying it is above your target.`,
          "A lower resolution usually makes a smaller file, but not always. For each picture, the program that does the work chooses how to store it, and at a lower setting it can choose a way that takes more room. So the server measures every file it makes rather than assuming, and a run where nothing fits can try every setting before it answers, which takes longer.",
          "Only the pictures in the file are made smaller. Typed text and drawn lines are not pictures, so they stay as sharp as before, and they are also why a text-heavy PDF cannot be squeezed much. The server checks that the result opens as a PDF and, when it can count them, that no page went missing.",
          TARGET_PICTURES_SENTENCE,
          `Colour is kept. The server never turns pages gray to reach a size: it does that only when you tick “Grayscale”, and gray pages are often much smaller.`,
        ],
      },
      {
        id: "how-big-is-a-kb",
        heading: "How big is 100 KB, here and on the form you are filling in",
        body: [
          `On this page 1 KB is ${KB_BYTES.toLocaleString("en-US")} bytes, so a ${TARGET_PRESET_100} target means at most ${(100 * KB_BYTES).toLocaleString("en-US")} bytes — the same unit every size on the page is shown in. Some upload portals count 1 KB as 1,000 bytes instead. If yours does, and is strict, choose “${TARGET_SIZE_LABELS.custom}” and enter ${portalSafeKb(100 * KB_BYTES)} KB, which is under ${decimalBytes(100 * KB_BYTES).toLocaleString("en-US")} bytes.`,
          "The file usually comes back a little under your target rather than exactly on it, because the server stops at the first version that fits.",
        ],
      },
      {
        id: "when-it-will-not-fit",
        heading: "When the file will not fit",
        body: [
          `A target can be out of reach for a long document full of photos, or for a document that is mostly text. Running again with “Grayscale” ticked often helps a colour scan. Otherwise, make the document shorter: ${nameOf("split-pdf")} can cut it into parts that each fit, and ${nameOf("remove-pages")} can drop pages the form does not need.`,
          `Your original is never changed. Each run starts from the file you added, so you can try a different target or setting as often as you like. The per-file cap is ${ceilingMb("compress-pdf")} MB.`,
        ],
      },
      {
        id: "long-documents",
        heading: `If a long document is still over ${SPLIT_SIZE_LABELS}`,
        body: [
          `Only the pictures in a PDF are made smaller, so a long document can still be over ${SPLIT_SIZE_LABELS} after every setting has been tried. Then ${nameOf("split-pdf")} can cut it into parts that each fit. Choose “${SPLIT_MODE_LABEL.size}”, and in “${SPLIT_SIZE_LABEL}” type ${listOr(SPLIT_SIZES.map((b) => `${splitTypedMb(b)} for ${sizeLabel(b)}`))}.`,
          `If the form counts ${sizeLabel(SPLIT_SIZES[0]!)} as ${decimalBytes(SPLIT_SIZES[0]!).toLocaleString("en-US")} bytes, type ${listOr(SPLIT_SIZES.map((b) => `${splitPortalSafeMb(b)} instead of ${splitTypedMb(b)}`))}, so each part stays under the form's size.`,
          `Each part is built and measured, not estimated, so no part is over the size you typed, unless it is a single page that is bigger than that on its own. Such a page still becomes a file of its own, and the result says so. Splitting cannot make one page smaller: for that, run the file through ${nameOf("compress-pdf")} again with “Grayscale” ticked, or drop pages the form does not need with ${nameOf("remove-pages")}.`,
          "Splitting runs in your browser, so this step does not upload your file.",
        ],
      },
    ],
    faq: [
      {
        question: `Can I compress a PDF to exactly ${TARGET_PRESET_100}?`,
        answer:
          "To at most that size, not to exactly it. Our server returns the sharpest version at or under your target, so the file usually comes back a little smaller than the number you chose.",
      },
      {
        question: "Why is my PDF still above the target?",
        answer: `Because none of the settings our server tried, down to ${TARGET_FLOOR_LABEL} at “${TARGET_LOWEST_QUALITY_LABEL}” JPEG quality, made a small enough file. That happens with a mostly-text PDF, where there are few pictures to shrink, and with long documents full of photos. Try “Grayscale”, or split the file.`,
      },
      {
        question: "Will my PDF turn black and white to hit the target?",
        answer:
          "No. Colour is kept unless you tick “Grayscale” yourself; the server never removes it to reach a size.",
      },
      {
        question: "Is my PDF uploaded?",
        answer: `Yes, to reach a target: the size breakdown and the lossless copy run in your browser, but a target is reached by the deep step on our server. ${HYBRID_WORKER_STEP} The uploaded file is deleted when the job ends, and the result can be downloaded for ${RETENTION_WINDOWS.outputLink}.`,
      },
      {
        question: `Can I compress a PDF to ${OFF_PRESET_LABEL}, or another size?`,
        answer: `Yes, if the file is bigger than that now. Choose “${TARGET_SIZE_LABELS.custom}” under “${TARGET_SIZE_LABELS.heading}” and type the size in KB: ${OFF_PRESET_KB} KB for ${OFF_PRESET_LABEL}.`,
      },
      {
        question: "How large can my PDF be?",
        answer: `Up to ${ceilingMb("compress-pdf")} MB per file.`,
      },
    ],
    published: "2026-10-31",
    updated: "2026-12-27",
  },
  // Added 2026-10-31 with JPG / PNG to PDF's Max file size. Every label and
  // figure is read from the panel's constants (`image-size-limit.ts`), the
  // met sentence from the function the panel calls, and the KB arithmetic
  // from the same KB the compress guide uses.
  // CHANGED 2026-11-07 (audit search-demand#2): titled "How to convert JPG
  // to PDF under 100 KB (or 200 KB)" until then; it now names every preset
  // the panel offers, inside the 65-character results-page ceiling.
  // CHANGED 2026-12-06: names 2 MB too (as the compress guide above), and
  // reads "JPG to PDF under…", the search's own words, to fit the ceiling.
  {
    slug: "how-to-convert-jpg-to-pdf-under-100-kb",
    title: `JPG to PDF under ${titleSizes([...LIMIT_PRESET_LABELS, OFF_PRESET_LABEL])}`,
    description: `Make a PDF of a photo, signature or scan that fits a limit of ${listOr([...LIMIT_PRESET_LABELS, OFF_PRESET_LABEL])}. Your browser shrinks the image until it fits, or says it cannot.`,
    tools: ["jpg-to-pdf", "png-to-pdf"],
    keywords: [
      ...LIMIT_PRESET_LABELS.map((l) => `jpg to pdf under ${sizeSpelling(l)}`),
      `jpg to pdf under ${sizeSpelling(OFF_PRESET_SMALL_LABEL)}`,
      `jpg to pdf under ${sizeSpelling(OFF_PRESET_LABEL)}`,
      "convert photo to pdf under 100 kb",
      "signature jpg to pdf under 100kb",
      "image to pdf less than 100kb",
      "jpg to pdf for online application",
    ],
    intro: [
      `To turn a JPG into a PDF under ${LIMIT_100}, open ${nameOf("jpg-to-pdf")}, add the image, and under “${MAX_SIZE_LABELS.heading}” choose ${LIMIT_100} — or ${listOr(LIMIT_PRESET_LABELS.slice(1))}, or “${MAX_SIZE_LABELS.custom}” for a number of KB of your own. Then press Create PDF. If the PDF comes out bigger than your limit, your browser saves the image again at a lower quality and a smaller pixel size, step by step, and keeps the sharpest version that fits.`,
      "Application portals for jobs, exams and visas often limit the PDF of a photo, a signature or a certificate scan at a size like this. A single phone photo is usually several times too big, and a scan of one page often is too, so the limit is what does the work here.",
      `It all happens in your browser tab: the image is not sent to pdf.xyz, and the PDF is saved straight to your device. ${nameOf("png-to-pdf")} has the same setting for PNG images.`,
    ],
    steps: [
      `Open the ${nameOf("jpg-to-pdf")} tool and drop your JPG on the box at the top of the page, or click it to pick one. Add more images if the form wants them in one PDF; each becomes a page.`,
      "Choose the Page size, Orientation and Margin, or keep the ones shown. They set the page, not the file size.",
      `Under “${MAX_SIZE_LABELS.heading}”, choose ${listOr(LIMIT_PRESET_LABELS)}, or choose “${MAX_SIZE_LABELS.custom}” and type a whole number of KB.`,
      "Press Create PDF. With a limit, it can take a few seconds longer, because each step down is another PDF made and measured.",
      `Read the line on the result. “${LIMIT_MET_SENTENCE}” means it fits: press Download PDF.`,
      `If the line says the PDF is above your limit, take out an image. With more than one image, you can also choose ${PER_IMAGE_OUTPUT} under Output, so that each image gets a PDF, and a limit, of its own.`,
    ],
    sections: [
      {
        id: "sizes",
        heading: "Pick the size your form asks for",
        body: [
          `Every size on this page counts 1 KB as ${KB_BYTES.toLocaleString("en-US")} bytes. Find the size the form asks for and choose it as the table shows.`,
          `Each link opens ${nameOf("jpg-to-pdf")} with that size set for you once you add an image.`,
        ],
        table: sizeTable("jpg-to-pdf"),
      },
      {
        id: "how-the-limit-is-reached",
        heading: "How the limit is reached",
        body: [
          `The PDF is made first exactly as it would be with “${MAX_SIZE_LABELS.none}”. If that is already at or under your limit, it is what you get, untouched. If not, the images are saved again as JPEGs, starting at ${LIMIT_TOP_QUALITY_PCT}% quality and full size and stepping down, as far as ${LIMIT_LOW_QUALITY_PCT}% quality and ${LIMIT_LOW_SCALE_PCT}% of their width. The long side of an image is never made shorter than ${MIN_LONG_EDGE_PX} pixels.`,
          `After each step the whole PDF is made again and measured, and the first one at or under the limit is the one you get: the sharpest version that fits. A lower setting usually makes a smaller file, but not always, so nothing is assumed — every PDF is measured. An image whose saved-again copy would be bigger than the original keeps its original. At most ${MAX_LIMIT_ATTEMPTS} versions are made, within about ${LIMIT_BUDGET_S} seconds; if none fits, you get the smallest one that was made, and a line saying it is above your limit.`,
        ],
      },
      {
        id: "what-changes",
        heading: "What saving the image again changes",
        body: [
          "A smaller file means fewer pixels and stronger compression, so a saved-again photo looks softer, and fine print on a scanned certificate can blur. Check the PDF before you send it in; if the text is hard to read, try the largest limit the form allows.",
          "What the image file carried beside its pixels, such as the camera details, the date and any location, is not kept in a saved-again image. A PNG with transparent areas becomes a JPEG, which has none, so those areas are filled with white — the colour of the page, so it looks the same — and the line on the result says so.",
        ],
      },
      {
        id: "how-big-is-a-kb",
        heading: "How big is 100 KB, here and on the form",
        body: [
          `On this page 1 KB is ${KB_BYTES.toLocaleString("en-US")} bytes, so a ${LIMIT_100} limit means at most ${(100 * KB_BYTES).toLocaleString("en-US")} bytes — the same unit every size on the page is shown in. Some application portals count 1 KB as 1,000 bytes instead. If yours does, and is strict, choose “${MAX_SIZE_LABELS.custom}” and enter ${portalSafeKb(100 * KB_BYTES)} KB, which is under ${decimalBytes(100 * KB_BYTES).toLocaleString("en-US")} bytes.`,
          "The PDF usually comes back a little under your limit rather than exactly on it, because the first version that fits is the one kept.",
        ],
      },
    ],
    faq: [
      {
        question: `Can I convert a JPG to a PDF of exactly ${LIMIT_100}?`,
        answer:
          "To at most that size, not to exactly it. You get the sharpest version at or under your limit, so the PDF usually comes back a little smaller than the number you chose.",
      },
      {
        question: "Why is my PDF still above the limit?",
        answer: `Because even the smallest version made was too big. That happens with many images in one PDF, or with a limit far below what a page can hold. Take out an image; with more than one image, ${PER_IMAGE_OUTPUT} applies the limit to each image's PDF on its own.`,
      },
      {
        question: "Will my photo look worse?",
        answer:
          "Only if it has to. A PDF that already fits keeps the photo exactly as it was. One that does not is made with a softer, smaller copy of the photo, the sharpest that fits.",
      },
      {
        question: "Is my photo sent to a server?",
        answer:
          "No. The image is shrunk and the PDF is made in your browser tab; the file is not sent to pdf.xyz.",
      },
      {
        question: `Can I make the PDF fit ${OFF_PRESET_SMALL_LABEL}, ${OFF_PRESET_LABEL} or another size?`,
        answer: `Yes. Choose “${MAX_SIZE_LABELS.custom}” under “${MAX_SIZE_LABELS.heading}” and type the size in KB: ${OFF_PRESET_SMALL_KB} for ${OFF_PRESET_SMALL_LABEL}, ${OFF_PRESET_KB} for ${OFF_PRESET_LABEL}.`,
      },
      {
        question: "How large can my image be?",
        answer: `Up to ${MAX_IMAGE_MB} MB per image.`,
      },
    ],
    published: "2026-10-31",
    updated: "2026-12-06",
  },
  // Added 2026-11-07 for the "scanned PDF to Word" / "OCR PDF to Word"
  // search family (audit search-demand#5). PDF to Word has run OCR in the
  // same job since 2026-10-24 (WORD_OCR_LABEL); the panel's own sentence for
  // it is WORD_OCR_HINT, quoted whole. The shape of the DOCX (each scanned
  // page's picture, then its text) is the one the Bangla guide's measured run
  // held and the hint states; the language lists are the picker's own.
  {
    slug: "how-to-convert-a-scanned-pdf-to-word",
    title: "How to convert a scanned PDF to Word",
    description: `Turn a scanned PDF into an editable Word (DOCX) file: tick “${WORD_OCR_LABEL}” and our server reads the text with OCR, then converts it.`,
    tools: ["pdf-to-word", "ocr-pdf", "jpg-to-pdf"],
    keywords: [
      "scanned pdf to word",
      "ocr pdf to word",
      "pdf to word ocr",
      "convert scanned pdf to editable word",
      "scanned document to word",
      "image pdf to word",
    ],
    intro: [
      `To turn a scanned PDF into a Word document you can edit, open ${nameOf("pdf-to-word")}, add the PDF, tick “${WORD_OCR_LABEL}”, pick the languages the document is written in under Languages, and press Export DOCX. Our server reads the words on each scanned page with OCR (optical character recognition) and writes them into a DOCX file as text you can edit, copy and search.`,
      `A scanned page holds a picture of its words, not the words themselves, so without that switch there is no text on it for the conversion to carry. With it, the panel says what happens: “${WORD_OCR_HINT}”`,
      `This runs on our secure server, not in your browser. Our privacy policy says the uploaded file is deleted when the job ends, the result can be downloaded for ${RETENTION_WINDOWS.outputLink}, and the stored copy is erased by a daily storage rule some time after it is ${RETENTION_WINDOWS.outputStorageRule} old.`,
    ],
    steps: [
      `Open the ${nameOf("pdf-to-word")} tool and drop your scanned PDF where it says Add your PDF, or click to pick one. Files up to ${ceilingMb("pdf-to-word")} MB are accepted.`,
      `Tick “${WORD_OCR_LABEL}”.`,
      `Under Languages, select every language the pages are written in, up to ${MAX_OCR_LANGUAGES}. ${OCR_START_SENTENCE}; deselect any the document is not written in.`,
      "Press Export DOCX, which uploads your PDF over an encrypted connection to our server, where the OCR and the conversion run in one job.",
      `Download the DOCX when it is ready. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, so save it right away.`,
      "Open it in Word, LibreOffice or Google Docs and read the text through against the page before you rely on it.",
    ],
    sections: [
      {
        id: "what-you-get",
        heading: "What the Word file holds",
        body: [
          "Each scanned page comes through as its picture, followed by the text read from it, as plain paragraphs you can edit, search and copy; a table read from a scan may come through as a Word table or as lines of text. Keep the picture while you check the text against it, and delete it when you no longer need it.",
          "The look of the page is not rebuilt: fonts, columns and spacing are not carried over, and a line of the scan can arrive as a paragraph of its own, so expect to join some lines and style the headings yourself.",
          "A PDF that mixes typed pages and scanned ones can go through with the switch on: pages that already have text are kept as they are, and only the scanned ones are read.",
        ],
      },
      {
        id: "choosing-languages",
        heading: "Choosing the languages",
        body: [
          "The language you pick decides the result. A page read in the wrong language does not fail: it comes back as letters that look like words and mean nothing, with no error, so select the language the scan is written in, and add a second one if the pages mix two.",
          `The picker offers ${PDF_TO_WORD_OCR_LANGUAGE_CODES.length} of the ${OCR_LANGUAGES.length} languages ${nameOf("ocr-pdf")} reads. ${RTL_OCR_NAMES} are not offered here: written right to left, their recognised words come out of the conversion out of order. For those, use ${nameOf("ocr-pdf")}, which reads them in order in its searchable PDF and its text.`,
        ],
      },
      {
        id: "getting-a-good-result",
        heading: "Getting a good result",
        body: [
          "OCR reads printed and typed text: letters, forms, contracts, book pages and office documents. It is not made for handwriting, which usually comes back as nonsense or not at all.",
          "The clearer the scan, the fewer mistakes. Scan in your scanner's document or text setting rather than a low-resolution preview, keep the page straight and flat, and avoid glare and blur when you photograph a page with a phone. A shadow across a page of the PDF does less harm: our server evens the light in the copy it reads.",
        ],
      },
      {
        id: "other-routes",
        heading: "A searchable PDF, or a photo instead of a PDF",
        body: [
          `If you need to find and copy the words but not edit them, ${nameOf("ocr-pdf")} keeps the page exactly as it looks and lays the recognised text invisibly under it.`,
          `If your scan is a JPG or PNG photo rather than a PDF, turn it into a PDF first with ${nameOf("jpg-to-pdf")}, which runs in your browser, then convert that PDF here with “${WORD_OCR_LABEL}” ticked.`,
        ],
      },
    ],
    faq: [
      {
        question: "Can I convert a scanned PDF to Word for free?",
        answer: `Yes. There is no account and no payment: open ${nameOf("pdf-to-word")}, tick “${WORD_OCR_LABEL}”, pick the languages, and download the DOCX.`,
      },
      {
        question: "Is OCR PDF a separate step?",
        answer: `No. “${WORD_OCR_LABEL}” runs the OCR inside the same job, so one run of ${nameOf("pdf-to-word")} gives you the Word file. ${nameOf("ocr-pdf")} is for when you want a searchable PDF instead.`,
      },
      {
        question: "Why does my text come out as gibberish?",
        answer: `Because the page was read in the wrong language. ${OCR_START_SENTENCE}; select the language your scan is written in, deselect any it is not, and run the job again. A blurry or sideways scan can cause the same symptom.`,
      },
      {
        question: "Can it read handwriting?",
        answer:
          "No. The OCR is made for printed and typed text; handwriting usually comes back as nonsense or not at all.",
      },
      {
        question: "Is my file uploaded?",
        answer: `Yes. OCR needs a recognition engine that runs on our secure server, so your PDF is uploaded over an encrypted connection. The uploaded file is deleted when the job ends, and the result can be downloaded for ${RETENTION_WINDOWS.outputLink}.`,
      },
    ],
    published: "2026-11-07",
    updated: "2026-12-27",
  },
  // Added 2026-10-31 for the "Bangla PDF to Word" search family. Written
  // only after production read a Bengali page back, measured: the proof is
  // `pnpm worker:prove-tools bengali-ocr` (a typed page of Bengali body
  // text, scanned clean and degraded, read by both tools, with an English
  // read of the same scans as the positive control), and its bars and why
  // are in `@/lib/probes/bengali-ocr-proof`. No accuracy figure is printed
  // here: no test pins one. The shape of the DOCX described below (the
  // scan's picture, then the text, a scanned line sometimes a paragraph of
  // its own) is what that run's DOCX held; the labels are the panels'
  // constants, the retention windows the ones the privacy page reads.
  {
    slug: "how-to-convert-bangla-pdf-to-word",
    title: "How to convert Bangla PDF to Word",
    description: `Turn a scanned ${BN} PDF into editable Word: our server reads the text with OCR.`,
    tools: ["pdf-to-word", "ocr-pdf"],
    keywords: [
      "bangla pdf to word",
      "bengali pdf to word",
      "bangla ocr",
      "convert bangla scan to word",
      "বাংলা pdf থেকে word",
      "বাংলা ocr",
    ],
    intro: [
      `To turn a scanned ${BN} PDF into a Word document you can edit, open ${nameOf("pdf-to-word")}, add the PDF, tick “${WORD_OCR_LABEL}”, select ${BN} under Languages, and press Export DOCX. Our server reads the ${BN} letters on each page with OCR (optical character recognition), then writes them into a DOCX file as text you can edit, copy and search.`,
      `Choosing ${BN} is the step that decides the result. ${OCR_START_SENTENCE}, and a ${BN} page read as ${describeOcrLanguage(DEFAULT_OCR_LANGUAGE)} does not fail: it comes back as Latin letters that look like words and mean nothing, with no error.`,
      `This runs on our secure server, not in your browser. Our privacy policy says the uploaded file is deleted when the job ends, the result can be downloaded for ${RETENTION_WINDOWS.outputLink}, and the stored copy is erased by a daily storage rule some time after it is ${RETENTION_WINDOWS.outputStorageRule} old.`,
    ],
    steps: [
      `Open the ${nameOf("pdf-to-word")} tool and drop your scanned PDF where it says Add your PDF, or click to pick one. Files up to ${ceilingMb("pdf-to-word")} MB are accepted.`,
      `Tick “${WORD_OCR_LABEL}”. Without it, a scan has no text for the conversion to carry.`,
      `Under Languages, select ${BN}. If the page also has English words, such as names, addresses or technical terms, leave the ${describeOcrLanguage(DEFAULT_OCR_LANGUAGE)} chip on as well; if it has none, deselect ${describeOcrLanguage(DEFAULT_OCR_LANGUAGE)}.`,
      "Press Export DOCX, which uploads your PDF over an encrypted connection to our server, where the OCR and the conversion run in one job.",
      `Download the DOCX when it is ready. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, so save it right away.`,
      "Open it in Word, LibreOffice or Google Docs and read the text through against the page before you use it.",
    ],
    sections: [
      {
        id: "what-the-word-file-holds",
        heading: "What the Word file holds",
        body: [
          `Each scanned page comes through as its picture, followed by the ${BN} text read from it, as plain paragraphs you can edit; a table read from a scan may come through as a Word table or as lines of text. The words are real ${BN} text in Unicode, so you can search them, copy them into another document, or change them.`,
          "The look of the page is not rebuilt. Fonts, columns and spacing are not carried over, and a line of the scan can come through as a paragraph of its own, so expect to join some lines and to style the headings yourself. Delete the picture once you no longer need it to compare against.",
          "Word picks its own Bengali font to display the text, such as Nirmala UI or Vrinda on Windows. If the letters show as empty boxes, the computer has no Bengali font installed; they show once one is installed.",
        ],
      },
      {
        id: "getting-a-good-result",
        heading: "Getting a good result",
        body: [
          `OCR reads printed and typed ${BN}: books, letters, forms, office documents and newspaper pages. It is not made for handwriting, which usually comes back as nonsense or not at all.`,
          "The clearer the scan, the fewer mistakes. Scan in your scanner's document or text setting rather than a low-resolution preview, keep the page straight and flat, and avoid shadows, glare and blur if you photograph it with a phone. For a page with a shadow that is already in a PDF, our server evens the light in the copy it reads.",
          "Even on a clean scan, read the result through. A misread usually changes one letter cluster, not a whole word: a vowel sign or a small mark such as the chandrabindu (ঁ) can be dropped, or a conjunct read as a similar one.",
        ],
      },
      {
        id: "searchable-pdf-instead",
        heading: "When you want a searchable PDF instead",
        body: [
          `If you need to find and copy ${BN} words in the document but not edit it, use ${nameOf("ocr-pdf")}: select ${BN} under Languages, choose ${ocrModeLabel("searchable-pdf")} under Output, and press Recognize text. The page looks exactly as before, with the recognised text laid invisibly under it.`,
          `If your scan is a JPG or PNG photo rather than a PDF, ${nameOf("ocr-pdf")} takes it as it is; for a Word file, turn the photo into a PDF first with ${nameOf("jpg-to-pdf")}.`,
        ],
      },
    ],
    faq: [
      {
        question: "Can I convert a Bangla PDF to Word for free?",
        answer: `Yes. There is no account and no payment: open ${nameOf("pdf-to-word")}, tick “${WORD_OCR_LABEL}”, select ${BN}, and download the DOCX.`,
      },
      {
        question:
          "Why does my Bangla text come out as English-looking gibberish?",
        answer: `Because the page was read with the wrong language. ${OCR_START_SENTENCE}; select ${BN} under Languages and run the job again. A blurry or sideways scan can cause the same symptom.`,
      },
      {
        question: "My PDF already has selectable Bangla text. Do I need OCR?",
        answer: `Not to get the text across: if you can select the words in your PDF viewer and they paste as ${BN} letters, leave “${WORD_OCR_LABEL}” unticked and ${nameOf("pdf-to-word")} uses the text stored in the file. Check the DOCX against the page, though. From a PDF saved by Word, Chrome or LibreOffice the words come through as they read, though a few joined letters can still split one. Other ${BN} PDFs may store letters only in the order they are drawn, and then a vowel sign can come out in the wrong order. If it does, make the pages pictures first, with ${nameOf("pdf-to-jpg")} and then ${nameOf("jpg-to-pdf")}, and convert that PDF with “${WORD_OCR_LABEL}” ticked.`,
      },
      {
        question:
          "Why does text copied from my Bangla PDF paste as Latin letters?",
        answer: `Because the PDF was typed in an older, non-Unicode Bangla font, such as the SutonnyMJ fonts used with Bijoy, which stores ${BN} letters as Latin ones. The conversion carries that text across exactly as stored, and OCR does not replace it: pages that already have text are kept as they are. One way round it is to make the pages pictures first, with ${nameOf("pdf-to-jpg")} and then ${nameOf("jpg-to-pdf")}, and convert that PDF with “${WORD_OCR_LABEL}” ticked.`,
      },
      {
        question: "Can it read handwritten Bangla?",
        answer:
          "No. The OCR is made for printed and typed text; handwriting usually comes back as nonsense or not at all.",
      },
      {
        question: "Is my file uploaded?",
        answer: `Yes. OCR needs a recognition engine that runs on our secure server, so your PDF is uploaded over an encrypted connection. The uploaded file is deleted when the job ends, and the result can be downloaded for ${RETENTION_WINDOWS.outputLink}.`,
      },
    ],
    published: "2026-10-31",
    updated: "2026-12-27",
  },
  // Added 2026-11-29 (audit search-demand#10) for "translate pdf english to
  // bangla", the first completion for "translate pdf" in the locale the
  // audit observed, and "bangla to english". One guide for both directions:
  // the procedure is the same with the two menus swapped, and two pages
  // differing only in direction would be the doorway shape the per-size
  // gate in size-guide-titles.test.ts refuses for sizes. English only (owner decision 2026-11-01). Every
  // Bengali fact is read through `bangla-facts.ts`, which throws while this
  // catalogue is built if Translate PDF stops offering Bengali or English,
  // or no Bengali recognition pack is offered; `bangla-guides.test.ts`
  // holds the text to those facts. No translation quality figure is
  // printed: nothing measures one.
  {
    slug: "how-to-translate-a-pdf-from-english-to-bangla",
    title: `How to translate a PDF from English to Bangla and back`,
    description: `Translate a PDF from English into ${BANGLA_PAIR.bengali} (Bangla), or from Bangla into English, with AI. You get the text in the new language; scans can be read first.`,
    tools: ["translate-pdf", "ocr-pdf", "jpg-to-pdf"],
    keywords: [
      "translate pdf english to bangla",
      "translate pdf to bangla",
      "translate pdf bangla to english",
      "bengali to english pdf translation",
      "english to bengali pdf translation",
      "bangla pdf translator",
    ],
    intro: [
      `To translate a PDF from English into Bangla, open ${nameOf("translate-pdf")}, add the PDF, choose ${BANGLA_PAIR.bengali} under “Translate into”, and press Translate PDF. To go the other way, from a Bangla PDF into English, choose ${BANGLA_PAIR.english} instead. “Source language” can stay on “Auto-detect”, or you can set it to the language the PDF is written in.`,
      `What comes back is the document's words in the new language, not a copy of the original pages. ${BANGLA_PDF_SENTENCE}`,
      `${nameOf("translate-pdf")} is one of the AI tools, so the work does not happen in your browser: your PDF uploads over an encrypted connection to our server, which takes out its text and sends that text, not the file, to a third-party AI provider to translate. The uploaded file is deleted when the job ends, and the result can be downloaded for ${RETENTION_WINDOWS.outputLink}. No account is needed.`,
    ],
    steps: [
      `Open the ${nameOf("translate-pdf")} tool and add your PDF. Files up to ${ceilingMb("translate-pdf")} MB are accepted.`,
      `Under “Translate into”, choose ${BANGLA_PAIR.bengali} to translate English into Bangla, or choose ${BANGLA_PAIR.english} to translate Bangla into English.`,
      `Leave “Source language” on “Auto-detect”, or set it to ${BANGLA_PAIR.english} or ${BANGLA_PAIR.bengali}, whichever the PDF is written in.`,
      "Press Translate PDF. Your PDF uploads over an encrypted connection, and the button follows the job while the text is translated.",
      `Download the result as soon as it is ready; the link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes.`,
      "Read the translation through before you rely on it, especially names, numbers, dates and legal or medical terms.",
    ],
    sections: [
      {
        id: "what-you-get-back",
        heading: "What you get back",
        body: [
          `Every job returns a ZIP holding the translation as a Markdown file and a plain-text file, the one download every job gets whether or not a PDF comes with it. ${BANGLA_PDF_SENTENCE}`,
          "The look of the original is not rebuilt in either direction: fonts, columns, pictures and page design are left behind, and the translated words are set on plain new pages. If you need the translation laid out like the original, paste the text into your own document.",
          `When the translation is in Bangla, the Markdown and text files hold it as Unicode, exactly as it was translated, so you can search it, copy it and edit it there. If it shows as empty boxes, no Bengali font is installed on that computer; the letters in the file are unchanged, and they show once a Bengali font is installed.${BANGLA_PDF_COPY_SENTENCE}`,
        ],
      },
      {
        id: "scanned-bangla-pdfs",
        heading: "Scanned PDFs, in Bangla or English",
        body: [
          `${TRANSLATE_SCAN_ROUTE} For a page printed in Bangla, the language to pick there is ${BANGLA_SCAN_PACK.label}; the wrong language does not fail, it gives wrong text that is then translated. ${TRANSLATE_OCR_SCOPE} ${TRANSLATE_OCR_CHARGE_SENTENCE}`,
        ],
      },
      {
        id: "old-bangla-fonts",
        heading: "PDFs typed in an older Bangla font",
        body: [
          `Some Bangla PDFs were typed in an older, non-Unicode font, such as the SutonnyMJ fonts used with Bijoy. They store Bangla letters as Latin ones, so the text taken out of the file is Latin letters that mean nothing, and that is what would be translated. To check, copy a line from the PDF and paste it somewhere: if it pastes as Latin letters, this is your case.`,
          `One way round it is to make the pages pictures first, with ${nameOf("pdf-to-jpg")} and then ${nameOf("jpg-to-pdf")}. That PDF has no text at all, so ${nameOf("translate-pdf")} treats it as a scan, as described above, and reads the letters from the page.`,
        ],
      },
      {
        id: "how-much-can-be-translated",
        heading: "How much can be translated",
        body: [
          `A long document is not refused for its length: it is split at page boundaries, translated a few pages at a time, and put back in order. The amount translated in a day is bounded by the free allowance. ${aiAllowanceFactFor("translate-pdf")} A document that needs more than is left is refused before it runs, with nothing charged.`,
        ],
      },
    ],
    faq: [
      {
        question: "Can I translate a PDF from English to Bangla for free?",
        answer: `Yes, with no account, within the free daily allowance. Open ${nameOf("translate-pdf")}, choose ${BANGLA_PAIR.bengali} under “Translate into”, and press Translate PDF.`,
      },
      {
        question: "Can I translate a Bangla PDF into English?",
        answer: `Yes. Choose ${BANGLA_PAIR.english} under “Translate into”. Leave “Source language” on “Auto-detect” or set it to ${BANGLA_PAIR.bengali}.`,
      },
      {
        question: "Will the translated PDF look like the original?",
        answer: `No. You get the words in the new language, not the original pages redrawn. ${BANGLA_PDF_SENTENCE}`,
      },
      {
        question: "Why is my Bangla PDF translated into nonsense?",
        answer:
          "Usually because the PDF was typed in an older, non-Unicode Bangla font such as SutonnyMJ, which stores Bangla letters as Latin ones, so nonsense is what the translator was given. Make the pages pictures first and translate that copy as a scan, as this guide describes.",
      },
      {
        question: "Is the translation checked by a person?",
        answer:
          "No. It is written by an AI model and nobody reviews it. Read it through before you use it for anything that matters.",
      },
    ],
    published: "2026-11-29",
    updated: "2026-12-06",
  },
  // Added 2026-11-29 (audit search-demand#10) for "pdf to text bangla".
  // Three cases, three routes, each read from the tool that serves it: PDF
  // to Text (in the browser) for typed Unicode Bangla, OCR PDF's Text
  // output with the Bengali pack for scans, and the picture route for the
  // old non-Unicode fonts the Bangla PDF to Word guide already describes.
  {
    slug: "how-to-extract-text-from-a-bangla-pdf",
    title: "How to extract text from a Bangla PDF",
    description: `Get the text out of a Bangla PDF as a .txt file, and what to do when the letters come out jumbled or the pages are scans, with ${BANGLA_SCAN_PACK.label} OCR.`,
    tools: ["pdf-to-text", "ocr-pdf", "pdf-to-word"],
    keywords: [
      "pdf to text bangla",
      "bangla pdf to text",
      "bengali pdf to text",
      "extract bangla text from pdf",
      "copy bangla text from pdf",
    ],
    intro: [
      `To get the text out of a Bangla PDF, first check what kind of PDF it is: open it in a PDF viewer, select a few words and paste them somewhere. If they paste as Bangla letters, the text is stored in the file, and ${nameOf("pdf-to-text")} can save it as a .txt file in your browser. A PDF saved from Word, Chrome or LibreOffice says what its joined letters are, and the words come out as you read them, though a few joined letters can still split one. Other PDFs may not, so read the result: vowel signs can come out in the wrong order and joined letters can go missing, and then making the pages pictures and reading them with OCR works better. If nothing can be selected, the pages are scans, and ${nameOf("ocr-pdf")} reads the letters with ${BANGLA_SCAN_PACK.label} OCR. If they paste as Latin letters, the PDF uses an older Bangla font, and the last section of this guide is for you.`,
      `${nameOf("pdf-to-text")} reads the PDF in your browser tab, so the file stays on your device. ${nameOf("ocr-pdf")} runs on our secure server rather than in your browser, because the recognition engine does: the file travels over an encrypted connection and is deleted when the job ends.`,
    ],
    steps: [
      `Open the ${nameOf("pdf-to-text")} tool and drop your PDF on the panel that says “Drop your PDF here, or browse”. Files up to ${ceilingMb("pdf-to-text")} MB are accepted.`,
      "Press Extract text and read the preview under “Text extracted”. If the Bangla reads as it does on the page, press Download TXT, or Copy text to put it all on your clipboard. If vowel signs are in the wrong order or letters are missing, use the pictures route at the end of this guide instead.",
      `If the result reads “No selectable text found”, the pages are scans: open the ${nameOf("ocr-pdf")} tool, add the same PDF, and select ${BANGLA_SCAN_PACK.label} under Languages.`,
      `Under Output, choose ${BANGLA_OCR_TEXT_MODE}, then press Recognize text. The PDF is read on our secure server and deleted when the job ends.`,
      `Download the .txt file as soon as it is ready; the link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes. Read the text through against the page before you use it.`,
    ],
    sections: [
      {
        id: "typed-bangla",
        heading: "When the Bangla words can be selected",
        body: [
          `${nameOf("pdf-to-text")} takes out the text the PDF stores, in your browser, and saves it as a UTF-8 .txt file. It has no settings. A line break is made where the text drops down the page, and pages are separated by a blank line; fonts, pictures and table lines are left behind.`,
          `With Bangla, read the preview before you download. A PDF stores letters as shapes in the order they are drawn, which is not always the order they are read. Word, Chrome and LibreOffice also write down what a joined letter is, and then the text comes out in reading order, though a few joined letters can still split a word. When a PDF does not say it, a vowel sign can come out in the wrong order, before or after the wrong letter, and a joined letter can come out missing. When the PDF has no letter stored for a mark, the result says some letters could not be read. If the text is jumbled, make the pages pictures and read them with OCR, as the last section describes; the OCR text is in reading order, though a small mark can still be dropped.`,
          `If a page or two give nothing, a note names them: those pages are scans inside an otherwise typed PDF, and ${nameOf("ocr-pdf")} can read them.`,
          "To see the Bangla in the .txt file, open it in an editor such as Notepad or TextEdit. If the letters show as empty boxes, no Bengali font is installed on that computer. The boxes come from the missing font, and they say nothing about whether the letters came out in the right order.",
        ],
      },
      {
        id: "scanned-bangla",
        heading: "When the pages are scans",
        body: [
          `A scanned page is a picture of letters, so there is no text to take out until OCR (optical character recognition) has read them. In ${nameOf("ocr-pdf")}, select ${BANGLA_SCAN_PACK.label} under Languages; if the page also has English words, leave the ${describeOcrLanguage(DEFAULT_OCR_LANGUAGE)} chip on as well. ${OCR_START_SENTENCE}, and a Bangla page read as ${describeOcrLanguage(DEFAULT_OCR_LANGUAGE)} does not fail: it comes back as Latin letters that mean nothing, with no error.`,
          `${BANGLA_OCR_TEXT_MODE} gives you a .txt file. ${BANGLA_OCR_PDF_MODE} instead keeps the page looking as it was and lays the recognised text under it, so you can search and copy it in any PDF viewer, or bring that PDF back to ${nameOf("pdf-to-text")}.`,
          "OCR reads printed and typed Bangla; handwriting usually comes back as nonsense or not at all. A clear, straight scan gives fewer mistakes, and even then a vowel sign or a small mark can be dropped, so read the result through.",
        ],
      },
      {
        id: "old-bangla-fonts",
        heading: "When the text pastes as Latin letters",
        body: [
          `Then the PDF was typed in an older, non-Unicode Bangla font, such as the SutonnyMJ fonts used with Bijoy, which stores Bangla letters as Latin ones. ${nameOf("pdf-to-text")} takes out exactly what is stored, so it gives those Latin letters, and it cannot turn them back into Bangla.`,
          `One way round it is to make the pages pictures first, with ${nameOf("pdf-to-jpg")} and then ${nameOf("jpg-to-pdf")}, and then read that PDF with ${nameOf("ocr-pdf")} and ${BANGLA_SCAN_PACK.label} selected, as for a scan. ${nameOf("ocr-pdf")} skips pages that already have text, which is why the pictures come first.`,
        ],
      },
    ],
    faq: [
      {
        question: "Does my Bangla PDF leave my device when I extract the text?",
        answer: `Not with ${nameOf("pdf-to-text")}: it reads the PDF in your browser tab and the file stays on your device. ${nameOf("ocr-pdf")}, for scans, runs on our secure server rather than in your browser, so the file travels over an encrypted connection and is deleted when the job ends.`,
      },
      {
        question:
          "Why does my Bangla text come out as English-looking letters?",
        answer: `Either the PDF was typed in an older, non-Unicode font such as SutonnyMJ, or a scan was read with the wrong OCR language. For the first, make the pages pictures and run OCR on them; for the second, select ${BANGLA_SCAN_PACK.label} under Languages and run the job again.`,
      },
      {
        question: "Can I get the Bangla text into Word instead?",
        answer: `For a scan, yes: in ${nameOf("pdf-to-word")}, tick “${WORD_OCR_LABEL}” and select ${BANGLA_SCAN_PACK.label}, and the page is read first; the Bangla PDF to Word guide walks through it. If the Bangla can be selected, ${nameOf("pdf-to-word")} also uses the text stored in the file: from a PDF saved by Word, Chrome or LibreOffice the words come through as they read, though a few joined letters can still split one, and from others vowel signs can come out in the wrong order there too. Check the DOCX against the page, and if it is jumbled, make the pages pictures first, as the last section describes, and tick the OCR option.`,
      },
      {
        question: "Is it free?",
        answer: "Yes. There is no account and no payment for either tool.",
      },
    ],
    published: "2026-11-29",
    updated: "2026-12-27",
  },
  {
    slug: "how-to-convert-excel-to-pdf",
    title: "How to convert Excel to PDF",
    description:
      "Turn an Excel workbook, CSV or ODS file into a PDF with LibreOffice on a secure server that deletes your file after the job. No account needed.",
    tools: ["excel-to-pdf", "merge-pdf", "word-to-pdf"],
    keywords: [
      "how to convert excel to pdf",
      "excel to pdf",
      "xlsx to pdf",
      "xls to pdf",
      "csv to pdf",
      "ods to pdf",
      "save spreadsheet as pdf",
    ],
    intro: [
      `To convert an Excel spreadsheet to PDF, open ${nameOf("excel-to-pdf")}, add your .xlsx, .xls, .csv or .ods file, press Convert to PDF, and download the result. Anyone can open, print or file the PDF without owning Excel, and nobody can overtype a cell by accident.`,
      "The PDF is a printout of your spreadsheet, not a working copy of it. Each formula cell shows the figure it displayed when the file was opened, and nothing in the PDF recalculates later. The pages are laid out by LibreOffice, the open-source office suite, using the page setup saved in your workbook unless you change the layout in the tool.",
      `${nameOf("excel-to-pdf")} runs on a secure server. Your spreadsheet, up to ${ceilingMb("excel-to-pdf")} MB, travels over an encrypted connection and is deleted when the job ends; the download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes. No account is needed.`,
    ],
    steps: [
      `Open the ${nameOf("excel-to-pdf")} tool.`,
      `If a wide sheet must not split across pages, tick ${FIT_COLUMNS_TO_WIDTH_LABEL} in the tool (with Landscape under ${ORIENTATION_LABEL} if you like), or tick ${ONE_PAGE_PER_SHEET_LABEL} to make each sheet a single page.`,
      "Drag your .xlsx, .xls, .csv or .ods onto the box that says “Add your workbook, or browse”, or click it to choose the file. Remove swaps it for another.",
      "Press Convert to PDF. Your spreadsheet uploads over an encrypted connection, and the button follows the job while LibreOffice converts it.",
      `When “Your PDF is ready.” appears, press Download. The link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, so save the PDF before you close the tab.`,
    ],
    sections: [
      {
        id: "how-the-pages-are-laid-out",
        heading: "How the pages are laid out",
        body: [
          "Left as it is, the converter follows your file: orientation, scaling and where wide columns break onto a new page come from the page setup saved in the workbook, and LibreOffice's defaults fill in the rest.",
          `The tool can change two of those settings, for any spreadsheet. ${ORIENTATION_LABEL} sets ${ORIENTATION_CHOICE_WORDS} for every sheet, and ${FIT_COLUMNS_TO_WIDTH_LABEL} scales each sheet down until every column fits across the page, with rows carrying on to further pages. Both are written into the workbook's page setup before LibreOffice opens it; an .xls, .csv or .ods is first saved as an .xlsx on our server so they can be.`,
          `Tick ${ONE_PAGE_PER_SHEET_LABEL} and nothing is split: each sheet becomes one page as large as its content, so a long sheet makes a long page. Its paper size and print areas are ignored, and hidden sheets are included. It works for a CSV too, which cannot store any page setup of its own, and while it is ticked the orientation and fit settings are hidden, because it overrides them.`,
        ],
      },
      {
        id: "csv-separators-and-letters",
        heading: "CSV files: separators and letters",
        body: [
          `A CSV is plain text, so it does not say which character separates its columns or which character set its letters were saved in. When you add a .csv, the tool shows two settings for that. ${CSV_DELIMITER_LABEL} starts on Auto-detect: it looks at the first lines and picks the separator most of them share, skipping a title line above the table, and uses a comma when none fits. A first line such as sep=; that Excel adds names the separator and is not printed. Choose Comma, Semicolon, Tab or Pipe if the columns come out wrong; many European exports use a semicolon, and one column of whole lines is the sign.`,
          `${CSV_CHARSET_LABEL} starts on Auto, which reads a file saved as UTF-8, or as UTF-16 that starts with a byte-order mark, and anything else as Windows-1252, the Western European set. A Cyrillic, Central European or Japanese file saved by an older program is usually in another set: choose Windows-1251, ISO-8859-2 or Shift-JIS, and the letters come out as they were typed.`,
        ],
      },
      {
        id: "what-carries-over",
        heading: "Formulas, sheets and macros",
        body: [
          "Formulas do not come across as formulas. Each cell is printed as the result it shows, which suits a month-end report or an audit folder: later edits to the workbook never change the PDF.",
          "There is no sheet picker, so the whole workbook goes to the converter. To send just one sheet, copy it into a new workbook and convert that. A macro-enabled .xlsm is refused as soon as you add it, before anything uploads; save a copy as .xlsx first.",
          `${nameOf("excel-to-pdf")} converts one spreadsheet per job; add several at once and they convert in turn, as a batch. To hand them over as a single file, combine the PDFs with ${nameOf("merge-pdf")}. For Word documents, ${nameOf("word-to-pdf")} works the same way.`,
        ],
      },
      {
        id: "where-your-file-goes",
        heading: "Where your spreadsheet goes",
        body: [
          `The conversion does not happen on your computer. Your spreadsheet travels over an encrypted connection to our secure server, is kept only for its job, and is deleted when that job ends, whether it worked or not. The finished PDF's download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and a daily storage rule erases the stored copy after that.`,
          `The page fetches the PDF as soon as it is ready, so the Download button saves the copy already in your tab. Files over ${ceilingMb("excel-to-pdf")} MB are refused when you add them, before anything is uploaded.`,
        ],
      },
    ],
    faq: [
      {
        question: "Can I choose which sheets go into the PDF?",
        answer:
          "Not on this page: there is no sheet picker, and the whole workbook goes to the converter. Copy the sheet you want into a new workbook and convert that.",
      },
      {
        question: "Why are my columns split across pages?",
        answer: `Because, left as it is, the converter follows the workbook's own page setup. Tick ${FIT_COLUMNS_TO_WIDTH_LABEL}, with Landscape under ${ORIENTATION_LABEL} if the sheet is wide, and every column fits across each page while rows carry on to the next. Or tick ${ONE_PAGE_PER_SHEET_LABEL} to make each sheet a single page sized to fit, CSV files included.`,
      },
      {
        question: "Which files can I convert?",
        answer: `Excel workbooks in .xlsx or the older .xls format, CSV files and OpenDocument spreadsheets (.ods), one per conversion, up to ${ceilingMb("excel-to-pdf")} MB. A macro-enabled .xlsm is refused; save a copy as .xlsx and convert that.`,
      },
      {
        question:
          "Why did my CSV come out as one column, or with strange letters?",
        answer: `One column means the file uses a separator other than the one it was read with, often a semicolon; strange letters mean it was saved in another character set. Set ${CSV_DELIMITER_LABEL} and ${CSV_CHARSET_LABEL} in the tool, both shown when you add a .csv, and convert again.`,
      },
      {
        question: "Can I convert a password-protected workbook?",
        answer:
          "No. The page has no password field, so a workbook that asks for a password to open cannot be converted. Remove the password in your spreadsheet app, save a copy, and convert the copy.",
      },
      {
        question: "Is my spreadsheet uploaded?",
        answer: `Yes. It travels over an encrypted connection to our secure server, which deletes it when the conversion job ends. The PDF's download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and a daily storage rule erases the stored copy.`,
      },
    ],
    published: "2026-10-31",
    updated: "2026-11-28",
  },
  {
    slug: "how-to-convert-powerpoint-to-pdf",
    title: "How to convert PowerPoint to PDF",
    description:
      "Turn a PowerPoint deck, show or template, or an .odp, into a PDF with one slide per page, made by LibreOffice on a secure server that deletes your file.",
    tools: ["powerpoint-to-pdf", "merge-pdf", "word-to-pdf"],
    keywords: [
      "how to convert powerpoint to pdf",
      "powerpoint to pdf",
      "pptx to pdf",
      "ppt to pdf",
      "odp to pdf",
      "save slides as pdf",
      "convert presentation to pdf",
      "powerpoint handout pdf",
      "3 slides per page with lines",
    ],
    intro: [
      `To convert a PowerPoint presentation to PDF, open ${nameOf("powerpoint-to-pdf")}, add your .pptx, .ppt, .odp, .ppsx, .pps, .potx or .pot file, press Convert to PDF, and download the result. You get one slide per page, and anyone can open it without PowerPoint.`,
      "Each page keeps the slide's shape, so a widescreen deck is not squeezed onto a paper size. Text typed into text boxes stays text you can search and copy; words inside a picture stay part of the picture.",
      `${nameOf("powerpoint-to-pdf")} runs on a secure server. Your deck, up to ${ceilingMb("powerpoint-to-pdf")} MB, travels over an encrypted connection and is deleted when the job ends; the download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes. No account is needed.`,
    ],
    steps: [
      `Open the ${nameOf("powerpoint-to-pdf")} tool.`,
      "Drag your .pptx, .ppt, .odp, .ppsx, .pps, .potx or .pot onto the box that says “Add your presentation, or browse”, or click it to choose the file. Remove swaps it for another.",
      "To have speaker notes or hidden slides in the PDF, tick Include speaker notes or Include hidden slides; otherwise both are left out.",
      `To print the deck, choose how many slides go on a sheet under ${HANDOUT_LABEL}; leave it off for one slide per page.`,
      "Press Convert to PDF. The deck uploads over an encrypted connection, and the button follows the job while LibreOffice converts it.",
      `When “Your PDF is ready.” appears, press Download. The link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, so save the PDF before you close the tab.`,
      "Skim the pages before you send them: a missing font or an elaborate effect can come out slightly different.",
    ],
    sections: [
      {
        id: "what-the-pdf-looks-like",
        heading: "What the PDF looks like",
        body: [
          "The slides are drawn by LibreOffice, the open-source office suite, not by Microsoft PowerPoint, using its standard PDF settings. The result is usually close to what you see in PowerPoint, but not pixel for pixel: a font our server lacks is swapped for a stand-in, which can move a line break or overflow a text box, and complex effects or some SmartArt may be drawn differently.",
          "Animations do not carry over, so bullet points that appeared one click at a time all show together. Speaker notes and slides marked hidden are left out unless you tick Include speaker notes or Include hidden slides.",
        ],
      },
      {
        id: "handouts",
        heading: "Handouts: several slides on a sheet",
        body: [
          `Under ${HANDOUT_LABEL}, choose ${HANDOUT_COUNTS.slice(0, -1).join(", ")} or ${HANDOUT_COUNTS.at(-1)} slides per sheet, on ${labelOf(N_UP_SHEETS, "a4")} or ${labelOf(N_UP_SHEETS, "letter")}. The ${HANDOUT_LINED_COUNT} to a sheet has ruled lines beside each slide for handwritten notes; the others fill the sheet across, then down, turned whichever way shows the slides larger. Each slide has a thin border.`,
          `Your browser makes the handout from the finished PDF, so nothing is uploaded a second time, and choosing another count after the job lays out the same PDF again. The text stays text, but links do not work on the sheets, and a handout cannot be combined with notes pages. For other sheet sizes, margins or up to ${N_UP_COUNTS.at(-1)} pages to a sheet, convert without a handout and use ${nameOf("n-up-pdf")}.`,
        ],
      },
      {
        id: "several-decks-and-other-formats",
        heading: "Several decks, and other presentation apps",
        body: [
          `The tool converts one presentation per job; add several decks at once and they convert in turn, as a batch. For a whole workshop, tick ${COMBINE_PDFS_LABEL} before you start and download them as one PDF in the order you added them; to pick pages or mix in other PDFs, use ${nameOf("merge-pdf")}. Word documents go through ${nameOf("word-to-pdf")} the same way.`,
          "PowerPoint's .pptx and .ppt, its Show files .ppsx and .pps, its templates .potx and .pot, and OpenDocument's .odp are accepted; any other type is refused before anything is uploaded. From Google Slides, download the deck as a Microsoft PowerPoint file first. From Keynote, export it to PowerPoint, then convert that file here.",
        ],
      },
      {
        id: "where-your-deck-goes",
        heading: "Where your deck goes",
        body: [
          `Your presentation travels over an encrypted connection to our secure server and is deleted when the job finishes, whether it worked or not. The finished PDF's download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and a daily storage rule erases the stored copy after that.`,
          `A deck over ${ceilingMb("powerpoint-to-pdf")} MB is refused as soon as you pick it, before anything is uploaded. Decks that big usually carry large photos or video; PowerPoint's Compress Pictures command can shrink them before you try again.`,
        ],
      },
    ],
    faq: [
      {
        question: "Can I print 3 slides per page with lines for notes?",
        answer: `Yes. Under ${HANDOUT_LABEL} choose "${handoutCountLabel(HANDOUT_LINED_COUNT)}" before or after you convert, then print the download at one page per sheet.`,
      },
      {
        question: "Are speaker notes included?",
        answer:
          "Only if you tick Include speaker notes: after all the slides, the PDF then has a notes page for each one, with the slide and its notes. Hidden slides are left out unless you tick Include hidden slides.",
      },
      {
        question: "Why do some slides look different in the PDF?",
        answer:
          "LibreOffice, not PowerPoint, draws the slides. A font our server does not have is replaced by a substitute, which can move line breaks, and some effects and SmartArt may be drawn differently. Check the pages before you send them.",
      },
      {
        question: "Can I convert a password-protected presentation?",
        answer:
          "No. The page has no password field, so a deck that needs a password to open cannot be converted. Remove the password in PowerPoint, save an unprotected copy, and convert that.",
      },
      {
        question: "How big can the presentation be?",
        answer: `Up to ${ceilingMb("powerpoint-to-pdf")} MB, one deck per conversion. A bigger file is refused when you pick it, before it is uploaded.`,
      },
      {
        question: "Is my presentation uploaded?",
        answer: `Yes. It travels over an encrypted connection to our secure server, which deletes it when the job finishes. The PDF's download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and a daily storage rule erases the stored copy.`,
      },
    ],
    published: "2026-10-31",
    updated: "2026-12-27",
  },
  {
    slug: "how-to-extract-pages-from-a-pdf",
    title: "How to extract pages from a PDF",
    description:
      "Save just the pages you need as a new PDF by clicking thumbnails or typing a range, right in your browser, so the file never leaves your device.",
    tools: ["extract-pages", "split-pdf", "remove-pages"],
    keywords: [
      "how to extract pages from a pdf",
      "extract pages from pdf",
      "save pages of a pdf as a new file",
      "pull pages out of a pdf",
      "select pages from pdf",
    ],
    intro: [
      `To extract pages from a PDF, open ${nameOf("extract-pages")}, pick your file, select the pages you want, and download them as a new PDF. Every page appears as a thumbnail, so you can see exactly what you are keeping.`,
      `The work happens in your browser: the PDF stays on your device from start to finish, and there is no account to create. Your original is never changed, and the new file is named after it with -extracted added. Files up to ${ceilingMb("extract-pages")} MB are accepted.`,
      `This guide covers the ways to select pages, what the new file keeps, and when ${nameOf("split-pdf")} or ${nameOf("remove-pages")} is the better fit.`,
    ],
    steps: [
      `Open the ${nameOf("extract-pages")} tool.`,
      "Pick the PDF, or drop it on the dashed area. It stays on your device, and a grid of page thumbnails fills in.",
      "Click each page you want to keep. Hold Shift and click to select a whole run of pages at once.",
      "Or type the pages as a list, such as 1-3, 5: they are ticked as you type.",
      "Press the button under the pages to build the new file on your device. It counts your selection, so it reads Extract 4 pages when four are chosen.",
      "Press Download PDF to save the new file, or Start over to load another document.",
    ],
    sections: [
      {
        id: "selecting-pages",
        heading: "Ways to select pages",
        body: [
          "Clicking a thumbnail selects that page, and clicking it again deselects it. Holding Shift while you click selects every page between the one you touched last and this one.",
          `In a long document, typing is faster. Enter single pages and ranges separated by commas, such as 1-3, 5, and they are ticked as you type. A range can be left open: 8- runs from page eight to the end. To keep every other page, press Odd pages for 1, 3, 5 and so on, or Even pages for 2, 4, 6 and so on. Typing a list replaces the current selection, and you can fine-tune it by clicking thumbnails afterwards.`,
          "Select all, Clear, Invert, Odd pages and Even pages change the whole selection at once. Invert is handy when it is easier to click the few pages you do not want: select those, press Invert, and extract the rest.",
        ],
      },
      {
        id: "what-the-new-file-keeps",
        heading: "What the new file keeps",
        body: [
          pageToolKeeps("subset"),
          "The new PDF always follows the original page order, so picking page 9 before page 2 still gives you 2, then 9. Pages are copied as they are rather than redrawn, so text stays selectable and images are not recompressed.",
          "A link from a kept page to a page you left out is switched off, so the skipped page is not copied as a page. Two things can still come along. When a file's pages share one list of resources, as some programs write them, an image drawn only on a left-out page can still sit inside the new file, unseen; if it must not travel, black it out with Redact PDF first. And text you can see is copied as it is, so a contents page still lists sections you did not keep.",
        ],
      },
      {
        id: "related-tools",
        heading: "When another tool fits better",
        body: [
          `${nameOf("extract-pages")} always makes one combined file. To cut a document into several files, such as one per chapter or one per page, use ${nameOf("split-pdf")}; more than one piece downloads as a ZIP.`,
          `If it is quicker to name the pages to throw away, ${nameOf("remove-pages")} is the mirror image: select the pages to remove and download what is left. Both run in your browser as well.`,
        ],
      },
    ],
    faq: [
      {
        question: "Is my PDF sent to a server when I extract pages?",
        answer:
          "No. Extract Pages runs entirely in your browser, and the file stays on your device from start to finish.",
      },
      {
        question: "Can I put the extracted pages in a different order?",
        answer:
          "Not in this tool: the new PDF follows the original order whatever order you click in. Use Organize Pages afterwards if you need to rearrange them.",
      },
      {
        question: "Does the new PDF keep bookmarks and form fields?",
        answer: pageToolKeepsAnswer("subset"),
      },
      {
        question: "How do I save each page as its own PDF?",
        answer: `Use ${nameOf("split-pdf")} instead. ${nameOf("extract-pages")} always produces one file; Split PDF can make one file per page and gives you the pieces as a ZIP.`,
      },
      {
        question: "Why won't my PDF open?",
        answer: `The message on screen names the cause. A file over ${ceilingMb("extract-pages")} MB is too large. An encrypted PDF, even one that only restricts printing or copying, opens here with its owner password, typed in the Owner password field under the message and checked in your browser (the password that opens it works too when its author set no restrictions); Unlock PDF can instead make a decrypted copy you can bring back here. Unlike this tool, Unlock PDF runs on our secure server rather than in your browser.`,
      },
    ],
    published: "2026-10-31",
    updated: "2026-12-28",
  },
  {
    slug: "how-to-summarize-a-pdf",
    title: "How to summarize a PDF with AI",
    description:
      "Get an AI summary of a PDF as paragraphs, bullet points or an outline, brief to detailed, with an optional focus. No account needed.",
    tools: ["summarize-pdf", "ocr-pdf", "translate-pdf"],
    keywords: [
      "how to summarize a pdf",
      "summarize pdf",
      "ai pdf summarizer",
      "pdf summary",
      "summarize a pdf online",
      "tl;dr of a pdf",
    ],
    intro: [
      `To summarize a PDF, open ${nameOf("summarize-pdf")}, add your file, choose a length and a format, and press Summarize PDF. An AI model writes a summary of the document's text, which appears on the page to read and copy; you can also save it as plain text, as Markdown, or as a ZIP that adds a record of the model.`,
      "Use the summary to decide what to read, not in place of reading. The model is told to work only from the document's text and to add no facts, yet a summary can still leave a point out or get one wrong, so check anything you plan to act on against the original pages.",
      `${nameOf("summarize-pdf")} is one of the AI tools, so the work does not happen in your browser. Your PDF uploads over an encrypted connection to our secure server, which extracts the selectable text and sends that text, not the file, to a third-party AI provider. Your PDF is deleted when the job ends, and the download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes. No account is needed.`,
    ],
    steps: [
      `Open the ${nameOf("summarize-pdf")} tool.`,
      "Drop your PDF on the box that says “Add your PDF, or browse”, or click it to choose the file. It takes one PDF with selectable text; for a scan, run OCR PDF first.",
      `Pick a length under Summary length (${listOr(Object.values(SUMMARY_LENGTH_LABEL))}) and a shape under Format (${SUMMARY_FORMAT_NAMES}). The page starts on ${SUMMARY_LENGTH_LABEL[DEFAULT_SUMMARY_LENGTH]} and ${SUMMARY_FORMAT_LABEL[DEFAULT_SUMMARY_FORMAT]}.`,
      `Optionally, type up to ${SUMMARY_FOCUS_CHARS} characters in Focus (optional), such as “deadlines and costs”, to say what the summary should pay attention to.`,
      "Press Summarize PDF. Your PDF uploads over an encrypted connection to our secure server, and the button follows the job while the model writes.",
      `Read the summary on the page and press Copy summary to paste it elsewhere, or download it as plain text, as Markdown or as the ZIP; report.pdf comes back as ${SUMMARY_EXAMPLE_ZIP}. Our server's link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, so save what you need to your device.`,
    ],
    sections: [
      {
        id: "choosing-length-and-format",
        heading: "Choosing a length, a format and a focus",
        body: [
          "Brief asks for a short TL;DR followed by the key points, which suits a report you need to grasp before a meeting. Standard covers the main points, and Detailed works through every major section.",
          `The format sets the shape: ${SUMMARY_FORMAT_NAMES}. A section outline under headings is useful for comparing several papers side by side. The focus line asks the model to pay special attention to what you name, such as payment terms or risks; leave it empty for a general summary.`,
          `You can also ${SUMMARIZE_PAGE_CHOICE} instead of the whole document. ${SUMMARIZE_SECTIONS_NEED_BOOKMARKS} Only the part you choose is sent to the AI model, and the result says which pages the summary covers.`,
          `The model is told to write in the document's own language, so a Spanish report should come back summarized in Spanish. There is no setting for a different summary language; for the full text in another language, use ${nameOf("translate-pdf")}.`,
        ],
      },
      {
        id: "what-you-get-back",
        heading: "What you get back",
        body: [
          "The summary appears on the page, with Copy summary and a download each for the plain text and the Markdown. The full download is a ZIP holding summary.md, summary.txt, manifest.json and README.txt. The Markdown and plain-text files hold the same summary; the manifest and README record which provider and model wrote it and the options you chose.",
          `The model reads a bounded amount of the document's text, and the exact figure is stated on the Summarize PDF page itself. Past that point the summary covers only the pages that fit, taken in page order, and both the results panel and summary.md name the pages that were read. Files themselves are capped at ${ceilingMb("summarize-pdf")} MB.`,
        ],
      },
      {
        id: "allowance-and-privacy",
        heading: "The free allowance and where your text goes",
        body: [
          `Summaries are free, within a daily allowance. ${aiAllowanceFactFor("summarize-pdf")} The charge is taken when the job is submitted, so a job our server refuses or that fails still uses it.`,
          "Our server sends the PDF's extracted text, with your length, format and focus, to a third-party AI provider; the PDF file itself is never sent to the provider. The settings in our provider account that would let it use this text to improve its models are switched off, though the provider may keep what it receives for a limited time to watch for abuse. Section 3 of our privacy policy covers the provider's side.",
        ],
      },
      {
        id: "scanned-pdfs-need-ocr-first",
        heading: "Scanned PDFs need OCR first",
        body: [
          `The tool reads only text stored in the PDF as text. A scan is a picture of text, so a PDF with no text layer is turned away with a message pointing you to ${nameOf("ocr-pdf")}. Your browser checks for text before the upload starts, so that refusal takes nothing from the allowance.`,
          `Run the scan through ${nameOf("ocr-pdf")} with the document's language selected, then bring the result back to ${nameOf("summarize-pdf")}.`,
        ],
      },
    ],
    faq: [
      {
        question: "Is the AI summary accurate?",
        answer:
          "Treat it as a reading aid. The model is told to use only the document's text and add no facts, figures or names, but a summary can still leave out a point or state it wrongly. Check anything you plan to rely on against the original pages.",
      },
      {
        question: "How many PDFs can I summarize for free?",
        answer: aiAllowanceFactFor("summarize-pdf"),
      },
      {
        question: "Who sees the text of my PDF?",
        answer: `A third-party AI provider receives the extracted text and your options; the PDF file never reaches it. Our server deletes your PDF when the job ends, and the download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes.`,
      },
      {
        question: "How long a PDF can it summarize?",
        answer: `Files up to ${ceilingMb("summarize-pdf")} MB can be added, and the model reads a bounded amount of their text, stated on the Summarize PDF page. Past that, the summary covers only the pages that fit, taken in page order, and the result names the pages that were read.`,
      },
      {
        question: "Can it summarize a scanned PDF?",
        answer: `Not directly. Run it through ${nameOf("ocr-pdf")} first to add a text layer, then summarize the result. A PDF with no text is refused before it uploads, so it costs nothing from the allowance.`,
      },
    ],
    published: "2026-10-31",
    updated: "2026-11-16",
  },
  {
    slug: "how-to-convert-pdf-to-pdfa",
    title: "How to convert a PDF to PDF/A",
    description: `Convert a PDF to ${PDFA_LEVEL_NAMES} for archiving with Ghostscript on a secure server, and read what it dropped before you download. No account needed.`,
    tools: ["pdf-to-pdfa", "ocr-pdf", "unlock-pdf"],
    keywords: [
      "how to convert pdf to pdf/a",
      "pdf to pdf/a",
      "convert pdf to pdfa",
      "pdf/a-2b",
      "save pdf as pdf/a",
      "archive pdf",
    ],
    intro: [
      `To convert a PDF to PDF/A, open ${nameOf("pdf-to-pdfa")}, add your PDF, press Convert to PDF/A, read any notes, and download the copy. PDF/A is the archiving form of PDF, meant for documents that must still open and look the same years from now. The copy is ${PDF_A_STANDARD} unless you pick another level: ${PDFA_LEVEL_NAMES}.`,
      "The copy is rewritten by Ghostscript, the open-source PDF engine, with the PDF/A setting for your level switched on. Conformance level b (basic) is about how the pages look; the tagged structure that level a requires is not added. Nothing checks the result against the PDF/A specification afterwards, so treat it as a best-effort conversion, not a certificate.",
      `${nameOf("pdf-to-pdfa")} runs on a secure server, because that is where Ghostscript is installed. Your PDF, up to ${ceilingMb("pdf-to-pdfa")} MB, travels over an encrypted connection and is deleted once the job is over; the download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes. No account is needed.`,
    ],
    steps: [
      `Open the ${nameOf("pdf-to-pdfa")} tool. The badge at the top reads Secure server when conversion is available; otherwise Convert to PDF/A stays off and nothing is sent.`,
      "Drop a PDF on the area that says “Add a PDF, or browse”, or click it to choose the file. Remove, beside its name, swaps it for another; two or more PDFs open a batch list.",
      `Leave ${PDFA_LEVEL_LABEL} on ${PDF_A_STANDARD} unless your archive or portal names another level; then pick it.`,
      "Press Convert to PDF/A. Your PDF uploads over an encrypted connection to our secure server, and the button follows the job while Ghostscript rewrites it.",
      "If Ghostscript reported anything, “What PDF/A could not keep” lists it above “Your PDF/A file is ready.” Read it before you replace your original.",
      `Press Download to save the copy: report.pdf comes back as ${PDFA_EXAMPLE_OUT}. The link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, so save it before you close the tab.`,
      "If an archive or portal asked for PDF/A, check the copy with its own checker before you submit it.",
    ],
    sections: [
      {
        id: "what-the-conversion-drops",
        heading: "What the conversion drops, and how you find out",
        body: [
          "Some of what a PDF can carry has no place in PDF/A. Ghostscript is told to drop it and carry on rather than abandon the job, and what it reports while doing so is shown above your download in its own words, with any line that names a file path held back. The line you are most likely to meet ends in “discarding DOCINFO”: DOCINFO is the older place a PDF keeps its title, author and producer, and the notice is about the original's copy of it.",
          `Before Ghostscript runs, our server reads your PDF's ${CARRIED_DOCINFO_WORDS} and has Ghostscript write them into the PDF/A copy. ${CARRIED_DOCINFO_RULE} Open the copy's document properties to see what arrived.`,
          PDFA_COLOUR_NOTE,
          "PDF/A also requires every font to be embedded. Where your original only names a font without carrying it, Ghostscript uses one from its own set; on our secure server, NimbusSans was seen standing in for Helvetica. The notes do not report that swap, so compare the copy with the original page by page before you rely on it.",
        ],
      },
      {
        id: "what-is-checked",
        heading: "What is checked, and what is not",
        body: [
          `Before the copy is returned, our server checks that it is not empty, that it has a PDF header and end-of-file marker, and that it declares the level you picked (for ${PDF_A_STANDARD}, PDF/A identification part ${PDFA_EXPECTED_PART} and conformance ${PDFA_EXPECTED_CONFORMANCE}) in its metadata, plus an embedded colour profile. If either declaration is missing, or names another level, no file is returned. ${PDFA_PICTURES_SENTENCE}`,
          "A declaration is not proof of conformance. If a university repository, court or records system needs PDF/A, run its own checker, or an independent validator such as veraPDF, on the copy.",
        ],
      },
      {
        id: "scans-and-passwords",
        heading: "Scans, passwords and damaged files",
        body: [
          `Converting a scan to PDF/A does not make its text searchable: a scanned page stays a picture of words. Run it through ${nameOf("ocr-pdf")} first, which adds a searchable text layer on our secure server, then convert that file and search the PDF/A copy to confirm the words survived.`,
          `The page has no password field, so Ghostscript is never given one. If your file asks for a password when it opens, ${nameOf("unlock-pdf")} removes it once you enter that password; then convert the unlocked copy. The PDF/A copy is written without encryption, which PDF/A does not allow in any case.`,
          "A digitally signed PDF loses its signatures as valid ones, because the conversion rewrites the whole file. Your browser checks for signatures before anything is uploaded; if it finds any, the panel says how many and waits until you confirm. Keep the signed original beside the PDF/A copy.",
          `Our server first looks for a PDF header in your file and an end-of-file marker after it. A file with no header is refused as one that could not be read as a PDF. A file with no end, such as a download that stopped partway, is refused as damaged. Download it again if you can; if not, ${nameOf("repair-pdf")} may be able to rebuild it, though not every cut-off file can be saved.`,
        ],
      },
      {
        id: "where-your-pdf-goes",
        heading: "Where your PDF goes",
        body: [
          `Your PDF travels over an encrypted connection to our secure server, where Ghostscript works in a temporary folder that a cleanup step deletes whether or not the conversion worked. The stored upload is deleted once the job ends, or held for a retry if the job hit a temporary error. The PDF/A copy's download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and a daily storage rule erases the stored copy after that.`,
        ],
      },
    ],
    faq: [
      {
        question: "Will the converted file pass a PDF/A validator?",
        answer: `It targets the level you picked, ${PDF_A_STANDARD} unless you changed it, but pdf.xyz runs no PDF/A validator. Our server checks that the copy declares that level and carries a colour profile, and returns no file if it does not; a declaration is not proof, so check the copy with the validator your archive uses.`,
      },
      {
        question: "Can I convert to a different PDF/A level?",
        answer: `Yes, within level b: ${PDFA_LEVEL_LABEL} offers ${PDFA_LEVEL_NAMES}, starting on ${PDF_A_STANDARD}. PDF/A-1 does not allow transparency, so compare the pages of a PDF/A-1b copy. The a and u levels, which need tagged structure and guaranteed Unicode text, are not offered.`,
      },
      {
        question: "What does “discarding DOCINFO” mean?",
        answer: `Ghostscript found text in your original's older information dictionary, where the title, author and producer live, that it could not carry into PDF/A's metadata, and dropped that copy of it. Our server writes the ${CARRIED_DOCINFO_WORDS} into the PDF/A file separately. ${CARRIED_DOCINFO_RULE} So check the copy's document properties to see what arrived.`,
      },
      {
        question: "Does PDF/A make a scanned PDF searchable?",
        answer: `No. A scanned page stays a picture of text. Run the scan through ${nameOf("ocr-pdf")} first, then convert the result and search the PDF/A copy to check the words came through.`,
      },
      {
        question: "Is my PDF uploaded?",
        answer: `Yes. Ghostscript runs on our secure server, so the PDF travels there over an encrypted connection and is deleted once the job ends. The PDF/A copy's download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and a daily storage rule erases the stored copy.`,
      },
    ],
    published: "2026-10-31",
    updated: "2026-12-27",
  },
  {
    slug: "how-to-convert-pdf-to-png",
    title: "How to convert a PDF to PNG images",
    description: `Save PDF pages as lossless PNG images at a DPI you choose, all pages or only some, in colour, grayscale or black and white. Your PDF stays on your device.`,
    tools: ["pdf-to-png", "pdf-to-jpg", "extract-images"],
    keywords: [
      "how to convert pdf to png",
      "pdf to png",
      "convert pdf to png",
      "save pdf page as png",
      "pdf to png high resolution",
      "pdf page to image",
    ],
    intro: [
      `To convert a PDF to PNG, open ${nameOf("pdf-to-png")}, add your PDF, choose a resolution, and press the Render button. Each page becomes one PNG picture of the whole page, with its text, drawings and photos together. A single page downloads as one PNG; more than one arrives as a ZIP.`,
      "PNG is lossless: every pixel is kept exactly, so small type and thin lines keep clean edges instead of the smudges JPEG compression can leave around them. The cost is larger files, and as with any picture of a page, the words in it can no longer be selected or searched.",
      `The pages are drawn in your browser by pdf.js, a PDF renderer bundled with the site, so your PDF stays on your device and there is no account to create. Each PDF can be up to ${ceilingMb("pdf-to-png")} MB.`,
    ],
    steps: [
      `Open the ${nameOf("pdf-to-png")} tool.`,
      "Drop your PDF on the panel that says “Drop your PDF here, or browse”, or click it to choose the file. Its name, page count and size appear once it has loaded.",
      `Under Resolution, pick ${RASTER_RESOLUTION_CHOICES}.`,
      `Under Pages, keep All pages, or click Select pages and type the pages you want, such as 1-3, 5, or press them on the thumbnails drawn below the box. Under Colour, keep ${PNG_COLOUR} or pick ${PNG_GRAY} or ${PNG_BW}.`,
      "Press the Render button. It counts the pages it will draw, so it reads Render 3 pages when three are chosen, and a progress count follows each page.",
      `Press Download PNG for a single page, or Download ZIP when there are several. Each of the first ${RASTER_PREVIEW_LIMIT} pages also has its own download button on its preview.`,
    ],
    sections: [
      {
        id: "choosing-a-resolution",
        heading: "Choosing a resolution",
        body: [
          `DPI is how many pixels each inch of the page becomes. ${presetText(PNG_SCREEN)} suits a page read on a monitor or in a chat, ${presetText(rasterPreset("high"))} is a sharper all-rounder, and ${presetText(PNG_PRINT)} is for printing or zooming in on small print. Doubling the DPI roughly quadruples the pixels on a page, so files grow and rendering slows.`,
          `${DEFAULT_RESOLUTION_LABEL} is selected the first time you use the tool. After that, this browser remembers the resolution and colour you last rendered with in ${nameOf("pdf-to-png")} or ${nameOf("pdf-to-jpg")}, and a PDF of more than ${LARGE_RASTER_PAGES} pages opens at ${PNG_SCREEN.label}, with a note saying why: every page is held in memory as an image, and a long document at a high resolution is the job most likely to run a browser tab out of memory. You can still pick another resolution before you render.`,
          `Neither side of a page image may exceed ${PNG_MAX_PX} pixels. At ${PNG_PRINT.label}, a page longer than ${PNG_PRINT_CAP_IN} inches on a side, such as a poster or a drawing, is rendered below the preset rather than failing, and the result says what resolution it got.`,
        ],
      },
      {
        id: "pages-and-colour",
        heading: "Choosing pages and colour",
        body: [
          `Select pages takes single pages and ranges separated by commas, the same way ${nameOf("extract-pages")} reads them: 1-3, 5 gives four pages, and 8- runs from page eight to the end. Only those pages are rendered, and the Render button counts them.`,
          `${PNG_GRAY} draws the pages in shades of gray instead of ${PNG_COLOUR.toLowerCase()}. The files are still ordinary PNGs holding gray pixels, not one-channel grayscale images. ${PNG_BW} cuts each page into pure black and white and saves it as a true 1-bit PNG, far smaller for pages of text. If you need a gray PDF rather than images, ${nameOf("grayscale-pdf")} makes one.`,
        ],
      },
      {
        id: "what-you-download",
        heading: "What you download",
        body: [
          `A one-page PDF saves as a single image named after the file: logo.pdf gives ${PNG_EXAMPLE_SINGLE}. With more than one page rendered, the images come in one ZIP, numbered with leading zeros so they sort in reading order: all pages of a ${PNG_EXAMPLE_PAGES}-page manual.pdf give ${PNG_EXAMPLE_ZIP}, starting with ${PNG_EXAMPLE_FIRST}. A page keeps its number from the document when you pick only some, so page 7 of that manual is ${PNG_EXAMPLE_PAGE_7}.`,
          `Pages are painted onto white unless you pick ${RASTER_BACKGROUNDS.find((b) => b.id === "transparent")!.label} under ${RASTER_BACKGROUND_LABEL}: then whatever the page does not paint is see-through, which suits a logo or signature, though a page that paints its own white rectangle stays white. If a picture inside the PDF cannot be decoded, it comes out blank while the rest of the page renders, and the result gives the number of images affected across the document.`,
        ],
      },
      {
        id: "png-jpg-or-embedded-images",
        heading: "PNG, JPG, or the images inside the PDF",
        body: [
          `PNG suits text, line drawings, charts and screenshots. For photo-heavy pages, ${nameOf("pdf-to-jpg")} usually makes smaller files, with the same resolution and page choices.`,
          `Both draw whole pages. To save the photos embedded in a PDF at their own resolution instead of pictures of whole pages, use ${nameOf("extract-images")}, which also runs in your browser.`,
        ],
      },
    ],
    faq: [
      {
        question: "Is my PDF sent anywhere when I convert it to PNG?",
        answer:
          "No. pdf.js draws the pages inside your browser tab and the PNG files are made there too, so the PDF stays on your device from start to finish.",
      },
      {
        question: "Is PNG or JPG better for PDF pages?",
        answer: `PNG is lossless, which suits text, line drawings and flat colour. JPEG is built for photographs and usually makes smaller files from photo-heavy pages; ${nameOf("pdf-to-jpg")} offers the same resolutions. Neither keeps the text selectable.`,
      },
      {
        question: "Can I convert just one page?",
        answer: `Yes. Click Select pages under Pages and type its number. A single page downloads on its own as a PNG and keeps its page number in the file name, as in ${PNG_EXAMPLE_PAGE_7}.`,
      },
      {
        question: "Why does my PNG have fewer pixels than the DPI I chose?",
        answer: `Because the page is large. No side of an image may pass ${PNG_MAX_PX} pixels, so at ${PNG_PRINT.label} a page longer than ${PNG_PRINT_CAP_IN} inches is rendered lower, and the result panel says at what DPI.`,
      },
      {
        question: "Can it convert a password-protected PDF?",
        answer: `Yes, if you know the password. A PDF that needs one to open stops while loading, with a ${PDF_PASSWORD_LABEL} field under the message. Type the password there: it is checked in your browser and stays on your device. If the author also restricted the PDF, it has to be the owner password. A PDF that opens without a password and only restricts printing or copying converts like any other.`,
      },
    ],
    published: "2026-10-31",
    updated: "2026-12-28",
  },
  {
    slug: "how-to-convert-pdf-to-text",
    title: "How to convert a PDF to text",
    description:
      "Copy the selectable text out of a PDF into a plain UTF-8 .txt file, preview it before you save, and see which pages had none. Your PDF stays on your device.",
    tools: ["pdf-to-text", "ocr-pdf", "pdf-to-markdown"],
    keywords: [
      "how to convert pdf to text",
      "pdf to text",
      "pdf to txt",
      "extract text from pdf",
      "copy text from pdf",
      "save pdf as text file",
    ],
    intro: [
      `To convert a PDF to text, open ${nameOf("pdf-to-text")}, add your PDF, press Extract text, check the preview, and press Download TXT. You get the words stored in the PDF as a plain UTF-8 .txt file, without fonts, pictures or layout.`,
      `It reads only the text a PDF stores as text, the kind you can select in a viewer. A scanned page is a picture of words, so it gives nothing until ${nameOf("ocr-pdf")} has recognised them.`,
      `The text is read in your browser by pdf.js, so your PDF stays on your device and there is no account to create. It takes one PDF at a time, up to ${ceilingMb("pdf-to-text")} MB. You can read only some pages, and add a line before each page so the page breaks can be found in the file.`,
    ],
    steps: [
      `Open the ${nameOf("pdf-to-text")} tool.`,
      "Drop your PDF on the panel that says “Drop your PDF here, or browse”, or click it to choose the file. Its name, page count and size appear.",
      "To read only some pages, type them under Options, such as 1-3, 5; leave the box empty for every page. Tick “Add a line before each page” to start each page with a line such as “--- Page 3 ---”.",
      "Press Extract text. The button reads Extracting text… with a count of the pages read so far; Cancel stops it without saving anything.",
      `Under “Text extracted”, check the character and page counts and read the text in the scrollable box, which holds the first ${PAGE_TEXT_LIMIT.toLocaleString("en-US")} characters of a longer text. Press Copy text to put all of it on your clipboard, or select any part of the box to copy just that passage.`,
      `Press Download TXT, which shows the size of the file it will save. report.pdf is saved as ${TEXT_EXAMPLE_OUT}. Start over clears the page for another document.`,
    ],
    sections: [
      {
        id: "what-the-file-holds",
        heading: "What the text file holds",
        body: [
          "A PDF records where each run of text sits on the page rather than where its lines end, so the extractor works the breaks out from positions: a new line where the text drops down the page, and a space where the gap between letters is wide enough to be one. Pages are separated by one blank line, and no page numbers or markers are added unless you tick “Add a line before each page”. Typefaces, bold, colour, pictures and ruled lines are left behind.",
          "The file is UTF-8, which can hold every alphabet, but the PDF has to say which letter each of its shapes is. A font embedded without that map gives wrong characters or none, and this tool cannot repair them. Bengali, Hindi, Tamil, Gujarati, Punjabi and Malayalam from Word, Chrome and LibreOffice come through as words, though a few joined letters can still split one. Kannada and Telugu can still show a space inside many words. Arabic, Hebrew, Persian and Urdu come out in the order they are read, from the right, with numbers, dates and Latin words in their places. In a font that joins letters, as Calibri does in Arabic, two letters of a word can still change places, and a space can be missing or one too many. Vowel signs can end up beside their letter.",
        ],
      },
      {
        id: "reading-order",
        heading: "Reading order, columns and tables",
        body: [
          "Where a PDF stores its text out of step with the page, the extractor puts it back in reading order: a heading stored after the text under it, a running header stored last, or a page number stored first is moved to where it reads. A page stored a column at a time comes out a column at a time, and a page with rotated or vertical text keeps the order stored in the file.",
          "Horizontal alignment is lost. Columns and table cells come out as plain text, split by spaces and line breaks, so a table will not line up in a text editor.",
          `If you want paragraphs and obvious list lines kept as Markdown instead of plain text, ${nameOf("pdf-to-markdown")} reads the same selectable text, also in your browser.`,
        ],
      },
      {
        id: "pages-with-no-text",
        heading: "Pages with no text, and scanned PDFs",
        body: [
          "When some pages give nothing, the counts say how many of the document's pages the text came from, and a note names the pages with no selectable text. They may be blank, or scanned images. When no page has any text, the result reads “No selectable text found” and no file is made.",
          `For scanned pages, use ${nameOf("ocr-pdf")}. It recognises the words and can return them as a .txt file with its ${OCR_TEXT_MODE} output, or as a ${OCR_PDF_MODE} you can bring back here. Unlike this tool, ${nameOf("ocr-pdf")} runs on our secure server rather than in your browser.`,
        ],
      },
      {
        id: "hidden-text",
        heading: "Hidden text comes out too",
        body: [
          "The extractor reads every character stored on the page, not only the ones you can see. White lettering, words under a black box drawn on top of them, and the invisible layer an OCR pass adds are all extracted, which makes this a quick test of whether a redaction really removed the words.",
          `Answers typed into fillable form fields belong to the form, not the page, so they are not extracted. Run the file through ${nameOf("flatten-pdf")} first, which also works in your browser, and the entries become page text.`,
        ],
      },
    ],
    faq: [
      {
        question: "Is my PDF sent anywhere when I extract the text?",
        answer:
          "No. The text is read in your browser tab and the .txt file is made there too, so the PDF stays on your device from start to finish.",
      },
      {
        question: "What does “No selectable text found” mean?",
        answer: `No page of the PDF stores characters, usually because the pages are scans or photos, or the lettering was turned into outlines. ${nameOf("ocr-pdf")} can recognise the words and return a .txt file, but it runs on our secure server rather than in your browser.`,
      },
      {
        question: "Are columns and tables kept?",
        answer:
          "A new line on the page becomes a new line in the file, but horizontal alignment is lost. Columns and table cells come out as plain text split by spaces and line breaks.",
      },
      {
        question: "Why are my form entries missing from the text?",
        answer: `Entries typed into fillable fields are part of the form, not the page, so they are not extracted. Flatten the PDF first with ${nameOf("flatten-pdf")}, then extract the text from the flattened copy.`,
      },
      {
        question: "Can it read a password-protected PDF?",
        answer: `Not one that needs a password to open: it stops while loading and says the file is password-protected. ${nameOf("unlock-pdf")} removes that password if you know it, but it runs on our secure server. A PDF that opens without a password, even one set to forbid copying, is read like any other.`,
      },
    ],
    published: "2026-10-31",
    updated: "2026-12-27",
  },
  {
    slug: "how-to-convert-a-pdf-to-black-and-white",
    title: "How to convert a PDF to black and white",
    description: `Turn a color PDF into shades of gray for printing, right in your browser. Choose ${GRAY_DPIS} DPI; pages become images, so keep the original.`,
    tools: ["grayscale-pdf", "pdf-to-png", "ocr-pdf"],
    keywords: [
      "how to convert a pdf to black and white",
      "pdf to black and white",
      "convert pdf to grayscale",
      "make pdf grayscale",
      "black and white pdf for printing",
      "remove color from pdf",
    ],
    intro: [
      `To make a PDF black and white, open ${nameOf("grayscale-pdf")}, add your PDF, choose shades of gray or pure black and white, choose an output quality, press Convert to grayscale, and download the copy. It is ready for a monochrome printer or a portal that asks for grayscale files.`,
      "Shades of gray is the default: each pixel becomes a brightness value that counts green most and blue least, so pure red and pure green end up as two different grays, and photos and shaded charts keep their tones. Black and white goes one step further and turns every pixel pure black or pure white, which prints text crisper and makes a smaller file, but turns photos and shading into solid black and white.",
      `The conversion runs in your browser with pdf.js, so your PDF stays on your device and there is no account to create. It takes PDFs of up to ${ceilingMb("grayscale-pdf")} MB each, and two or more at once as a batch, with one output quality for them all.`,
    ],
    steps: [
      `Open the ${nameOf("grayscale-pdf")} tool.`,
      "Drop your PDF on the panel that says “Drop your PDF here, or browse”, or click it to choose the file.",
      "Under Pages, keep Shades of gray, or choose Black and white for pages of pure black and white. A batch of two or more files always gets shades of gray.",
      `Under Output quality, choose ${GRAY_PRESET_CHOICES}. ${GRAY_PRINT.label} is selected to start; ${GRAY_SCREEN.label} draws fewer pixels per page and usually makes a smaller file.`,
      "Press Convert to grayscale. A progress count follows each page, and the new PDF is put together after the last one.",
      `Press Download grayscale PDF, or Download black-and-white PDF. The copy is named after your file, so report.pdf becomes ${GRAY_EXAMPLE_OUT}, or ${grayscaleOutputName("report.pdf", "bw")} in black and white.`,
    ],
    sections: [
      {
        id: "pages-become-images",
        heading: "Every page becomes an image",
        body: [
          "The tool draws each page to an image, turns it gray, and builds a new PDF from those images alone, each page at the size the original shows it. Each page image is stored as a single-channel gray image, either losslessly compressed or as a JPEG, whichever is smaller for that page; in black and white it is a lossless one-bit image.",
          `So the copy is for printing or submitting, not for editing. Text can no longer be selected or searched, sharp vector lines become pixels, and links and bookmarks do not carry over. Form fields and comments are painted in from their saved appearance, so they can no longer be filled in or clicked. The new file's title is the original's with the word grayscale added in brackets, as in ${GRAY_EXAMPLE_TITLE} (${grayscaleTitle("Annual report", "report.pdf", "bw")} in black and white), or is made from the file name when the original has no title. Keep the original alongside it.`,
        ],
      },
      {
        id: "file-size",
        heading: "Why the file can get bigger",
        body: [
          `A page of text is a few drawing instructions in the original and a full picture in the copy, so a text-only PDF usually grows, often by a lot. A scanned or photo-heavy PDF can shrink instead. The result shows both sizes, and when the copy is larger it says so: “${GRAYSCALE_GREW_NOTE}” Black and white stores one bit a pixel instead of eight, so its copy of a text page is smaller than the shades-of-gray copy.`,
          `${GRAY_SCREEN.label} (${GRAY_SCREEN.dpi} DPI) draws fewer pixels per page than ${GRAY_PRINT.label} (${GRAY_PRINT.dpi} DPI), so it gives a lighter file that reads well on a monitor. ${GRAY_PRINT.label} keeps small type and fine lines crisper on paper, and ${GRAY_FINE.label} (${GRAY_FINE.dpi} DPI), the resolution usually asked for when images are printed, crisper still; it draws ${Math.round((GRAY_FINE.dpi / GRAY_PRINT.dpi) ** 2)} times the pixels of ${GRAY_PRINT.label}, so the file grows with it.`,
        ],
      },
      {
        id: "printing-and-portals",
        heading: "Printers, portals and charts",
        body: [
          "Converting before you print sends the printer gray pixels instead of leaving the color-to-gray mapping to its driver, and you can check the result on screen first. A print shop's or a portal's check that reads the declared color space reports grayscale, because no page image is stored in color. A check that also expects live text or vector artwork will not find any.",
          "Two chart series told apart only by hue, with similar brightness, come out as nearly the same gray. A quick conversion flags a chart that needs patterns or labels before it goes on black-and-white handouts.",
        ],
      },
      {
        id: "related-tools",
        heading: "Gray images, or searchable text again",
        body: [
          `If the text must stay selectable, ${nameOf("compress-pdf")} turns a PDF gray another way. Its optional secure-server step has a Grayscale switch: Ghostscript rewrites the PDF with every colour turned to gray instead of turning each page into a picture, ${TEXT_STAYS_SELECTABLE}. The secure-server step also makes images smaller, even at its sharpest setting, ${DEEP_COMPRESSION_PRESETS.at(-1)!.label}, which keeps images up to ${DEEP_COMPRESSION_PRESETS.at(-1)!.dpi} DPI, and like ${nameOf("ocr-pdf")} it runs on our secure server rather than in your browser.`,
          `If you want gray page images rather than a PDF, ${nameOf("pdf-to-png")} has a ${PNG_GRAY} option under Colour, and it also runs in your browser.`,
          `To make the gray copy searchable again, run it through ${nameOf("ocr-pdf")}, which adds a recognised text layer; ${GRAY_PRINT.label} gives it more pixels to read. Unlike this tool, ${nameOf("ocr-pdf")} runs on our secure server rather than in your browser.`,
        ],
      },
    ],
    faq: [
      {
        question: "Will the pages be pure black and white, with no gray?",
        answer:
          "Only if you choose Black and white under Pages. By default the tool converts to shades of gray: every color becomes a gray tone and nothing is forced to solid black or white. With Black and white every pixel becomes pure black or pure white, and pale colored text such as a light-blue link comes out black. A batch of two or more files always gets shades of gray; open a file on its own to choose Black and white.",
      },
      {
        question: "Is my PDF sent anywhere when I convert it?",
        answer: `No. Drawing the pages, turning them gray and building the new PDF all happen in your browser tab, so the PDF stays on your device. ${offlineAnswer("grayscale-pdf")}`,
      },
      {
        question: "Can I still select or search the text afterwards?",
        answer: `No. Each page is stored as one image, so the text is part of the picture. The Grayscale switch on ${nameOf("compress-pdf")}'s secure-server step rewrites the PDF in gray instead of turning each page into a picture, ${TEXT_STAYS_SELECTABLE}. ${nameOf("ocr-pdf")} can add a recognised text layer to the gray copy. Both run on our secure server rather than in your browser.`,
      },
      {
        question: "Why is the gray PDF bigger than the original?",
        answer: `Because every page is now a picture. A text-only PDF usually grows, while a scanned one can shrink. ${GRAY_SCREEN.label} draws fewer pixels than ${GRAY_PRINT.label} and usually makes a smaller file.`,
      },
      {
        question: "Does it work on password-protected PDFs?",
        answer: `Yes, with its password. An encrypted PDF is turned away when you choose it, and the message says which lock it has; under it, a password field checks the password in your browser, against the file itself, and it never leaves your device. The grayscale copy has no password or encryption, so the password that opens the file is enough only when its author restricts nothing else; otherwise, including a file that opens without a password but carries its author's restrictions, it takes the owner password.`,
      },
    ],
    published: "2026-10-31",
    updated: "2026-12-27",
  },
  {
    slug: "how-to-highlight-text-in-a-pdf",
    title: "How to highlight text in a PDF",
    description:
      "Select words on a PDF page to highlight them, set the colour and opacity, then flatten the highlight into the page or keep it as a comment. It runs in your browser.",
    tools: ["annotate-pdf", "edit-pdf", "redact-pdf"],
    keywords: [
      "how to highlight text in a pdf",
      "highlight pdf",
      "highlight text in pdf online",
      "pdf highlighter",
      "highlight a pdf for free",
      "mark up a pdf",
    ],
    intro: [
      `To highlight text in a PDF, open ${nameOf("annotate-pdf")}, add your PDF, and drag across the words you want to mark. Highlight is already chosen when the pages appear, and a see-through yellow band follows the words you select, line by line. Press Apply & download when you are done, and the marked copy downloads.`,
      "Press on the first word and drag to the last, as you would select text in a PDF viewer: the highlight covers whole words in reading order, one band per line, and a click on a word highlights just that word. Where there is no selectable text, such as a scanned page, the same drag draws a see-through box instead, so you decide how much it covers.",
      `The PDF is drawn, marked and saved in your browser, so it stays on your device, and there is no account to create. It takes one PDF of up to ${ceilingMb("annotate-pdf")} MB.`,
    ],
    steps: [
      `Open the ${nameOf("annotate-pdf")} tool.`,
      "Drop your PDF on the panel that says “Drop your PDF here, or browse”, or click it to choose the file. Its pages appear in a scrolling view, with Highlight already selected in the toolbar.",
      "Press on the first word you want to mark and drag to the last. A single click on a word marks that word; on a scanned page, the drag draws a box, and a click drops a short bar you can stretch afterwards.",
      `To change the colour, use Colour in the panel beside the page; Opacity starts at ${HIGHLIGHT_OPACITY_PCT}%. With nothing selected, these set the next highlight; to change one already on the page, click it, and the panel sets that one. Highlight stays chosen after each mark, so you can go on to the next words; Select or the Esc key ends it. On a phone, slide your finger along the words to mark them; up or down scrolls the page. With Select you can also drag a highlight to move it, or drag a handle to resize it.`,
      "Under “Highlights, drawings, notes and shapes”, beside Apply & download, keep Flatten into the page, or choose to save markups as comments instead.",
      `Press Apply & download. The copy downloads at once, named after your file: report.pdf becomes ${ANNOTATED_EXAMPLE_OUT}. Under Annotated PDF ready, Download annotated PDF saves it again.`,
    ],
    sections: [
      {
        id: "flattened-or-comments",
        heading: "Flattened into the page, or saved as comments",
        body: [
          "Flatten into the page, the choice selected to start, draws each highlight into the page itself, with its colour multiplied over the words so they stay readable. It shows in every viewer and printout, the original text stays selectable, and nothing becomes an image. The cost is that it cannot be taken out later except with an editor that changes page content, so keep the original if you may want an unmarked copy.",
          "Saving markups as comments writes each highlight as a standard PDF highlight annotation instead. A highlight made by selecting text keeps exactly the lines you selected. A box drawn by dragging where no text is level with your pointer is saved as the whole area you drew, just as the page showed it, including any space beside or between the lines and any chart or picture inside it. Where the box lies over lines of text, it is split into one piece per line, so other PDF apps can tell which words it marks. Over a picture of text, such as a scanned page, the whole highlight stays the box you drew. Other PDF apps list it as a comment and let you select, edit or delete it; there are no reply threads here.",
        ],
      },
      {
        id: "other-marks",
        heading: "Notes, drawings and covers on the same page",
        body: [
          "Highlight sits in the toolbar's Mark up group, beside Underline and Strikethrough, which mark words the same way, and Whiteout, Redact, Draw for freehand ink, Highlighter for a freehand marker stroke that tints the words without hiding them, Note for a typed note on coloured paper, and Comment for a sticky-note icon whose words open in a popup. A highlight's Style in the panel switches it between Highlight, Underline, Strikethrough and Squiggly; the Shapes group has Rectangle, Ellipse, Line and Arrow. Anything you place can be moved, resized, restyled or deleted before you apply, and Undo and Redo step back and forward.",
          `Whiteout only paints a white box: the words under it are still in the file, and search, copy and text extraction can find them. Redact removes what lies under its box. Both are always written into the page, even when the other markups are saved as comments, because a comment can be deleted by whoever opens the file. For a document you need to hand over with words removed, ${nameOf("redact-pdf")} also works in your browser and can search the text for what to remove.`,
          `${nameOf("edit-pdf")} opens the same editor on Select, with the same Highlight in its toolbar, for when you also need to change the PDF's own words.`,
        ],
      },
      {
        id: "locked-and-signed-pdfs",
        heading: "Locked, restricted and signed PDFs",
        body: [
          `A PDF that needs a password to open has to be unlocked first; ${nameOf("unlock-pdf")} removes the password if you know it, but it runs on our secure server rather than in your browser. A PDF that opens without a password but whose author restricted changes opens here with the author's rules in force: if the author allows comments, highlights are always saved as comments and the copy keeps the author's encryption, and if not, the mark-up tools stay locked. Typing the owner password into the page unlocks every tool for that file.`,
          "On an ordinary PDF, the file's Creator and Producer become this site's name. A PDF that carries a digital signature, and is not password-protected, keeps its original bytes, and your highlights are appended after them as an update, so the signature still verifies for the version that was signed, though a viewer will show the document changed afterwards. Its pages, text, bookmarks and form fields are otherwise kept.",
        ],
      },
    ],
    faq: [
      {
        question: "Can I highlight text by selecting it, like in a PDF viewer?",
        answer:
          "Yes. Press on a word and drag to the last word you want: the highlight follows the selected text in reading order, whole words, one band per line, and those bands are what is saved, flattened or as a comment. A click on one word highlights that word. Underline and Strikethrough, beside Highlight in the toolbar, work the same way. Pressing where there is no selectable text draws a box instead.",
      },
      {
        question: "Can I change the highlight colour?",
        answer: `Yes. Use Colour in the panel beside the page, which opens your browser's colour picker; highlights start yellow at ${HIGHLIGHT_OPACITY_PCT}% opacity. Set it before you drag to colour the next highlight, or select one already on the page to change just that one.`,
      },
      {
        question: "Can I remove a highlight after saving?",
        answer:
          "Saved as a comment, yes: a PDF app that edits comments can select and delete it. Flattened, only with an editor that can change page content, because the highlight is drawn into the page. Before you press Apply & download, any highlight can be selected and deleted, or undone.",
      },
      {
        question: "Can I highlight freehand, like with a marker?",
        answer:
          "Yes. Highlighter, beside Draw in the Mark up group, follows your pointer with a wide, see-through yellow stroke. Its colour is multiplied over the page, as a highlight's is, so the words under it stay dark and readable rather than being painted over. Width, colour and opacity are set in the panel beside the page.",
      },
      {
        question: "Can I highlight a scanned PDF?",
        answer: `Yes. On a page with no selectable text, the drag draws a box over the page, so it works on a picture of text too. Saved as a comment, it stays the box you drew, because there are no text lines under it to fit to. To make the words searchable as well, run the scan through ${nameOf("ocr-pdf")} first, which runs on our secure server rather than in your browser.`,
      },
      {
        question: "Is my PDF sent anywhere when I highlight it?",
        answer:
          "No. The PDF is read, marked and saved by code running in your browser tab. If you also add a note in a script beyond the Western European character set, the page fetches a Noto typeface from this site to draw it; your PDF is not sent.",
      },
    ],
    published: "2026-10-31",
    updated: "2026-12-28",
  },
  {
    slug: "how-to-chat-with-a-pdf",
    title: "How to chat with a PDF using AI",
    description:
      "Ask a PDF questions and get AI answers from its text, with [p.N] page citations to check and follow-up questions. Scans need OCR first. No account needed.",
    tools: ["chat-with-pdf", "ocr-pdf", "summarize-pdf"],
    keywords: [
      "how to chat with a pdf",
      "chat with pdf",
      "ask questions about a pdf",
      "ai pdf chat",
      "talk to a pdf",
      "pdf question answering",
    ],
    intro: [
      `To chat with a PDF, open ${nameOf("chat-with-pdf")}, add your PDF, type a question in the Your question box, and press Ask the PDF. An AI model answers from the document's text and marks the pages it drew on as [p.N], and the box then becomes Ask a follow-up for your next question.`,
      "Use the answers to find your way around a document, not in place of reading it. The model is told to answer only from the document's text, to use no outside knowledge, and to say plainly when the answer is not there, yet nothing checks an answer against the pages afterwards, so an answer can still be wrong. Each answer carries a reminder to check it against your PDF.",
      `${nameOf("chat-with-pdf")} is one of the AI tools, so the work does not happen in your browser. With each question, your PDF uploads over an encrypted connection to our secure server, which extracts the selectable text and sends that text, with your question and the recent exchanges, to a third-party AI provider; the PDF file itself is never sent to the provider. The upload is deleted when the job ends, and our server's link to each answer stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes. No account is needed.`,
    ],
    steps: [
      `Open the ${nameOf("chat-with-pdf")} tool. Ask the PDF works once the status badge reads Secure server.`,
      "Drop one PDF on the box that says “Add your PDF, or browse”, or click it to choose the file. It needs selectable text; for a scan, run OCR PDF first.",
      `Type your question in the Your question box, up to ${CHAT_QUESTION_CHARS} characters, in plain language: the notice period in a lease, say, or the total due on an invoice.`,
      "Press Ask the PDF. Your PDF uploads over an encrypted connection to our secure server, and the button follows the job while the model answers.",
      "Read the answer in the conversation above the box. Where it shows a [p.N] marker, open that page of your PDF and check the wording before you rely on it.",
      `For another question, type in Ask a follow-up and press Send follow-up. Each answer has a button named after its ZIP that saves it to your device: lease.pdf gives ${CHAT_EXAMPLE_ZIP}.`,
    ],
    sections: [
      {
        id: "what-a-citation-is",
        heading: "What a [p.N] citation is, and what it is not",
        body: [
          "Before the model sees the text, our server marks each page that has text with its number, and the model is told to cite the pages it uses as [p.N]. The number is the page's position in the file, counted from the first page with blank pages included, so it can differ from the number printed on the page when a document opens with a cover or roman-numbered front matter.",
          "A citation is the model's own pointer, not a quotation checked by software. The answer.md file in each download lists the cited pages, keeping only page numbers that exist in your file, but nothing checks that a cited page says what the answer says it does. Treat [p.N] as where to look, and read that page. An answer with no citation gives you nothing to look up, so search the document for it before you rely on it.",
        ],
      },
      {
        id: "follow-up-questions",
        heading: "Follow-up questions and long documents",
        body: [
          `The conversation lives in your browser tab, and every question is a job of its own: the page uploads the PDF again and sends the most recent exchanges with it, up to ${MAX_CONTEXT_EXCHANGES}. A note above the button says how many travel with the next question, and whether any were shortened or left out to stay within the request limits.`,
          "Our server does not link one question to the next. Reloading the page, choosing another file, or pressing Remove beside the file name starts a new conversation.",
          `Each question reads a bounded amount of text, with your question and the conversation sent with it counted first, and the exact figure is stated on the ${nameOf("chat-with-pdf")} page. When a file is longer than that, each question is sent ${CHAT_PAGE_SELECTION}. ${CHAT_SELECTION_MISS} The model is told not to claim the document lacks something, and a notice above the answer says that only part of the document was read, naming the pages when it can. If the page you need was not read, pull that part into its own PDF with ${nameOf("extract-pages")} and ask that; its [p.N] citations then count the pages of the extracted copy. Files are capped at ${ceilingMb("chat-with-pdf")} MB.`,
        ],
      },
      {
        id: "allowance-and-privacy",
        heading: "The free allowance and where your text goes",
        body: [
          `Questions are free, within a daily allowance. ${aiAllowanceFactFor("chat-with-pdf")} The charge is taken when the job is submitted, so a question our server refuses or that fails still uses it.`,
          "Our server sends the PDF's extracted text, with your question and the recent exchanges, to a third-party AI provider; the PDF file itself is never sent to the provider. The settings in our provider account that would let it use this text to improve its models are switched off, though the provider may keep what it receives for a limited time to watch for abuse. When the same text goes with a follow-up, the provider may also hold it in a short-lived cache, measured in minutes rather than days. Section 3 of our privacy policy covers the provider's side.",
        ],
      },
      {
        id: "scanned-pdfs-need-ocr-first",
        heading: "Scanned PDFs need OCR first",
        body: [
          `The tool reads only text stored in the PDF as text. Your browser checks the file for text before anything is sent, and a scan with none is stopped there with a message pointing you to ${nameOf("ocr-pdf")}; that refusal takes nothing from the allowance.`,
          `Run the scan through ${nameOf("ocr-pdf")} with the document's language selected, then ask your questions of the searchable copy. Answers can only be as good as the recognised text.`,
        ],
      },
    ],
    faq: [
      {
        question: "Can I trust the page citations?",
        answer:
          "Use them as pointers, not proof. The model is told to cite the pages it used as [p.N], and the download lists only page numbers that exist in your file, but nothing checks that the page says what the answer claims. Open the cited page and read it before you rely on the answer.",
      },
      {
        question: "How many questions can I ask for free?",
        answer: aiAllowanceFactFor("chat-with-pdf"),
      },
      {
        question: "Who sees the text of my PDF?",
        answer: `A third-party AI provider receives the extracted text, your question and the recent exchanges; the PDF file never reaches it. Our server deletes each upload when its job ends, and the link to each answer stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes.`,
      },
      {
        question: "Does it remember my conversation?",
        answer:
          "Only in your open browser tab. The page re-sends the recent exchanges with each follow-up, and our server keeps nothing that links one question to the next, so reloading the page or removing the file starts over.",
      },
      {
        question: "Should I chat with the PDF or summarize it?",
        answer: `Chat when you have a specific question, such as a date, a figure or a clause. For an overview of the whole document as paragraphs, bullet points or an outline, ${nameOf("summarize-pdf")} draws on the same daily allowance.`,
      },
    ],
    published: "2026-10-31",
    updated: "2026-11-16",
  },
  {
    slug: "how-to-extract-tables-from-a-pdf",
    title: "How to extract tables from a PDF",
    description:
      "Pull the tables out of a PDF into CSV files and one Excel workbook, a sheet per table by default. It runs on a secure server, and can read a scan with OCR first.",
    tools: ["extract-tables", "pdf-to-excel", "ocr-pdf"],
    keywords: [
      "how to extract tables from a pdf",
      "extract tables from pdf",
      "pdf table to csv",
      "pdf table to excel",
      "copy a table from a pdf",
      "pdf table extractor",
    ],
    intro: [
      `To extract tables from a PDF, open ${nameOf("extract-tables")}, add your PDF, press Extract tables, and download the ZIP. By default, each table it finds comes back as its own CSV file and as its own sheet in one Excel workbook, with the titles and paragraphs around it left out.`,
      `It finds tables by where the words sit on the page: words on one line form a row, words set a normal space apart stay in one cell, and columns come from the white space that runs down the rows. Two switches sit above the button: ${COMBINE_TABLES_LABEL} puts every table on a single sheet instead of one sheet each, and “${WORD_OCR_LABEL}” adds a text layer before detection runs. It reads only text stored in the PDF as text, so a scanned table needs that second switch on.`,
      `${nameOf("extract-tables")} runs on a secure server, not in your browser, because the word positions come from a native PDF text engine. Your PDF, up to ${ceilingMb("extract-tables")} MB, travels over an encrypted connection and is deleted when the job finishes; the download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes. No account is needed.`,
    ],
    steps: [
      `Open the ${nameOf("extract-tables")} tool. Extract tables works once the status badge reads Secure server.`,
      `Drop one PDF on the box that says “Add your PDF, or browse”, or click it to choose the file. A file over ${ceilingMb("extract-tables")} MB is refused as soon as you pick it, before anything is sent.`,
      "Press Extract tables. Your PDF uploads over an encrypted connection to our secure server, and the button follows the job until the ZIP is back in the page.",
      `When the tables are ready, the message says how many were found and on which pages, and names any page where no table was detected. Press Download ${TABLES_EXAMPLE_ZIP}, the button named after your file: report.pdf comes back as ${TABLES_EXAMPLE_ZIP}. The link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, so save it right away.`,
      "Open each sheet beside the page named on its tab, such as Table 1 (p3), and check its rows and columns before you use them.",
    ],
    sections: [
      {
        id: "what-counts-as-a-table",
        heading: "What counts as a table",
        body: [
          `A block of lines is kept as a table only when at least two columns each hold something in two or more rows, one column holds short values of fewer than ${LONG_CELL_WORDS} words each and is not mostly bullet items, and no sentence wraps from one row into the next. Titles, captions, paragraph lines and footnotes end a table rather than joining it, so one page can give several tables.`,
          `Two columns of prose, side-by-side bulleted lists and letterhead lines fail those tests on purpose. A table whose every column holds longer text can fail them too. If nothing in the file passes, the job ends with a message that no table-like structure was detected, and no ZIP is made; links under it open ${nameOf("pdf-to-excel")}, which puts every line of the text into a sheet, and ${nameOf("ocr-pdf")}, for pages that are scans.`,
        ],
      },
      {
        id: "what-you-download",
        heading: "What you download",
        body: [
          "By default the ZIP holds table-1.csv, table-2.csv and so on, one per table, plus tables.xlsx with a sheet per table named by its number and page, such as Table 1 (p3). The CSV files follow the common RFC 4180 layout, so a script can read them directly, and start with a UTF-8 byte-order mark, so a double-click opens accented letters correctly in Excel; a script should read them as utf-8-sig. A text cell that starts with =, +, - or @ carries a leading apostrophe, so Excel shows it as text instead of running it as a formula.",
          `In tables.xlsx, a cell that holds exactly one number, such as ${XLSX_AMOUNTS}, is stored as a number, so a formula can add up the column, and so is an amount in Indian lakh grouping such as ${SHEET_LAKH_EXAMPLE} and an accounting negative such as ${SHEET_NEGATIVE_EXAMPLES[0]} or ${SHEET_NEGATIVE_EXAMPLES[1]}. ${SHEET_DATE_RULE}. A code with leading zeros such as 00123, a number of more than ${MAX_SIGNIFICANT_DIGITS} significant digits, a European 1.250,00, a date written as ${XLSX_TEXT_EXAMPLE} and a bare bracketed number such as ${SHEET_NOTE_MARK_EXAMPLE} stay text, exactly as printed.`,
        ],
      },
      {
        id: "layouts-to-check",
        heading: "Layouts to check by hand",
        body: [
          "Three layouts trip the detector: two tables side by side on the same rows come out as one wide table, a cell that wraps in the first column can end its table early where the rows are printed as close together as the lines of a cell, and a centred one-line note directly under a table can be taken as its last row. A one-line subheading set in a table's first column also ends it, so a sectioned table can come back as several. Merged header cells are not rebuilt.",
          `Each page is read on its own, so by default a table that runs over three pages comes out as at least one table per page, with any header row the PDF repeats on each page repeated in each sheet. Tick ${COMBINE_TABLES_LABEL} before you press Extract tables to get one sheet, ${COMBINED_SHEET_NAME}, and one ${COMBINED_CSV_NAME}: a part on the next page that starts with the same header row is joined to the part before it, and the repeated header is left out.`,
        ],
      },
      {
        id: "tables-or-excel",
        heading: "Extract Tables, PDF to Excel, or OCR first",
        body: [
          `${nameOf("pdf-to-excel")} puts every line of the PDF's text into one sheet, each value in the column it sits in, which suits getting all of the text into a grid. ${nameOf("extract-tables")} keeps only the table-shaped blocks, each on its own sheet unless you tick ${COMBINE_TABLES_LABEL}. Both run on our secure server.`,
          `A scanned page has no text to read on its own. Tick “${WORD_OCR_LABEL}” before you press Extract tables and pick the page's languages: our server recognises the words first, with ${nameOf("ocr-pdf")}'s engine, and looks for tables in the result in the same job. Without it, a file with no text on any page stops with a message pointing you to ${nameOf("ocr-pdf")}.`,
        ],
      },
    ],
    faq: [
      {
        question: "Can it extract tables from a scanned PDF?",
        answer: `Yes, with “${WORD_OCR_LABEL}” ticked. A scan holds a picture of its words, so on its own there are no word positions to read; with the switch on, our server runs ${nameOf("ocr-pdf")}'s engine first and extracts the tables from the recognised text in the same job. Check the figures, since recognition can misread them.`,
      },
      {
        question: "Why did a page with an obvious table give nothing?",
        answer: `A block counts as a table only when two columns each hold something in two or more rows, one column holds short values of fewer than ${LONG_CELL_WORDS} words, and no sentence runs on from one row into the next. A table of long text, or one cut into single rows by one-line subheadings, can miss those tests.`,
      },
      {
        question: "Will Excel see my numbers as numbers?",
        answer: `Yes, in tables.xlsx, when a cell holds exactly one number such as ${XLSX_AMOUNTS}, and also when it is written like ${SHEET_LAKH_EXAMPLE} or ${SHEET_NEGATIVE_EXAMPLES[0]}. ${SHEET_DATE_RULE}. A date written as ${XLSX_TEXT_EXAMPLE}, codes with leading zeros, European-style 1.250,00 and a bare bracketed number such as ${SHEET_NOTE_MARK_EXAMPLE} stay text. The CSV files are plain text, so the program that opens them decides.`,
      },
      {
        question: "Is my PDF uploaded?",
        answer: `Yes. The word positions are read by a native program a browser cannot run, so your PDF travels over an encrypted connection to our secure server, which deletes it when the job finishes. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and a daily storage rule erases the stored ZIP.`,
      },
      {
        question: "Can I choose which pages to read?",
        answer: `No. There is no page choice: every page is read. ${COMBINE_TABLES_LABEL} changes only how the tables are laid out, and the OCR switch only whether a scan is read first. To work on a few pages, make a smaller PDF of them first with ${nameOf("extract-pages")}, which runs in your browser, and remember that the page numbers on the sheet tabs then count the pages of that copy.`,
      },
    ],
    published: "2026-10-31",
    updated: "2026-12-28",
  },
  {
    slug: "how-to-convert-pdf-to-markdown",
    title: "How to convert a PDF to Markdown",
    description:
      "Turn a PDF's selectable text into a Markdown .md file with a title, page headings, paragraphs and list items worked out from the page, in your browser.",
    tools: ["pdf-to-markdown", "pdf-to-text", "ocr-pdf"],
    keywords: [
      "how to convert pdf to markdown",
      "pdf to markdown",
      "pdf to md",
      "convert pdf to md file",
      "pdf text to markdown",
      "pdf to markdown for notes",
    ],
    intro: [
      `To convert a PDF to Markdown, open ${nameOf("pdf-to-markdown")}, add your PDF, press Create Markdown, check the preview, and press Download MD. You get a UTF-8 .md file built from the text stored in the PDF.`,
      "A PDF stores positioned lines, not headings, paragraphs or lists, so the structure is worked out from the size, weight and position of each line. It is usually close, rarely perfect: read the result before you publish it or paste it into a wiki.",
      `The Markdown is made in your browser with pdf.js, so your PDF stays on your device and there is no account to create. It takes one PDF at a time, up to ${ceilingMb("pdf-to-markdown")} MB, and its settings, “Leave out repeated headers and footers” and, for a PDF of more than one page, “Start each page with a Page heading”, both start ticked.`,
    ],
    steps: [
      `Open the ${nameOf("pdf-to-markdown")} tool.`,
      "Drop your PDF on the panel that says “Drop your PDF here, or browse”, or click it to choose the file. Its name, page count and size appear.",
      `Leave “Leave out repeated headers and footers” ticked to drop running headers, footers and page numbers, or untick “Leave out repeated headers and footers” to keep every line. Untick “Start each page with a Page heading” for one continuous text. Press Create Markdown. The button reads Creating Markdown… while every page's text is read and arranged.`,
      "Under “Markdown created”, check the character and page counts and read the Markdown in the scrollable box. Select any part of it to copy just that passage.",
      `Press Download MD. report.pdf is saved as ${MD_EXAMPLE_OUT}. Start over clears the page for another document.`,
    ],
    sections: [
      {
        id: "what-structure-you-get",
        heading: "What structure you get",
        body: [
          `The file name, minus its extension, becomes the # title. In a PDF of more than one page, each page that has text gets its own ## Page heading with its page number, unless you untick “Start each page with a Page heading”. ${MD_PAGE_HEADINGS_HINT}`,
          `Within a page, lines that wrap are joined back into sentences, and a word hyphenated at a line end is rejoined. A new paragraph starts where the gap between two lines is more than ${PARAGRAPH_GAP_RATIO} times the spacing of a paragraph's wrapped lines, where a line is indented like a first line, where the line above stopped with room to spare for the next word, or where the text moves back up the page to a new column without a sentence running on across it. So the lines of an address or a signature mostly stay apart. Where nothing on the page shows how wide the column is, short lines can still run together.`,
          `A short line set at least ${MD_HEADING_PCT}% larger than the body text becomes a heading, larger sizes ranking higher; one longer than ${HEADING_MAX_CHARS} characters or ending in a full stop, comma or semicolon stays ordinary text. A short line set wholly in bold at the body size, with space above and below it and a paragraph of ordinary text after it, becomes a heading at the lowest level; a bold label over a short value, such as “Total due” over an amount, stays bold text. Words in a bold or italic font come out as **bold** and *italic*. Lines that start with -, *, +, a number, or a bullet character such as • stay list items.`,
          `A link whose address starts with ${MD_LINK_SCHEMES} becomes a Markdown link over the words it covers, such as [setup guide](https://example.com/guide); a link to a page inside the PDF keeps its words only.`,
          `With “Leave out repeated headers and footers” ticked: ${MD_REPEATED_HINT}`,
        ],
      },
      {
        id: "what-is-left-out",
        heading: "What is left out",
        body: [
          "Images are dropped. Bold and italic are read from the font. A bold that Chrome made itself is found by the shape of its letters. Bold made by drawing a line round a regular font's letters, italics made by slanting a regular font, underlining and colour are not kept.",
          `A table becomes a Markdown table when its cells line up in columns, found by the same detector ${nameOf("extract-tables")} uses. A table it does not find, or one that shares its rows with other text, comes through as lines of words. For the tables as CSV files and an Excel workbook, ${nameOf("extract-tables")} runs on our secure server rather than in your browser. For the text with its line breaks as they are and no Markdown added, ${nameOf("pdf-to-text")} reads the same text, also in your browser.`,
        ],
      },
      {
        id: "markdown-characters",
        heading: "Characters that look like Markdown",
        body: [
          "Words are not rewritten. A paragraph that would otherwise read as Markdown syntax, such as one starting with # and a space, a rule like ---, a > quote or a | table row, gets a backslash in front so a Markdown viewer shows it as typed, and a < or & that would open an HTML tag or entity is escaped. Other asterisks, underscores and backticks pass through, so a Markdown viewer may format them.",
        ],
      },
      {
        id: "scanned-pdfs",
        heading: "Scanned PDFs and “No selectable text found”",
        body: [
          "A page with no stored text, such as a scan or a phone photo, adds nothing to the Markdown. When no page has any text, the result reads “No selectable text found” and no file is made.",
          `${nameOf("ocr-pdf")} can recognise the words and return a searchable PDF to bring back here; select every language printed on the pages. Unlike this tool, ${nameOf("ocr-pdf")} runs on our secure server rather than in your browser.`,
        ],
      },
    ],
    faq: [
      {
        question: "Is my PDF sent anywhere when I convert it to Markdown?",
        answer:
          "No. The text is read in your browser tab and the .md file is made there too, so the PDF stays on your device from start to finish.",
      },
      {
        question: "Are tables kept?",
        answer: `Yes, when the cells line up in columns: the table is written as a Markdown table, its first row the header row. A table the detector does not find comes through as lines of words. ${nameOf("extract-tables")} returns tables as CSV and Excel files instead, on our secure server.`,
      },
      {
        question: "Can I keep the pictures?",
        answer: `Not in Markdown, which is text only. ${nameOf("pdf-to-html")} and ${nameOf("pdf-to-epub")} read the document the same way, also in your browser, and keep its pictures: one as a web page, one as an e-book.`,
      },
      {
        question: "Why are my headings missing?",
        answer: `A line becomes a heading only when it is short and either set at least ${MD_HEADING_PCT}% larger than the body text, or set wholly in bold at the body size with space above and below it and a paragraph of ordinary text after it. A heading that is neither, such as one marked only by underlining or colour, stays ordinary text.`,
      },
      {
        question: `How is this different from ${nameOf("pdf-to-text")}?`,
        answer: `Both read the same text in your browser. ${nameOf("pdf-to-text")} writes a plain .txt file with the PDF's line breaks and, unless you ask for them, no page markers; ${nameOf("pdf-to-markdown")} joins lines into paragraphs, turns larger lines into headings (a short bold line too, when a paragraph of ordinary text follows it), keeps list lines apart and adds the title and page headings.`,
      },
      {
        question: "Can it convert a password-protected PDF?",
        answer: `Not one that needs a password to open: it is refused as it opens. ${nameOf("unlock-pdf")} removes that password if you know it, but it runs on our secure server. A PDF that opens without a password and only restricts copying or printing converts like any other.`,
      },
    ],
    published: "2026-10-31",
    updated: "2026-12-28",
  },
  {
    slug: "how-to-add-a-header-and-footer-to-a-pdf",
    title: "How to add a header and footer to a PDF",
    description:
      "Put a line of your own text at the top and bottom of every PDF page, with page number, page count and date fields, aligned as you choose, in your browser.",
    tools: ["header-footer", "page-numbers", "watermark-pdf"],
    keywords: [
      "how to add a header and footer to a pdf",
      "add header to pdf",
      "add footer to pdf",
      "pdf header and footer",
      "page x of y footer in a pdf",
      "add a date to a pdf footer",
    ],
    intro: [
      `To add a header and footer to a PDF, open ${nameOf("header-footer")}, add your PDF, type in the Header boxes, the Footer boxes, or both, and press Add header & footer. Each band has a Left, a Center and a Right box, the lines go on every page unless you change that under Pages, and you download the stamped copy.`,
      "The footer starts out as Page {n} of {total}, so a plain page count needs no typing at all. The {n}, {total} and {date} buttons under each band add a field that fills itself in page by page: {n} is the page number, {total} the number of pages in the file, and {date} today's date as your browser writes it.",
      `The PDF is read and rewritten in your browser, so it stays on your device, and there is no account to create. It takes files of up to ${ceilingMb("header-footer")} MB each, several at once as a batch.`,
    ],
    steps: [
      `Open the ${nameOf("header-footer")} tool.`,
      "Drop your PDF on the panel that says “Drop your PDF here, or browse”, or click it to choose the file. Its name, page count and size appear above the editor.",
      "Type the top lines in Header left, Header center and Header right, and the bottom lines in the three Footer boxes; leave a box empty to skip it. The {n}, {total} and {date} buttons add that field to the end of the box you last used in that band.",
      "Check the chip beside the Header and Footer headings: it shows how the band will read on the first stamped page.",
      "Press Add header & footer. It works once any box has text.",
      `When the panel reads Header & footer added, press Download PDF. report.pdf is saved as ${HF_EXAMPLE_OUT}.`,
    ],
    sections: [
      {
        id: "page-numbers-count-and-date",
        heading: "Page numbers, the page count and the date",
        body: [
          "{n} is each page's position in the file, counting the first page as 1, and {total} is the number of pages the file has, so the default footer reads Page 1 of 12 on the first of twelve pages. Typing {page} and {pages} works the same way.",
          "{date} is filled in once, when you press the button, and written as plain text, so it does not change when the file is opened later. It takes your browser's date format when a font pdf.xyz ships can draw it beside your text; otherwise the same day is written in Latin digits, and failing that as year-month-day. The chip beside each heading shows exactly what will be printed.",
        ],
      },
      {
        id: "what-you-can-change",
        heading: "What you can change, and what it leaves alone",
        body: [
          "You choose the wording, the fields and which box each line goes in: a band can carry text at the left, the center and the right at once, such as a company name at the left of the header and the date at its right. Two lines that would run into each other are refused, with a message naming both.",
          `Under Size, margin, font and color you also set the look of both bands: a font size from ${HF_SIZES} (it starts at ${DEFAULT_HEADER_FOOTER_SIZE}), a margin from the page edge of ${HF_MARGINS}, the font (${HF_FONTS}) and the ink colour.`,
          "Every page gets the same lines unless you open Pages: Leave the cover page blank skips page 1 but still counts it, Start on page begins the lines on a later page, First number sets the {n} that page shows, and Skip last pages leaves an appendix bare. {total} is then the last number printed. The text is drawn on top of the page with no background, and nothing is moved to make room, so text already printed near the edge would sit under it; the Preview draws the page with the lines in place and warns when text the PDF stores as text sits under one, so you can change the margin first. Words inside a picture, such as a scan, are not checked, so look at the Preview for those. Running the tool twice gives two headers. A page stored sideways still gets its header at the top as you view it, reading level.",
        ],
      },
      {
        id: "languages-and-scripts",
        heading: "Languages and scripts",
        body: [
          `While everything in both lines fits the Western European character set, it is set in the font you pick. One character outside it moves both lines to a matching typeface that the page fetches from pdf.xyz's own site and embeds in the file; that request carries nothing from your document. The scripts it can draw are ${DRAWN_SCRIPTS}.`,
          `${RTL_REFUSED} text is refused, because each line is laid out left to right and would come out reversed. So is text in a script no shipped font draws, such as ${listOr(NO_FACE_EXAMPLES)}, and emoji. Both lines share one font, so a header and footer that would need two, such as Japanese above Bengali, are refused too, and the message names the scripts involved.`,
        ],
      },
      {
        id: "header-footer-or-page-numbers",
        heading: "Header & Footer, Page Numbers or a watermark",
        body: [
          `For numbers alone, ${nameOf("page-numbers")} offers more control over the number itself: ${STAMP_POSITIONS.length} positions, a Bates number style and Facing pages. ${nameOf("header-footer")} shares its page settings (Start on page, First number, a blank cover and skipped last pages) and is for your own words along the top and bottom edges, with the number worked in if you want it.`,
          `For a word across the middle of every page, such as DRAFT or CONFIDENTIAL, ${nameOf("watermark-pdf")} is made for that. All three run in your browser.`,
        ],
      },
    ],
    faq: [
      {
        question: "How do I add Page 1 of 10 to the footer?",
        answer:
          "It is the default. The footer opens as Page {n} of {total}, and the total is the file's own page count. Reword it as you like, for example {n} / {total}, or press Add header & footer as it is.",
      },
      {
        question: "Can I leave the header off the cover page?",
        answer:
          "Yes. Open Pages and tick Leave the cover page blank. Page 1 gets nothing but is still counted, so with the default footer on a twelve-page file, page 2 reads Page 2 of 12. To count from the first stamped page instead, set Start on page.",
      },
      {
        question: "Can I change the font, size or colour?",
        answer: `Yes. Open Size, margin, font and color to pick a size from ${HF_SIZES}, a margin of ${HF_MARGINS}, ${HF_FONTS}, and any ink colour. The font you pick is used for Western European text; a character outside that set moves both bands to a matching typeface.`,
      },
      {
        question: "Does my PDF leave my device?",
        answer: `No. It is opened, stamped and saved in your browser tab, up to ${ceilingMb("header-footer")} MB. When your text or the date needs a font the PDF format does not build in, the page fetches the font file from pdf.xyz's own site, and that request carries no part of your document.`,
      },
      {
        question: "Why was my header text refused?",
        answer: `${RTL_REFUSED} cannot be laid out right to left yet, scripts such as ${listOr(NO_FACE_EXAMPLES)} have no shipped font, and emoji are not embedded. A header and footer that need two different fonts are refused together, so put a Japanese header over a footer in Latin letters rather than one in Bengali.`,
      },
      {
        question: "Can I add a header to a password-protected PDF?",
        answer: `Not while it is locked. An encrypted PDF is stopped when it is read, with a message naming its lock and a link to ${nameOf("unlock-pdf")}. That tool removes the lock with a password you know, but it runs on our secure server, so the file leaves your device for that step.`,
      },
    ],
    published: "2026-10-31",
    updated: "2026-11-29",
  },
  {
    slug: "how-to-convert-a-text-file-to-pdf",
    title: "How to convert a text file (TXT) to PDF",
    description:
      "Turn a .txt file or pasted text into a paginated PDF with a page count and an optional heading on every page, made in your browser. No account needed.",
    tools: ["text-to-pdf", "markdown-to-pdf", "merge-pdf"],
    keywords: [
      "how to convert txt to pdf",
      "txt to pdf",
      "text file to pdf",
      "convert a notepad file to pdf",
      "plain text to pdf",
      "save text as a pdf",
    ],
    intro: [
      `To convert a text file to PDF, open ${nameOf("text-to-pdf")}, drop your .txt file on the page or paste the text into the Text content box, press Create PDF, then press Download PDF. You get a paginated PDF. The paper starts on ${imageDefaultPaperCopy()}.`,
      `Every page carries a small heading, the file's name without its extension, or “text” for pasted text, unless, converting one file, you type another in the ${TEXT_HEADING_LABEL} box or turn off ${TEXT_SHOW_HEADING_LABEL}, and a page-of-total count in the footer. Long lines wrap at spaces, a word too long for one line is broken, ${TEXT_TAB_PHRASE}, and blank lines and leading indentation are kept. ${TEXT_PAGE_SETUP_SENTENCE} The font is fixed.`,
      `The PDF is made in your browser, so your text stays on your device and there is no account to create. The text can be up to ${MAX_SOURCE_MB} MB.`,
    ],
    steps: [
      `Open the ${nameOf("text-to-pdf")} tool.`,
      "Drop a text file on the box that says “Drop text files here, or browse”, or click browse to choose one. Loading a file replaces whatever is in the box; two or more files open a batch list instead, one PDF per file or one combined PDF.",
      "Or paste or type straight into the Text content box. The figure beside its heading counts the characters and the size as you go, and you can edit the text before converting.",
      `To change the heading of one file, type it in the ${TEXT_HEADING_LABEL} box below the text; clear it or turn off ${TEXT_SHOW_HEADING_LABEL} to leave it off the pages. The heading is saved as the PDF's Title, or the file's name if you cleared the box.`,
      `To change the paper size, orientation, text size or margins, use ${TEXT_PAGE_SETUP_LABELS.pageSize}, ${TEXT_PAGE_SETUP_LABELS.orientation}, ${TEXT_PAGE_SETUP_LABELS.fontSize} and ${TEXT_PAGE_SETUP_LABELS.margin} below the box.`,
      "Press Create PDF. The button reads Creating PDF… while the pages are set.",
      `Under “PDF created”, press Download PDF. notes.txt is saved as ${TXT_EXAMPLE_OUT}, and pasted text as ${TXT_PASTED_OUT}.`,
      "Press Start over to clear the box for the next text.",
    ],
    sections: [
      {
        id: "how-the-file-is-read",
        heading: "How the file is read",
        body: [
          "A plain-text file is accepted when its name ends in a text extension, such as .txt, .log, .csv, .md, .json or a source-code one, or has no extension at all. Its first few kilobytes are checked, so a picture or a PDF renamed to .txt is refused with a message. A .csv or .md file is printed as written, commas and Markdown symbols included.",
          "A file that starts with a byte-order mark is read in the UTF-8 or UTF-16 encoding it declares. Otherwise its bytes are inspected and it is read as UTF-16, UTF-8 or Windows-1252, the encoding older Windows programs save in, and a note under the box names the encoding whenever it had to be assumed. Other legacy encodings, such as Cyrillic Windows-1251 or Shift-JIS, are not detected and come out with the wrong letters, so save those as UTF-8 first.",
        ],
      },
      {
        id: "fonts-and-scripts",
        heading: "Fonts, columns and other scripts",
        body: [
          `Western European text is set in Courier, one of the fonts PDF readers supply themselves, so nothing is fetched or embedded. ${monospaceClaimSentence()} Where Courier cannot draw a character but that face can, as with Polish or Russian letters, the monospace face is fetched from pdf.xyz's own site and embedded, so columns lined up with spaces stay lined up as long as each line fits the page width.`,
          `Any other character, in the text or in a shown heading, moves the whole body to a proportional Noto face, and space-aligned columns then stop lining up. The scripts the bundled faces draw are ${DRAWN_SCRIPTS}. Where a file mixes scripts that need different fonts, such as Chinese and Bengali, each part is set in a face that has it. An emoji, or a letter in a script with no font here, such as ${RTL_REFUSED}, prints as an empty box, and the result names those characters and counts them.`,
        ],
      },
      {
        id: "text-or-markdown",
        heading: "Plain text, Markdown, or several files",
        body: [
          `${nameOf("text-to-pdf")} prints the text as it is, which suits notes, logs and transcripts. For headings, bold, lists or code blocks, write the text as Markdown and use ${nameOf("markdown-to-pdf")}, which also runs in your browser.`,
          `To make one PDF from several text files, drop them together, choose One combined PDF under Output and press Combine into one PDF: each file starts on a new page, in the order listed. To join PDFs you already have, use ${nameOf("merge-pdf")}.`,
        ],
      },
    ],
    faq: [
      {
        question: "Is my text sent to a server?",
        answer:
          "No. The PDF is made in your browser tab, and the text stays on your device. The only thing the page may fetch from pdf.xyz is a font file, when your text or a shown heading needs characters beyond Western European, and that request carries none of your words.",
      },
      {
        question: "How large a text file can I convert?",
        answer: `Up to ${MAX_SOURCE_MB} MB, whether you load a file or paste. A file larger than that is turned away when you load it, and the text is measured again when you press Create PDF. Chinese or Bengali characters take several bytes each, so such text reaches the cap at fewer characters than English.`,
      },
      {
        question:
          "Can I make the PDF on A4 paper, in landscape or with bigger text?",
        answer: `Yes. ${TEXT_PAGE_SETUP_SENTENCE} The font is fixed, and the heading is also the document's Title property, even when you turn off ${TEXT_SHOW_HEADING_LABEL} for a single file. For more control over the look, write Markdown and use ${nameOf("markdown-to-pdf")}.`,
      },
      {
        question: "Which languages come out correctly?",
        answer: `Western European text, and text in ${DRAWN_SCRIPTS}, gets a font that can draw it. ${RTL_REFUSED} letters and emoji print as empty boxes, and so does any script without a bundled font; the result names the characters it could not draw and how many there are.`,
      },
      {
        question: "Why do the accented letters in my file look wrong?",
        answer:
          "The file is probably in a legacy encoding other than Windows-1252, such as Windows-1251 or Shift-JIS, which is read as Windows-1252. Save it as UTF-8 in your text editor and load it again. A note under the box says when an encoding was assumed.",
      },
    ],
    published: "2026-10-31",
    updated: "2026-12-28",
  },
  {
    slug: "how-to-prepare-a-pdf-for-others-to-sign",
    title: "How to prepare a PDF for other people to sign",
    description:
      "Place signature, initials, date and text boxes for each signer on a PDF, then send the prepared file yourself. pdf.xyz emails no one and collects nothing.",
    tools: ["request-signatures", "fill-forms", "sign-pdf"],
    keywords: [
      "how to prepare a pdf for someone to sign",
      "prepare a pdf for signature",
      "add signature fields to a pdf",
      "request a signature on a pdf",
      "pdf for several signers",
      "add a signature box to a pdf",
    ],
    intro: [
      `To get a PDF ready for other people to sign, open ${nameOf("request-signatures")}, add the PDF, list each signer's name and email, check where their boxes sit on the preview, and press Prepare signature request. Each signer starts with a fillable signature box, with a date box beside it unless you untick that option, and you can move, resize and add boxes before you prepare. You download a ZIP holding the prepared PDF.`,
      "Know this before you start: pdf.xyz does not contact your signers. There is no email, no signing page, no reminder and no tracking. The names and addresses you type are written into the package, not used to reach anyone, so you send the prepared PDF yourself, and each signer types into their own boxes.",
      `${nameOf("request-signatures")} runs on our secure server, not in your browser. Your PDF, up to ${ceilingMb("request-signatures")} MB, and the signers' names and addresses travel over an encrypted connection. The PDF you sent is deleted when the job ends, and our server's link to the ZIP, which carries those names and addresses, stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes. No account is needed.`,
    ],
    steps: [
      `Open the ${nameOf("request-signatures")} tool. Prepare signature request works once the status badge reads Secure server.`,
      "Drop one PDF on the box that says “Add your PDF, or browse”, or click it to choose the file. Its page count appears beside its name once your browser has read it.",
      `Under Signers, type each person's Full name and email address. Add signer adds a row, up to ${MAX_REQUEST_SIGNERS}. A row with anything in it needs both a name and a valid-looking email: until it has them, it says what is missing and Prepare signature request stays disabled.`,
      "Choose Sequential — one at a time or Parallel — everyone at once under Signing order. Signature page starts on the last page and sets where the boxes start. On the preview, drag a box to move it or drag its corner to resize it. Under Add a box, pick a signer and press Signature, Initials, Date, Name or Text to add a box to the page shown; Previous page and Next page turn the preview.",
      "Fill Request title (optional) and Message to signers (optional) if the package should carry them, and untick Add a date field next to each signature for signature boxes only.",
      "Press Prepare signature request. Your PDF uploads over an encrypted connection to our secure server, and the button follows the job until the package is back in the page.",
      `Press Download ${SIGN_REQUEST_EXAMPLE_ZIP}, the button named after your file: contract.pdf comes back as ${SIGN_REQUEST_EXAMPLE_ZIP}. Save it before you close the tab.`,
      `Unzip it and send ${REQUEST_PACKAGE_FILES.prepared} to your signers yourself.`,
    ],
    sections: [
      {
        id: "what-is-in-the-zip",
        heading: "What is in the ZIP",
        body: [
          `The ZIP holds ${SIGN_REQUEST_FILES}. ${REQUEST_PACKAGE_FILES.prepared} is your document with the new boxes; every page and any form fields it already had are kept. ${REQUEST_PACKAGE_FILES.manifest} records each signer, the boxes that belong to them and the signing order, and ${REQUEST_PACKAGE_FILES.readme} lists the signers in order with their boxes.`,
          `${REQUEST_PACKAGE_FILES.manifest} and ${REQUEST_PACKAGE_FILES.audit} both carry the SHA-256 fingerprint of the file you sent, so you can later hash your original and confirm it is the document the request was prepared from; ${REQUEST_PACKAGE_FILES.prepared} itself will not match, because the boxes changed it. The package is always marked as prepared, never as signed.`,
        ],
      },
      {
        id: "where-the-boxes-go",
        heading: "Where the boxes go",
        body: [
          `Each signer starts with a signature box near the left edge, just above the foot of the page you pick, with the date box to its right; signer 1's is lowest. From there you can drag any box, resize it from its corner, send it to another page from the box list, or remove it, and add boxes for initials, a date, a name or other text, up to ${MAX_REQUEST_FIELDS} in one request.`,
          "Positions are measured on the page as it is displayed, so a rotation or crop the page carries is taken into account. The boxes are outlines with no background, laid over whatever is printed there, so put them on blank space.",
        ],
      },
      {
        id: "how-signers-fill-them-in",
        heading: "How your signers fill them in",
        body: [
          "Each box is an ordinary text form field named after its owner, such as Signer1-Signature-1 and Signer1-Date-1. A signer types a name into their signature box and the date into the date box, in any PDF viewer that fills forms; the date box is blank, not a date stamp.",
          `${nameOf("fill-forms")} fills the boxes in the signer's browser. Its Flatten after filling option bakes every field into the page, other signers' empty boxes included, so only the last person to sign should tick it.`,
        ],
      },
      {
        id: "order-and-what-it-is-not",
        heading: "Signing order, and what this is not",
        body: [
          `Sequential and Parallel are recorded in ${REQUEST_PACKAGE_FILES.manifest} and ${REQUEST_PACKAGE_FILES.readme}; pdf.xyz does not route the file, so the order holds only if you pass the PDF from one signer to the next yourself.`,
          `A typed name in a form field is not a certificate-based digital signature: there is no identity check and no tamper seal. To sign a document yourself, ${nameOf("sign-pdf")} draws, types or places an image of your signature on the page, in your browser.`,
        ],
      },
    ],
    faq: [
      {
        question: "Does pdf.xyz email the document to my signers?",
        answer: `No. There is no email, reminder or status tracking. The names and addresses you type are copied into ${REQUEST_PACKAGE_FILES.manifest} and ${REQUEST_PACKAGE_FILES.readme}; unzip the package and send ${REQUEST_PACKAGE_FILES.prepared} however you normally share files.`,
      },
      {
        question: "Can I see who has signed?",
        answer:
          "No. There is no status page and no record of signing: the package records what was prepared, not who signed it. Ask each signer to send the completed PDF back to you.",
      },
      {
        question: "Can I move the boxes?",
        answer:
          "Yes. Drag a box on the preview, or select it and use the arrow keys; drag its corner to resize it. You can also add initials, date, name and text boxes, and put boxes on any page.",
      },
      {
        question: "How many people can sign one PDF?",
        answer: `Up to ${MAX_REQUEST_SIGNERS}, each with at least one box of their own. Boxes can go on any page, up to ${MAX_REQUEST_FIELDS} in one request.`,
      },
      {
        question: "Why can't I prepare a password-protected PDF?",
        answer: `Boxes cannot be added to a locked file, so an encrypted PDF is stopped as soon as you add it, before anything is sent, with a message saying which lock it has. Remove the lock with ${nameOf("unlock-pdf")}, using a password you know, then prepare the unlocked copy.`,
      },
    ],
    published: "2026-10-31",
    updated: "2026-11-17",
  },
  {
    slug: "how-to-extract-data-from-a-pdf-with-ai",
    title: "How to extract data from a PDF with AI",
    description:
      "Name the fields you need, such as an invoice number, a date or a total, and an AI model pulls them out of a PDF's text as JSON. Scans need OCR first.",
    tools: ["ai-extract", "ocr-pdf", "extract-tables"],
    keywords: [
      "how to extract data from a pdf",
      "extract data from pdf",
      "pdf to json",
      "ai pdf data extraction",
      "extract invoice data from a pdf",
      "pull fields out of a pdf",
    ],
    intro: [
      `To extract data from a PDF with AI, open ${nameOf("ai-extract")}, add your PDF, list the values you want under Fields to extract, or switch to Prompt and describe them, and press Extract data. An AI model reads the document's text and returns the values as JSON, and you download a ZIP with the JSON and a readable table.`,
      `Use the values as a first draft, not as a record. ${AI_EXTRACT_NULL_INSTRUCTION} It is also told to use only the document's text, yet nothing checks a value against the pages afterwards, so check any figure you plan to act on against the original.`,
      `${nameOf("ai-extract")} is one of the AI tools, so the work does not happen in your browser. Your PDF uploads over an encrypted connection to our secure server, which extracts the selectable text and sends that text, with your field list or instruction, to a third-party AI provider; the PDF file itself is never sent to the provider. Your PDF is deleted when the job ends, and our server's link to the ZIP stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes. No account is needed.`,
    ],
    steps: [
      `Open the ${nameOf("ai-extract")} tool. Extract data works once the status badge reads Secure server.`,
      "Drop one PDF on the box that says “Add your PDF, or browse”, or click it to choose the file. It needs selectable text; for a scan, run OCR PDF first.",
      `Under Fields to extract, type a field name of up to ${MAX_FIELD_NAME_CHARS} characters, such as invoice_number, and choose its type: ${EXTRACT_FIELD_TYPES}. Optionally, type a hint of up to ${MAX_FIELD_DESCRIPTION_CHARS} characters in the box under the name, such as “the grand total including VAT, not the subtotal”; the model reads it beside the name, and your JSON key stays the name. Add field adds a row, up to ${MAX_EXTRACTION_FIELDS}.`,
      `Or press Prompt and describe what you want in the What to extract box, up to ${EXTRACT_PROMPT_CHARS} characters.`,
      "Press Extract data. Your PDF uploads over an encrypted connection to our secure server, and the button follows the job while the model reads.",
      `Press Download ${EXTRACT_EXAMPLE_ZIP}, the button named after your file: invoice.pdf comes back as ${EXTRACT_EXAMPLE_ZIP}. Save it to your device before you close the tab. The values also appear on the page as a table: to open them in a spreadsheet, press Download CSV or Download XLSX beside the ZIP, or Copy as table and paste.`,
    ],
    sections: [
      {
        id: "field-schema-or-prompt",
        heading: "Field schema or prompt",
        body: [
          "Field schema is selected when the page opens. The model is told to use each field name, unchanged, as a key in its answer, so a schema such as invoice_number, invoice_date, vendor and total asks every invoice for the same four keys, and a script can read the results side by side. Give a field the array type to collect a list, such as every product code. Two fields cannot share a name, even if only their capital letters differ; the page flags the repeat and keeps Extract data inactive until you rename it.",
          "Prompt suits a one-off question in your own words, such as the parties, the start date and the notice period in a contract. The model is then asked for a flat JSON object and chooses descriptive key names itself, so the keys can differ from one document to the next.",
        ],
      },
      {
        id: "what-you-download",
        heading: "What you download",
        body: [
          `In the ZIP, model-output.json is the model's reply as it was returned. extraction.json holds the same data; with a field schema it lists every field you asked for, in your order and under your names, and a key the model respelled is mapped back to your name. ${AI_EXTRACT_UNRETURNED_NULL}`,
          `extraction.md lays the data out as a Field and Value table, or as a numbered list when the reply is a list. ${AI_EXTRACT_NULL_CELL_LEGEND} manifest.json records the provider and model, your fields or prompt, and how much of the document was read, and README.txt describes the package. Whenever extraction.json is an object or a list of objects, the page also shows the data as a table and builds, from that file and without another AI run, a CSV (Download CSV), an Excel workbook with the same rows (Download XLSX), and a tab-separated copy for pasting into a spreadsheet (Copy as table). The CSV has ${AI_EXTRACT_CSV_SHAPE}. ${AI_EXTRACT_NULL_CSV_LEGEND} Copy JSON copies extraction.json itself. For data laid out in rows and columns in the PDF itself, ${nameOf("extract-tables")} writes a CSV per table and an Excel workbook.`,
        ],
      },
      {
        id: "nulls-and-wrong-values",
        heading: "Nulls, wrong values and long documents",
        body: [
          `${AI_EXTRACT_NULL_MEANING} ${AI_EXTRACT_NOT_NULL_WARNING} A wrong value comes from the model's reading or from the text it was given: a misread OCR layer, or side-by-side columns read across as one line, can mislead it. When a page holds several similar figures, name the exact one you want in the field's hint, or in your prompt.`,
          `The model reads a bounded amount of the document's text, and the exact figure is stated on the ${nameOf("ai-extract")} page itself. Past that point the text is dropped, and the result says how far the reading got. ${AI_EXTRACT_NULL_PAST_CUT} Files themselves are capped at ${ceilingMb("ai-extract")} MB.`,
        ],
      },
      {
        id: "allowance-and-privacy",
        heading: "The free allowance and where your text goes",
        body: [
          `Extractions are free, within a daily allowance. ${aiAllowanceFactFor("ai-extract")} The charge is taken when the job is submitted, so a job our server refuses or that fails still uses it.`,
          "Our server sends the PDF's extracted text, with your field names or instruction, to a third-party AI provider; the PDF file itself is never sent to the provider. The settings in our provider account that would let it use this text to improve its models are switched off, though the provider may keep what it receives for a limited time to watch for abuse. Section 3 of our privacy policy covers the provider's side.",
        ],
      },
      {
        id: "scanned-pdfs-need-ocr-first",
        heading: "Scanned PDFs need OCR first",
        body: [
          `The tool reads only text stored in the PDF as text. Your browser checks the file for text before anything is sent, and a scan with none is stopped there with a message pointing you to ${nameOf("ocr-pdf")}; that refusal takes nothing from the allowance.`,
          `Run the scan through ${nameOf("ocr-pdf")} with the document's language selected, then extract from the searchable copy, and check the figures, since recognition can misread them.`,
        ],
      },
    ],
    faq: [
      {
        question: "Is the extracted data accurate?",
        answer: `Treat it as a first draft. ${AI_EXTRACT_NULL_INSTRUCTION} But nothing checks a value against the pages, so a figure can still be wrong. Check anything you plan to rely on against the original.`,
      },
      {
        question: "How many extractions can I run for free?",
        answer: aiAllowanceFactFor("ai-extract"),
      },
      {
        question: "Who sees the text of my PDF?",
        answer: `A third-party AI provider receives the extracted text and your field names or instruction; the PDF file never reaches it. Our server deletes your PDF when the job ends, and the link to the ZIP stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes.`,
      },
      {
        question: "Can I get the data as CSV or Excel?",
        answer: `Yes, both: when the data is an object or a list of objects, Download CSV and Download XLSX beside the ZIP save it, built by the page from extraction.json, and Copy as table puts it on your clipboard ready to paste into a spreadsheet. For tables in the PDF itself, ${nameOf("extract-tables")} returns a CSV per table and an Excel workbook, without AI, on our secure server.`,
      },
      {
        question: "Can it extract data from a scanned PDF?",
        answer: `Not directly. Run it through ${nameOf("ocr-pdf")} first to add a text layer, then extract from the result. A PDF with no text is refused before it is sent, so it costs nothing from the allowance.`,
      },
    ],
    published: "2026-10-31",
    updated: "2026-11-17",
  },
  // Added 2026-10-31, the last four tools without a guide of their own.
  // PNG to PDF: written for what is particular to PNG, not a second JPG
  // guide. The alpha, Flate, palette and 16-bit facts were probed on
  // 2026-10-31 through `imagesToPdf` itself with synthetic PNGs (opaque RGB,
  // RGBA all opaque, RGBA with alpha, palette, palette + tRNS, greyscale,
  // 16-bit RGB): every image was DeviceRGB, 8 bits, FlateDecode with no
  // predictor; an SMask only where some alpha was below 255; palette and
  // greyscale PDFs larger than their PNGs. The same facts are recorded on the
  // tool page (`content/png-to-pdf.ts`), probed 2026-09-27.
  // SUPERSEDED 2026-11-06 (audit #10), history kept above: those facts were
  // pdf-lib's. src/lib/pdf/png-embed.ts now embeds each PNG as stored —
  // DeviceGray, Indexed, its own bit depth (16 included), /Predictor 15,
  // iCCP as ICCBased — so the PDF stays close to the PNGs' size; the size
  // section below was rewritten to say so (png-embed.test.ts).
  {
    slug: "how-to-convert-png-to-pdf",
    title: "How to convert PNG to PDF (screenshots and logos)",
    description:
      "Turn PNG screenshots, charts and logos into one PDF in your browser. Pixels are kept without JPEG blur, and see-through areas sit on a white page.",
    tools: ["png-to-pdf", "merge-pdf"],
    keywords: [
      "png to pdf",
      "convert png to pdf",
      "screenshot to pdf",
      "transparent png to pdf",
      "combine png images into one pdf",
      "png to pdf without losing quality",
    ],
    intro: [
      `To convert PNG images to PDF, open ${nameOf("png-to-pdf")}, add your PNGs, put them in order, press Create PDF, then press Download PDF. Each PNG becomes one page of the PDF. It is made in your browser, so the images stay on your device, and each one can be up to ${MAX_IMAGE_MB} MB.`,
      `PNG is the format of screenshots, charts and logos because it keeps every pixel, and the PDF keeps them too. With ${MAX_SIZE_LABELS.heading} left at ${MAX_SIZE_LABELS.none}, a PNG goes into the PDF with lossless compression, never as a JPEG, so small interface text and sharp edges come out as they were.`,
      "What is particular to PNG is covered below: what happens to see-through areas, how large the PDF comes out, and how big a screenshot's page turns out.",
    ],
    steps: [
      `Open the ${nameOf("png-to-pdf")} tool and drop your PNGs on the box at the top of the page, or click it to pick them. JPG, ${OTHER_NAMES} images can go into the same PDF.`,
      `Check the order under Image order. Screenshots named as one numbered set, such as ${listAnd(PNG_SHOT_NAMES)}, are put in the order of their numbers, with a note saying so; press Keep drop order to undo that. Move an image with the up and down arrows on it.`,
      `For screenshots, choose ${PNG_FIT_LABEL} under Page size, so each page is the size of its image. For pages you will print, keep a paper size and set the Orientation and Margin.`,
      `Leave ${MAX_SIZE_LABELS.heading} on ${MAX_SIZE_LABELS.none} to keep every pixel. Choose a size only when a form limits the file, because that saves the images again as JPEGs.`,
      `Press Create PDF, then Download PDF. The file is named after your first image, so chart.png becomes ${PNG_EXAMPLE_OUT}.`,
    ],
    sections: [
      {
        id: "see-through-areas",
        heading: "What happens to transparent areas",
        body: [
          "Each page is filled with white before the image is drawn on it. A PNG with an alpha channel keeps it in the PDF as a soft mask, so its see-through areas show the white page, and soft edges, such as a logo's smoothed outline or a drop shadow, blend into the white. A PNG whose pixels are all fully opaque is stored with no mask.",
          "So a white logo, or white text, on a transparent background comes out white on white and seems to vanish. There is no background colour setting: give such artwork a coloured background in your image editor and export it again before converting it.",
          `If you choose a ${MAX_SIZE_LABELS.heading} and the PDF comes out bigger than it, the images are saved again as JPEGs, which cannot be see-through, so transparent areas are filled with white first, the colour of the page, and the line under the result says so.`,
        ],
      },
      {
        id: "file-size",
        heading: "How large the PDF comes out",
        body: [
          "Inside the PDF each PNG keeps its own encoding. A greyscale PNG stays greyscale, a palette PNG (the compact kind with a short list of colours that many programs save icons and simple charts as) keeps its list, sixteen bits per channel stay sixteen, and PNG's own compression is kept, so a PDF of PNGs comes out close to the size of the files you added. A PNG with transparency, or an interlaced one, is compressed again the same way, so its size can differ a little from the file's.",
          `A colour profile in the PNG, such as the Display P3 profile a Mac screenshot carries, is kept too, so colours look as they do in the PNG. If the PDF must be smaller, ${MAX_SIZE_LABELS.heading} trades sharpness for size; with screenshots full of small text, try the largest size the form allows.`,
        ],
      },
      {
        id: "screenshot-page-size",
        heading: "How big a screenshot's page is",
        body: [
          `The image is laid out at one point per pixel, and a point is 1/${PT_PER_INCH} of an inch, so screenshots are large on paper. On a ${US_LETTER_LABEL} page with the default ${PNG_DEFAULT_MARGIN_IN} in margin, a screenshot ${PNG_SHOT_PX} pixels wide is shrunk to ${PNG_SHOT_ON_PAPER_IN} inches across, or ${PNG_SHOT_ON_A4_IN} inches on ${labelOf(IMAGE_PAGE_SIZES, "a4")}. No pixel is thrown away by that, so zooming in on the PDF still shows the detail. With ${PNG_FIT_LABEL}, the same screenshot gets a page about ${PNG_SHOT_FIT_PAGE_IN} inches wide, which reads well on screen; to print it, use your printer's fit-to-page setting.`,
          `On a paper size a small image keeps its size, so an icon stays icon-sized, unless you choose ${ENLARGE_LABEL} under ${SMALL_IMAGES_LABELS.heading}, which scales it up to the margin; no pixels are added, so it looks softer the more it grows. A long scrolling capture stays one image on one page: it is not cut across several pages. On a paper size it is shrunk to the page's height, so choose ${PNG_FIT_LABEL} to keep it readable. Even then a page side cannot pass ${PNG_MAX_PAGE_IN} inches, and a longer capture is scaled down to fit that. Under ${PNG_FIT_LABEL} a resolution saved in the PNG sets the page's size on paper instead: ${A4_SCAN_SETUP_COPY}, a 300 dpi scan of an A4 sheet becomes an A4 page; the sizes above are for a screenshot that states ${IGNORED_DPI_COPY}, or none at all.`,
        ],
      },
    ],
    faq: [
      {
        question: "Will my PNG lose quality in the PDF?",
        answer: `Not with ${MAX_SIZE_LABELS.heading} at ${MAX_SIZE_LABELS.none}: the pixels are stored without loss, never as a JPEG. They keep their bit depth and colour profile too. A ${MAX_SIZE_LABELS.heading} the PDF is over is the exception you choose: then every image is saved again as a JPEG, smaller and softer, until the PDF fits.`,
      },
      {
        question: "Does PNG to PDF keep transparency?",
        answer: `Yes, as a soft mask over a white page, so see-through areas look white on screen and in print, and soft edges blend into the white. A ${MAX_SIZE_LABELS.heading} that has to save the images again fills those areas with white instead.`,
      },
      {
        question: "Will the PDF be much larger than my PNG files?",
        answer:
          "No. Each PNG keeps its own compression, colours and bit depth inside the PDF, so the PDF comes out close to the size of the PNGs together. A PNG with transparency, or an interlaced one, is compressed again, so its share can differ a little.",
      },
      {
        question: "Can I put PNG and JPG images in one PDF?",
        answer: `Yes. A JPG keeps its original JPEG data. ${DECODED_NAMES} images are decoded by your browser and saved again, as a PNG when they have transparency. A TIFF goes in without loss, one page of the PDF for each page of the TIFF. ${REFUSED_NAMES} images are turned away when you add them. To add the screenshots to a PDF you already have, put them in one list with that PDF in ${nameOf("merge-pdf")}: each screenshot becomes one page at its place in the list.`,
      },
      {
        question: "Are my images sent to a server?",
        answer:
          "No. The PDF is made in your browser tab; the images are not sent to pdf.xyz.",
      },
    ],
    published: "2026-10-31",
    updated: "2026-12-28",
  },
  // HTML to PDF: an HTML FILE (or code saved as one), never a URL — that is
  // how-to-convert-a-webpage-to-pdf. Read off the worker: the upload is
  // served at HTML_DOCUMENT_URL and nothing else is served there
  // (html-render/document-url.ts, native.ts), every other request goes
  // through network.ts (public http(s) only), the served Content-Type has no
  // charset (native.ts), scripts run inside a virtual-time budget, and the
  // print adds no header or footer (print-params.ts PRINT_TO_PDF_OPTIONS).
  // The font sentence is the Dockerfile's own: a font the image lacks is
  // replaced by what fontconfig has. No font list is named, as the tool page
  // names none.
  // CHANGED 2026-11-14 (competitor audit #26): this guide said code must be
  // saved to a file first, because "paste the code" was a banned shape while
  // the panel had no text area; it has one now (html-paste-box.tsx, pinned
  // by claims-vs-capability's positive check). It also said the served
  // Content-Type has no charset, which wave 2 made false (charset.ts serves
  // an undeclared, valid-UTF-8 file as UTF-8). A ZIP of the page is offered
  // only when the live worker proves `htmlZip`, so its sentences say so.
  {
    slug: "how-to-convert-an-html-file-to-pdf",
    title: "How to convert an HTML file to PDF",
    description:
      "Turn an .html file or pasted HTML code into a PDF with selectable text: Chromium prints it on our server, running its scripts and print CSS.",
    tools: ["html-to-pdf", "webpage-to-pdf", "header-footer"],
    keywords: [
      "convert html file to pdf",
      "html to pdf",
      "save html as pdf",
      "html code to pdf",
      "html email template to pdf",
      "html report to pdf",
    ],
    intro: [
      `To convert an HTML file to PDF, open ${nameOf("html-to-pdf")}, drop your .html or .htm file on the page (or paste its code), choose a page layout if you want one, and press Render PDF. Chromium, the engine behind Chrome and Edge, opens the file on our secure server, runs its scripts and prints it to a PDF whose text you can select and search.`,
      "An HTML file goes to our server on its own, and that is the thing to plan for. An image, stylesheet or font the page reaches by a path on your computer, such as css/site.css or images/logo.png, is not there to load. Put the CSS in a <style> block, embed images and fonts as data: URIs, or link them by a full https:// address, which our server does fetch. When our server can open ZIP files, the drop zone says so and also takes a ZIP of the page with its files, which are then served at the paths the page uses.",
      `If you have HTML code rather than a file, such as an email template or the markup a page builder gave you, press “Or paste HTML code” and paste it into the box: it is uploaded as a file named ${PASTED_HTML_FILENAME}, exactly as a chosen file is. To capture a page that is already on the web, give its address to ${nameOf("webpage-to-pdf")} instead.`,
    ],
    steps: [
      `Open the ${nameOf("html-to-pdf")} tool and drop one .html or .htm file on the box that says “Add an HTML file, or”, or click browse to choose it. To use code instead, press “Or paste HTML code” and paste it into the box.`,
      "Read the note under the file name or the box, if one appears. Your browser checks the page for linked files the job will not carry, before anything is sent, and names the first of them.",
      HTML_LAYOUT_STEP.body,
      "Press Render PDF, which uploads the file over an encrypted connection. The button reads “Uploading your file…”, then “Waiting for our server…” if there is a queue, “Rendering PDF…” while Chromium prints, and “Downloading the result…”.",
      `When “Your PDF is ready.” appears, press the button reading Download and the file name; the PDF is named after your file, ending in .pdf. The link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, so save it right away.`,
    ],
    sections: [
      {
        id: "linked-files",
        heading: "Images, stylesheets and fonts",
        body: [
          "Our server hands an HTML file, or pasted code, to Chromium at an address of its own, and nothing else is served from there. So every reference that resolves beside the file, a relative path such as images/logo.png or a root path such as /img/logo.png, has nothing to load, and comes out as a broken image or an unstyled page. A file: address cannot load at all. The job still succeeds, which is why your browser checks the page first and says what will be missing.",
          `When our server can open ZIP files, the drop zone says so, and a ZIP of the page with its files fixes this: each file in it is served at the path the page names, matched exactly, capital letters included. Such a ZIP may hold at most ${HTML_ZIP_MAX_ENTRIES.toLocaleString("en-US")} files that unpack to at most ${HTML_ZIP_MAX_UNPACKED_BYTES / (1024 * 1024)} MB, none of them over ${HTML_ZIP_MAX_ENTRY_BYTES / (1024 * 1024)} MB. ${HTML_ZIP_PAGE_CHOICE_SENTENCES} A path that climbs out of such a ZIP, or a file it lacks, is still missing, and the note names those.`,
          "A reference by a full http:// or https:// address to a public site is fetched by our server, so a stylesheet, script or image on a CDN or on your own website can load. A web font linked that way loads when the site serving it allows other sites to use it, as public font services do. Addresses on a private network are not fetched.",
          "Chromium draws text in the fonts the file names. A font embedded in the file as a data: URI is always there. One that is only installed on your computer is not on our server, and Chromium uses a font the server has instead, so lines can wrap differently from what you see on your screen.",
        ],
      },
      {
        id: "scripts",
        heading: "JavaScript, and what the page has time to do",
        body: [
          "Scripts in the file run before the page is printed, within a fixed budget of time, so a chart or table a script builds can appear. A script that fetches a file by a relative path gets nothing, for the same reason a relative image does.",
          "Nothing scrolls the page or clicks on it, so content that waits for a scroll or a click is not printed, and content on a long timer usually is not.",
        ],
      },
      {
        id: "page-size-and-margins",
        heading: "Page size, margins and print CSS",
        body: [
          // The FAQ answer, as prose: its opening "Yes, " answers a question
          // this section does not ask.
          htmlLayoutAnswer("file").replace(/^Yes, under/, "Under"),
          `With every option left as it is, each edge gets the ${HTML_DEFAULT_MARGIN.label} margin of ${HTML_DEFAULT_MARGIN.inches} in, and the file's @media print rules apply, because the page is printed rather than photographed. Our server adds no date, title, file path or page number to the pages; to number them, run the PDF through ${nameOf("header-footer")} afterwards.`,
          `Save the file as UTF-8 and keep a <meta charset="utf-8"> line in its head. A file that declares its encoding is read as it declares; one that declares none is read as UTF-8 when its bytes are UTF-8. Pasted code is always read as UTF-8, whatever its <meta charset> line says.`,
        ],
      },
    ],
    faq: [
      {
        question: "Why are the images or styles missing from my PDF?",
        answer:
          'Almost always a relative path. An HTML file or pasted code travels alone, so src="images/logo.png" or href="style.css" points at a file our server never had. Put the CSS in a <style> element, embed images as data: URIs, link them by a full https:// address, or, when the drop zone takes a ZIP, zip the page together with its files, and render again.',
      },
      {
        question: "Can I convert HTML code without saving it as a file?",
        // Was "No. The tool takes a file, not typed text." until 2026-11-14.
        answer: `Yes. Press “Or paste HTML code” and paste it into the box. It is uploaded to our server as a file named ${PASTED_HTML_FILENAME}, exactly like a chosen file, and deleted when the job finishes.`,
      },
      {
        question: "Does JavaScript run before the page is printed?",
        answer:
          "Yes, within a fixed budget of time, so content a script builds can appear. Content that waits for a click, a scroll or a long timer, or for a file the page links by a relative path, is missing.",
      },
      {
        question: "Is my HTML file uploaded, and how long is it kept?",
        answer: `Yes, over an encrypted connection, because Chromium runs on our secure server. The file is deleted when the job ends, and within ${DEFAULT_RETENTION.inputTtlMinutes} minutes in any case. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes.`,
      },
      {
        question: "Can I turn a PDF into HTML?",
        answer: `Yes, with ${nameOf("pdf-to-html")}. It writes the text, tables, links and pictures of a PDF as one .html file, in your browser. It keeps the reading order, not the look of the pages.`,
      },
      {
        question: "How large can the HTML file be?",
        answer: `Up to ${ceilingMb("html-to-pdf")} MB, one file or pasted page per run, or, when our server can open ZIP files, one ZIP; a larger file is refused when you pick it, before anything is sent, and pasted code over it is marked in the box and not sent. Images embedded as data: URIs count toward that, and base64 makes each about a third larger than the image file itself.`,
      },
    ],
    published: "2026-10-31",
    updated: "2026-12-23",
  },
  // Overlay PDF, titled for the task it truly does: lay one PDF on every
  // page of another. Read off overlay.ts and overlay-runner.tsx: the overlay
  // is always centred (fitOverlayRect has no position), Selected pages limits
  // it to a page list (overlayPdf `pages`, which take the overlay pages in
  // turn; added 2026-11-07, audit overlay-pdf#2), the four paging modes map
  // overlay pages in order (overlayPageIndexFor: Cycle starts again, Repeat
  // last page keeps the last, Once, then stop leaves the rest), and an overlay
  // page with no content is skipped and named. In-browser, so the word
  // "upload" appears nowhere, Word to PDF included.
  {
    slug: "how-to-add-a-letterhead-to-a-pdf",
    title: "How to add a letterhead to a PDF",
    description:
      "Lay a letterhead PDF over every page of a letter or invoice, behind the text or on top, in your browser. The letter stays real, selectable text.",
    tools: ["overlay-pdf", "watermark-pdf"],
    keywords: [
      "add letterhead to pdf",
      "put letterhead on pdf",
      "overlay pdf on another pdf",
      "pdf letterhead template",
      "merge letterhead with pdf",
      "stamp one pdf onto another",
    ],
    intro: [
      `To add a letterhead to a PDF, open ${nameOf("overlay-pdf")}, add your letter as the base PDF and the letterhead as the overlay PDF, set Layer to ${OVERLAY_BEHIND}, and apply it. Every page of the letter gets the letterhead, and the letter keeps its page count and page sizes.`,
      `The letterhead has to be a PDF itself, usually one page saved from your word processor or design program with the logo, address and footer in place and the rest of the page empty. It is drawn as vector content, not as a picture, so its lines stay sharp and its text stays selectable. Both files are combined in your browser, so neither leaves your device, and each can be up to ${ceilingMb("overlay-pdf")} MB.`,
    ],
    steps: [
      `Open the ${nameOf("overlay-pdf")} tool and drop your letter on the box that says “Drop your PDF here, or”, or click browse to pick it.`,
      "In the Overlay PDF section, drop the letterhead on the box that says “Drop the overlay PDF here, or”, or click browse. Its name and page count appear.",
      `Under Placement, set Layer to ${OVERLAY_BEHIND}, so the letterhead goes under the letter's text, or to ${OVERLAY_MULTIPLY} if the letter is a scan. Keep Scale on ${OVERLAY_FIT}, and leave the Opacity slider where it is for a solid letterhead.`,
      "Press the button that reads Overlay onto and your page count, such as “Overlay onto 3 pages”.",
      `When “Overlay applied” appears, check the summary and press Download overlaid PDF. letter.pdf is saved as ${OVERLAY_EXAMPLE_OUT}.`,
    ],
    sections: [
      {
        id: "which-layer",
        heading: "Behind the text, on top, or blended",
        body: [
          `${OVERLAY_ON_TOP}, the setting the tool starts on, paints the letterhead over the page. If the letterhead file has a white page behind its logo, as many exports do, that white covers your letter. ${OVERLAY_BEHIND} paints it underneath instead, so the letter's text sits on top of it.`,
          `A scanned letter is one picture covering the whole page, and that picture hides anything placed behind it. For a scan, choose ${OVERLAY_MULTIPLY}: the letterhead is drawn on top, but its white areas drop out, so the page shows through.`,
        ],
      },
      {
        id: "size-and-position",
        heading: "Page size and position",
        body: [
          `The letterhead is always centred on the page; there is no setting to move it. So make the letterhead page the same paper size as your letter, with the logo where you want it on that page. ${OVERLAY_FIT} then lays it exactly over the page.`,
          `If the sizes differ, as with an A4 letterhead on a US Letter document, ${OVERLAY_FIT} scales it to fit without stretching and can leave a strip at two edges, ${OVERLAY_STRETCH} covers the whole page and distorts it slightly, and ${OVERLAY_ACTUAL} keeps it at its own size, cut off where it is larger than the page. Pages stored sideways with a rotation setting still get the letterhead upright.`,
        ],
      },
      {
        id: "first-page-only",
        heading: "The first page only, or a continuation sheet",
        body: [
          `Under Pages, choose ${OVERLAY_SELECTED_PAGES} and type 1: only the first page gets the letterhead, and the result names the pages it left unchanged. A list such as 1, 3-5 works the same way.`,
          `When the overlay PDF has more than one page, a Multi-page overlay choice appears. ${OVERLAY_FIRST_ON_ALL} puts its first page everywhere. ${OVERLAY_CYCLE} gives letter page one the overlay's page one, page two its page two, and so on, starting again from the first when the overlay runs out. ${OVERLAY_REPEAT_LAST} matches pages the same way, then keeps using the overlay's last page. ${OVERLAY_ONCE} matches them once and leaves the pages after the overlay's last page as they were. So for a full letterhead on page one and a continuation sheet on every later page, make the overlay a two-page PDF, letterhead first, and choose ${OVERLAY_REPEAT_LAST}. If your letterhead is a PNG or JPEG image rather than a PDF, ${nameOf("watermark-pdf")} can place an image and limit it to the pages you list.`,
        ],
      },
    ],
    faq: [
      {
        question: "Why does the letterhead hide my letter's text?",
        answer: `Because Layer is set to ${OVERLAY_ON_TOP} and the letterhead page has a white background. Set Layer to ${OVERLAY_BEHIND} to put it under the text, or to ${OVERLAY_MULTIPLY} to keep it on top while its white areas drop out, which is the choice for a scanned letter.`,
      },
      {
        question: "Can I choose where the letterhead sits on the page?",
        answer: `No. The overlay is always centred. Place the logo and footer where you want them on a letterhead page of the same size as your letter, and ${OVERLAY_FIT} lays that page exactly over each of yours.`,
      },
      {
        question: "My letterhead is a Word file or an image. Can I use it?",
        answer: `Not as it is: the overlay must be a PDF. Save the Word file as a PDF from Word itself, or use ${nameOf("word-to-pdf")}, which runs on our secure server, so the file leaves your device for that step. For a PNG or JPEG letterhead, ${nameOf("watermark-pdf")} places an image directly, in your browser.`,
      },
      {
        question: "Will the letter's text still be selectable?",
        answer:
          "Yes. The letter keeps its own text and form fields, and the letterhead is added as vector drawing, so text in both stays selectable. Links inside the letterhead do not work as links in the result.",
      },
      {
        question: "Are my files sent to a server?",
        answer:
          "No. Both PDFs are combined in your browser tab, and neither is sent to pdf.xyz.",
      },
    ],
    published: "2026-10-31",
    updated: "2026-11-07",
  },
  // Optimize PDF for Web: `qpdf --linearize` and nothing else
  // (pdf-structure/native.ts linearizeArgs), no options; the worker refuses
  // output that is not linearized, and the page re-reads the bytes
  // (optimize-outcome.tsx: the ready sentence, "Linearized for fast web
  // view", before → after sizes, and a note when the file GREW). No size
  // figure is claimed: no real job measured one, and the outcome component
  // expects growth.
  {
    slug: "how-to-optimize-a-pdf-for-the-web",
    title: "How to optimize a PDF for the web (fast web view)",
    description:
      "Linearize a PDF so a browser can show page one while the rest downloads. It is not compression; for a smaller file, use Compress PDF. Runs on our server.",
    tools: ["optimize-web", "compress-pdf", "repair-pdf"],
    keywords: [
      "optimize pdf for web",
      "fast web view pdf",
      "linearize pdf",
      "linearized pdf",
      "web optimized pdf",
      "make a pdf open faster in a browser",
    ],
    intro: [
      `To optimize a PDF for the web, open ${nameOf("optimize-web")}, add the PDF and press Optimize on our secure server. It comes back linearized, the layout Adobe Acrobat calls Fast Web View. It is not compressed: its size can change in either direction, and ${nameOf("compress-pdf")} is the tool for a smaller file.`,
      "In a linearized file, what the first page needs is moved to the front, with an index of where everything else is, so a viewer opening it from a link can show page one while the rest is still downloading. Our server does that with qpdf's --linearize option and nothing else, and there are no settings. Nothing on the pages changes: no image is downsampled and no text is touched. qpdf does rewrite the whole file, though: the index adds a little, while compressing streams that were stored uncompressed, or leaving out objects nothing uses any more, can make the file smaller.",
      `The PDF, up to ${ceilingMb("optimize-web")} MB, is uploaded to our secure server and deleted when the job ends. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes.`,
    ],
    steps: [
      "Drop your PDF on the box that says “Add a PDF, or”, or click browse to pick it. Two or more PDFs open a batch list, sent to our server one at a time.",
      "Press Optimize on our secure server, which uploads the file over an encrypted connection. The button reads “Uploading your file…”, then “Waiting for our server…” if there is a queue, “Optimizing on our secure server…” while qpdf works, and “Downloading the result…”.",
      "Read the lines above the download. “Your web-optimized PDF is ready.” means it worked; the line under it says the file is linearized for fast web view and shows its size before and after.",
      `Press the button reading Download and the new name: ${WEB_EXAMPLE_IN} comes back as ${WEB_EXAMPLE_OUT}. Save it before you reload the page; after a reload, run the job again.`,
      "Put the optimized file where people open it, on your website or document portal, in place of the original.",
    ],
    sections: [
      {
        id: "what-it-changes",
        heading: "What linearizing does, and when it helps",
        body: [
          "An ordinary PDF keeps its index of objects at the end, so a viewer opening it from a link has to fetch the end of the file before it can draw anything. A linearized PDF puts the first page's objects and a hint table at the front, so a viewer that asks a server for parts of a file can draw page one early and fetch other pages as they are opened.",
          "That helps only when both sides take part: a viewer that requests byte ranges, as browser PDF viewers can, and a web server that answers them. An email attachment is downloaded whole before it opens, and a file on your own disk can be read in any order already, so neither gains anything.",
        ],
      },
      {
        id: "optimize-or-compress",
        heading: "Optimize for the web, or compress?",
        body: [
          `They answer different questions. ${nameOf("compress-pdf")} makes the file smaller: a lossless repack in your browser, and deep image compression on our secure server, which lowers the resolution of the pictures. ${nameOf("optimize-web")} makes no picture smaller and does not aim at size at all; it changes the order of what is in the file, and its size can move in either direction.`,
          `For a PDF that is both heavy and read on the web, do both, in that order: compress first, then optimize the compressed copy. A later rewrite by another program generally throws the linearized layout away again. If the optimized file comes out larger than the original, the page says so and points to ${nameOf("compress-pdf")}.`,
        ],
      },
      {
        id: "checking-and-limits",
        heading: "Checking the result, and files that fail",
        body: [
          "To check a file yourself, open it in Adobe Acrobat or Reader and look at File › Properties: Fast Web View should read Yes. From a command line, qpdf --check-linearization yourfile.pdf reports whether the linearization data is valid. Our server also checks that the file it made is linearized before handing it back, and one that is not ends in a failed job, not a download.",
          `A file that asks for a password before it opens fails, because there is no password field here; remove the password with ${nameOf("unlock-pdf")} first. A file cut off before its end-of-file marker, as an interrupted download is, is refused as damaged: run it through ${nameOf("repair-pdf")} and optimize the repaired copy. When qpdf works around smaller damage, its warnings are listed above the download.`,
        ],
      },
    ],
    faq: [
      {
        question: "Does optimizing a PDF for the web make it smaller?",
        answer: `Not reliably, and that is not what it is for. Linearizing reorders the file and adds an index, and the whole file is rewritten, so its size can change in either direction. To make a PDF smaller, use ${nameOf("compress-pdf")}.`,
      },
      {
        question: "Will my PDF open faster for everyone?",
        answer:
          "Only for readers who open it from a web server in a viewer that requests parts of the file and a server that answers such requests. Opened as an email attachment or from a disk, it opens as fast as before.",
      },
      {
        question: "How do I check that a PDF has Fast Web View?",
        answer:
          "In Adobe Acrobat or Reader, open File › Properties and look for Fast Web View: Yes. Or run qpdf --check-linearization yourfile.pdf from a command line.",
      },
      {
        question: "Can I optimize a digitally signed PDF?",
        answer:
          "Not without breaking the signature. Linearizing rewrites the whole file, so the bytes a certificate signature covers no longer match and it stops validating. Before anything is uploaded, the page reads the file for signatures, says how many it found, and keeps the button off until you confirm. Linearize the unsigned version and sign it last; then check the signed copy, because signing adds data at the end of the file and a viewer may no longer report it as linearized.",
      },
      {
        question: "What if my PDF is already linearized?",
        answer:
          "The page reads the file before anything is uploaded and says so when it already passes the same linearization test the result is held to. Running it again stays possible, and uploads the file as usual.",
      },
      {
        question: "What happens to my file after the job?",
        answer: `It is uploaded over an encrypted connection and deleted from our server when the job ends, whether it succeeds or not. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and a daily storage rule erases the stored copy after that.`,
      },
    ],
    published: "2026-10-31",
    updated: "2026-11-08",
  },
  // Split PDF Pages in Half (#260), read off split-half.ts and
  // split-half-runner.tsx: Direction (Left and right | Top and bottom), Page
  // order for both cuts (since 2026-11-08; left and right only before), Pages (All pages | Selected pages + a
  // list), two cover checkboxes, Booklet scan order and "Only split pages
  // wider than tall" (since 2026-11-22), the cut at Cut position, 10-90% of
  // the VISIBLE page (after /Rotate and any crop; the middle unless moved),
  // only the CropBox written, so the other
  // half is hidden, not deleted (crop-disclosure.ts). In-browser, no upload;
  // encrypted and author-restricted files refused. Proven on production
  // 2026-11-01: a 2-page spread came back as 4 pages, L R L R.
  {
    slug: "how-to-split-pdf-pages-in-half",
    title: "How to split PDF pages in half (scanned book spreads)",
    description:
      "Turn a scanned book with two pages on every sheet into single pages: cut each PDF page at the fold, in reading order, covers kept whole. In your browser.",
    tools: ["split-pdf-pages-in-half", "crop-pdf", "redact-pdf"],
    keywords: [
      "split pdf pages in half",
      "split scanned book pdf into single pages",
      "cut pdf page in half",
      "split two page spread pdf",
      "split pdf page vertically",
      "separate facing pages in a pdf",
    ],
    intro: [
      `To split the pages of a PDF in half, open ${nameOf("split-pdf-pages-in-half")}, add the PDF, keep Direction on ${HALF_LEFT_RIGHT} and press ${SPLIT_HALF_RUN_LABEL}. Each page becomes two pages, its left half and then its right half, so a book scanned two facing pages at a time reads one page at a time.`,
      `It runs in your browser, so the PDF stays on your device, and it takes files of up to ${ceilingMb("split-pdf-pages-in-half")} MB each, several at once as a batch. Nothing on the page is redrawn: each new page is a copy of the original showing only one half, so text stays selectable and scans keep their quality.`,
    ],
    steps: [
      `Open the ${nameOf("split-pdf-pages-in-half")} tool and drop your PDF on the box that says “Drop your PDF here, or”, or click browse to pick it. Its name and page count appear.`,
      `Under Direction, keep ${HALF_LEFT_RIGHT} for a cut down the middle of each page, or choose ${HALF_TOP_BOTTOM} for pages laid out one above the other.`,
      `Set Page order: for ${HALF_LEFT_RIGHT}, ${HALF_LEFT_FIRST} for most books, or ${HALF_RIGHT_FIRST} for a book read right to left; for ${HALF_TOP_BOTTOM}, ${HALF_TOP_FIRST} or ${HALF_BOTTOM_FIRST}.`,
      `Under Where to cut, leave Cut position at ${SPLIT_POSITION.middle}% for the middle, or move it, or drag the dashed line on the picture of the first page to be split, until it sits in the gap between the two pages.`,
      "Under Pages, keep All pages, or choose Selected pages and type the pages to split, such as 2-9. Tick Keep the first page whole or Keep the last page whole if a cover was scanned on its own.",
      `Press ${SPLIT_HALF_RUN_LABEL}. When “Pages split in half” appears, check how many pages were split and how many the new file has, then press Download split PDF. book.pdf is saved as ${HALF_EXAMPLE_OUT}.`,
    ],
    sections: [
      {
        id: "order-and-covers",
        heading: "Reading order and covers",
        body: [
          `With ${HALF_LEFT_FIRST}, the left half of each page comes first, which is the reading order of a book in English and most other languages. A book in Arabic, Hebrew, Persian or Japanese is read from the right-hand page, so choose ${HALF_RIGHT_FIRST} and each spread comes out in the order it is read. With ${HALF_TOP_BOTTOM}, ${HALF_TOP_FIRST} is the default, and ${HALF_BOTTOM_FIRST} puts each sheet's lower page before its upper one.`,
          `A stapled booklet taken apart and scanned one sheet at a time has its pages paired as printed: for 8 pages, 8 and 1, 2 and 7, 6 and 3, 4 and 5. Choose ${BOOKLET_ORDER.label} as the Page order and the halves come out 1 to 8. A cover scanned on its own can stay whole at either end.`,
          "Covers are often scanned as single pages while everything between them is a spread. Keep the first page whole and Keep the last page whole leave those pages as they are, in their place, and only the spreads are split. To split only part of a document, choose Selected pages and list the pages, such as 3-40 or 2, 4, 6; every page you leave out stays whole, between the split ones.",
        ],
      },
      {
        id: "off-centre",
        heading: "When the gutter is not in the middle",
        body: [
          `The cut starts in the middle of the page as your viewer shows it, after any rotation setting and inside any crop the file already has. A book scanned slightly off centre has its gutter, the gap between the two pages, a little to one side, and a middle cut would take a sliver of one page onto the other. Move Cut position, anywhere from ${SPLIT_POSITION.min}% to ${SPLIT_POSITION.max}% of the page from the left (or the top), or drag the dashed line on the picture of the first page to be split, until the line sits in the gutter. The same position is used on every page that is split.`,
          `A page whose halves would be narrower or shorter than the tool's minimum is refused with its page number rather than split into slivers. If your scan mixes spreads with single upright pages, tick ${ONLY_WIDER_LABELS["left-right"]} and the single pages stay whole. To trim scanner edges off the halves afterwards, use ${nameOf("crop-pdf")}.`,
        ],
      },
      {
        id: "hidden-not-removed",
        heading: "The other half is hidden, not removed",
        body: [
          "Each new page shows one half because its crop box, the area a viewer displays, is set to that half. The other half is still in the file, and anyone who resets the crop in another editor can see it again. That keeps the file small, since both halves point at the same stored page, but it means splitting is not a way to remove anything.",
          `To take something out for good, such as a name or a page number in the margin, use ${nameOf("redact-pdf")} on the original PDF before you split it.`,
        ],
      },
    ],
    faq: [
      {
        question: "Will the split PDF be twice as large?",
        answer:
          "No. Both halves of a page point at the same stored page, so it is kept once, and each extra page adds only a small entry. The file is also written out again as a whole, which can even make it slightly smaller.",
      },
      {
        question: "Can I split a password-protected PDF?",
        answer: `Yes, with its owner (permissions) password. A PDF that needs a password to open is stopped as it loads, and so is one that opens without a password but whose author restricted changes. Type the owner password in the ${OWNER_PASSWORD_LABEL} field under the message; it is checked in your browser and stays on your device. The split PDF has no password or restrictions. The password that only opens the PDF is enough only when its author set no restrictions.`,
      },
      {
        question: "Does it work on pages that are rotated?",
        answer: `Yes. The cut follows the page as you see it, so on a spread stored upright and turned sideways for display, ${HALF_LEFT_FIRST} still gives you the half you see on the left.`,
      },
      {
        question: "Can I split only some pages?",
        answer:
          "Yes. Choose Selected pages and type them, such as 2-9 or 3, 5, 7. The pages you leave out stay whole and keep their place.",
      },
      {
        question: "Does my PDF leave my device?",
        answer:
          "No. The pages are split in your browser tab and the new file is saved on your device; the PDF is not sent to pdf.xyz.",
      },
    ],
    published: "2026-11-01",
    updated: "2026-12-28",
  },
  // OCR PDF's "Straighten crooked pages" (#262): OCRmyPDF --deskew, read off
  // ocr-native.ts, jobs/ocr.ts and ocr-worker-panel.tsx. Only pages with no
  // text yet (--skip-text copies a page with text through); not with Redo
  // existing OCR (the route refuses the pair); a page it straightens is saved
  // as a new image. CHANGED 2026-11-22 (audit ocr-pdf#2): until then "PDF
  // only (a JPG or PNG goes to Tesseract, which has no deskew step)"; with
  // the box ticked the browser now puts a photo on a PDF page and sends that
  // (src/lib/pdf/ocr-photo-pdf.ts), so it is straightened too. Proven on production 2026-11-01 (worker 5f1aa6bb5884): a 3.5°
  // scan came back at 0.09° with deskew on and 3.50° with it off, both
  // searchable, 388,248 B against 256,037 B. No angle range is claimed.
  // WAS "nothing turns a sideways page upright" and sent readers to Rotate
  // PDF first; "Turn pages upright" (#265, --rotate-pages at threshold 5)
  // does it in the same run — in the image, a 183.5° scan with both boxes
  // ticked came back upright and level, and a one-line page was left as it
  // was.
  {
    slug: "how-to-straighten-a-scanned-pdf",
    title: "How to straighten a crooked scanned PDF (deskew)",
    description:
      "Level the pages of a PDF that went through the scanner at a slight angle, and make it searchable in the same step. Runs on our secure server.",
    tools: ["ocr-pdf", "rotate-pdf"],
    keywords: [
      "deskew pdf",
      "straighten scanned pdf",
      "fix crooked scan pdf",
      "straighten pdf pages",
      "deskew scanned document",
      "scanned pdf is tilted",
    ],
    intro: [
      `To straighten a scanned PDF whose pages went through the scanner at a slight angle, open ${nameOf("ocr-pdf")}, add the PDF, tick “Straighten crooked pages” and press Recognize text. Each crooked page is turned level before its words are read, so the file you download is straight and searchable at once.`,
      `The work happens on our secure server, not in your browser. The PDF, up to ${ceilingMb("ocr-pdf")} MB, uploads over an encrypted connection and is deleted when the job ends, and the download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes.`,
    ],
    steps: [
      `Open the ${nameOf("ocr-pdf")} tool and drop your PDF on the box that says “Add a scan to OCR, or”, or click browse to pick it.`,
      `Under Languages, select the language your pages are written in, and keep ${ocrModeLabel("searchable-pdf")} under Output.`,
      "Tick “Straighten crooked pages”, and leave “Redo existing OCR” off: the two cannot be used together.",
      "Press Recognize text. The file uploads when you press it, and the button shows the job's progress.",
      "When the job finishes, press the download button that appears, which is named after the file: scan.pdf comes back as scan-ocr.pdf.",
    ],
    sections: [
      {
        id: "which-pages",
        heading: "Which pages it straightens",
        body: [
          "Straightening works on scanned pages that have no text yet, which is what a scanner or a phone app usually produces. A page that already has text, typed or recognised before, is kept exactly as it is, so it is not straightened. That is why it cannot be combined with “Redo existing OCR”, which would recognise those pages again.",
          "It takes a PDF, a JPG or a PNG. With the box ticked, your browser first puts a photo on a PDF page of its own, so it is straightened the same way. Each page it straightens is saved as a new, level image of that page rather than the original picture, so the downloaded file can be larger than the scan you started with.",
        ],
      },
      {
        id: "sideways-pages",
        heading: "Sideways or upside-down pages",
        body: [
          `Straightening is for a slight tilt, the few degrees a page picks up in a feeder or on the glass. A page scanned sideways or upside down needs “Turn pages upright”, the box beside it: tick both, and in one run each such page is turned the right way up and levelled. A page with only a line or two of text may not be turned; ${nameOf("rotate-pdf")} turns any page you choose by hand.`,
        ],
      },
    ],
    faq: [
      {
        question: "Does straightening change how my pages look?",
        answer:
          "Only the crooked ones. A page it straightens is saved as a new, level image of that page; the rest keep their original pictures, with an invisible text layer added underneath so the words can be searched and copied.",
      },
      {
        question: "Why was a page not straightened?",
        answer:
          "Usually because it already had text, which keeps a page exactly as it was. A page that is sideways or upside down needs “Turn pages upright” ticked as well.",
      },
      {
        question: "Can I straighten a scan without making it searchable?",
        answer:
          "Not on its own. Straightening is part of the recognition run, so the PDF you get back is level and searchable together; the text layer is invisible and does not change how the pages look.",
      },
      {
        question: "What happens to my file?",
        answer: `It uploads over an encrypted connection to our secure server and is deleted when the job ends, whether it succeeds or not. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and a daily storage rule erases the stored copy after that.`,
      },
    ],
    published: "2026-11-01",
    updated: "2026-11-22",
  },
  // Added 2026-12-06 (audit catalogue-missing-tools#11): "bank statement PDF
  // to Excel" had no page. It walks through Extract Tables, which runs on our
  // server. Every sentence about the statement's columns, amounts, dates and
  // pages is a claim in bank-statement-guide.test.ts, held to the engine's
  // output for a synthetic two-page statement read by the production worker
  // image's poppler (`src/tests/fixtures/bank-statement*.ts`).
  {
    slug: "how-to-convert-a-bank-statement-pdf-to-excel",
    title: "How to convert a bank statement PDF to Excel",
    description:
      "Turn a bank statement PDF's transactions into an Excel sheet and CSV files with Extract Tables. It runs on our secure server, which deletes your file after the job.",
    tools: ["extract-tables", "bank-statement-to-excel", "unlock-pdf"],
    keywords: [
      "bank statement pdf to excel",
      "convert bank statement to excel",
      "bank statement pdf to csv",
      "bank statement converter",
      "extract transactions from a bank statement pdf",
      "bank statement pdf to xlsx",
    ],
    intro: [
      `To turn a bank statement PDF into a spreadsheet, open ${nameOf("extract-tables")}, add the statement, tick ${COMBINE_TABLES_LABEL} if it runs over more than one page, press Extract tables, and download the ZIP. Inside are tables.xlsx, which opens in Excel, and the same rows as CSV files.`,
      `${nameOf("extract-tables")} runs on our secure server, not in your browser, because it reads where each word sits on the page with a native PDF text program. Your statement travels over an encrypted connection and is deleted when the job finishes, and the download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes. No account is needed.`,
      "A statement you download from your bank's website is usually made of text, which is what this reads. A scan or a photo of a paper statement needs one more switch, described below.",
    ],
    steps: [
      `Open the ${nameOf("extract-tables")} tool. Extract tables works once the status badge reads Secure server.`,
      `Drop your statement PDF on the box that says “Add your PDF, or browse”, or click it to choose the file. A file over ${ceilingMb("extract-tables")} MB is refused as soon as you pick it, before anything is sent.`,
      `If the statement runs over more than one page, tick ${COMBINE_TABLES_LABEL}: page 2 and later pages are then joined under page 1, without the header row each page repeats.`,
      "Press Extract tables. Your statement uploads over an encrypted connection to our secure server, and the button follows the job until the ZIP is back in the page.",
      `Press the Download button, which is named after your file: statement.pdf comes back as ${tableExtractOutputName("statement.pdf", "zip")}. The link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, so save it right away.`,
      "Open tables.xlsx in Excel and compare a few rows, and the last figure on each page, with the statement before you rely on the sheet.",
    ],
    sections: [
      {
        id: "what-comes-out",
        heading: "What comes out of a statement",
        body: [
          "By default, each page's part of the statement comes back as a table of its own, starting with the header row the page prints, with the Date, Description, Debit, Credit and Balance columns as the statement sets them out.",
          "The bank's name, the account details above the table, notes under it and the page number at the foot are left out: only the table is kept.",
          "An amount such as 1,250.00 stays whole, in one cell: its comma never splits it, and neither does its point. An empty Debit or Credit cell stays empty in its own column, so every figure stays under its heading.",
          `In tables.xlsx, the amounts are stored as numbers, so a formula can add up a column. ${STATEMENT_TEXT_CELLS}, so convert those columns before you add them up.`,
        ],
      },
      {
        id: "several-pages",
        heading: "A statement over several pages",
        body: [
          "Each page is read on its own, so by default you get one table, one CSV file and one sheet for each page, each starting with the header row its page prints.",
          `Tick ${COMBINE_TABLES_LABEL} before you press Extract tables to get one sheet, ${COMBINED_SHEET_NAME}, and one ${COMBINED_CSV_NAME}: page 2 and every later page are joined under page 1 when they start with the same header row, and that repeated header is left out. If a page has no table, or prints a different header row, the part after it stays separate.`,
        ],
      },
      {
        id: "one-step",
        heading: "The page made for statements",
        body: [
          `${nameOf("bank-statement-to-excel")} does the tidying for you. It joins the pages without a box to tick, puts a description of several lines back in one cell, and gives you the Excel file itself, not a ZIP.`,
          "It also adds up the payments and names the rows that do not match the balance the statement prints, when the statement has a column for it. It is stricter with what it cannot be sure of, so read its note about the cells that stayed text.",
        ],
      },
      {
        id: "scans-and-passwords",
        heading: "Scanned statements and passwords",
        body: [
          `A scanned or photographed statement holds pictures of its words, not text. Tick “${WORD_OCR_LABEL}” before you press Extract tables and pick the statement's languages: our server reads the words first with ${nameOf("ocr-pdf")}'s engine and looks for the table in the same job. Recognition can misread a figure, so check every one against the paper.`,
          `If the statement asks for a password when you open it, type that password in the ${PDF_OPEN_PASSWORD_LABEL} field that appears under the file, then press Extract tables. The Excel and CSV files have no password. Pressed with the field empty, the button asks for the password first. If the field does not appear, the job stops with a message that sends you to ${nameOf("unlock-pdf")}, which also runs on our secure server: remove the password there first, then extract the tables from the unlocked copy.`,
        ],
      },
      {
        id: "check-by-hand",
        heading: "What to check by hand",
        body: [
          "Check the rows around any description printed over two lines, since that layout can come out split or cut short. Check a page that also holds a summary box beside the table, too: lines set side by side can be read as one wide row.",
          `${nameOf("pdf-to-excel")} is the other way in: it puts every line of the PDF's text into one sheet, including the lines above and below the table, each value in the column it sits in. Use it when you want everything on the page, and ${nameOf("extract-tables")} when you want only the transactions.`,
        ],
      },
    ],
    faq: [
      {
        question: "Is my bank statement uploaded?",
        answer: `Yes. The word positions are read by a native program a browser cannot run, so your statement travels over an encrypted connection to our secure server, which deletes it when the job finishes. The download link stops working after ${DEFAULT_RETENTION.outputTtlMinutes} minutes, and a daily storage rule erases the stored ZIP.`,
      },
      {
        question: "Will Excel add up the amounts?",
        answer: `For plain figures, yes. In tables.xlsx, the amounts are stored as numbers. ${STATEMENT_TEXT_CELLS}. The CSV files are plain text, so the program that opens them decides.`,
      },
      {
        question: "Why are my transactions split across several sheets?",
        answer: `Each page is read on its own. Tick ${COMBINE_TABLES_LABEL} and run it again: page 2 and later pages are joined under page 1, without the repeated header row.`,
      },
      {
        question: "What if my statement is a scan?",
        answer: `Tick “${WORD_OCR_LABEL}” and pick the languages printed on it: our server recognises the words first and extracts the table in the same job. Check every figure, since recognition can misread one.`,
      },
      {
        question: "Do I need an account?",
        answer: `No. Open ${nameOf("extract-tables")}, add the statement and download the ZIP.`,
      },
    ],
    published: "2026-12-06",
    updated: "2026-12-26",
  },
  // Added 2026-12-06 (audit catalogue-missing-tools#11): a "make an
  // electronic signature" page on Sign PDF's own signature panel. Its title
  // is built on what only it covers (photo clean-up, saved signatures, the
  // kind of signature), not on "sign a PDF", which is how-to-sign-a-pdf's
  // search; the two link each other through their shared tools. The
  // "signature generator" and "transparent signature" keywords were dropped
  // in review: that search wants an image file, which Sign PDF did not give
  // until 2026-12-23. Since then the panel's Download button saves one, and
  // the guide says so; signature-guide.test.ts holds the claim to the code
  // that does it, bans any claim of a certificate signature, and holds every
  // quoted label to the panel.
  {
    slug: "how-to-make-an-electronic-signature",
    title: "Make an electronic signature: draw, type or use a photo",
    description:
      "Draw or type your signature, or use a photo of it with the paper made see-through, then place it on a PDF or download it as a transparent PNG.",
    tools: ["sign-pdf", "signature-maker", "request-signatures"],
    keywords: [
      "make an electronic signature",
      "create a signature online",
      "type my signature",
      "draw a signature online",
      "sign a pdf with a photo of my signature",
      "save my signature for next time",
      "transparent signature png",
    ],
    intro: [
      `To make an electronic signature, open ${nameOf("sign-pdf")} and add the PDF you want to sign; the signature panel opens above the pages. Draw your signature with a mouse, a pen or a fingertip, type your name and pick a style, or pick a photo or scan of the signature you already use. Then press “Use signature” and click where it goes on the page.`,
      "It all happens in your browser tab: neither the PDF nor the signature you make is sent to pdf.xyz.",
      `What you make is your signature as it looks, placed into the PDF. You can also download it on its own as a PNG with a see-through background; ${nameOf("signature-maker")} does that without a PDF. It is not a certificate-based digital signature; the last section says what that means.`,
    ],
    steps: [
      `Open the ${nameOf("sign-pdf")} tool and drop your PDF on the box, or click it to pick one. The pages appear with the signature panel above them.`,
      `To draw, choose “${SIGNATURE_SOURCE_LABEL.draw}” and sign on the pad with a mouse, a pen or your fingertip. Undo takes back the last stroke, and Clear starts again.`,
      `To type, choose “${SIGNATURE_SOURCE_LABEL.type}”, write your name and pick a style: ${signatureStyles}. For a drawn or typed signature, pick the ink: ${signatureInks}.`,
      `To use the signature you sign with on paper, write it in dark ink on plain white paper, take a photo or scan of it, choose the tab after “${SIGNATURE_SOURCE_LABEL.type}” and drop the image on the “Drop a signature image” box. Leave “Remove paper background” ticked, so only the ink lands on the page.`,
      "Tick “Save for next time” to keep the signature in this browser, then press “Use signature”.",
      "Click on the page where it goes, drag it into place and drag a corner to resize it. Then press Apply & download to save the signed PDF.",
    ],
    sections: [
      {
        id: "draw-type-or-picture",
        heading: "Draw, type or use a picture",
        body: [
          "Drawing gives a mark in your own hand, and on a phone you can sign with a fingertip. Each drawing is cropped to its ink, so no empty pad comes with it.",
          `Typing is quickest. The handwriting styles, ${handwritingStyles}, set your name in a real handwriting font that is embedded in the PDF. ${SIGNATURE_STYLE_LABEL.signature} sets a name written in the Western European alphabet in an italic serif, and ${SIGNATURE_STYLE_LABEL.print} is a plain printed name; a name in another script is set in one upright face whichever style you pick.`,
          "A picture is the way to use the exact signature you already sign with on paper.",
        ],
      },
      {
        id: "clean-up-a-photo",
        heading: "Clean up a photo of your signature",
        body: [
          "A photo or scan of your signature is cropped to the ink, and “Remove paper background”, ticked for any picture with no see-through areas, makes the paper around the ink see-through, so the page shows through instead of a white or grey box.",
          "It works best with dark ink on light paper. If it cannot find any ink, it says so instead of placing a blank picture. Untick the box to keep the paper as it was photographed. A PNG that already has a see-through background goes on as it is.",
        ],
      },
      {
        id: "keep-it-for-next-time",
        heading: "Keep it for next time",
        body: [
          `Tick “Save for next time” before you press “Use signature”, and the signature is kept in this browser's own storage on this device; it is not sent to pdf.xyz. The panel lists up to ${MAX_SAVED_SIGNATURES} under “Saved on this device”, each with a button to use it and one to delete it.`,
          "Clearing this site's data in your browser removes them, and another browser or device does not see them.",
        ],
      },
      {
        id: "download-it-as-an-image",
        heading: "Download it as an image",
        body: [
          "Press “Download as PNG” in the signature panel and the signature is saved as signature.png, cropped to the ink with nothing behind it, so you can put it in a Word document, a slide or an email. The picture is made in your browser tab and is not sent to pdf.xyz.",
          `A photo of your signature is saved this way while “Remove paper background” is ticked. Untick it and the paper stays, and the button reads “Download as JPEG”. A name in a handwriting style is drawn in the same font the PDF gets; ${SIGNATURE_STYLE_LABEL.signature} and ${SIGNATURE_STYLE_LABEL.print} use your browser's own version of theirs.`,
          `If the picture is all you need, open ${nameOf("signature-maker")} instead: it has the same panel and needs no PDF. A signature saved there with “Save for next time” is also in ${nameOf("sign-pdf")}.`,
        ],
      },
      {
        id: "what-kind-of-signature",
        heading: "What kind of signature this makes",
        body: [
          `${nameOf("sign-pdf")} makes a visual electronic signature: your drawn, typed or pictured signature placed on the page, with no certificate, no digital ID and no seal that shows later changes.`,
          "If a form or an organisation asks for a certificate-based digital signature, this does not make one.",
          `If someone sent you a PDF with a certificate-based signature, ${nameOf("verify-pdf-signatures")} shows whether it was changed after signing.`,
          `When someone else needs to sign, ${nameOf("request-signatures")} prepares the PDF with a named field for each signer, for you to send yourself.`,
        ],
      },
    ],
    faq: [
      {
        question: "Can I download my signature as an image?",
        answer:
          "Yes. Draw or type it, or add a photo of it, and press “Download as PNG”. You get the signature alone, with a see-through background, made in your browser.",
      },
      {
        question: "Is my signature sent to pdf.xyz?",
        answer:
          "No. The signature is made and placed in your browser tab, and a saved one is kept only in this browser's storage on this device.",
      },
      {
        question: "Is this a digital signature?",
        answer:
          "It is an electronic signature, not a certificate-based digital signature: it shows your signature on the page but carries no certificate or digital ID.",
      },
      {
        question: "Will there be a white box around a photo of my signature?",
        answer:
          "Not with “Remove paper background” ticked, which it is for a photo or scan: the paper around the ink is made see-through. Dark ink on light paper works best.",
      },
      {
        question: "How large can the PDF be?",
        answer: `Up to ${ceilingMb("sign-pdf")} MB per file.`,
      },
    ],
    published: "2026-12-06",
    updated: "2026-12-26",
  },
  // Added 2026-12-23 with Verify PDF Signatures. It never says that a check
  // shows who signed: the tool cannot know (signature-check/copy.ts).
  {
    slug: "how-to-check-if-a-signed-pdf-was-changed",
    title: "How to check if a signed PDF was changed",
    description:
      "Open a digitally signed PDF in your browser to see if it was changed after signing, what the name in the certificate means, and what to ask next.",
    tools: ["verify-pdf-signatures", "compare-pdf"],
    keywords: [
      "check if a signed pdf was changed",
      "verify a digital signature in a pdf",
      "pdf signature could not be verified",
      "is this pdf signature real",
      "check a signed contract",
    ],
    intro: [
      `To check a signed PDF, open ${nameOf("verify-pdf-signatures")} and drop the file on the box. Each digital signature gets its own answer: ${signatureAnswers}. The reason is written under it.`,
      "The check happens in your browser tab, and the PDF is not sent to pdf.xyz.",
      "This works for digital signatures, the kind made with a certificate. A picture of a signature is only part of the page, and nothing can be checked about it.",
    ],
    steps: [
      `Open the ${nameOf("verify-pdf-signatures")} tool and drop the signed PDF on the box, or click it to pick the file. Use the file you were sent, not a printed or scanned copy.`,
      "If the PDF needs a password to open, type it in the field that appears.",
      "Read the answer on each card, and the reason under it.",
      `If the answer is “${SIGNATURE_OUTCOME.added}”, press “Save the signed version”. You get the PDF without what stands after the signed part.`,
      `Compare the two files with ${nameOf("compare-pdf")} and press “Overlay pages”, or open them side by side. The list of text changes does not show an added stamp, a comment or a filled-in field.`,
      "Check the name another way: ask the signer on a phone number or address you already have.",
    ],
    sections: [
      {
        id: "what-the-answers-mean",
        heading: "What the four answers mean",
        body: [
          `“${SIGNATURE_OUTCOME.intact}” means that the signature covers every byte of the file except itself, and that none of those bytes has changed. No signature can cover itself, so the tool does not speak for that one place, or for what a page shows from it.`,
          `“${SIGNATURE_OUTCOME.added}” means that the signed part is still in the file unchanged, but the file goes on after it. This is usual when a second person signs, and some signing programs add certificates or a timestamp after signing. It can also be a comment, or a new price over the old one, and the tool does not guess which. The pages you see now may differ from what was signed, so save the signed version and compare the two.`,
          `“${SIGNATURE_OUTCOME.changed}” means that the signature does not fit the file. Something is different from what was signed, the file was saved again as a new one, or something was put in front of it. Ask for the file as it was signed.`,
          `“${SIGNATURE_OUTCOME.unchecked}” means that the tool cannot give an answer it is sure of. It is neither good news nor bad news. The card says why. Many older PDFs get it because they were signed with SHA-1, which is too weak today.`,
        ],
      },
      {
        id: "the-name-is-not-proof",
        heading: "The name is not proof",
        body: [
          "A certificate is a small file with a name in it, and anyone can make one with any name. The first answer only tells you that the signed part is as it was. It does not tell you that the name is true.",
          "To find out who signed, ask the person, on a number or address you had before the file arrived. You can also open the PDF in Adobe Acrobat Reader, which compares the company that issued the certificate with a list of trusted issuers.",
          "Neither step is done here. Asking the issuer whether a certificate was cancelled would tell it that somebody is checking this signer's certificate. So this tool does not ask, and sends nothing about the file or the signature.",
        ],
      },
      {
        id: "keep-the-signed-file",
        heading: "Keep the signed file as it is",
        body: [
          "Most changes to a signed PDF end its signature: compressing it, merging it or converting it writes a new file. Keep the file you were sent, and make changes in a copy.",
        ],
      },
    ],
    faq: [
      {
        question: "Why does another program give a different answer?",
        answer:
          "Programs answer different questions. Some say that a signature is good when the signed part is intact, even if more was saved into the file later. This tool says when there is more in the file than what was signed. Acrobat also looks at who issued the certificate.",
      },
      {
        question: "The PDF looks signed, but the tool finds no signature. Why?",
        answer:
          "What you see is probably a picture, or the file was printed or saved again by a program that dropped the signature. Ask for the original file.",
      },
      {
        question: "How large can the PDF be?",
        answer: `Up to ${ceilingMb("verify-pdf-signatures")} MB.`,
      },
    ],
    published: "2026-12-23",
    updated: "2026-12-26",
  },
];
