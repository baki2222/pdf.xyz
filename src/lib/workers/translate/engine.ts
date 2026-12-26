import JSZip from "jszip";
import {
  rethrowIfAttemptAbort,
  signalOption,
  type RunControl,
} from "../attempt-abort";
import { pdfTextOpenFailure } from "@/lib/workers/pdf-text/errors";
import {
  PAGE_JOIN,
  pageTextChunks,
  type ExtractedPdfText,
} from "@/lib/pdf/text";
import { firstSpanBeyond, selectExtraction } from "@/lib/pdf/page-selection";
import { pageSpans, pagesIn, type PageSpan } from "@/lib/pdf/page-spans";
import { NO_TEXT_IN_CHOSEN_PAGES_MESSAGE } from "@/lib/jobs/chosen-pages-no-text";
import {
  translatePagesOutOfRangeMessage,
  translateSelectionSentence,
} from "@/lib/jobs/translate-pages";
import {
  hasTranslatableText,
  translatePageBlockSteps,
  tallySentPages,
  type TranslateExtracted,
  type TranslateExtractor,
} from "./reading-order";
import {
  capPagesToDelivery,
  nothingDeliverableMessage,
  type DeliveryLimit,
} from "./chunking";
import {
  collidesWithMarker,
  markerFor,
  separatorOverhead,
} from "./page-markers";
import { readPageMarkers, type PagePiece } from "./page-map";
import { breakParagraphs, sentAsFlow } from "./paragraph-breaks";
import {
  assembleParts,
  partsToMarkdown,
  partsToZipText,
  type TranslatedSegment,
  type TranslationPart,
} from "./assembly";
import type { TranslatePdfReason, TranslatePdfResult } from "./pdf-render";
import type { TypesetInput } from "./typeset";
import {
  describeWindow,
  modelTruncationNotice,
  pageStartsFor,
  userTruncationNotice,
  type TruncationWindow,
} from "../ai/truncation";
import {
  LANGUAGE_NAMES,
  TRANSLATE_SOURCE_AUTO,
  type TranslateLanguage,
  type TranslateOptions,
  type TranslateSourceLanguage,
} from "@/lib/jobs/translate-pdf";
import type { AiProvider, AiCompletionResult, AiUsage } from "../ai/provider";
import { inTurns } from "../breathe";
import { clampOutputTokens } from "../ai/output-budget";
import {
  TRANSLATE_DEFAULT_MAX_OUTPUT_TOKENS,
  TRANSLATE_NO_TEXT_MESSAGE,
  translateEveryPageTooLongMessage,
  translateMaxInputChars,
  translateTooLongMessage,
} from "@/lib/jobs/translate-limits";
import { AI_INPUT_LIMITS } from "@/lib/jobs/types";
import type {
  AiDeliveryMeta,
  AiPageMapMeta,
  AiReadingOrderMeta,
  AiUsageMeta,
} from "@/lib/jobs/ai-results";
import type { JobDeliveryCap } from "@/lib/jobs/delivery-cap";

/**
 * Translate PDF engine for the `translate-pdf` AI tool.
 *
 * This is a real, honest AI translation engine — never a fabricated "here is your
 * translation" result. Given a PDF and validated options it:
 *   1. extracts the PDF's SELECTABLE text only (this engine runs no OCR: a
 *      scanned/image-only PDF is rejected as `no_text`. Since 2026-11-09 the
 *      translate PROCESSOR may run OCR first, through `../processor/ocr-first`,
 *      when the job asks for it and this extraction finds no text — the engine
 *      then reads the searchable PDF OCR made, through this same path), then
 *   2. asks a configured {@link AiProvider} to translate ONLY that text into the
 *      requested language, then
 *   3. packages the model's real translation as a ZIP (translation.md +
 *      translation.txt + manifest.json + README.txt) recording the provider, model,
 *      languages, and honest scope.
 *
 * HONESTY (load-bearing):
 *   - No provider ⇒ `ai_unconfigured` with operator requirements. The engine NEVER
 *     invents a translation when no model is configured.
 *   - No selectable text ⇒ `no_text` (run OCR first). The engine never translates an
 *     empty/scanned document by guessing.
 *   - The system prompt constrains the model to the document text; the translation
 *     that ships is exactly the model's output, with this product's page markers
 *     and the whitespace around them removed, and nothing else edited
 *     (`./page-map`; its corpus checks the ink on every reply shape).
 *   - The text extractor and AI provider are injected, so this module stays node-free
 *     and unit-testable: production wires the real pdfjs extractor + Anthropic
 *     provider (`./native`), tests wire deterministic fakes.
 *
 * SCOPE NOTE: this produces translated TEXT (Markdown + plain text), not a
 * layout-preserving re-typeset PDF. The package and UI say so plainly rather than
 * implying a pixel-faithful translated PDF the engine does not produce.
 * When Chromium is available it ALSO returns a reflowed PDF of the same
 * translation (`./typeset`, `./pdf-render`, 2026-11-15): the same parts as the
 * ZIP, printed as running text in the target language — never the original's
 * fonts, columns, images or positions. The ZIP is still the job's first
 * artifact, and rendering the PDF moves none of its bytes (`engine.test.ts`
 * hashes it with and without the renderer); the PDF is an addition, withheld
 * (with a typed reason on `meta.pdf`) whenever it cannot be drawn and proven to
 * carry every character of the text.
 */

export const TRANSLATE_TOOL = "translate-pdf" as const;
export const TRANSLATE_ENGINE = "ai-text-translation" as const;

/** Extract selectable text from a PDF; throws on an unreadable PDF. */
export type PdfTextExtractor = (
  bytes: Uint8Array,
  run?: RunControl,
) => Promise<ExtractedPdfText>;

export interface TranslateLimits {
  maxInputBytes?: number;
  maxOutputBytes?: number;
  /** Max source characters sent to the model; longer input is truncated (never silently). */
  maxInputChars?: number;
  /** Ceiling on the model's generated tokens; the default budget is clamped to it. */
  maxOutputTokens?: number;
  /**
   * What THIS JOB may deliver, as the route decided when it charged the
   * caller's allowance.
   *
   * Distinct from `maxInputChars`, which is a property of the tool. This is a
   * property of one submission, and absent means unbounded — every job queued
   * before the cap existed, and every direct call in a test.
   */
  delivery?: JobDeliveryCap;
}

