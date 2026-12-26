import JSZip from "jszip";
import {
  rethrowIfAttemptAbort,
  signalOption,
  type RunControl,
} from "../attempt-abort";
import { pdfTextOpenFailure } from "@/lib/workers/pdf-text/errors";
import { NO_SELECTABLE_TEXT_MESSAGE } from "@/lib/jobs/ai-no-text";
import {
  PAGE_JOIN,
  pageTextChunks,
  type ExtractedPdfText,
} from "@/lib/pdf/text";
import { firstSpanBeyond, selectExtraction } from "@/lib/pdf/page-selection";
import { NO_TEXT_IN_CHOSEN_PAGES_MESSAGE } from "@/lib/jobs/chosen-pages-no-text";
import { pagesOutOfRangeMessage } from "@/lib/jobs/summarize-pages";
import {
  describeWindow,
  modelTruncationNotice,
  pageStartsFor,
  userTruncationNotice,
  type TruncationWindow,
} from "../ai/truncation";
import { userSelectionNotice } from "../ai/selection-notice";
import {
  SUMMARY_LENGTHS,
  type SummarizeOptions,
  type SummaryFormat,
  type SummaryLength,
} from "@/lib/jobs/summarize-pdf";
import type { AiProvider, AiCompletionResult } from "../ai/provider";
import { AI_INPUT_LIMITS } from "@/lib/jobs/types";
import { AI_SPEND_CEILING } from "@/lib/jobs/ai-spend-ceiling";
import type { AiUsageMeta } from "@/lib/jobs/ai-results";
import { SUMMARY_PACKAGE_FILES } from "../summarize-package";

/**
 * Summarize PDF engine for the `summarize-pdf` AI tool.
 *
 * This is a real, honest AI summarization engine — never a fabricated "here is your
 * summary" result. Given a PDF and validated options it:
 *   1. extracts the PDF's SELECTABLE text only (no OCR — a scanned/image-only PDF is
 *      honestly rejected as `no_text` and pointed at the OCR tool), then
 *   2. asks a configured {@link AiProvider} to summarize ONLY that text, then
 *   3. packages the model's real summary as a ZIP (summary.md + summary.txt +
 *      manifest.json + README.txt) recording the provider, model, and honest scope.
 *
 * HONESTY (load-bearing):
 *   - No provider ⇒ `ai_unconfigured` with operator requirements. The engine NEVER
 *     invents a summary when no model is configured.
 *   - No selectable text ⇒ `no_text` (run OCR first). The engine never summarizes an
 *     empty/scanned document by guessing.
 *   - The system prompt constrains the model to the document text; the summary that
 *     ships is exactly the model's output, unedited and unfabricated.
 *   - The text extractor and AI provider are injected, so this module stays node-free
 *     and unit-testable: production wires the real pdfjs extractor + Anthropic
 *     provider (`./native`), tests wire deterministic fakes.
 */

export const SUMMARIZE_TOOL = "summarize-pdf" as const;
export const SUMMARIZE_ENGINE = "ai-text-summary" as const;

/** Extract selectable text from a PDF; throws on an unreadable PDF. */
export type PdfTextExtractor = (
  bytes: Uint8Array,
  run?: RunControl,
) => Promise<ExtractedPdfText>;

export interface SummarizeLimits {
  maxInputBytes?: number;
  maxOutputBytes?: number;
  /** Max source characters sent to the model; longer input is truncated (never silently). */
  maxInputChars?: number;
  /** Ceiling on the model's generated tokens; the per-length budget is clamped to it. */
  maxOutputTokens?: number;
}

export interface SummarizeDeps {
  extract?: PdfTextExtractor;
  /** A configured AI provider. Absent ⇒ the engine fails honestly as `ai_unconfigured`. */
  provider?: AiProvider;
  /** ISO timestamp source; defaults to the wall clock. Injected for deterministic tests. */
  now?: () => string;
  limits?: SummarizeLimits;
}

