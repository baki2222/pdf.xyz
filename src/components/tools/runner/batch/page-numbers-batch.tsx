"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ListOrdered, TriangleAlert } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { NAME_WRAP } from "@/components/ui/name-wrap";
import { cn } from "@/lib/utils";
import { BatchSkip } from "@/lib/batch";
import {
  nextSequenceNumber,
  PAGE_NUMBER_BATCH_CONTINUES,
  planPageSequence,
  rangeText,
  sequenceNotices,
  type SequenceRow,
} from "@/lib/batch/page-sequence";
import {
  PAGE_NUMBER_BATCH_RESTARTS,
  SETTINGS_BATCH_TOOLS,
} from "@/lib/batch/tools";
import { OPTION_SCHEMAS } from "@/lib/intent/option-memory";
import { getPageRotations, PdfEngineError } from "@/lib/pdf/engine";
import { numeralRangeProblem } from "@/lib/pdf/numerals";
import { keepCarry, numberingCarry } from "@/lib/pdf/page-numbers-carry";
import {
  addPageNumbers,
  BATES_MAX_DIGITS,
  batesFormat,
  DEFAULT_BATES_DIGITS,
  DEFAULT_PAGE_NUMBER_FORMAT,
  FIRST_NUMBER_MAX,
  formatNumeral,
  NUMBER_STYLES,
  numberedOutputName,
  numberingPlan,
  NUMERALS,
  PAGE_NUMBER_BOX_COLOR,
  pageNumberPlanProblem,
  previewPageNumber,
  validatePageNumberFormat,
  type NumberStyle,
  type Numeral,
  type PageNumberOptions,
} from "@/lib/pdf/page-numbers";
import type { StampPosition } from "@/lib/pdf/stamp";
import type { SinglePdfBatch } from "../single-pdf-runner";
import {
  CheckboxField,
  NumberField,
  PositionPicker,
  TextField,
} from "../stamp-controls";
import { errorMessage } from "../runner-kit";
import { PAGE_NUMBER_BOX_HINT } from "../page-number-box-copy";
import { BatchChoice } from "./batch-choice";
import {
  SettingsBatchRunner,
  sortBatchPdfs,
  type BatchAsSet,
  type BatchFileOutput,
  type BatchListRow,
} from "./settings-batch-runner";
import type { OpenedPdf } from "./open-for-batch";
import { usePageCounts } from "./use-page-counts";

/**
 * The batch's formats: the single-file editor's presets, the list option
 * memory keeps (`OPTION_SCHEMAS`), labelled as the editor labels them —
 * {n} as 1 and {total} as N ("Page 1 of N"). A typed template stays in the
 * single-file editor. The Bates style is here since 2026-12-23 (audit
 * page-numbers#4): it always counts on from file to file, and these presets
 * restart in each file unless "Continue from file to file" is ticked.
 */
export const PAGE_NUMBER_BATCH_FORMATS = OPTION_SCHEMAS[
  "page-numbers"
].format.values.map((value) => ({
  value,
  label: value.replace("{n}", "1").replace("{total}", "N"),
}));

/** What a file whose settings number none of its pages is told. */
export const PAGE_NUMBER_BATCH_NONE =
  "No page gets a number with these settings";

/**
 * The options every file of a batch is numbered with. Font size, margin,
 * font and colour are left to the engine's defaults, which are the
 * single-file editor's starting values (`settings-batch-behaviour.dom.test.tsx`
 * draws a number both ways and compares where it lands).
 */
export type PageNumberBatchOptions = Required<
  Pick<
    PageNumberOptions,
    "format" | "position" | "startAt" | "skipCover" | "facing"
  >
> &
  Pick<PageNumberOptions, "background" | "numeral" | "sequenceTotal">;

/** The batch's box behind each number: white and solid, the editor's start. */
export const PAGE_NUMBER_BATCH_BOX = {
  color: PAGE_NUMBER_BOX_COLOR,
  opacity: 1,
} as const;