export interface TranslateDeps {
  /**
   * Translate's extractor (`./reading-order`): the `-layout` reading, maybe
   * with each page's flow text attached as `send`. Any plain
   * {@link PdfTextExtractor} is one.
   */
  extract?: TranslateExtractor;
  /** A configured AI provider. Absent ⇒ the engine fails honestly as `ai_unconfigured`. */
  provider?: AiProvider;
  /** ISO timestamp source; defaults to the wall clock. Injected for deterministic tests. */
  now?: () => string;
  limits?: TranslateLimits;
  /**
   * The reflowed-PDF renderer (Chromium + the `pdftotext` read-back), present
   * only when this worker has Chromium (`./native`). Absent ⇒ the ZIP alone,
   * with `meta.pdf.reason: "no_renderer"`.
   */
  pdf?: TranslatePdfDeps;
  /**
   * The uploaded file, as the user named it — per job, like
   * `limits.delivery`. Printed as the PDF's title; never sent to the model.
   */
  document?: { name: string };
}

export interface TranslatePdfDeps {
  render: (args: {
    input: TypesetInput;
    signal?: AbortSignal;
  }) => Promise<TranslatePdfResult>;
  /**
   * The targets this worker has PROVEN it can print (`./pdf-capability`), or
   * null when there is no proof to wait for. A language not in the set gets
   * no PDF (`unproven_language`): the renderer is never asked to guess. Must
   * not reject: it is asked after every paid call.
   */
  languages: (
    signal?: AbortSignal,
    language?: TranslateLanguage,
  ) =>
    | ReadonlySet<TranslateLanguage>
    | null
    | Promise<ReadonlySet<TranslateLanguage> | null>;
}

/**
 * What became of the reflowed PDF, on every successful run. An EXPLICIT field
 * rather than a conditional spread: a dropped optional field is invisible at
 * every hop (the heartbeat fingerprint lesson), so "no PDF" is stated, with
 * its reason, never inferred from an absence.
 */
export interface TranslatePdfMeta {
  rendered: boolean;
  /** Why there is no PDF, when there is none. */
  reason?: TranslatePdfReason;
  pages?: number;
  bytes?: number;
}

/** Content-free metrics a successful run reports. Never carries document text. */
export interface TranslateMeta {
  engine: typeof TRANSLATE_ENGINE;
  tool: typeof TRANSLATE_TOOL;
  /** AI provider family id (e.g. "anthropic"). Never a key. */
  provider: string;
  /** Public model id (e.g. "claude-sonnet-5"). Never a secret. */
  model: string;
  /** The requested target language code (e.g. "fr"). */
  targetLanguage: TranslateLanguage;
  /** The source language code or "auto". */
  sourceLanguage: TranslateSourceLanguage;
  pageCount: number;
  inputBytes: number;
  outputBytes: number;
  /**
   * Character count of the extracted source text (a COUNT, never the text):
   * the chosen pages' text when the job chose pages.
   */
  sourceCharacters: number;
  /**
   * How many pages the job CHOSE (a COUNT, `pagesIn(options.pages)`, never the
   * spans), or `null` for a whole-document job. Blank chosen pages count:
   * they were chosen. The processor carries it only when non-null, so a
   * whole-document job's record gains no key.
   */
  selectedPages: number | null;
  /** Character count of the produced translation (a COUNT, never the text). */
  translationCharacters: number;
  /** True when the source exceeded `maxInputChars` and only a prefix was translated. */
  truncated: boolean;
  /**
   * The one-line disclosure to show beside the result when `truncated` — e.g.
   * "Only pages 1-131 of 400 could be read, cut mid-page - ...". `null` when the
   * whole document was read. The UI renders THIS, not the model's words.
   */
  truncationNotice: string | null;
  /**
   * What the model actually saw, structurally — the block the job record
   * carries to the browser so the panel can state the bound.
   */
  window: TruncationWindow;
  /**
   * Provider-reported token usage, absent when the provider did not report it.
   * Carried to the job record so an AI run's cost is measurable after the fact.
   */
  usage?: AiUsageMeta;
  /**
   * What the delivery cap withheld, when it withheld anything.
   *
   * Absent means the whole document was delivered. It is carried on the meta
   * — not left only in the artifact's positioned gap — because the panel says
   * "completed" and a surface may not assert something the system contradicts.
   */
  delivery?: AiDeliveryMeta;
  /** The reflowed PDF's outcome — always present on success. */
  pdf: TranslatePdfMeta;
  /**
   * Which text each page was SENT as, and how much was sent — always present
   * on success, and on every failure after a provider call (`spentSoFar`).
   * See {@link AiReadingOrderMeta}.
   */
  readingOrder: AiReadingOrderMeta;
  /**
   * How the multi-page calls were labelled page by page — always present on
   * success, and on every failure after a provider call (`spentSoFar`). See
   * {@link AiPageMapMeta}.
   */
  pageMap: AiPageMapMeta;
}

export type TranslateFailureKind =
  | "unsupported"
  | "ai_unconfigured"
  | "no_text"
  /** The PDF needs a password, or is not a readable PDF: a fact about the file. */
  | "cannot_open"
  | "too_large"
  /**
   * The document has more TEXT than the model may write back. Distinct from
   * `too_large`, which is about bytes: conflating them would tell a user to
   * shrink a file that is already small, when what they need is fewer pages.
   */
  | "too_much_text"
  /**
   * The document holds more than THIS JOB reserved. Distinct from
   * `too_much_text`, which is about what the tool can do at all: the same
   * document submitted with an honest declaration would succeed, so telling the
   * caller their file is too big would be false.
   */
  | "over_reservation"
  /**
   * A chosen page lies past the document's end (`options.pages`, audit #29
   * slice 6). Refused right after extraction, before any provider call, and
   * not retryable: the page stays past the end on every retry. Its own case
   * in the processor's `jobError` (`unprocessable_entity`), never the
   * `default:` arm, which would make a fact about the request a 500.
   */
  | "pages_out_of_range"
  | "rate_limited"
  | "content_filtered"
  | "failed";

export type TranslateRun =
  | {
      ok: true;
      output: Uint8Array;
      filenameExt: "zip";
      contentType: "application/zip";
      /** The reflowed PDF of the same translation, when it was drawn and proven. */
      pdf?: Uint8Array;
      meta: TranslateMeta;
    }
  | {
      ok: false;
      kind: TranslateFailureKind;
      limitBytes?: number;
      /** Source characters found, on `too_much_text` only. */
      characters?: number;
      /** What this run could have handled, on `too_much_text` only. */
      ceilingCharacters?: number;
      retryable?: boolean;
      message: string;
      /**
       * Token usage when the failure came AFTER a provider call. Absent when no
       * call happened.
       *
       * `incomplete_output` is why this exists: it is non-retryable precisely
       * because the model hit its output ceiling, so it burned the maximum
       * budget and is the most expensive outcome in the system. A ceiling fed
       * only by successes would be blind to exactly its largest expenses.
       */
      usage?: AiUsageMeta;
      /**
       * What the model was given, when there was a call to give it to.
       *
       * SEPARATELY OPTIONAL from `usage` even though the two co-occur in
       * practice — the window is computed before the call, so a failure that
       * spent tokens always has both and a pre-extraction failure has neither.
       * Encoding "both or neither" as one object would make that invariant
       * UNFALSIFIABLE: the test could not construct the broken state to prove it
       * is rejected. Optional-and-tested beats structurally-impossible-and-
       * unproven, the same reason `hadNotes` stayed separate from `notes.length`.
       */
      window?: TruncationWindow;
      /**
       * Which text was sent, on every failure after a provider call — the
       * same carrier as `usage` and `window` (`spentSoFar`). Absent on a
       * failure before any call: nothing was sent.
       */
      readingOrder?: AiReadingOrderMeta;
      /** How the calls made so far were labelled, by the same carrier. */
      pageMap?: AiPageMapMeta;
    };

