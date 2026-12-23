"use client";

import dynamic from "next/dynamic";
import { RunReason } from "@/components/tools/runner/run-reason";
import { useEffect, useId, useState, type ReactNode } from "react";
import { regionalChoice, useRegionalPaper } from "../use-regional-paper";
import { Download, Scaling } from "lucide-react";
import {
  MAX_RESIZE_SIDE_PT,
  MIN_RESIZE_SIDE_PT,
  RESIZE_MODES,
  RESIZE_ORIENTATIONS,
  RESIZE_SIZES,
  resizeMarginsProblem,
  resizeOutputName,
  resizePdf,
  type ResizeMargins,
  type ResizeMode,
  type ResizeOrientation,
  type ResizeResult,
  type ResizeSizeId,
} from "@/lib/pdf/resize";
import {
  LENGTH_UNITS,
  fromPoints,
  toPoints,
  type LengthUnit,
} from "@/lib/pdf/length-units";
import { parsePageList } from "@/lib/pdf/ranges";
import { downloadBytes } from "@/lib/pdf/browser";
import { buttonVariants } from "@/components/ui/button";
import { formatBytes } from "@/lib/utils";
import {
  ChipButton,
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
import { PrivacyLine, SegmentedControl, TextField } from "./stamp-controls";
import type { LoadedPdf } from "./use-single-pdf";
import { LazyPagePicker } from "./page-picker-lazy";
import { pageListText, pagesInText } from "./page-picker-text";
import { pageSizeCaption } from "./resize-page-sizes";
import { lazyPart } from "../lazy-part";

/** The run button's label — exported so the page's steps quote it. */
export const RESIZE_RUN_LABEL = "Resize PDF";

/** The custom size's chip label. */
export const CUSTOM_SIZE_LABEL = "Custom";

/**
 * Two or more PDFs: the batch (audit platform#1, 2026-11-22), its own chunk,
 * fetched only when they arrive — never with a visit to this page.
 */
const ResizeBatch = dynamic(
  lazyPart(() => import("./batch/resize-batch").then((m) => m.ResizeBatch)),
  {
    loading: () => (
      <div
        aria-hidden
        className="border-line bg-wash rounded-panel h-40 w-full border"
      />
    ),
  },
);
const batch = (props: SinglePdfBatch) => <ResizeBatch {...props} />;

/**
 * The output preview (audit resize-pdf#6): its own chunk, fetched with the
 * editor, so a visit that never brings a file never downloads it.
 */
const ResizePreview = dynamic(
  lazyPart(() => import("./resize-preview").then((m) => m.ResizePreview)),
  {
    // Nothing while it loads: PreviewRoom below keeps its room.
    loading: () => null,
  },
);

/**
 * The room the lazy page preview takes, kept from the moment the editor
 * opens, so the preview's arrival moves nothing below it: the square its
 * sheet is fitted into and its caption's room (`stamp-preview-frame.tsx`).
 * Copied here, not imported: a module shared by the three editors re-cut
 * their first-load chunks. `e2e/page-stamp-preview.spec.ts` ("the
 * preview's arrival moves nothing below it") holds the copies equal.
 */
function PreviewRoom({
  pages,
  children,
}: {
  pages: number;
  children: ReactNode;
}) {
  return (
    <div className="grid">
      <div
        aria-hidden
        className="flex flex-col items-center gap-2"
        style={{ gridArea: "1 / 1", visibility: "hidden" }}
      >
        <div
          className="w-full"
          style={{ aspectRatio: "1 / 1", maxWidth: 320 }}
        />
        <div style={{ minHeight: pages > 1 ? 4 * 19.5 + 74 : 4 * 19.5 }} />
      </div>
      <div style={{ gridArea: "1 / 1", minWidth: 0 }}>{children}</div>
    </div>
  );
}

export function ResizeRunner() {
  return (
    <SinglePdfRunner
      hint="One or more PDFs · pages resized locally in your browser"
      batch={batch}
      handoffSlug="resize-pdf"
      toolName="Resize PDF"
    >
      {(pdf, reset) => <ResizeEditor pdf={pdf} onReset={reset} />}
    </SinglePdfRunner>
  );
}

const A4 = RESIZE_SIZES[0]!.size;

/** Where a margin starts: half an inch, a common print-safe border. */
const DEFAULT_MARGIN_PT = 36;

/** The margin choices, as the buttons label them. */
export const MARGIN_MODES = [
  { value: "none", label: "No margin" },
  { value: "all", label: "Same on all sides" },
  { value: "sides", label: "Per side" },
] as const;
type MarginMode = (typeof MARGIN_MODES)[number]["value"];

const SIDES = [
  { key: "top", label: "Top" },
  { key: "right", label: "Right" },
  { key: "bottom", label: "Bottom" },
  { key: "left", label: "Left" },
] as const;

export function ResizeEditor({
  pdf,
  onReset,
}: {
  pdf: LoadedPdf;
  onReset: () => void;
}) {
  // The target starts on the browser region's paper (A4, or Letter in a
  // Letter country) until a size is pressed (audit backlog #5).
  const regional = useRegionalPaper();
  const [chosenSize, setSizeId] = useState<ResizeSizeId | null>(null);
  const sizeId: ResizeSizeId =
    chosenSize ?? regionalChoice(RESIZE_SIZES, regional);
  const [unit, setUnit] = useState<LengthUnit>("mm");
  // The custom size, in points, so changing the unit never changes it.
  // Pressing Custom copies the size in effect into it.
  const [custom, setCustom] = useState({ width: A4.width, height: A4.height });
  const [orientation, setOrientation] = useState<ResizeOrientation>("match");
  const [mode, setMode] = useState<ResizeMode>("fit");
  const [scope, setScope] = useState<"all" | "range">("all");
  const [rangeInput, setRangeInput] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  // Room kept clear at the new page's edges (audit resize-pdf#4).
  const [marginMode, setMarginMode] = useState<MarginMode>("none");
  const [marginAll, setMarginAll] = useState(DEFAULT_MARGIN_PT);
  const [sides, setSides] = useState<ResizeMargins>({
    top: DEFAULT_MARGIN_PT,
    right: DEFAULT_MARGIN_PT,
    bottom: DEFAULT_MARGIN_PT,
    left: DEFAULT_MARGIN_PT,
  });
  const { busy, error, result, run, reset } = useAsyncRun<ResizeResult>();
  // Each page's displayed size, for the picker's labels (audit resize-pdf#6);
  // read once the list is first shown. Cosmetic: a failed read shows none.
  const [pageSizes, setPageSizes] = useState<
    { width: number; height: number }[] | null
  >(null);
  useEffect(() => {
    if (scope !== "range" || pageSizes) return;
    let alive = true;
    import("@/lib/pdf/crop")
      .then(({ getPageSizes }) => getPageSizes(pdf.bytes))
      .then((read) => alive && setPageSizes(read))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [scope, pageSizes, pdf.bytes]);

  const target =
    sizeId === "custom"
      ? custom
      : RESIZE_SIZES.find((s) => s.id === sizeId)!.size;

  const margins: ResizeMargins | undefined =
    marginMode === "none"
      ? undefined
      : marginMode === "all"
        ? {
            top: marginAll,
            right: marginAll,
            bottom: marginAll,
            left: marginAll,
          }
        : sides;
  // Checked on the target both ways round, since Orientation may turn it;
  // the engine checks each page again as it is laid out.
  const marginProblem =
    resizeMarginsProblem(margins, target) ??
    resizeMarginsProblem(margins, {
      width: target.height,
      height: target.width,
    });

  const onRun = () => {
    if (marginProblem) return;
    let pages: number[] | undefined;
    if (scope === "range") {
      try {
        pages = parsePageList(rangeInput, pdf.pageCount);
      } catch (err) {
        setFormError(errorMessage(err));
        return;
      }
    }
    setFormError(null);
    void run(() =>
      resizePdf(pdf.bytes, {
        width: target.width,
        height: target.height,
        orientation,
        mode,
        pages,
        ...(margins ? { margins } : {}),
      }),
    );
  };

  if (result) {
    const name = resizeOutputName(pdf.file.name);
    const all = result.resizedPages === result.pageCount;
    return (
      <ResultPanel
        title="PDF resized"
        summary={`${all ? "All" : `${result.resizedPages} of`} ${result.pageCount} page${result.pageCount === 1 ? "" : "s"} resized · ${formatBytes(result.bytes.byteLength)}`}
        onReset={onReset}
        output={outputFile(result.bytes, name)}
        onAdjust={reset}
        expectedPages={pdf.pageCount}
      >
        <button
          type="button"
          onClick={() => downloadBytes(result.bytes, name)}
          className={buttonVariants({ variant: "primary", size: "lg" })}
        >
          <Download className="size-4" aria-hidden />
          Download resized PDF
        </button>
      </ResultPanel>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <FileHeader pdf={pdf} />

      <RunnerSection title="New page size">
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap gap-2">
            {RESIZE_SIZES.map((size) => (
              <ChipButton
                key={size.id}
                onClick={() => setSizeId(size.id)}
                disabled={busy}
                active={size.id === sizeId}
                title={`${fromPoints(size.size.width, "mm")} × ${fromPoints(size.size.height, "mm")} mm`}
              >
                {size.label}
              </ChipButton>
            ))}
            <ChipButton
              onClick={() => {
                // Custom opens on the size in effect, so a Letter browser
                // sees Letter here rather than A4 (review 2026-11-17).
                if (sizeId !== "custom")
                  setCustom({ width: target.width, height: target.height });
                setSizeId("custom");
              }}
              disabled={busy}
              active={sizeId === "custom"}
            >
              {CUSTOM_SIZE_LABEL}
            </ChipButton>
          </div>
          {sizeId === "custom" && (
            <div className="flex flex-col gap-3">
              <SegmentedControl
                label="Unit"
                value={unit}
                onChange={setUnit}
                options={LENGTH_UNITS.map((u) => ({ value: u, label: u }))}
              />
              <div className="grid grid-cols-2 gap-3">
                <LengthInput
                  label="Width"
                  points={custom.width}
                  unit={unit}
                  onChange={(width) => setCustom((c) => ({ ...c, width }))}
                />
                <LengthInput
                  label="Height"
                  points={custom.height}
                  unit={unit}
                  onChange={(height) => setCustom((c) => ({ ...c, height }))}
                />
              </div>
              <p className="text-muted text-xs">
                Each side between {fromPoints(MIN_RESIZE_SIDE_PT, unit)} and{" "}
                {fromPoints(MAX_RESIZE_SIDE_PT, unit).toLocaleString("en-US")}{" "}
                {unit}.
              </p>
            </div>
          )}
        </div>
      </RunnerSection>

      <RunnerSection title="Orientation">
        <SegmentedControl
          label="Orientation"
          value={orientation}
          onChange={setOrientation}
          options={RESIZE_ORIENTATIONS.map((o) => ({
            value: o.id,
            label: o.label,
          }))}
        />
      </RunnerSection>

      <RunnerSection title="How to resize">
        <div className="flex flex-col gap-2">
          <SegmentedControl
            label="Resize mode"
            value={mode}
            onChange={setMode}
            options={RESIZE_MODES.map((m) => ({ value: m.id, label: m.label }))}
          />
          <p className="text-muted text-xs">
            {RESIZE_MODES.find((m) => m.id === mode)!.hint}
            {mode === "canvas" &&
              " On a smaller page, what falls outside is hidden, not deleted."}
          </p>
        </div>
      </RunnerSection>

      <RunnerSection title="Margins">
        <div className="flex flex-col gap-3">
          <SegmentedControl
            label="Margins"
            value={marginMode}
            onChange={setMarginMode}
            options={[...MARGIN_MODES]}
          />
          {marginMode !== "none" && (
            <>
              <SegmentedControl
                label="Margin unit"
                value={unit}
                onChange={setUnit}
                options={LENGTH_UNITS.map((u) => ({ value: u, label: u }))}
              />
              {marginMode === "all" ? (
                <div className="grid grid-cols-2 gap-3">
                  <LengthInput
                    label="Margin"
                    points={marginAll}
                    unit={unit}
                    onChange={setMarginAll}
                  />
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  {SIDES.map(({ key, label }) => (
                    <LengthInput
                      key={key}
                      label={label}
                      points={sides[key]}
                      unit={unit}
                      onChange={(value) =>
                        setSides((s) => ({ ...s, [key]: value }))
                      }
                    />
                  ))}
                </div>
              )}
              <p className="text-muted text-xs">
                {mode === "fit"
                  ? "The content is scaled to fit inside the margins, so it stays at least that far from each edge of the new page."
                  : "The content keeps its size and is centred inside the margins, so a wider left margin moves it right. Content larger than the room left still runs past them to the edge."}
              </p>
              {marginProblem && <ErrorNote message={marginProblem} />}
            </>
          )}
        </div>
      </RunnerSection>

      <RunnerSection title="Preview">
        <PreviewRoom pages={pdf.pageCount}>
          <ResizePreview
            bytes={pdf.bytes}
            pageCount={pdf.pageCount}
            firstPage={
              scope === "range"
                ? ([...pagesInText(rangeInput, pdf.pageCount)].sort(
                    (a, b) => a - b,
                  )[0] ?? 0) + 1
                : 1
            }
            unit={unit}
            options={{
              width: target.width,
              height: target.height,
              orientation,
              mode,
              ...(margins && !marginProblem ? { margins } : {}),
            }}
          />
        </PreviewRoom>
      </RunnerSection>

      <RunnerSection title="Pages">
        <div className="flex flex-col gap-4">
          <SegmentedControl
            label="Page scope"
            value={scope}
            onChange={setScope}
            options={[
              { value: "all", label: "All pages" },
              { value: "range", label: "Selected pages" },
            ]}
          />
          {scope === "range" && (
            <TextField
              label="Pages"
              value={rangeInput}
              onChange={(value) => {
                setRangeInput(value);
                setFormError(null);
              }}
              placeholder="e.g. 1-3, 5"
            />
          )}
          {scope === "range" && (
            <LazyPagePicker
              bytes={pdf.bytes}
              pageCount={pdf.pageCount}
              rotations={pdf.rotations}
              mode="select"
              label="Pages — press a page to resize it or leave it as it is"
              value={pagesInText(rangeInput, pdf.pageCount)}
              onChange={(next) => {
                setRangeInput(pageListText(next));
                setFormError(null);
              }}
              caption={(i) => {
                const size = pageSizes?.[i];
                return size
                  ? pageSizeCaption(size.width, size.height)
                  : undefined;
              }}
              disabled={busy}
            />
          )}
        </div>
      </RunnerSection>

      <PrivacyLine>
        Pages are resized on your device — the PDF never leaves your browser.
      </PrivacyLine>

      {formError && <ErrorNote message={formError} />}
      {error && <ErrorNote message={error} />}

      <RunBar>
        <div className="flex justify-end">
          <RunReason
            reason={marginProblem ? "Make the margins smaller first." : null}
          >
            {(describedBy) => (
              <RunButton
                onClick={onRun}
                busy={busy}
                busyLabel="Resizing…"
                describedBy={describedBy}
                disabled={marginProblem !== null}
              >
                <Scaling className="size-4" aria-hidden />
                {RESIZE_RUN_LABEL}
              </RunButton>
            )}
          </RunReason>
        </div>
      </RunBar>
    </div>
  );
}

function LengthInput({
  label,
  points,
  unit,
  onChange,
}: {
  label: string;
  points: number;
  unit: LengthUnit;
  onChange: (points: number) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-muted text-xs font-medium">
        {label} ({unit})
      </label>
      <input
        id={id}
        type="number"
        inputMode="decimal"
        min={0}
        step="any"
        value={fromPoints(points, unit)}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (Number.isFinite(next)) onChange(toPoints(next, unit));
        }}
        className="border-line text-fg focus:border-accent/40 focus:ring-accent/50 bg-canvas rounded-ctl w-full min-w-0 border px-3.5 py-2.5 text-sm transition outline-none focus:ring-2"
      />
    </div>
  );
}

export default ResizeRunner;