/** Content-free metrics a successful run reports. Never carries document text. */
export interface SummarizeMeta {
  engine: typeof SUMMARIZE_ENGINE;
  tool: typeof SUMMARIZE_TOOL;
  /** AI provider family id (e.g. "anthropic"). Never a key. */
  provider: string;
  /** Public model id (e.g. "claude-sonnet-5"). Never a secret. */
  model: string;
  length: SummaryLength;
  format: SummaryFormat;
  pageCount: number;
  inputBytes: number;
  outputBytes: number;
  /**
   * Character count of the source text (a COUNT, never the text): the chosen
   * pages' text when `options.pages` was set, the whole document's otherwise.
   */
  sourceCharacters: number;
  /**
   * How many pages the person chose (a COUNT, never the spans), or `null`
   * for a whole-document run. Blank chosen pages count: they were chosen.
   */
  selectedPages: number | null;
  /** Character count of the produced summary (a COUNT, never the text). */
  summaryCharacters: number;
  /** True when the source exceeded `maxInputChars` and only a prefix was summarized. */
  truncated: boolean;
  /**
   * The one-line disclosure to show beside the result when `truncated` — e.g.
   * "Only pages 1-131 of 400 could be read, cut mid-page - ...". `null` when the
   * whole document was read. The UI renders THIS, not the model's words: a
   * model asked to disclose its own bound may quietly decline to.
   */
  truncationNotice: string | null;
  /**
   * What the model actually saw, structurally — the block the job record carries
   * to the browser so the panel can state the bound without re-deriving it.
   */
  window: TruncationWindow;
  /**
   * Provider-reported token usage, absent when the provider did not report it.
   * Carried to the job record so an AI run's cost is measurable after the fact.
   */
  usage?: AiUsageMeta;
}

export type SummarizeFailureKind =
  | "unsupported"
  | "ai_unconfigured"
  | "no_text"
  /** The PDF needs a password, or is not a readable PDF: a fact about the file. */
  | "cannot_open"
  | "too_large"
  | "rate_limited"
  | "content_filtered"
  /**
   * A chosen page lies past the document's end. Refused before any provider
   * call; a fact about the request against this file, so never retried.
   */
  | "pages_out_of_range"
  | "failed";

export type SummarizeRun =
  | {
      ok: true;
      output: Uint8Array;
      filenameExt: "zip";
      contentType: "application/zip";
      meta: SummarizeMeta;
    }
  | {
      ok: false;
      kind: SummarizeFailureKind;
      limitBytes?: number;
      retryable?: boolean;
      message: string;
      /**
       * Token usage when the failure came AFTER a provider call. Absent when no
       * call happened.
       *
       * `incomplete_output` is why this exists: non-retryable precisely because
       * the model hit its output ceiling, so it burned the maximum budget and is
       * the most expensive outcome in the system. A ceiling fed only by
       * successes would be blind to exactly its largest expenses.
       */
      usage?: AiUsageMeta;
      /**
       * What the model was given, when there was a call to give it to.
       *
       * SEPARATELY OPTIONAL from `usage` even though the two co-occur in
       * practice: the window is computed before the call, so a failure that
       * spent tokens always has both and a pre-extraction failure has neither.
       * Encoding "both or neither" as one object would make that invariant
       * UNFALSIFIABLE — the test could not construct the broken state to prove
       * it is rejected.
       */
      window?: TruncationWindow;
    };

/**
 * Per-length generation budget (tokens) and human guidance woven into the prompt.
 *
 * Exported for the relationship guards in `engine.test.ts` and
 * `ai-spend-ceiling.test.ts`, which pin `detailed` to the per-run figure and
 * every length to at most it.
 */
export const LENGTH_PLAN: Record<
  SummaryLength,
  { tokens: number; guidance: string }
> = {
  brief: {
    tokens: 700,
    guidance:
      "Write a very concise summary: a 2–3 sentence TL;DR followed by at most three key points.",
  },
  standard: {
    tokens: 1600,
    guidance:
      "Write a clear summary of the main points in a few short paragraphs (or 5–8 key points).",
  },
  detailed: {
    // The per-run output figure the global daily ceiling is DERIVED from,
    // imported rather than typed. Until 2026-11-15 (audit summarize-pdf#2)
    // this was 4000: one run reads up to 500,000 characters and Detailed
    // promises every major section, so long reports hit `max_tokens` and
    // the user paid for nothing. `max_tokens` is a ceiling, not a target:
    // cost follows what is actually written.
    tokens: AI_SPEND_CEILING.outputTokensPerFullRun,
    guidance:
      "Write a thorough summary covering every major section, key finding, and important detail.",
  },
};