/**
 * A generous default generation budget. Translation output is roughly proportional to
 * the input, so unlike summarization there is no per-length plan — the budget is a
 * fixed default the operator's `maxOutputTokens` limit can only lower, never raise.
 * The lowering is `clampOutputTokens` (`../ai/output-budget`); "every AI engine
 * sends at most the per-run output figure" in `src/lib/jobs/ai-spend-ceiling.test.ts`
 * runs this engine with a raised override.
 */
const DEFAULT_MAX_OUTPUT_TOKENS = TRANSLATE_DEFAULT_MAX_OUTPUT_TOKENS;
const DEFAULT_MAX_INPUT_CHARS = AI_INPUT_LIMITS.maxInputCharacters;

/**
 * The limit a job with no cap runs under.
 *
 * Not a sentinel the walk special-cases: it is a real budget nothing can
 * exceed, so the capped and uncapped paths are the same code with different
 * numbers. `boundBy` is therefore `null` for an uncapped job by arithmetic
 * rather than by a branch that could be forgotten.
 */
const UNBOUNDED_DELIVERY: DeliveryLimit = {
  characters: Number.POSITIVE_INFINITY,
};

/**
 * Does this extraction hold text the engine will translate? ONE definition,
 * in `./reading-order` (which must not import this module); re-exported so
 * the processor and every existing reader keep their import.
 */
export { hasTranslatableText };

/** The honesty-critical system prompt: translate ONLY the provided text; invent nothing. */
function buildSystemPrompt(
  options: TranslateOptions,
  window: TruncationWindow,
): string {
  const target = LANGUAGE_NAMES[options.targetLanguage];
  const parts = [
    "You are a precise, faithful document translator for pdf.xyz.",
    `Translate ONLY the document text provided by the user into ${target}.`,
    options.sourceLanguage === TRANSLATE_SOURCE_AUTO
      ? "Detect the source language automatically."
      : `The source language is ${LANGUAGE_NAMES[options.sourceLanguage]}.`,
    "Preserve the document's meaning, structure, headings, lists, and any Markdown formatting.",
    "Do not add, remove, summarize, or explain content — translate what is present, nothing more.",
    "Keep names, numbers, code, and URLs intact unless translation is clearly required.",
    "If a passage is untranslatable or unintelligible, leave it as-is rather than guessing.",
    `Output ONLY the ${target} translation, with no preamble or commentary.`,
  ];
  if (options.instructions) {
    parts.push(`Follow this additional instruction: ${options.instructions}.`);
  }
  // A translator's wrong claim is not a denial and not a mislabelled summary: it
  // is a fifth of a document handed back with nothing marking where it stops —
  // because the instruction a few lines above says "Output ONLY the translation,
  // with no preamble or commentary." That is the instruction this revokes.
  //
  // ONLY WHEN TRUNCATED (audit #29 slice 6, D10). With a page selection the
  // window carries `pagesSent`, and `modelTruncationNotice` would then add
  // the chosen-pages notice to EVERY selection job, whose revocation orders a
  // closing commentary line — which would land inside translation.txt and the
  // PDF. A translator translates the text it is given; the selection is
  // disclosed by the product (panel, README, manifest), not by the model. For
  // a whole-document job this is byte-identical: untruncated gives "" either
  // way, truncated makes the same call.
  const notice = window.truncated
    ? modelTruncationNotice(
        window,
        (upTo) =>
          `You were given only ${upTo}. Translate all of it, then end with one final line saying the translation covers only the pages you were given (${upTo}).\n` +
          "That closing line is REQUIRED and overrides the instruction to output no commentary. Never present the result as a translation of the whole document.",
      )
    : "";
  if (notice) parts.push(notice);
  return parts.join(" ");
}

/**
 * What a failure after a provider call carries: the window, the spend, and
 * which text was sent.
 */
type SpendCarry = {
  window: TruncationWindow;
  usage?: AiUsageMeta;
  readingOrder: AiReadingOrderMeta;
  pageMap: AiPageMapMeta;
};

/**
 * The page-marker instruction (`./page-markers`), appended to the USER message
 * of a segment that carries markers, and to no other: the system prompt stays
 * identical across a job's calls (what provider prompt caching keys on), and
 * an unmarked segment's request stays byte-identical to the one sent before
 * markers existed. `first` is the first marked page of the segment.
 */
export function pageMarkerClause(first: number): string {
  return ` Lines such as ${markerFor(first)} mark where a page of the original begins: copy each one exactly as it is, on a line of its own, in the same place, and do not translate it.`;
}

/**
 * Map a provider completion failure to an honest, typed run failure.
 *
 * `carry` is the WHOLE job's spend so far — every earlier call plus this
 * failing one — built by `runTranslate`'s `spentSoFar`. It used to be built
 * here from the failing call alone, so a chunked job that failed on call 2
 * reported call 2's tokens and dropped call 1's (2026-11-15).
 */
function mapProviderFailure(
  result: Extract<AiCompletionResult, { ok: false }>,
  carry: SpendCarry,
  /** The pages of the call that failed; empty when the text has no pages. */
  pages: readonly number[],
): Extract<TranslateRun, { ok: false }> {
  // A provider CALL happened, so both travel with every branch below: the spend
  // is real even though the run failed.
  switch (result.kind) {
    case "not_configured":
      return {
        ok: false,
        kind: "ai_unconfigured",
        retryable: false,
        message: result.message,
        ...carry,
      };
    case "rate_limited":
      return {
        ok: false,
        kind: "rate_limited",
        retryable: true,
        message: result.message,
        ...carry,
      };
    case "content_filtered":
      return {
        ok: false,
        kind: "content_filtered",
        retryable: false,
        message: result.message,
        ...carry,
      };
    case "too_long":
      return {
        ok: false,
        kind: "too_large",
        retryable: false,
        message:
          "This document is too large for the AI model's context window. Try a shorter PDF or split it first.",
        ...carry,
      };
    case "incomplete_output":
      // Not retryable: the same text is cut off the same way. A translation is
      // as long as its source, so only less text at a time helps, and one page
      // is the least a call holds. Read only
      // when no page was translated: otherwise the finished pages are
      // delivered and the rest are named in the package.
      return {
        ok: false,
        kind: "failed",
        retryable: false,
        message: `The translation reached the AI model's output limit before it finished, so nothing was delivered rather than a translation missing its end. ${
          pages.length === 1
            ? `Page ${pages[0]} is too long for one run on its own. If the PDF has other pages, translate those without it.`
            : "A translation is about as long as its source, so translate fewer pages at a time."
        }`,
        ...carry,
      };
    case "timeout":
    case "invalid_response":
    case "provider_error":
    default:
      return {
        ok: false,
        kind: "failed",
        retryable: result.retryable,
        message: result.message,
        ...carry,
      };
  }
}

