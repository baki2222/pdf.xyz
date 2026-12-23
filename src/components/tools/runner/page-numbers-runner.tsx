"use client";

import dynamic from "next/dynamic";
import { RunReason } from "@/components/tools/runner/run-reason";
import { useEffect, useMemo, useState } from "react";
import { Download, ListOrdered } from "lucide-react";
import {
  addPageNumbers,
  BATES_MAX_DIGITS,
  batesFormat,
  DEFAULT_BATES_DIGITS,
  DEFAULT_PAGE_NUMBER_FORMAT,
  FIRST_NUMBER_MAX,
  numberedOutputName,
  numberingPlan,
  NUMBER_STYLES,
  NUMERALS,
  PAGE_NUMBER_BOX_COLOR,
  PAGE_NUMBER_MARGINS,
  pageNumberPageIndices,
  pageNumberPlanProblem,
  previewPageNumber,
  type Numeral,
  type NumberStyle,
  type PageNumberMargin,
  type PageNumberOptions,
} from "@/lib/pdf/page-numbers";
import { keepCarry, numberingCarry } from "@/lib/pdf/page-numbers-carry";
import {
  hexToRgb,
  INK,
  rgbToHex,
  STAMP_FONT_FAMILIES,
  STAMP_FONT_LABELS,
  type StampFontFamily,
  type StampPosition,
} from "@/lib/pdf/stamp";
import { downloadBytes } from "@/lib/pdf/browser";
import { buttonVariants } from "@/components/ui/button";
import {
  OPTION_SCHEMAS,
  recallOptions,
  rememberOptions,
} from "@/lib/intent/option-memory";
import { formatBytes } from "@/lib/utils";
import {
  ErrorNote,
  ResultPanel,
  RunButton,
  RunnerSection,
  errorMessage,
  outputFile,
  useAsyncRun,
} from "./runner-kit";
import { RunBar } from "./run-bar";
import {
  FileHeader,
  SinglePdfRunner,
  type SinglePdfBatch,
} from "./single-pdf-runner";
import {
  CheckboxField,
  ColorField,
  MoreOptions,
  NumberField,
  POSITION_LABELS,
  PositionPicker,
  PrivacyLine,
  RangeField,
  SegmentedControl,
  TextField,
} from "./stamp-controls";
import type { LoadedPdf } from "./use-single-pdf";
import { PAGE_NUMBER_BOX_HINT } from "./page-number-box-copy";
import { lazyPart } from "../lazy-part";

/**
 * The offered presets. Exported so the tool page's stated facts can be pinned
 * to them: the facts entry claimed "Three numbering formats" while this list
 * held four and a free-form field sat beside it, and nothing connected the two.
 */
export const FORMAT_PRESETS: { value: string; label: string }[] = [
  { value: "Page {n} of {total}", label: "Page 1 of N" },
  { value: "{n} / {total}", label: "1 / N" },
  { value: "{n}", label: "1" },
  { value: "- {n} -", label: "- 1 -" },
];

/** The margin presets as the runner labels them, smallest first. */
const MARGIN_LABELS: Record<PageNumberMargin, string> = {
  small: "Small",
  medium: "Medium",
  large: "Large",
};

/** Where the number sits until someone picks another cell. */
const DEFAULT_POSITION: StampPosition = "bottom-center";

/** The default ink as a colour-input value; any other value is a choice. */
const DEFAULT_INK_HEX = rgbToHex(INK);

/** The box's starting fill (white) as a colour-input value. */
const DEFAULT_BOX_HEX = rgbToHex(PAGE_NUMBER_BOX_COLOR);

/**
 * Two or more PDFs: the batch (batch plan P1), its own chunk, fetched only
 * when they arrive — never with a visit to this page.
 */
const PageNumbersBatch = dynamic(
  lazyPart(() =>
    import("./batch/page-numbers-batch").then((m) => m.PageNumbersBatch),
  ),
  {
    loading: () => (
      <div
        aria-hidden
        className="border-line bg-wash rounded-panel h-40 w-full border"
      />
    ),
  },
);
const batch = (props: SinglePdfBatch) => <PageNumbersBatch {...props} />;