/** Number one file, its first page counting as `options.startAt`. */
export async function numberOneFile(
  { file, bytes }: OpenedPdf,
  options: PageNumberBatchOptions,
): Promise<BatchFileOutput> {
  const pageCount = (await getPageRotations(bytes)).length;
  const numbered = numberingPlan(pageCount, options).stamps.length;
  if (numbered === 0) throw new BatchSkip(PAGE_NUMBER_BATCH_NONE);
  // A style that cannot write this file's numbers (Roman past 3999, or a
  // First number of 0) is said on its row, in the engine's own words.
  const problem = pageNumberPlanProblem(pageCount, options);
  if (problem) throw new BatchSkip(problem);
  return {
    name: numberedOutputName(file.name),
    bytes: await addPageNumbers(bytes, options),
    detail: `${numbered} page${numbered === 1 ? "" : "s"} numbered`,
  };
}

/**
 * The number styles as radios, each spoken with its name first ("Uppercase
 * Roman, I, II, III"): read aloud, the labels alone differ only in case.
 */
const NUMERAL_OPTIONS = NUMERALS.map((s) => ({
  value: s.value,
  label: (
    <>
      <span className="sr-only">{s.spoken} </span>
      {s.label}
    </>
  ),
}));

/**
 * A token whose value is one file's page count or one set's last number. In
 * a Bates prefix it would change from file to file, or in the next set, so
 * the rows and "the next number" could not say what will be printed.
 */
const CHANGING_TOKEN = /\{(?:total|pages|pagecount)(?::\d+)?\}/i;

/** Said when a file's page count is not the one its numbers were given for. */
export const PAGE_NUMBER_BATCH_CHANGED =
  "This file changed after its pages were counted, so it was not numbered. Add the set again.";

const COUNTING = "Counting the pages of each file first.";

/**
 * Add Page Numbers' batch: one set of settings for every file. A Bates run,
 * and an ordinary one asked to, is ONE sequence across the files
 * (`@/lib/batch/page-sequence`, which holds the rule for a file that cannot
 * be numbered): pages are counted before the run, every row shows the numbers
 * it takes, and the run stamps exactly those.
 */