/**
 * Run the translation flow honestly: reject oversized input, fail `unsupported` when
 * no text extractor is wired, `ai_unconfigured` when no provider is configured,
 * `no_text` when the PDF has no selectable text (run OCR first), and map every
 * provider failure to a typed run failure — never a fabricated translation. On
 * success, return a real ZIP package (translation.md + translation.txt +
 * manifest.json + README.txt).
 */
/**
 * Token counts summed across every provider call one job made.
 *
 * A chunked job that reported only the last call's usage would under-count what
 * it spent, and the AI spend ceiling reads exactly this number — so the error
 * would be silent, cumulative, and in the one direction a cost control must
 * never be wrong in. `reported` stays false until some call actually reports,
 * so "the provider told us nothing" is still distinguishable from "it cost
 * nothing".
 */
class UsageTally {
  calls = 0;
  reported = false;
  private input = 0;
  private output = 0;
  private cachedIn: number | undefined;
  private cacheWrite: number | undefined;

  add(usage: AiUsage | undefined): void {
    this.calls += 1;
    if (!usage) return;
    this.reported = true;
    this.input += usage.inputTokens;
    this.output += usage.outputTokens;
    if (usage.cachedInputTokens !== undefined)
      this.cachedIn = (this.cachedIn ?? 0) + usage.cachedInputTokens;
    if (usage.cacheWriteInputTokens !== undefined)
      this.cacheWrite = (this.cacheWrite ?? 0) + usage.cacheWriteInputTokens;
  }

  totals(): {
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens?: number;
    cacheWriteInputTokens?: number;
  } {
    return {
      inputTokens: this.input,
      outputTokens: this.output,
      ...(this.cachedIn !== undefined
        ? { cachedInputTokens: this.cachedIn }
        : {}),
      ...(this.cacheWrite !== undefined
        ? { cacheWriteInputTokens: this.cacheWrite }
        : {}),
    };
  }
}