/**
 * The page preview (audit page-numbers#7): its own chunk, fetched with the
 * editor once a file is open. While it loads, the same room is kept: two
 * square frames of 320 px at most and their captions' room (four 19.5 px
 * lines), the figures `page-stamp-preview.tsx` draws (copied here, not
 * imported, so this chunk does not carry the frame module).
 */
const PageNumbersPreview = dynamic(
  lazyPart(() =>
    import("./page-numbers-preview").then((m) => m.PageNumbersPreview),
  ),
  {
    loading: () => (
      <div aria-hidden className="grid grid-cols-2 gap-3">
        {[0, 1].map((i) => (
          <div key={i} className="flex flex-col items-center gap-2">
            <div
              className="w-full"
              style={{ aspectRatio: "1 / 1", maxWidth: 320 }}
            />
            <div style={{ minHeight: 4 * 19.5 }} />
          </div>
        ))}
      </div>
    ),
  },
);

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

export function PageNumbersRunner() {
  return (
    <SinglePdfRunner
      hint="One or more PDFs · numbers stamped locally in your browser"
      batch={batch}
      handoffSlug="page-numbers"
      toolName="Add Page Numbers"
    >
      {(pdf, reset) => <PageNumbersEditor pdf={pdf} onReset={reset} />}
    </SinglePdfRunner>
  );
}