const FORMAT_GUIDANCE: Record<SummaryFormat, string> = {
  paragraphs: "Format the summary as short prose paragraphs.",
  bullets: "Format the summary as markdown bullet points.",
  outline:
    "Format the summary as a hierarchical markdown outline with section headings.",
};

const DEFAULT_MAX_INPUT_CHARS = AI_INPUT_LIMITS.maxInputCharacters;

/** The honesty-critical system prompt: summarize ONLY the provided text; invent nothing. */
function buildSystemPrompt(
  options: SummarizeOptions,
  window: TruncationWindow,
): string {
  const parts = [
    "You are a precise document summarizer for pdf.xyz.",
    "Summarize ONLY the content of the document text provided by the user.",
    "Do not add facts, figures, names, or claims that are not present in the text.",
    "If the text is empty or unintelligible, say so plainly instead of guessing.",
    "Write the summary in the same language as the document.",
    LENGTH_PLAN[options.length].guidance,
    FORMAT_GUIDANCE[options.format],
  ];
  if (options.focus) {
    parts.push(`Pay special attention to: ${options.focus}.`);
  }
  // The window disclosure goes last so it overrides anything above it.
  // A summarizer's wrong claim is not a denial — it is presenting a summary of
  // the first pages AS the summary of the document.
  const notice = modelTruncationNotice(
    window,
    (upTo) =>
      `State plainly in the summary that it covers only ${upTo} (e.g. "This summarises ${upTo}").\n` +
      "Never describe it as a summary of the whole document.",
  );
  if (notice) parts.push(notice);
  return parts.join(" ");
}

/**
 * The next action for a run that hit its output limit, DERIVED from
 * LENGTH_PLAN rather than typed per length.
 *
 * It never names the length that just ran: an identical request truncates
 * identically and the allowance is charged again (the audit #50 shape). It
 * names the closest length whose plan asks for LESS, never more: a longer
 * length's guidance asks for more content, and Detailed truncating at 4,000
 * on long reports is the proof that more room is filled, not left over.
 * Brief has nothing shorter, so splitting is the only honest advice.
 */
function incompleteOutputAdvice(length: SummaryLength): string {
  const ran = LENGTH_PLAN[length].tokens;
  const shorter = SUMMARY_LENGTHS.filter(
    (other) => LENGTH_PLAN[other].tokens < ran,
  ).sort((a, b) => LENGTH_PLAN[b].tokens - LENGTH_PLAN[a].tokens)[0];
  if (shorter === undefined) {
    return `${lengthName(length)} is already the shortest length, so split the PDF and summarize a part.`;
  }
  return `Try ${lengthName(shorter)} length, or split the PDF and summarize a part.`;
}

/** "standard" → "Standard", the word the length picker shows before its dash. */
const lengthName = (length: SummaryLength): string =>
  length.charAt(0).toUpperCase() + length.slice(1);