export async function runTranslate(
  input: Uint8Array,
  options: TranslateOptions,
  deps: TranslateDeps,
  /** The attempt's abort signal, passed to the text extractor's child. */
  signal?: AbortSignal,
): Promise<TranslateRun> {
  const { extract, provider } = deps;
  if (!extract) {
    return {
      ok: false,
      kind: "unsupported",
      message:
        "Translate PDF requires the PDF text extractor, which is not available in this environment.",
    };
  }

  // No provider is the biggest blocker and needs no file work to detect — fail first,
  // honestly, with operator requirements. Never fabricate a translation without a model.
  if (!provider) {
    return {
      ok: false,
      kind: "ai_unconfigured",
      retryable: false,
      message:
        "Translating a PDF requires a configured AI provider (operator setup: PDFXYZ_AI_PROVIDER + PDFXYZ_AI_API_KEY). No provider is configured on this worker, so no translation can be produced. See docs/WORKER_ARCHITECTURE.md.",
    };
  }

  const maxInput = deps.limits?.maxInputBytes;
  if (maxInput !== undefined && input.byteLength > maxInput) {
    return {
      ok: false,
      kind: "too_large",
      limitBytes: maxInput,
      message: "The PDF input exceeds the worker's size limit.",
    };
  }

  const now = deps.now ?? (() => new Date().toISOString());

  let extracted: TranslateExtracted;
  try {
    extracted = await extract(input, signalOption(signal));
  } catch (err) {
    rethrowIfAttemptAbort(err);
    // A file the extractor cannot OPEN (it needs a password, or is not a
    // readable PDF) gets its own reason, never the generic failure. No model
    // has been called yet, so this failure has spent nothing.
    const open = pdfTextOpenFailure(err);
    if (open) return { ok: false, ...open };
    return {
      ok: false,
      kind: "failed",
      retryable: false,
      message: "The PDF could not be read for text extraction.",
    };
  }

  // THE PAGES THE PERSON CHOSE (audit #29 slice 6), applied HERE: right after
  // extraction, BEFORE the text check, the window, the reading-order gate,
  // the marker decision and the delivery cap. ORDER is the property (CLAUDE.md
  // rule 3, "is this early enough"): selected after the cap, the cap would
  // walk unchosen pages and withhold chosen ones; selected after the window,
  // the window would describe the document, not the selection.
  //
  // `extracted` is REBOUND, so no later line can read the unselected
  // document by accident, and `readingOrder` survives the spread. Pages are
  // matched by their own `pageNumber` (`selectExtraction`), never by
  // position; `pageCount` stays the document's total. A span past the end is
  // refused first, before any provider call (`pages_out_of_range`).
  // `engine.page-range.test.ts` pins the order ("ORDER under the cap").
  const chosen: readonly PageSpan[] | undefined = options.pages;
  if (chosen) {
    const beyond = firstSpanBeyond(chosen, extracted.pageCount);
    if (beyond) {
      return {
        ok: false,
        kind: "pages_out_of_range",
        retryable: false,
        message: translatePagesOutOfRangeMessage(extracted.pageCount, beyond),
      };
    }
  }
  // Decided on the UNSELECTED extraction: chosen blank pages in a document
  // with text get the chosen-pages sentence, a document with no text at all
  // keeps the scan sentence.
  const documentHasText = hasTranslatableText(extracted);
  if (chosen)
    extracted = { ...extracted, ...selectExtraction(extracted, chosen) };

  const sourceText = extracted.text.trim();
  if (!hasTranslatableText(extracted)) {
    return {
      ok: false,
      kind: "no_text",
      retryable: false,
      // Shared with the browser's pre-upload check, which refuses a scan with
      // this exact sentence before anything is uploaded or charged.
      message:
        chosen && documentHasText
          ? NO_TEXT_IN_CHOSEN_PAGES_MESSAGE["translate-pdf"]
          : TRANSLATE_NO_TEXT_MESSAGE,
    };
  }

  const maxChars = deps.limits?.maxInputChars ?? DEFAULT_MAX_INPUT_CHARS;
  // One description of the window, shared by the prompt, the meta and the
  // package, so the model and the user cannot be told different things.
  //
  // Under a selection the window's `selection` argument is the spans of the
  // pages that SURVIVED the filter, never the `pages` option itself: the
  // echo (`pagesSent`) is then a witness of the filter, not of the request.
  // A filter that did nothing would echo the whole document, `chosenSpans`
  // would read no selection, and the panel would warn that the choice is
  // unconfirmed (`selectionConfirmed`). For an in-range selection the two
  // are equal (`engine.page-range.test.ts`).
  const window = describeWindow(
    sourceText,
    pageStartsFor(pageTextChunks(extracted.pages), PAGE_JOIN),
    extracted.pageCount,
    maxChars,
    chosen ? pageSpans(extracted.pages.map((p) => p.pageNumber)) : undefined,
  );
  const truncated = window.truncated;
  const promptText = truncated ? sourceText.slice(0, maxChars) : sourceText;

  // Lowered, never raised, by the operator's limit — and the per-call INPUT
  // ceiling below is derived from this, so a raise would widen both.
  const maxOutputTokens = clampOutputTokens(
    DEFAULT_MAX_OUTPUT_TOKENS,
    deps.limits?.maxOutputTokens,
  );

  // THE CEILING IS A PROPERTY OF ONE CALL, NOT OF THE JOB. Translate's binding
  // constraint is the OUTPUT budget — its output is as long as its input — so
  // no single call may exceed it. Measured on production: a 135,280-character
  // document was accepted, extracted, sent, billed, and rejected after 49
  // seconds with "reached its output limit".
  //
  // Applying that per-call bound to the whole document refused work it could
  // do: a twelve-page document of ordinary pages was rejected outright, and the
  // caller spent one of three daily AI runs on nothing. It is now split at PAGE
  // boundaries and delivered as far as it can go.
  const ceilingCharacters = translateMaxInputChars(maxOutputTokens);

  // The page blocks the extractor joined, WITH their real page numbers — the
  // same pages, and the same `text`, the truncation window is described from
  // (`pageTextChunks` above), so a gap this engine names is a page the reader
  // can go and check. Each block may also carry `send`, the flow text that
  // goes to the model in place of its `text`: the reading-order gate runs
  // HERE, once, at the point of consumption (`./reading-order`). Every bound
  // below still weighs `text`.
  const { blocks: pageBlocks, outcomes: readingOutcomes } = await inTurns(
    translatePageBlockSteps(extracted.pages),
  );

  // NO PAGE STRUCTURE ⇒ NO SAFE SPLIT. Some callers hand over text with no
  // per-page breakdown (and a browser extractor may too). Splitting that at an
  // arbitrary offset would cut mid-sentence and produce a fluent translation of
  // a fragment, which is the failure mode this whole feature keeps having. So
  // the old whole-document refusal stands for exactly that case, and it stays
  // the honest answer rather than a guess.
  /**
   * What this job may deliver — ONE code path whether or not a cap was set.
   *
   * An unbounded job runs the same walk with an infinite character budget
   * rather than skipping it. Two paths would mean the uncapped path (every job
   * queued before the cap existed, every direct call in a test) never exercises
   * the code that every capped job depends on, and the two would drift exactly
   * as `pageStartsFor` and the planner would have if the truncation window were
   * computed twice.
   */
  const limit: DeliveryLimit = deps.limits?.delivery ?? UNBOUNDED_DELIVERY;
  // Instructions that hold the marker's brand go into the system prompt, so
  // a reply may faithfully carry "pdfxyz" anywhere: no chunk is marked, and
  // nothing is ever stripped from a reply (`./page-markers`, the collision
  // rule). Decided in the planner, so chunk.text is joined in one place.
  const markers = !(
    options.instructions && collidesWithMarker(options.instructions)
  );
  const capped =
    pageBlocks.length > 0
      ? capPagesToDelivery(pageBlocks, ceilingCharacters, limit, { markers })
      : null;
  const plan = capped?.plan ?? null;

  // NOTHING WAS COVERED BY THE RESERVATION. Refuse rather than package a
  // document that is only an apology: the caller has already paid the
  // reservation, and handing back a ZIP with no translation in it would spend
  // their download on nothing. No provider call has happened at this point, so
  // the refusal costs nothing on top.
  if (
    capped &&
    capped.boundBy !== null &&
    capped.plan.chunks.length === 0 &&
    capped.plan.oversize.length === 0
  ) {
    return {
      ok: false,
      kind: "over_reservation",
      retryable: false,
      message: nothingDeliverableMessage(
        capped.boundBy,
        limit,
        chosen !== undefined,
      ),
    };
  }

  if (plan === null) {
    if (sourceText.length > ceilingCharacters) {
      return {
        ok: false,
        kind: "too_much_text",
        characters: sourceText.length,
        ceilingCharacters,
        message: translateTooLongMessage(sourceText.length, ceilingCharacters),
      };
    }
  } else if (plan.chunks.length === 0) {
    // Every page individually exceeds one call, so there is nothing to deliver.
    // Refusing here costs the caller nothing; a partial delivery of zero pages
    // would cost them an allowance for an empty package.
    //
    // NAME THE PAGES, and do not say "split it into smaller files": pages are
    // already the unit this engine splits at, so a smaller file holds the same
    // page at the same length. That advice shipped here, and in the browser,
    // until the two were given one sentence. It applies only when nothing was
    // withheld by the delivery cap — then every page with text is oversize and
    // "every page" is true; with a cap in play the old wording stands.
    const everyPageOversize =
      capped !== null &&
      capped.withheldPages.length === 0 &&
      plan.oversize.length > 0;
    return {
      ok: false,
      kind: "too_much_text",
      characters: sourceText.length,
      ceilingCharacters,
      message: everyPageOversize
        ? translateEveryPageTooLongMessage(
            plan.oversize,
            ceilingCharacters,
            chosen ? "chosen" : "document",
          )
        : translateTooLongMessage(sourceText.length, ceilingCharacters),
    };
  }

  // One segment per provider call, in document order. The unchunked path is a
  // single segment carrying the whole (possibly truncated) text, so both paths
  // run the same loop and neither can drift from the other.
  const segments: {
    text: string;
    pages: readonly number[];
    marked: boolean;
    markerFallback: "collision" | "budget" | null;
  }[] =
    plan === null
      ? [{ text: promptText, pages: [], marked: false, markerFallback: null }]
      : plan.chunks.map((chunk) => ({
          text: chunk.text,
          pages: chunk.pages,
          marked: chunk.marked,
          markerFallback: chunk.markerFallback,
        }));

  /** A translated segment, with its per-page pieces when its markers verified. */
  const parts: (TranslatedSegment & { pieces?: readonly PagePiece[] })[] = [];
  const translatedPages: number[] = [];
  const usage = new UsageTally();
  let model = provider.model;
  /** Pages a chunk failure left untranslated, in document order. */
  let interruptedPages: number[] = [];
  let interruption: TranslateRun | null = null;
  /**
   * Characters literally put between the `---` delimiters, over the calls
   * actually made: a segment is added BEFORE its call, so an interrupted job
   * counts the call that failed and not the segments after it.
   */
  let sentCharacters = 0;
  /**
   * Pages literally put on the wire, by the same rule as `sentCharacters`:
   * added BEFORE the call. `readingOrder`'s page counts are taken over THESE
   * — never over every text page, which would count withheld, oversize and
   * post-interruption pages as sent (the S3 review finding, 2026-11-16).
   */
  const sentPages: number[] = [];
  /**
   * How the calls made so far were labelled ({@link AiPageMapMeta}), by the
   * same rule: the sending counts are added BEFORE the call, and each marked
   * call gets exactly one verdict after it (`unanswered` when it failed or
   * came back empty), so both invariants hold at every return below.
   */
  const pageMap: AiPageMapMeta = {
    multiPageChunks: 0,
    marked: 0,
    verified: 0,
    unanswered: 0,
    fellBack: { collision: 0, budget: 0, missing: 0, order: 0, empty: 0 },
    markerCharacters: 0,
  };

  /** Which text the calls made so far sent: page counts over `sentPages`. */
  const readingOrderSoFar = (): AiReadingOrderMeta => {
    const sent = tallySentPages(readingOutcomes, sentPages);
    return {
      // An extractor with no flow reader (any plain `PdfTextExtractor`)
      // made no second run.
      source: extracted.readingOrder?.source ?? "not_run",
      flowPages: sent.flowPages,
      layoutPages: sent.layoutPages,
      fellBack: { ...sent.fellBack },
      sentCharacters,
    };
  };

  /**
   * What every return below this point carries: the window, and the usage of
   * EVERY call made so far.
   *
   * ONE definition for the success meta and each post-spend failure arm. Four
   * failure arms used to return without it — the package size arm, a single
   * empty translation, the all-empty fallback, and an interruption carrying
   * only its own call — and with no window `aiResultsFromFailure` reports
   * nothing, so the executor's spend hook recorded zero for calls that were
   * paid for (CLAUDE.md rule 3). `spend-on-failure.test.ts` walks this
   * function's AST and fails on any `ok: false` return after the first
   * `provider.complete(` that does not spread this.
   *
   * It never invents a call: `usage` appears only when some call reported, as
   * the rule above `aiResultsFromFailure` requires. A failing call is ADDED to
   * the tally before this is read, so it is counted once, with its tokens.
   */
  const spentSoFar = (): SpendCarry => ({
    window,
    ...(usage.reported
      ? { usage: { ...usage.totals(), calls: usage.calls, model } }
      : {}),
    // Explicit, never spread conditionally: a dropped optional field is
    // invisible at every hop (the heartbeat fingerprint lesson).
    readingOrder: readingOrderSoFar(),
    pageMap: { ...pageMap, fellBack: { ...pageMap.fellBack } },
  });

  for (const [i, segment] of segments.entries()) {
    const many = segments.length > 1;
    sentCharacters += segment.text.length;
    sentPages.push(...segment.pages);
    if (segment.pages.length > 1) {
      pageMap.multiPageChunks += 1;
      if (segment.marked) {
        pageMap.marked += 1;
        for (const page of segment.pages.slice(1))
          pageMap.markerCharacters += separatorOverhead(page);
      } else if (segment.markerFallback !== null) {
        pageMap.fellBack[segment.markerFallback] += 1;
      }
    }
    const completion = await provider.complete({
      system: buildSystemPrompt(options, window),
      messages: [
        {
          role: "user",
          content: `Translate the following document.${
            truncated
              ? chosen
                ? " (Only the first part of the pages the user chose is included.)"
                : " (Only the first part of a long document is included.)"
              : ""
          }${
            many
              ? ` (This is part ${i + 1} of ${segments.length} of one document; translate only the text given, and do not add any note about it being a part.)`
              : ""
          }${
            segment.marked ? pageMarkerClause(segment.pages[1]!) : ""
          }\n\n---\n${segment.text}\n---`,
        },
      ],
      maxOutputTokens,
      temperature: 0.2,
    });

    if (!completion.ok) {
      // A failure part-way through is NOT the whole job's failure if earlier
      // parts succeeded: the caller has already paid, and the pages that were
      // translated are worth more than a clean error. Stop here, keep what is
      // done, and name the rest — the first failure is reported verbatim when
      // nothing at all was translated.
      // The failing call is real spend: tallied first, so the carrier holds
      // every call this job made, not only the one that failed.
      usage.add(completion.usage);
      if (segment.marked) pageMap.unanswered += 1;
      interruption = mapProviderFailure(
        completion,
        spentSoFar(),
        segment.pages,
      );
      interruptedPages = segments.slice(i).flatMap((s) => [...s.pages]);
      break;
    }
    model = completion.model;
    usage.add(completion.usage);
    // STRIP FIRST, then judge emptiness: a reply of nothing but marker lines
    // is non-empty raw and empty stripped, and judged raw it would ship as a
    // heading over nothing. An unmarked segment is read exactly as before.
    const reading = segment.marked
      ? readPageMarkers(completion.text, segment.pages)
      : null;
    const reply = reading ? reading.text : completion.text.trim();
    // The document's own text in this call, without our marker lines.
    const given = segment.marked
      ? segment.pages.reduce(
          (sent, page) => sent.split(markerFor(page)).join(""),
          segment.text,
        )
      : segment.text;
    // A PAGE SENT AS FLOW HOLDS ONE PARAGRAPH PER LINE, and so does its reply:
    // written here, once, as Markdown paragraphs, so the PDF and both files in
    // the ZIP read the same text (`./paragraph-breaks`). Page by page where
    // the markers verified; otherwise only when every page of the call was
    // sent as flow, since a `-layout` page's line break is a wrapped line.
    const pieces =
      reading?.verdict === "verified"
        ? reading.pieces?.map((piece) =>
            sentAsFlow(readingOutcomes, [piece.page])
              ? { ...piece, text: breakParagraphs(piece.text, given) }
              : piece,
          )
        : undefined;
    const text = pieces
      ? pieces.map((piece) => piece.text).join(PAGE_JOIN)
      : sentAsFlow(readingOutcomes, segment.pages)
        ? breakParagraphs(reply, given)
        : reply;
    if (reading) {
      if (text.length === 0) pageMap.unanswered += 1;
      else if (reading.verdict === "verified") pageMap.verified += 1;
      else pageMap.fellBack[reading.verdict] += 1;
    }
    if (text.length > 0) {
      parts.push({
        text,
        pages: segment.pages,
        ...(pieces ? { pieces } : {}),
      });
      translatedPages.push(...segment.pages);
    } else if (!many) {
      return {
        ok: false,
        kind: "failed",
        retryable: true,
        message: "The AI provider returned an empty translation.",
        ...spentSoFar(),
      };
    } else {
      // An empty part in a multi-part document is a hole, not a total failure.
      interruptedPages.push(...segment.pages);
    }
  }

  if (parts.length === 0) {
    return (
      interruption ?? {
        ok: false,
        kind: "failed",
        retryable: true,
        message: "The AI provider returned an empty translation.",
        ...spentSoFar(),
      }
    );
  }

  // Assembled BY PLAN INDEX, never by arrival: `parts` is appended in the loop
  // above, which runs the segments in order, so the order is structural rather
  // than incidental. Gaps are woven in where the pages they replace sat.
  const withheld =
    capped && capped.boundBy !== null && capped.withheldPages.length > 0
      ? {
          pages: capped.withheldPages,
          boundBy: capped.boundBy,
          limit,
        }
      : null;

  // Assembled BY EACH PART'S OWN PAGES, never by arrival, with the gaps woven
  // in where the pages they replace sat (`./assembly`). The same parts feed the
  // ZIP's Markdown and the reflowed PDF, so the two cannot disagree about which
  // pages are missing.
  //
  // THE PDF IS HEADED PAGE BY PAGE where a chunk's markers verified: each of
  // its pieces becomes its own body, which `./typeset` heads "Page N". Every
  // other part stays one body headed by its range. The ZIP below is built
  // from the unsplit parts, so translation.md keeps main's shape.
  const pdfSegments: TranslatedSegment[] = parts.flatMap((p) =>
    p.pieces
      ? p.pieces.map((x) => ({ text: x.text, pages: [x.page] }))
      : [{ text: p.text, pages: p.pages }],
  );
  const assembled: TranslationPart[] = assembleParts(
    pdfSegments,
    plan,
    interruptedPages,
    withheld,
    chosen ?? null,
  );
  // THE ZIP IS HEADED PAGE BY PAGE TOO (audit wave 2 translate-pdf#5,
  // 2026-11-29), from the same parts as the PDF: translation.md and
  // translation.txt put each body under the heading the PDF gives it ("Page
  // N", or "Pages a–b" where the markers did not verify), so the two cannot
  // disagree about where a passage came from. Until this date the ZIP was
  // main's, byte for byte (review r1, 2026-11-15): one undivided stream in
  // main's order, built from the unsplit parts placed by plan index, which
  // slid later bodies one chunk earlier when an early chunk came back empty.
  // The headings would be false over that order, so the ZIP now takes the
  // corrected one the PDF already printed.
  const translationMd = partsToZipText(assembled, "md");
  const translationTxt = partsToZipText(assembled, "txt");
  // The translation's own characters, headings and all left out: the figure
  // the manifest and the result report, as before.
  const translation = partsToMarkdown(assembled);
  // The selection lines, ONLY on a selection job: a whole-document ZIP gains
  // no key and no line (review r1: artifacts[0] identical to main for every
  // whole-document job). Present together or not at all.
  const selectionNotice = translateSelectionSentence(window, chosen);

  const createdAt = now();
  const manifest: TranslationManifest = {
    schema: "pdfxyz.translation/v1",
    tool: TRANSLATE_TOOL,
    engine: TRANSLATE_ENGINE,
    createdAt,
    provider: provider.id,
    model,
    options: {
      targetLanguage: options.targetLanguage,
      targetLanguageName: LANGUAGE_NAMES[options.targetLanguage],
      sourceLanguage: options.sourceLanguage,
      ...(options.instructions ? { instructions: options.instructions } : {}),
    },
    source: {
      pageCount: extracted.pageCount,
      characters: sourceText.length,
      truncatedToCharacters: truncated ? maxChars : null,
      truncationNotice: userTruncationNotice(window) || null,
      ...(selectionNotice && window.pagesSent
        ? { pagesSent: window.pagesSent, selectionNotice }
        : {}),
    },
    translation: { characters: translation.length },
    // main's notice, byte for byte (review r1, 2026-11-15): the ZIP at
    // artifacts[0] must not move for any job, and a sentence promising a PDF
    // "with it" was false inside every ZIP whose render failed or was refused.
    // The PDF is named by the panel, from the artifact actually downloaded.
    notice:
      "This translation was generated by an AI model from the SELECTABLE TEXT of the source PDF only. It produces translated text (Markdown + plain text), not a layout-preserving PDF, and may contain errors — verify against the original before relying on it. No content was fabricated beyond the model's translation of the provided text.",
  };

  const output = await buildPackage(
    { md: translationMd, txt: translationTxt },
    manifest,
  );
  const maxOutput = deps.limits?.maxOutputBytes;
  if (maxOutput !== undefined && output.byteLength > maxOutput) {
    return {
      ok: false,
      kind: "failed",
      retryable: false,
      message: "The translation package exceeds the worker size limit.",
      ...spentSoFar(),
    };
  }

  // THE REFLOWED PDF — after every paid call, after the ZIP is built and
  // bounded, and never at the ZIP's expense: every outcome below is a typed
  // reason on `meta.pdf`, and the run succeeds with the ZIP either way. No
  // provider is called here; the PDF is the same parts the ZIP was written
  // from (`engine.test.ts` proves the recorded requests are byte-identical
  // with and without this dependency).
  let pdf: Uint8Array | undefined;
  let pdfMeta: TranslatePdfMeta;
  const proven =
    (await deps.pdf?.languages(signal, options.targetLanguage)) ?? null;
  if (!deps.pdf) {
    pdfMeta = { rendered: false, reason: "no_renderer" };
  } else if (proven === null || !proven.has(options.targetLanguage)) {
    pdfMeta = { rendered: false, reason: "unproven_language" };
  } else {
    // CAUGHT, every throw — an attempt abort included (review r1, 2026-11-15,
    // CLAUDE.md rule 3). Every provider call is paid for by now. A throw that
    // escaped here would reach `settleAttempt` as a rejection, which carries
    // NO results, and the executor would record the paid calls as 0 tokens.
    // Returning the success below instead lets `settleAttempt` see the aborted
    // signal and keep `results` — the spend — on the aborted outcome.
    let printed: TranslatePdfResult;
    try {
      printed = await deps.pdf.render({
        input: {
          parts: assembled,
          target: options.targetLanguage,
          sourceName: deps.document?.name ?? "Translation",
        },
        ...(signal ? { signal } : {}),
      });
    } catch {
      printed = { ok: false, reason: "render_failed" };
    }
    if (printed.ok) {
      pdf = printed.bytes;
      pdfMeta = {
        rendered: true,
        pages: printed.pages,
        bytes: printed.bytes.byteLength,
      };
    } else {
      pdfMeta = { rendered: false, reason: printed.reason };
    }
  }

  return {
    ok: true,
    output,
    filenameExt: "zip",
    contentType: "application/zip",
    ...(pdf ? { pdf } : {}),
    meta: {
      engine: TRANSLATE_ENGINE,
      tool: TRANSLATE_TOOL,
      provider: provider.id,
      model,
      // Token counts travel to the job record so the per-page cost of an AI run
      // is measurable after the fact. Absent when the provider did not report.
      // SUMMED ACROSS EVERY CALL a chunked job made, with `calls` recording how
      // many — a chunked job that reported one call's tokens would under-count
      // the spend ceiling in the one direction it must never be wrong in.
      // The window rides in the same spread: one definition with every
      // failure arm above.
      ...spentSoFar(),
      targetLanguage: options.targetLanguage,
      sourceLanguage: options.sourceLanguage,
      pageCount: extracted.pageCount,
      inputBytes: input.byteLength,
      outputBytes: output.byteLength,
      sourceCharacters: sourceText.length,
      selectedPages: chosen ? pagesIn(chosen) : null,
      translationCharacters: translation.length,
      truncated,
      truncationNotice: userTruncationNotice(window) || null,
      ...(withheld
        ? {
            delivery: {
              deliveredPages: translatedPages.length,
              withheldPages: withheld.pages.length,
              boundBy: capped!.boundBy!,
              // Positive, so a result without it (any older worker's) keeps
              // the panel's separate-document remedy (`AiDeliveryMeta.counted`).
              ...(capped!.boundBy === "characters" && !limit.undeclared
                ? { counted: true as const }
                : {}),
            },
          }
        : {}),
      pdf: pdfMeta,
    },
  };
}