export function PageNumbersEditor({
  pdf,
  onReset,
}: {
  pdf: LoadedPdf;
  onReset: () => void;
}) {
  // The last preset and position chosen here (option memory). A custom
  // format is typed text and is never kept; Start on page and First number
  // belong to one document and are never kept either.
  const [kept] = useState(() => recallOptions("page-numbers"));
  // "Number more files" under a finished batch: its sequence goes on
  // here when the next file comes alone.
  const [carry] = useState(numberingCarry);
  useEffect(() => keepCarry(null), []);
  const [format, setFormat] = useState<string>(
    carry?.format ?? kept.format ?? DEFAULT_PAGE_NUMBER_FORMAT,
  );
  const [position, setPosition] = useState<StampPosition>(
    carry?.position ?? kept.position ?? DEFAULT_POSITION,
  );
  const [startPage, setStartPage] = useState(1);
  const [startAt, setStartAt] = useState(carry?.startAt ?? 1);
  const [fontSize, setFontSize] = useState(11);
  const [margin, setMargin] = useState<PageNumberMargin>("medium");
  // Open when a setting inside it was carried on, so it is not out of sight.
  const [moreOpen, setMoreOpen] = useState(
    Boolean(carry?.facing || carry?.skipCover),
  );
  const [skipCover, setSkipCover] = useState(carry?.skipCover ?? false);
  const [skipLast, setSkipLast] = useState(0);
  const [facing, setFacing] = useState(carry?.facing ?? false);
  const [font, setFont] = useState<StampFontFamily>("helvetica");
  const [bold, setBold] = useState(false);
  const [italic, setItalic] = useState(false);
  const [inkHex, setInkHex] = useState(DEFAULT_INK_HEX);
  const [style, setStyle] = useState<NumberStyle>(carry?.style ?? "pages");
  const [batesPrefix, setBatesPrefix] = useState(carry?.prefix ?? "");
  const [batesDigits, setBatesDigits] = useState(
    carry?.digits ?? DEFAULT_BATES_DIGITS,
  );
  const [boxed, setBoxed] = useState(carry?.boxed ?? false);
  const [boxHex, setBoxHex] = useState(DEFAULT_BOX_HEX);
  const [boxOpacity, setBoxOpacity] = useState(100);
  const [numeral, setNumeral] = useState<Numeral>(carry?.numeral ?? "arabic");
  const [frontOn, setFrontOn] = useState(false);
  const [frontPages, setFrontPages] = useState(3);
  const [frontNumeral, setFrontNumeral] = useState<Numeral>("roman");
  // Which pages get a number (audit page-numbers#5): all, or a typed list.
  const [pageMode, setPageMode] = useState<"all" | "some">("all");
  const [pageList, setPageList] = useState("");
  const { busy, error, result, run, reset } = useAsyncRun<Uint8Array>();

  // What came back from the last visit and is still in use — said on screen,
  // with a way back to the defaults the tool page describes.
  const carried = [
    carry &&
      startAt > 1 &&
      startAt === carry.startAt &&
      `First number ${startAt}`,
    kept.position && kept.position !== DEFAULT_POSITION
      ? position === kept.position && POSITION_LABELS[position]
      : null,
    kept.format && kept.format !== DEFAULT_PAGE_NUMBER_FORMAT
      ? style === "pages" &&
        format === kept.format &&
        FORMAT_PRESETS.find((p) => p.value === format)?.label
      : null,
  ].filter((label): label is string => Boolean(label));
  const useDefaults = () => {
    setPosition(DEFAULT_POSITION);
    setFormat(DEFAULT_PAGE_NUMBER_FORMAT);
    if (carry) {
      setStyle("pages");
      setStartAt(1);
      setNumeral("arabic");
      setFacing(false);
      setSkipCover(false);
      setBoxed(false);
    }
  };

  // The template actually drawn: the typed or preset one, or the Bates
  // style's prefix + padded number.
  const template =
    style === "bates" ? batesFormat(batesPrefix, batesDigits) : format;
  // Number styles belong to the Page numbers style; a Bates number is always
  // figures. Front matter is its own run before First number.
  const mainNumeral: Numeral = style === "pages" ? numeral : "arabic";
  const frontCount = style === "pages" && frontOn ? frontPages : 0;
  const numbering = useMemo(
    () => ({
      ...(mainNumeral !== "arabic" ? { numeral: mainNumeral } : {}),
      ...(frontCount > 0
        ? { frontMatter: { pages: frontCount, numeral: frontNumeral } }
        : {}),
    }),
    [mainNumeral, frontCount, frontNumeral],
  );
  // The typed list, read by the engine's own parser; a mistake is said under
  // the field, in its words, and holds the run.
  const listed = pageMode === "some" ? pageList : "";
  const listProblem = useMemo(() => {
    if (pageMode === "some" && pageList.trim() === "")
      return "Type which pages get a number, for example 3-10, 14.";
    try {
      pageNumberPageIndices(listed, pdf.pageCount);
      return null;
    } catch (err) {
      return errorMessage(err);
    }
  }, [pageMode, pageList, listed, pdf.pageCount]);
  const listedPages = useMemo(() => {
    try {
      return pageNumberPageIndices(listed, pdf.pageCount);
    } catch {
      return [];
    }
  }, [listed, pdf.pageCount]);
  // Said before the run, in the engine's own words, rather than after it:
  // the format, then any number a chosen style cannot write.
  const formatProblem = useMemo(() => {
    try {
      return pageNumberPlanProblem(pdf.pageCount, {
        format: template || DEFAULT_PAGE_NUMBER_FORMAT,
        startPage,
        startAt,
        skipCover,
        skipLast,
        ...numbering,
      });
    } catch (err) {
      return errorMessage(err);
    }
  }, [
    template,
    pdf.pageCount,
    startPage,
    startAt,
    skipCover,
    skipLast,
    numbering,
  ]);

  // The engine's own arithmetic, so the preview and the summary cannot
  // disagree with what is drawn.
  const plan = useMemo(
    () =>
      numberingPlan(pdf.pageCount, {
        startPage,
        startAt,
        skipCover,
        skipLast,
        frontMatter: frontCount,
        ...(listedPages ? { pages: listedPages } : {}),
      }),
    [
      pdf.pageCount,
      startPage,
      startAt,
      skipCover,
      skipLast,
      frontCount,
      listedPages,
    ],
  );
  const numberedCount = plan.stamps.length;
  const preview = useMemo(() => {
    const first = plan.stamps[0];
    if (!first) return "";
    return previewPageNumber(
      template || DEFAULT_PAGE_NUMBER_FORMAT,
      first.n,
      first.front ? plan.frontTotal : plan.total,
      first.front ? frontNumeral : mainNumeral,
      pdf.pageCount,
    );
  }, [template, plan, frontNumeral, mainNumeral, pdf.pageCount]);

  // What the run is handed, and what the page preview plans from: one
  // object, so the two cannot be told different things.
  const runOptions: PageNumberOptions = {
    format: template,
    position,
    startPage,
    startAt,
    fontSize,
    margin: PAGE_NUMBER_MARGINS[margin],
    skipCover,
    skipLast,
    facing,
    font,
    // Regular is passed as nothing, so an untouched run is as before.
    ...(bold ? { weight: "bold" as const } : {}),
    ...(italic ? { italic } : {}),
    ...numbering,
    ...(listed.trim() ? { pageList: listed } : {}),
    // The default ink is passed as nothing at all, so an untouched run
    // draws exactly the colour it always did.
    ...(inkHex !== DEFAULT_INK_HEX && hexToRgb(inkHex)
      ? { color: hexToRgb(inkHex)! }
      : {}),
    ...(boxed
      ? {
          background: {
            color: hexToRgb(boxHex) ?? PAGE_NUMBER_BOX_COLOR,
            opacity: boxOpacity / 100,
          },
        }
      : {}),
  };

  const onRun = () => {
    // A preset is kept; anything typed is not (a Bates prefix is typed).
    const preset =
      style === "pages"
        ? OPTION_SCHEMAS["page-numbers"].format.values.find(
            (value) => value === format,
          )
        : undefined;
    rememberOptions("page-numbers", {
      position,
      ...(preset ? { format: preset } : {}),
    });
    return run(() => addPageNumbers(pdf.bytes, runOptions));
  };

  if (result) {
    // A Bates run says where it ended, which numbers inside its range a
    // page list left out, and what the next file starts at.
    const bates = (n: number) =>
      previewPageNumber(template, n, plan.total, "arabic", pdf.pageCount);
    const range = (from: number, to: number) =>
      from === to ? bates(from) : `${bates(from)} to ${bates(to)}`;
    const first = plan.stamps[0]!.n;
    const missing = plan.total - first + 1 - numberedCount;
    const gaps = plan.stamps.flatMap(({ n }, i) => {
      const after = plan.stamps[i - 1]?.n ?? n;
      return n - after > 1 ? [[after + 1, n - 1] as const] : [];
    });
    const left =
      gaps.length === 0
        ? ""
        : gaps.length === 1
          ? ` (${range(...gaps[0]!)} ${missing === 1 ? "is" : "are"} on no page)`
          : ` (${missing} numbers between them are on no page)`;
    const span =
      style === "bates"
        ? `${range(first, plan.total)}${left}, next ${bates(plan.total + 1)} · `
        : "";
    return (
      <ResultPanel
        title="Page numbers added"
        summary={
          <span className="wrap-anywhere">
            {`${numberedCount} page${numberedCount === 1 ? "" : "s"} numbered · ${span}${formatBytes(result.byteLength)}`}
          </span>
        }
        onReset={onReset}
        output={outputFile(result, numberedOutputName(pdf.file.name))}
        onAdjust={reset}
        expectedPages={pdf.pageCount}
      >
        <button
          type="button"
          onClick={() =>
            downloadBytes(result, numberedOutputName(pdf.file.name))
          }
          className={buttonVariants({ variant: "primary", size: "lg" })}
        >
          <Download className="size-4" aria-hidden />
          Download numbered PDF
        </button>
      </ResultPanel>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <FileHeader pdf={pdf} />

      {carried.length > 0 && (
        <p
          role="status"
          className="border-line bg-wash text-muted rounded-panel flex flex-wrap items-center gap-x-3 gap-y-1 border px-4 py-3 text-sm"
        >
          <span>Using your last settings: {carried.join(" · ")}.</span>
          <button
            type="button"
            onClick={useDefaults}
            className="text-fg underline underline-offset-2"
          >
            Use defaults
          </button>
        </p>
      )}

      <RunnerSection
        title="Format"
        aside={
          <span className="border-line bg-wash text-muted rounded-tag border px-2.5 py-1 text-xs wrap-anywhere">
            Preview: <span className="text-accent">{preview || "—"}</span>
          </span>
        }
      >
        <div className="flex flex-col gap-3">
          <SegmentedControl
            label="Numbering style"
            value={style}
            options={[...NUMBER_STYLES]}
            onChange={setStyle}
          />
          {style === "pages" ? (
            <>
              <SegmentedControl
                label="Number style"
                value={numeral}
                options={NUMERAL_OPTIONS}
                onChange={setNumeral}
              />
              <SegmentedControl
                label="Number format preset"
                value={
                  FORMAT_PRESETS.some((p) => p.value === format) ? format : ""
                }
                options={[
                  ...FORMAT_PRESETS,
                  ...(FORMAT_PRESETS.some((p) => p.value === format)
                    ? []
                    : [{ value: "", label: "Custom" }]),
                ]}
                onChange={(value) => value && setFormat(value)}
              />
              <TextField
                label="Custom format ({n} = page, {total} = last number, {pagecount} = pages in the file, {n:6} = 000001)"
                value={format}
                onChange={setFormat}
                placeholder={DEFAULT_PAGE_NUMBER_FORMAT}
              />
            </>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3">
                <TextField
                  label="Prefix"
                  value={batesPrefix}
                  onChange={setBatesPrefix}
                  placeholder="ACME-"
                />
                <NumberField
                  label="Digits"
                  value={batesDigits}
                  min={1}
                  max={BATES_MAX_DIGITS}
                  onChange={setBatesDigits}
                />
              </div>
              <p className="text-muted text-xs">
                Every page gets the prefix and a number padded with zeros to
                that many digits. It counts up from First number, under
                Placement, so a new batch can carry on from the last one.
              </p>
            </>
          )}
          {formatProblem && <ErrorNote message={formatProblem} />}
        </div>
      </RunnerSection>

      <RunnerSection title="Placement">
        <div className="flex flex-wrap items-start gap-6">
          <PositionPicker value={position} onChange={setPosition} />
          <div className="flex min-w-52 flex-1 flex-col gap-4">
            <div className="grid grid-cols-2 gap-3">
              <NumberField
                label="Start on page"
                value={startPage}
                min={1}
                max={Math.max(1, pdf.pageCount)}
                onChange={setStartPage}
              />
              <NumberField
                label="First number"
                value={startAt}
                min={0}
                max={FIRST_NUMBER_MAX}
                onChange={setStartAt}
              />
            </div>
            <RangeField
              label="Font size"
              value={fontSize}
              min={7}
              max={28}
              onChange={setFontSize}
              format={(v) => `${v} pt`}
            />
            <div className="flex flex-col gap-2">
              <span className="text-muted text-xs font-medium">Margin</span>
              <SegmentedControl
                label="Margin from the page edge"
                value={margin}
                onChange={setMargin}
                options={(
                  Object.keys(PAGE_NUMBER_MARGINS) as PageNumberMargin[]
                ).map((key) => ({ value: key, label: MARGIN_LABELS[key] }))}
              />
            </div>
            <CheckboxField
              label="Box behind the number"
              checked={boxed}
              onChange={setBoxed}
              hint={PAGE_NUMBER_BOX_HINT}
            />
            {boxed && (
              <div className="flex flex-col gap-3">
                <ColorField
                  label="Box color"
                  value={boxHex}
                  onChange={setBoxHex}
                />
                <RangeField
                  label="Box opacity"
                  value={boxOpacity}
                  min={10}
                  max={100}
                  step={5}
                  onChange={setBoxOpacity}
                  format={(v) => `${v}%`}
                />
              </div>
            )}
          </div>
        </div>
      </RunnerSection>

      <RunnerSection title="Page preview">
        <PageNumbersPreview
          bytes={pdf.bytes}
          pageCount={pdf.pageCount}
          options={runOptions}
          colorHex={inkHex}
        />
      </RunnerSection>

      <MoreOptions
        label="Pages, font and color"
        open={moreOpen}
        onToggle={setMoreOpen}
      >
        <div className="flex flex-col gap-3">
          <span className="text-muted text-xs font-medium">Pages</span>
          <SegmentedControl
            label="Pages to number"
            value={pageMode}
            onChange={setPageMode}
            options={[
              { value: "all", label: "All pages" },
              { value: "some", label: "Selected pages" },
            ]}
          />
          {pageMode === "some" && (
            <>
              <TextField
                label={`Pages to number (1–${pdf.pageCount}), e.g. 3-10, 14`}
                value={pageList}
                onChange={setPageList}
                placeholder="3-10, 14"
              />
              <p className="text-muted text-xs">
                Only these pages get a number; the others are counted but left
                blank, so a listed page shows the number it would have had. Use{" "}
                {"{pagecount}"} in the format for the number of pages in the
                file.
              </p>
              {listProblem && <ErrorNote message={listProblem} />}
            </>
          )}
          <CheckboxField
            label="Leave the cover unnumbered"
            checked={skipCover}
            onChange={setSkipCover}
            hint="Page 1 is counted but gets no number, so page 2 shows the next one."
          />
          <CheckboxField
            label="Facing pages"
            checked={facing}
            onChange={setFacing}
            hint="Swaps left and right on even pages, for printing as a book."
          />
          {style === "pages" && (
            <CheckboxField
              label="Number the front matter in its own style"
              checked={frontOn}
              onChange={setFrontOn}
              hint="The first pages of the file count i, ii, iii (or the style you pick), and the main numbers start at First number on the page after them."
            />
          )}
          {style === "pages" && frontOn && (
            <div className="flex flex-col gap-3">
              <div className="max-w-52">
                <NumberField
                  label="Front matter pages"
                  value={frontPages}
                  min={1}
                  max={Math.max(1, pdf.pageCount)}
                  onChange={setFrontPages}
                />
              </div>
              <SegmentedControl
                label="Front matter style"
                value={frontNumeral}
                options={NUMERAL_OPTIONS}
                onChange={setFrontNumeral}
              />
            </div>
          )}
          <div className="max-w-52">
            <NumberField
              label="Skip last pages"
              value={skipLast}
              min={0}
              max={Math.max(0, pdf.pageCount - 1)}
              onChange={setSkipLast}
            />
          </div>
        </div>
        <div className="flex flex-col gap-2">
          <span className="text-muted text-xs font-medium">Font</span>
          <SegmentedControl
            label="Page number font"
            value={font}
            onChange={setFont}
            options={STAMP_FONT_FAMILIES.map((family) => ({
              value: family,
              label: STAMP_FONT_LABELS[family],
            }))}
          />
          <CheckboxField label="Bold" checked={bold} onChange={setBold} />
          <CheckboxField label="Italic" checked={italic} onChange={setItalic} />
        </div>
        <ColorField label="Color" value={inkHex} onChange={setInkHex} />
      </MoreOptions>

      <PrivacyLine>
        Numbers are drawn on your device — the PDF never leaves your browser.
      </PrivacyLine>

      {error && <ErrorNote message={error} />}

      <RunBar>
        <div className="flex justify-end">
          <RunReason
            reason={
              listProblem
                ? "Fix the list of pages to number first."
                : numberedCount === 0
                  ? "No page gets a number with these settings."
                  : formatProblem
                    ? "Fix the number format above first."
                    : null
            }
          >
            {(describedBy) => (
              <RunButton
                onClick={onRun}
                busy={busy}
                describedBy={describedBy}
                disabled={
                  numberedCount === 0 ||
                  formatProblem !== null ||
                  listProblem !== null
                }
                busyLabel="Numbering…"
              >
                <ListOrdered className="size-4" aria-hidden />
                Add page numbers
              </RunButton>
            )}
          </RunReason>
        </div>
      </RunBar>
    </div>
  );
}

export default PageNumbersRunner;