/** Map a provider completion failure to an honest, typed run failure. */
function mapProviderFailure(
  result: Extract<AiCompletionResult, { ok: false }>,
  window: TruncationWindow,
  model: string,
  /**
   * The output limit actually SENT to the provider — `maxOutputTokens`, not
   * `plan.tokens`. A `deps.limits.maxOutputTokens` below the plan makes the
   * two differ, and the message must name the one the model ran into.
   */
  sentOutputTokens: number,
  /** The length the user chose: `incomplete_output`'s advice depends on it. */
  length: SummaryLength,
): Extract<SummarizeRun, { ok: false }> {
  // A provider CALL happened, so both travel with every branch below: the spend
  // is real even though the run failed. Built ONCE and spread — five copies
  // could drift into four, one definition cannot.
  const spent =
    result.usage !== undefined
      ? ({ ...result.usage, calls: 1, model } satisfies AiUsageMeta)
      : undefined;
  const carry = {
    ...(spent ? { usage: spent } : {}),
    window,
  };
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
        // The words of chat, extract and translate. Until 2026-11-06 (audit
        // #50) this said "or a briefer summary": the length sets only the
        // output budget, so that advice reran the same input, charged again.
        message:
          "This document is too large for the AI model's context window. Try a shorter PDF or split it first.",
        ...carry,
      };
    case "incomplete_output":
      // The model hit the output limit, so the summary is cut off. Still
      // non-retryable: an identical request truncates identically. The
      // partial text is NOT delivered (provider.ts: a cut-off summary is a
      // wrong answer, not a short one), and `carry` travels because this is
      // the failure that burned the most budget (CLAUDE.md rule 3).
      //
      // Not the adapter's words. Until 2026-12-26 those said "a briefer
      // output", the opposite of what someone who chose Detailed for a long
      // report wants, and "a shorter document", which they cannot make
      // without splitting; now they give no advice at all.
      return {
        ok: false,
        kind: "failed",
        retryable: false,
        message: `The summary reached its ${sentOutputTokens.toLocaleString("en-US")}-token output limit before it finished, so nothing was delivered rather than a summary missing its end. ${incompleteOutputAdvice(length)}`,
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
 * Run the summary flow honestly: reject oversized input, fail `unsupported` when no
 * text extractor is wired, `ai_unconfigured` when no provider is configured, `no_text`
 * when the PDF has no selectable text (run OCR first), and map every provider failure
 * to a typed run failure — never a fabricated summary. On success, return a real ZIP
 * package (summary.md + summary.txt + manifest.json + README.txt).
 */
export async function runSummarize(
  input: Uint8Array,
  options: SummarizeOptions,
  deps: SummarizeDeps,
  /** The attempt's abort signal, passed to the text extractor's child. */
  signal?: AbortSignal,
): Promise<SummarizeRun> {
  const { extract, provider } = deps;
  if (!extract) {
    return {
      ok: false,
      kind: "unsupported",
      message:
        "Summarize PDF requires the PDF text extractor, which is not available in this environment.",
    };
  }

  // No provider is the biggest blocker and needs no file work to detect — fail first,
  // honestly, with operator requirements. Never fabricate a summary without a model.
  if (!provider) {
    return {
      ok: false,
      kind: "ai_unconfigured",
      retryable: false,
      message:
        "Summarizing a PDF requires a configured AI provider (operator setup: PDFXYZ_AI_PROVIDER + PDFXYZ_AI_API_KEY). No provider is configured on this worker, so no summary can be produced. See docs/WORKER_ARCHITECTURE.md.",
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

  let extracted: ExtractedPdfText;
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

  // PAGE SELECTION (audit summarize-pdf#5) comes BEFORE the no-text check and
  // the window, so every later line describes the chosen pages: the window
  // and both notices are computed over them, never over the document and
  // then narrowed. A span past the end is refused here, before any provider
  // call. `extracted.pageCount` stays the document's total ("pages 3–5 of
  // 40"); pages are matched by their own number (`selectExtraction`), never
  // by position, because a blank page has no text chunk.
  const chosen = options.pages;
  if (chosen) {
    const beyond = firstSpanBeyond(chosen, extracted.pageCount);
    if (beyond) {
      return {
        ok: false,
        kind: "pages_out_of_range",
        retryable: false,
        message: pagesOutOfRangeMessage(extracted.pageCount, beyond),
      };
    }
  }
  const source = chosen ? selectExtraction(extracted, chosen) : extracted;

  const sourceText = source.text.trim();
  if (!source.hasText || sourceText.length === 0) {
    return {
      ok: false,
      kind: "no_text",
      retryable: false,
      // One string for both sides of the upload — see `@/lib/jobs/ai-no-text`.
      // Chosen pages with no text in a document that has some get their own
      // sentence: "run OCR on this scan" is not what is wrong.
      message:
        chosen && extracted.hasText && extracted.text.trim().length > 0
          ? NO_TEXT_IN_CHOSEN_PAGES_MESSAGE["summarize-pdf"]
          : NO_SELECTABLE_TEXT_MESSAGE["summarize-pdf"],
    };
  }

  const maxChars = deps.limits?.maxInputChars ?? DEFAULT_MAX_INPUT_CHARS;
  // One description of the window, shared by the prompt, the meta and the
  // package, so the model and the user cannot be told different things.
  const window = describeWindow(
    sourceText,
    pageStartsFor(pageTextChunks(source.pages), PAGE_JOIN),
    extracted.pageCount,
    maxChars,
    chosen,
  );
  const truncated = window.truncated;
  const promptText = truncated ? sourceText.slice(0, maxChars) : sourceText;
  const selectionNotice = userSelectionNotice(window) || null;
  const scope = chosen
    ? truncated
      ? " (Only the first part of the pages the user chose is included.)"
      : " (Only the pages the user chose are included.)"
    : truncated
      ? " (Only the first part of a long document is included.)"
      : "";

  const plan = LENGTH_PLAN[options.length];
  const maxOutputTokens = Math.min(
    plan.tokens,
    deps.limits?.maxOutputTokens ?? plan.tokens,
  );

  const completion = await provider.complete({
    system: buildSystemPrompt(options, window),
    messages: [
      {
        role: "user",
        content: `Summarize the following document.${scope}\n\n---\n${promptText}\n---`,
      },
    ],
    maxOutputTokens,
    temperature: 0.2,
  });

  if (!completion.ok)
    return mapProviderFailure(
      completion,
      window,
      provider.model,
      maxOutputTokens,
      options.length,
    );

  const summary = completion.text.trim();
  if (summary.length === 0) {
    return {
      ok: false,
      kind: "failed",
      retryable: true,
      message: "The AI provider returned an empty summary.",
    };
  }

  const createdAt = now();
  const manifest: SummaryManifest = {
    schema: "pdfxyz.summary/v1",
    tool: SUMMARIZE_TOOL,
    engine: SUMMARIZE_ENGINE,
    createdAt,
    provider: provider.id,
    model: completion.model,
    options: {
      length: options.length,
      format: options.format,
      ...(options.focus ? { focus: options.focus } : {}),
    },
    source: {
      pageCount: extracted.pageCount,
      characters: sourceText.length,
      truncatedToCharacters: truncated ? maxChars : null,
      truncationNotice: userTruncationNotice(window) || null,
      // The pages a person chose whose text reached the model: the window's
      // own list, so the manifest, the panel and the prompt name one set.
      pagesSent: window.pagesSent
        ? window.pagesSent.map(([a, b]) => [a, b])
        : null,
      selectionNotice,
    },
    summary: { characters: summary.length },
    notice:
      "This summary was generated by an AI model from the SELECTABLE TEXT of the source PDF only. It may omit or misstate details — verify against the original before relying on it. No content was fabricated beyond the model's summary of the provided text.",
  };

  const output = await buildPackage(summary, manifest, options);
  const maxOutput = deps.limits?.maxOutputBytes;
  if (maxOutput !== undefined && output.byteLength > maxOutput) {
    return {
      ok: false,
      kind: "failed",
      retryable: false,
      message: "The summary package exceeds the worker size limit.",
    };
  }

  return {
    ok: true,
    output,
    filenameExt: "zip",
    contentType: "application/zip",
    meta: {
      engine: SUMMARIZE_ENGINE,
      tool: SUMMARIZE_TOOL,
      provider: provider.id,
      model: completion.model,
      // Token counts travel to the job record so the per-page cost of an AI run
      // is measurable after the fact. Absent when the provider did not report.
      ...(completion.usage
        ? {
            usage: {
              inputTokens: completion.usage.inputTokens,
              outputTokens: completion.usage.outputTokens,
              ...(completion.usage.cachedInputTokens !== undefined
                ? { cachedInputTokens: completion.usage.cachedInputTokens }
                : {}),
              ...(completion.usage.cacheWriteInputTokens !== undefined
                ? {
                    cacheWriteInputTokens:
                      completion.usage.cacheWriteInputTokens,
                  }
                : {}),
              // One provider call per job today. Chunked translation makes this N.
              calls: 1,
              model: completion.model,
            },
          }
        : {}),
      length: options.length,
      format: options.format,
      pageCount: extracted.pageCount,
      inputBytes: input.byteLength,
      outputBytes: output.byteLength,
      sourceCharacters: sourceText.length,
      selectedPages: chosen
        ? chosen.reduce((sum, [a, b]) => sum + b - a + 1, 0)
        : null,
      summaryCharacters: summary.length,
      truncated,
      truncationNotice: userTruncationNotice(window) || null,
      window,
    },
  };
}

// ---------------------------------------------------------------------------
// Manifest / package types + serialization
// ---------------------------------------------------------------------------

interface SummaryManifest {
  schema: string;
  tool: string;
  engine: string;
  createdAt: string;
  provider: string;
  model: string;
  options: { length: SummaryLength; format: SummaryFormat; focus?: string };
  source: {
    pageCount: number;
    characters: number;
    truncatedToCharacters: number | null;
    /** The page-named disclosure, or null when the whole document was read. */
    truncationNotice: string | null;
    /**
     * The chosen pages whose text reached the model (`window.pagesSent`), or
     * null for a whole-document run. Additive within `pdfxyz.summary/v1`.
     */
    pagesSent: [number, number][] | null;
    /** "This summary covers pages 3–5 of 40, the pages you chose.", or null. */
    selectionNotice: string | null;
  };
  summary: { characters: number };
  notice: string;
}

/** Render the summary.md with an honest provenance header + the model's summary. */
function renderMarkdown(summary: string, manifest: SummaryManifest): string {
  const lines: string[] = [];
  lines.push("# Summary");
  lines.push("");
  lines.push(
    `> Generated by ${manifest.provider} (${manifest.model}) from the selectable text of the source PDF.`,
  );
  lines.push(
    `> Pages: ${manifest.source.pageCount} · Source characters: ${manifest.source.characters}${manifest.source.truncatedToCharacters !== null ? ` (truncated to ${manifest.source.truncatedToCharacters} for summarization)` : ""}`,
  );
  // Directly under the line above, which then counts the CHOSEN pages'
  // characters beside the document's page count: the two read together.
  if (manifest.source.selectionNotice) {
    lines.push(`>`);
    lines.push(`> **${manifest.source.selectionNotice}**`);
  }
  // A character count is not something a reader can act on; the page sentence
  // is. It goes in the file itself, because the file outlives the panel.
  if (manifest.source.truncationNotice) {
    lines.push(`>`);
    lines.push(`> **${manifest.source.truncationNotice}**`);
  }
  lines.push("");
  lines.push(summary);
  lines.push("");
  lines.push("---");
  lines.push(`_${manifest.notice}_`);
  return lines.join("\n");
}

/** Render a plain-text README describing the package and its honest scope. */
function renderReadme(manifest: SummaryManifest): string {
  const lines: string[] = [];
  lines.push("pdf.xyz — AI Summary Package");
  lines.push("============================");
  lines.push("");
  lines.push(`Generated: ${manifest.createdAt}`);
  lines.push(`Provider: ${manifest.provider}`);
  lines.push(`Model: ${manifest.model}`);
  lines.push(
    `Length: ${manifest.options.length} · Format: ${manifest.options.format}`,
  );
  if (manifest.options.focus) lines.push(`Focus: ${manifest.options.focus}`);
  // The same sentence summary.md and the panel show (one author,
  // `userSelectionNotice`), so the file that outlives both names the pages.
  if (manifest.source.selectionNotice)
    lines.push(`Pages: ${manifest.source.selectionNotice}`);
  lines.push("");
  lines.push("Contents:");
  lines.push(
    "  summary.md    The AI summary (markdown) with a provenance header.",
  );
  // Not "as plain text": set against summary.md's line, that read as "no
  // Markdown here", and summary.txt is the model's text exactly as written
  // (the panel shows it and renders its Markdown). readme-truth.test.ts.
  lines.push(
    "  summary.txt   The AI summary as the model wrote it, without the header (any Markdown marks, such as ** or -, are kept).",
  );
  lines.push(
    "  manifest.json A structured record of the request (provider, model, options, source stats).",
  );
  lines.push("");
  lines.push("HONEST SCOPE:");
  lines.push("  " + manifest.notice);
  return lines.join("\n");
}

/** Package the summary + manifest + README into a real ZIP. */
async function buildPackage(
  summary: string,
  manifest: SummaryManifest,
  _options: SummarizeOptions,
): Promise<Uint8Array> {
  const zip = new JSZip();
  // Entry names from the module the panel reads them back with, so the page
  // that shows the summary and the worker that writes it cannot drift apart.
  zip.file(SUMMARY_PACKAGE_FILES.markdown, renderMarkdown(summary, manifest));
  zip.file(SUMMARY_PACKAGE_FILES.text, summary);
  zip.file("manifest.json", JSON.stringify(manifest, null, 2));
  zip.file("README.txt", renderReadme(manifest));
  return new Uint8Array(await zip.generateAsync({ type: "uint8array" }));
}