// ---------------------------------------------------------------------------
// Manifest / package types + serialization
// ---------------------------------------------------------------------------

interface TranslationManifest {
  schema: string;
  tool: string;
  engine: string;
  createdAt: string;
  provider: string;
  model: string;
  options: {
    targetLanguage: TranslateLanguage;
    targetLanguageName: string;
    sourceLanguage: TranslateSourceLanguage;
    instructions?: string;
  };
  source: {
    pageCount: number;
    characters: number;
    truncatedToCharacters: number | null;
    /** The page-named disclosure, or null when the whole document was read. */
    truncationNotice: string | null;
    /**
     * The chosen pages in the job's read window (`window.pagesSent`,
     * canonical spans), on a job that chose pages ONLY; absent, never null,
     * on a whole-document job, whose ZIP must not move a byte.
     */
    pagesSent?: readonly PageSpan[];
    /** `translateSelectionSentence(window, options.pages)`, present exactly with `pagesSent`. */
    selectionNotice?: string;
  };
  translation: { characters: number };
  notice: string;
}

/** Render the translation.md with an honest provenance header + the model's translation. */
function renderMarkdown(
  translation: string,
  manifest: TranslationManifest,
): string {
  const lines: string[] = [];
  lines.push(`# Translation — ${manifest.options.targetLanguageName}`);
  lines.push("");
  lines.push(
    `> Generated by ${manifest.provider} (${manifest.model}) from the selectable text of the source PDF.`,
  );
  lines.push(
    `> Pages: ${manifest.source.pageCount} · Source characters: ${manifest.source.characters}${manifest.source.truncatedToCharacters !== null ? ` (truncated to ${manifest.source.truncatedToCharacters} for translation)` : ""}`,
  );
  // A selection job's sentence reads directly under the counts it qualifies
  // (the characters are the chosen pages', the page count the document's),
  // and BEFORE the truncation notice, which then names the chosen pages read.
  if (manifest.source.selectionNotice) {
    lines.push(`>`);
    lines.push(`> **${manifest.source.selectionNotice}**`);
  }
  // The header directly above says this came from the source PDF. Without
  // this line it says so over a translation of the first fifth of it.
  if (manifest.source.truncationNotice) {
    lines.push(`>`);
    lines.push(`> **${manifest.source.truncationNotice}**`);
  }
  lines.push("");
  lines.push(translation);
  lines.push("");
  lines.push("---");
  lines.push(`_${manifest.notice}_`);
  return lines.join("\n");
}