export function PageNumbersBatch(props: SinglePdfBatch) {
  const [carry] = useState(numberingCarry);
  // Taken once: a later set must not start at the same number again.
  useEffect(() => keepCarry(null), []);
  const [style, setStyle] = useState<NumberStyle>(carry?.style ?? "pages");
  const [prefix, setPrefix] = useState(carry?.prefix ?? "");
  const [digits, setDigits] = useState(carry?.digits ?? DEFAULT_BATES_DIGITS);
  const [continued, setContinued] = useState(carry !== null);
  const [format, setFormat] = useState<string>(
    carry?.format ?? DEFAULT_PAGE_NUMBER_FORMAT,
  );
  const [position, setPosition] = useState<StampPosition>(
    carry?.position ?? "bottom-center",
  );
  const [startAt, setStartAt] = useState(carry?.startAt ?? 1);
  const [skipCover, setSkipCover] = useState(carry?.skipCover ?? false);
  const [facing, setFacing] = useState(carry?.facing ?? false);
  const [boxed, setBoxed] = useState(carry?.boxed ?? false);
  const [numeral, setNumeral] = useState<Numeral>(carry?.numeral ?? "arabic");
  const bates = style === "bates";
  const inSequence = bates || continued;
  // A Bates number goes on every page, in figures: the cover option and the
  // number styles belong to page numbers.
  const cover = !bates && skipCover;
  const written: Numeral = bates ? "arabic" : numeral;
  const template = bates ? batesFormat(prefix, digits) : format;

  const accepted = useMemo(
    () => sortBatchPdfs(props.files).accepted,
    [props.files],
  );
  const counts = usePageCounts(accepted, inSequence);
  const pagesOf = useCallback(
    (file: File) => {
      const count = counts.get(file);
      return count && "pages" in count ? count.pages : null;
    },
    [counts],
  );
  const planFor = useCallback(
    (files: readonly File[]) =>
      planPageSequence(files.map(pagesOf), startAt, cover),
    [pagesOf, startAt, cover],
  );

  const process = useCallback(
    async (opened: OpenedPdf, _signal: AbortSignal, order: readonly File[]) => {
      const options: PageNumberBatchOptions = {
        format: template,
        position,
        startAt,
        skipCover: cover,
        facing,
        ...(written !== "arabic" ? { numeral: written } : {}),
        ...(boxed ? { background: PAGE_NUMBER_BATCH_BOX } : {}),
      };
      if (!inSequence) return numberOneFile(opened, options);
      const count = counts.get(opened.file);
      const plan = planFor(order);
      const span = plan.spans[order.indexOf(opened.file)];
      if (!span)
        throw new PdfEngineError(
          count && "refused" in count
            ? count.refused
            : PAGE_NUMBER_BATCH_CHANGED,
        );
      if ((await getPageRotations(opened.bytes)).length !== span.pages)
        throw new PdfEngineError(PAGE_NUMBER_BATCH_CHANGED);
      const out = await numberOneFile(opened, {
        ...options,
        startAt: span.start,
        sequenceTotal: plan.last,
      });
      return {
        ...out,
        detail: `${out.detail} · ${rangeText(span.first ?? span.end, span.end, labelFor(plan.last))}`,
      };
    },
    // `labelFor` reads only what is listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      template,
      position,
      startAt,
      cover,
      facing,
      boxed,
      written,
      inSequence,
      counts,
      planFor,
    ],
  );

  /** A number as the rows show it: a Bates label whole, else the number. */
  function labelFor(total: number): (n: number) => string {
    return (n) =>
      bates ? previewPageNumber(template, n, total) : formatNumeral(n, written);
  }

  const sequenceOf = (rows: readonly BatchListRow[]) => {
    const plan = planFor(rows.map((row) => row.file));
    return {
      plan,
      label: labelFor(plan.last),
      rows: rows.map((row, i): SequenceRow => ({
        name: row.file.name,
        span: plan.spans[i]!,
        outcome: row.status,
        held: row.signatures > 0,
      })),
    };
  };
  const counting = (rows: readonly BatchListRow[]) =>
    rows.some((row) => !counts.has(row.file));

  const asSet: BatchAsSet | null = inSequence
    ? {
        rowNote: (index, rows) => {
          const row = rows[index];
          if (!row) return null;
          const count = counts.get(row.file);
          if (!count) return { text: "Counting pages…" };
          // A file that failed for this same reason has said it already.
          if ("refused" in count)
            return row.status === "error"
              ? null
              : { text: `${count.refused} It takes no numbers.`, warn: true };
          const { plan, label } = sequenceOf(rows);
          const span = plan.spans[index]!;
          const range = rangeText(span.first ?? span.end, span.end, label);
          if (row.status === "error" || row.status === "canceled")
            return { text: `${range} in no file`, warn: true };
          if (span.first === null)
            return { text: `${range} is counted, not printed` };
          return {
            text: `${range} · ${span.pages} page${span.pages === 1 ? "" : "s"}`,
          };
        },
        blocked: (rows) => {
          if (counting(rows)) return COUNTING;
          const { plan } = sequenceOf(rows);
          if (plan.spans.every((span) => span === null))
            return "None of these files can be numbered.";
          try {
            validatePageNumberFormat(template, written);
          } catch (error) {
            return errorMessage(error);
          }
          const changing = bates && CHANGING_TOKEN.exec(prefix);
          if (changing)
            return `Take ${changing[0]} out of the prefix. Its value changes from file to file or from set to set, so the numbers would not match.`;
          return (
            numeralRangeProblem(startAt, written) ??
            numeralRangeProblem(plan.last, written)
          );
        },
        listNote: (rows) => {
          if (counting(rows)) return null;
          const { label, rows: set } = sequenceOf(rows);
          const notices = sequenceNotices(set, label);
          if (notices.length === 0) return null;
          return (
            <div
              role="status"
              data-sequence-notice=""
              className="border-warn/40 bg-warn/10 text-warn rounded-panel flex items-start gap-2 border px-4 py-3 text-sm"
            >
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span className={cn("flex flex-col gap-1", NAME_WRAP)}>
                {notices.map((notice) => (
                  <span key={notice}>{notice}</span>
                ))}
              </span>
            </div>
          );
        },
        afterRun: (rows) => {
          const { label, rows: set } = sequenceOf(rows);
          const next = nextSequenceNumber(set);
          if (next === null) return null;
          return (
            <div className="border-line bg-wash rounded-panel flex flex-wrap items-center justify-between gap-3 border px-4 py-3">
              <p className={cn("text-muted text-sm", NAME_WRAP)}>
                The next number in this sequence is{" "}
                <span className="text-fg font-semibold">{label(next)}</span>.
              </p>
              <button
                type="button"
                onClick={() => {
                  carryOn(next);
                  props.onReset();
                }}
                className={buttonVariants({
                  variant: "outline",
                  size: "sm",
                  className: "min-h-11 sm:min-h-0",
                })}
              >
                <ListOrdered className="size-4" aria-hidden />
                Number more files
              </button>
            </div>
          );
        },
      }
    : null;

  function carryOn(from: number) {
    keepCarry({
      style,
      prefix,
      digits,
      format,
      numeral,
      facing,
      skipCover: cover,
      boxed,
      position,
      startAt: from,
    });
  }
  // Remove left one file: the editor it opens in keeps a sequence's
  // settings, or those carried on from the last run.
  const onSingle = (file: File) => {
    if (inSequence || carry) carryOn(startAt);
    props.onSingle(file);
  };
  return (
    <SettingsBatchRunner
      {...props}
      onSingle={onSingle}
      toolName="Add Page Numbers"
      verb="Number"
      runningLabel="Numbering…"
      zipName={SETTINGS_BATCH_TOOLS["page-numbers"].zipName}
      appliesNote={
        inSequence ? PAGE_NUMBER_BATCH_CONTINUES : PAGE_NUMBER_BATCH_RESTARTS
      }
      asSet={asSet}
      process={process}
      settings={
        <>
          {carry && startAt === carry.startAt && (
            <p className="text-muted text-sm">
              Carrying on from your last run: First number is {carry.startAt}.
            </p>
          )}
          <BatchChoice
            label="Numbering style"
            value={style}
            onChange={setStyle}
            options={NUMBER_STYLES}
          />
          {bates ? (
            <div className="grid max-w-md grid-cols-2 gap-3">
              <TextField
                label="Prefix"
                value={prefix}
                onChange={setPrefix}
                placeholder="ACME-"
              />
              <NumberField
                label="Digits"
                value={digits}
                min={1}
                max={BATES_MAX_DIGITS}
                onChange={setDigits}
              />
            </div>
          ) : (
            <>
              <BatchChoice
                label="Number format preset"
                value={format}
                onChange={setFormat}
                options={PAGE_NUMBER_BATCH_FORMATS}
              />
              <BatchChoice
                label="Number style"
                value={numeral}
                onChange={setNumeral}
                options={NUMERAL_OPTIONS}
              />
              <CheckboxField
                label="Continue from file to file"
                checked={continued}
                onChange={setContinued}
                hint="One count across the set. Left off, every file starts at First number."
              />
            </>
          )}
          <div className="flex flex-wrap items-start gap-6">
            <PositionPicker value={position} onChange={setPosition} />
            <div className="flex min-w-52 flex-1 flex-col gap-3">
              <div className="max-w-52">
                <NumberField
                  label="First number"
                  value={startAt}
                  min={0}
                  max={FIRST_NUMBER_MAX}
                  onChange={setStartAt}
                />
              </div>
              {!bates && (
                <CheckboxField
                  label="Leave the cover unnumbered"
                  checked={skipCover}
                  onChange={setSkipCover}
                  hint="Each file's page 1 is counted but gets no number."
                />
              )}
              <CheckboxField
                label="Facing pages"
                checked={facing}
                onChange={setFacing}
                hint="Swaps left and right on even pages, for printing as a book."
              />
              <CheckboxField
                label="Box behind the number"
                checked={boxed}
                onChange={setBoxed}
                hint={`White. ${PAGE_NUMBER_BOX_HINT}`}
              />
            </div>
          </div>
        </>
      }
    />
  );
}