/** Render a plain-text README describing the package and its honest scope. */
function renderReadme(manifest: TranslationManifest): string {
  const source =
    manifest.options.sourceLanguage === TRANSLATE_SOURCE_AUTO
      ? "auto-detected"
      : manifest.options.sourceLanguage;
  const lines: string[] = [];
  lines.push("pdf.xyz — AI Translation Package");
  lines.push("================================");
  lines.push("");
  lines.push(`Generated: ${manifest.createdAt}`);
  lines.push(`Provider: ${manifest.provider}`);
  lines.push(`Model: ${manifest.model}`);
  lines.push(
    `Target language: ${manifest.options.targetLanguageName} (${manifest.options.targetLanguage})`,
  );
  lines.push(`Source language: ${source}`);
  if (manifest.source.selectionNotice)
    lines.push(manifest.source.selectionNotice);
  if (manifest.options.instructions)
    lines.push(`Instruction: ${manifest.options.instructions}`);
  lines.push("");
  lines.push("Contents:");
  lines.push(
    "  translation.md   The AI translation (markdown) with a provenance header.",
  );
  lines.push("  translation.txt  The AI translation as plain text.");
  lines.push(
    "  manifest.json    A structured record of the request (provider, model, languages, source stats).",
  );
  lines.push("");
  lines.push("HONEST SCOPE:");
  lines.push("  " + manifest.notice);
  return lines.join("\n");
}

/**
 * Package the translation + manifest + README into a real ZIP.
 *
 * Every entry is dated with the manifest's `createdAt` — the moment the
 * README's "Generated:" line names — never JSZip's default `new Date()`.
 * That default made the bytes a function of the packaging clock in 2-second
 * DOS steps: two packages of one job differed across a tick, which failed
 * main in CI run 43845278036 (`package-date.test.ts` holds it).
 *
 * The date is written as JSZip writes every date: DOS fields filled from
 * the UTC getters (jszip 3.10.1 `ZipFileWorker`). JSZip reads them back as
 * UTC; Info-ZIP `unzip` and Windows Explorer read DOS time as LOCAL time,
 * so a reader east or west of UTC sees the entries offset from the README's
 * "Generated: …Z" by their zone. Not new: `new Date()` was written the same
 * way.
 */
async function buildPackage(
  translation: { md: string; txt: string },
  manifest: TranslationManifest,
): Promise<Uint8Array> {
  const zip = new JSZip();
  const at = { date: new Date(manifest.createdAt) };
  zip.file("translation.md", renderMarkdown(translation.md, manifest), at);
  zip.file("translation.txt", translation.txt, at);
  zip.file("manifest.json", JSON.stringify(manifest, null, 2), at);
  zip.file("README.txt", renderReadme(manifest), at);
  return new Uint8Array(await zip.generateAsync({ type: "uint8array" }));
}
