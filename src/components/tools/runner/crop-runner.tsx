"use client";

import dynamic from "next/dynamic";
import { useEffect, useId, useRef, useState } from "react";
/* eslint-disable @next/next/no-img-element -- a rendered page is an ephemeral object URL */
import {
  ChevronLeft,
  ChevronRight,
  Crop,
  Download,
  ScanSearch,
  TriangleAlert,
} from "lucide-react";
import {
  cropPdf,
  croppedOutputName,
  edgeLimits,
  firstPageMarginsDoNotFit,
  getPageSizes,
  isEmptyMargins,
  MIN_CROP_DIMENSION,
  NO_CROP,
  uniformLimit,
  type CropMargins,
} from "@/lib/pdf/crop";
import { appliedMargins, type AutoCropPlan } from "@/lib/pdf/auto-crop";
import {
  LENGTH_UNITS,
  UNIT_DECIMALS,
  formatLength,
  fromPoints,
  toPoints,
  type LengthUnit,
} from "@/lib/pdf/length-units";
import { parsePageList } from "@/lib/pdf/ranges";
import { downloadBytes } from "@/lib/pdf/browser";
import { buttonVariants } from "@/components/ui/button";
import { cn, formatBytes } from "@/lib/utils";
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
import {
  CheckboxField,
  PrivacyLine,
  RangeField,
  SegmentedControl,
  TextField,
} from "./stamp-controls";
import type { LoadedPdf } from "./use-single-pdf";
import { CropDisclosure } from "./crop-disclosure";
import { usePageImage } from "./use-page-image";
import { evenPages, oddPages } from "./selection";
import { pagesInText } from "./page-picker-text";
import { lazyPart } from "../lazy-part";
import { RunReason } from "./run-reason";

/**
 * Uniform opens with a margin, so that there is a box to see. Per side opens
 * with NO_CROP while this very object is still the margins: "setting only
 * Bottom leaves the other three edges alone", says the FAQ.
 */
const START: CropMargins = { top: 24, right: 24, bottom: 24, left: 24 };

/**
 * An edge's most until the page sizes are read, a moment after the file
 * opens. From then on each edge's most is the page's own (`edgeLimits`):
 * until audit crop-pdf#3 (2026-11-22) this fixed 300 pt was the most on
 * every page, so a deeper cut took a second run.
 */
const UNREAD_MAX_MARGIN = 300;

/** Clamp an inset percentage so the preview rectangle can never invert. */
const clampPct = (value: number) => Math.max(0, Math.min(49, value));

type CropMode = "uniform" | "per-side" | "auto";
type Edge = keyof CropMargins;
type CropScope = "all" | "odd" | "even" | "range";

/** Said under the preview for a page the chosen pages leave out. */
export const OUT_OF_SCOPE_NOTE =
  "This page is not one of the pages you chose, so it stays uncropped.";

/** What a page's own margins do (audit crop-pdf#2), said under the box. */
export const OWN_MARGINS_HINT =
  "The margins above then apply to this page only, and the other pages keep the shared ones. Step to another page in the preview to give it its own too.";

/**
 * The pages a scope crops, or null for every page. A Selected pages list that
 * does not parse yet names none, so the preview shows no box it cannot keep.
 */
function scopePages(
  scope: CropScope,
  rangeInput: string,
  pageCount: number,
): Set<number> | null {
  if (scope === "all") return null;
  if (scope === "odd") return oddPages(pageCount);
  if (scope === "even") return evenPages(pageCount);
  return pagesInText(rangeInput, pageCount);
}
const EDGES: readonly Edge[] = ["top", "right", "bottom", "left"];

/** Each handle's accessible name — "Top edge", and so on. */
const edgeLabel = (edge: Edge) =>
  `${edge.charAt(0).toUpperCase()}${edge.slice(1)} edge`;

/** The line under the manual preview — the page's steps quote it. */
export const EDGE_HINT =
  "Drag an edge of the dashed box to move it, or focus an edge and use the arrow keys: one point a press, ten with Shift.";
type AutoApply = "per-page" | "uniform";

type AutoState =
  | { status: "idle" }
  | { status: "detecting"; done: number; total: number }
  | {
      status: "done";
      plan: AutoCropPlan;
      /** The pages scanned (`scopeKey`): a plan for other pages is stale. */
      key: string;
    }
  | { status: "error"; message: string };

/**
 * Two or more PDFs: the batch (audit platform#1, 2026-11-22), its own chunk,
 * fetched only when they arrive — never with a visit to this page.
 */
const CropBatch = dynamic(
  lazyPart(() => import("./batch/crop-batch").then((m) => m.CropBatch)),
  {
    loading: () => (
      <div
        aria-hidden
        className="border-line bg-wash rounded-panel h-40 w-full border"
      />
    ),
  },
);
const batch = (props: SinglePdfBatch) => <CropBatch {...props} />;

export function CropRunner() {
  return (
    <SinglePdfRunner
      hint="One or more PDFs · cropped locally in your browser"
      batch={batch}
      handoffSlug="crop-pdf"
      toolName="Crop PDF"
    >
      {(pdf, reset) => <CropEditor pdf={pdf} onReset={reset} />}
    </SinglePdfRunner>
  );
}

/** "page 2", "pages 2 and 5", "pages 2, 5, 9 and 3 more". */
function pageList(indices: readonly number[]): string {
  const shown = indices.slice(0, 8).map((i) => String(i + 1));
  const more = indices.length - shown.length;
  if (indices.length === 1) return `page ${shown[0]}`;
  if (more > 0) return `pages ${shown.join(", ")} and ${more} more`;
  return `pages ${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`;
}

/** A margin slider in points, with the value typed and shown in `unit`. */
function MarginField({
  label,
  value,
  max,
  unit,
  onChange,
  why,
}: {
  label: string;
  value: number;
  /** The most this margin can take on the pages it crops. */
  max: number;
  unit: LengthUnit;
  onChange: (points: number) => void;
  /** Why `max` is the most: said when a typed value is held at it. */
  why: string;
}) {
  const id = useId();
  const clampPt = (pt: number) => Math.max(0, Math.min(max, pt));
  const step = 1 / 10 ** UNIT_DECIMALS[unit];
  // A number typed past the most, held at it, and said under the field while
  // the margin still sits there (review of lane w1a, 2026-11-28: the field
  // rewrote a typed 395 to 371.5 and said nothing).
  const [past, setPast] = useState<number | null>(null);
  const held = past !== null && value === max;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 items-end gap-3">
        <div className="min-w-0 flex-1">
          <RangeField
            label={label}
            value={value}
            min={0}
            max={max}
            onChange={(pt) => {
              setPast(null);
              onChange(clampPt(pt));
            }}
            format={(pt) => formatLength(pt, unit)}
          />
        </div>
        <label htmlFor={id} className="sr-only">
          {`${label} in ${unit}`}
        </label>
        <input
          id={id}
          type="number"
          inputMode="decimal"
          min={0}
          max={fromPoints(max, unit)}
          step={step}
          value={fromPoints(value, unit)}
          onChange={(event) => {
            const pt = toPoints(Number(event.target.value), unit);
            setPast(pt > max ? pt : null);
            onChange(clampPt(pt));
          }}
          className="border-line text-fg focus:border-accent/40 focus:ring-accent/50 bg-canvas rounded-ctl tnum w-20 shrink-0 border px-2 py-1 text-right text-xs transition outline-none focus:ring-2"
        />
      </div>
      {held && (
        <p role="status" className="text-muted text-xs">
          {`${formatLength(past, unit)} is more than ${label} can take, so it is set to ${formatLength(max, unit)}. ${why}`}
        </p>
      )}
    </div>
  );
}

function CropEditor({ pdf, onReset }: { pdf: LoadedPdf; onReset: () => void }) {
  const [margins, setMargins] = useState<CropMargins>(START);
  const [mode, setMode] = useState<CropMode>("uniform");
  const [unit, setUnit] = useState<LengthUnit>("pt");
  const [scope, setScope] = useState<CropScope>("all");
  const [rangeInput, setRangeInput] = useState("");
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [count, setCount] = useState(pdf.pageCount);
  const [sizes, setSizes] = useState<{ width: number; height: number }[]>([]);
  const [auto, setAuto] = useState<AutoState>({ status: "idle" });
  const [autoApply, setAutoApply] = useState<AutoApply>("per-page");
  const [previewPage, setPreviewPage] = useState(0);
  // Pages given their own margins in Uniform or Per side (audit crop-pdf#2):
  // 0-based page -> its margins. Every other page keeps `margins`.
  const [own, setOwn] = useState<Record<number, CropMargins>>({});
  const { busy, error, result, run, reset } = useAsyncRun<Uint8Array>();
  const detectAbort = useRef<AbortController | null>(null);

  // Read every page's displayed size for the preview. The editor subtree is
  // keyed by file, so this runs once; the alive flag drops a late resolve.
  useEffect(() => {
    let alive = true;
    getPageSizes(pdf.bytes)
      .then((read) => {
        if (alive) setSizes(read);
      })
      .catch(() => {
        // The preview is purely cosmetic — ignore read failures.
      });
    return () => {
      alive = false;
      detectAbort.current?.abort();
    };
  }, [pdf.bytes]);

  // Auto scans only the pages chosen, so its shared box is theirs (audit
  // crop-pdf#5); a plan made for other pages is set aside until found again.
  const chosenForAuto = scopePages(scope, rangeInput, pdf.pageCount);
  const scopeKey =
    chosenForAuto === null
      ? "all"
      : [...chosenForAuto].sort((a, b) => a - b).join(",");
  const staleAuto = auto.status === "done" && auto.key !== scopeKey;
  const shownAuto: AutoState = staleAuto ? { status: "idle" } : auto;
  const plan = shownAuto.status === "done" ? shownAuto.plan : null;
  const autoMargins = plan ? appliedMargins(plan, autoApply) : null;

  // The margins the preview draws: the slider values, or in Auto the
  // proposal for the page being reviewed (none for a blank page).
  // Every mode steps through the pages (audit crop-pdf#2): the manual
  // preview was pinned to page 1, even when the chosen pages left it out.
  const shownPage = Math.min(previewPage, Math.max(0, pdf.pageCount - 1));
  const chosen = scopePages(scope, rangeInput, pdf.pageCount);
  const inScope = chosen === null || chosen.has(shownPage);
  // The page being shown has its own margins: the fields and handles edit
  // those, and every other page keeps the shared ones.
  const editing = mode !== "auto" && inScope && own[shownPage] !== undefined;
  const active: CropMargins = editing ? own[shownPage]! : margins;
  const setActive = (next: (m: CropMargins) => CropMargins) =>
    editing
      ? setOwn((o) => ({ ...o, [shownPage]: next(o[shownPage]!) }))
      : setMargins(next);
  const shownMargins: CropMargins | null = !inScope
    ? null
    : mode === "auto"
      ? (autoMargins?.[shownPage] ?? null)
      : active;
  // Each edge's most on every page it crops, from the pages themselves.
  const scoped =
    chosen === null
      ? Array.from({ length: pdf.pageCount }, (_, i) => i)
      : [...chosen].sort((a, b) => a - b);
  // The pages the fields' limits are read from: the shown page alone while
  // it has its own margins, else the chosen pages that share them.
  const limitPages = editing
    ? [shownPage]
    : scoped.filter((i) => own[i] === undefined);
  const scopedSizes = limitPages
    .map((i) => sizes[i])
    .filter((size): size is { width: number; height: number } => !!size);
  const limits: CropMargins =
    scopedSizes.length === 0
      ? {
          top: UNREAD_MAX_MARGIN,
          right: UNREAD_MAX_MARGIN,
          bottom: UNREAD_MAX_MARGIN,
          left: UNREAD_MAX_MARGIN,
        }
      : scopedSizes
          .map((size) => edgeLimits(size, active))
          .reduce((a, b) => ({
            top: Math.min(a.top, b.top),
            right: Math.min(a.right, b.right),
            bottom: Math.min(a.bottom, b.bottom),
            left: Math.min(a.left, b.left),
          }));
  const allSidesLimit =
    scopedSizes.length === 0
      ? UNREAD_MAX_MARGIN
      : Math.min(...scopedSizes.map(uniformLimit));
  // Why a limit is what it is, said when a typed margin is held at it: the
  // page that sets it, when the chosen pages are not all one size.
  const limitWhy = (
    limitOf: (size: { width: number; height: number }) => number,
  ): string => {
    const own = `Any deeper and less than ${MIN_CROP_DIMENSION} points of the page would be left.`;
    if (scopedSizes.length === 0) return own;
    const values = scopedSizes.map(limitOf);
    const least = Math.min(...values);
    if (values.every((v) => v === least)) return own;
    const page = limitPages.filter((i) => !!sizes[i])[values.indexOf(least)]!;
    return `Page ${page + 1} has the least room for it, so it sets the most. To cut deeper, choose pages that leave it out.`;
  };
  // Margins the chosen pages cannot all take (a scope widened to a smaller
  // page after they were set) stop the run before it starts, naming the page.
  const ownPages = scoped.filter((i) => own[i] !== undefined);
  const misfit =
    mode === "auto"
      ? null
      : (firstPageMarginsDoNotFit(
          sizes,
          margins,
          scoped.filter((i) => own[i] === undefined),
        ) ??
        ownPages.find(
          (i) => firstPageMarginsDoNotFit(sizes, own[i]!, [i]) !== null,
        ) ??
        null);
  const pageSize = sizes[shownPage] ?? null;
  const preview =
    pageSize && pageSize.width > 0 && pageSize.height > 0
      ? {
          width: pageSize.width,
          height: pageSize.height,
          box: shownMargins && {
            top: clampPct((shownMargins.top / pageSize.height) * 100),
            right: clampPct((shownMargins.right / pageSize.width) * 100),
            bottom: clampPct((shownMargins.bottom / pageSize.height) * 100),
            left: clampPct((shownMargins.left / pageSize.width) * 100),
          },
        }
      : null;
  // The page itself, under the box, in every mode (audit crop-pdf#1): the
  // manual modes drew an empty outline, so margins were set blind.
  const pageImage = usePageImage(pdf.bytes, shownPage);
  const sheetRef = useRef<HTMLDivElement>(null);
  const setEdge = (edge: Edge, points: number) =>
    setActive((m) =>
      mode === "uniform"
        ? { top: points, right: points, bottom: points, left: points }
        : { ...m, [edge]: points },
    );

  const detect = async () => {
    detectAbort.current?.abort();
    const controller = new AbortController();
    detectAbort.current = controller;
    const pages = chosenForAuto
      ? [...chosenForAuto].sort((a, b) => a - b)
      : undefined;
    const key = scopeKey;
    setAuto({
      status: "detecting",
      done: 0,
      total: pages?.length ?? pdf.pageCount,
    });
    try {
      const { detectAutoCrop } = await import("@/lib/pdf/auto-crop-render");
      const found = await detectAutoCrop(pdf.bytes, {
        signal: controller.signal,
        pages,
        onProgress: ({ done, total }) =>
          setAuto({ status: "detecting", done, total }),
      });
      if (controller.signal.aborted) return;
      setAuto({ status: "done", plan: found, key });
      const first = found.perPage.findIndex((m) => m !== null);
      setPreviewPage(first >= 0 ? first : 0);
    } catch (err) {
      if (controller.signal.aborted) return;
      setAuto({
        status: "error",
        message:
          (err as Error)?.name === "PdfPartMissingError"
            ? errorMessage(err)
            : "The pages could not be read to find their margins. Set the margins with Uniform or Per side instead.",
      });
    }
  };

  const autoCroppable = (pages: number[] | undefined) =>
    (pages ?? autoMargins?.map((_, i) => i) ?? []).filter(
      (i) => autoMargins?.[i] && !isEmptyMargins(autoMargins[i]!),
    ).length;

  const onRun = () => {
    let pages: number[] | undefined;
    if (scope === "range") {
      try {
        pages = parsePageList(rangeInput, pdf.pageCount);
      } catch (err) {
        setRangeError(errorMessage(err));
        return;
      }
    } else if (scope !== "all") {
      pages = [...scopePages(scope, rangeInput, pdf.pageCount)!];
    }
    setRangeError(null);
    if (mode === "auto") {
      if (!autoMargins) return;
      setCount(autoCroppable(pages));
      void run(() =>
        cropPdf(pdf.bytes, { margins: NO_CROP, pages, perPage: autoMargins }),
      );
      return;
    }
    const inRun = pages ?? Array.from({ length: pdf.pageCount }, (_, i) => i);
    if (inRun.some((i) => own[i] !== undefined)) {
      // Each page its own margins, or the shared ones; a page whose margins
      // are all zero is left as it is.
      const perPage = Array.from(
        { length: pdf.pageCount },
        (_, i) => own[i] ?? margins,
      );
      setCount(inRun.filter((i) => !isEmptyMargins(perPage[i]!)).length);
      void run(() => cropPdf(pdf.bytes, { margins: NO_CROP, pages, perPage }));
      return;
    }
    setCount(pages ? pages.length : pdf.pageCount);
    void run(() => cropPdf(pdf.bytes, { margins, pages }));
  };

  if (result) {
    return (
      <ResultPanel
        title="PDF cropped"
        summary={`Cropped ${count} page${count === 1 ? "" : "s"} · ${formatBytes(result.byteLength)}`}
        onReset={onReset}
        output={outputFile(result, croppedOutputName(pdf.file.name))}
        onAdjust={reset}
        expectedPages={pdf.pageCount}
      >
        <div className="flex w-full flex-col gap-3">
          <button
            type="button"
            onClick={() =>
              downloadBytes(result, croppedOutputName(pdf.file.name))
            }
            className={cn(
              buttonVariants({ variant: "primary", size: "lg" }),
              "self-start",
            )}
          >
            <Download className="size-4" aria-hidden />
            Download cropped PDF
          </button>
          <CropDisclosure />
        </div>
      </ResultPanel>
    );
  }

  const noEdgeSet =
    mode !== "auto" &&
    isEmptyMargins(margins) &&
    !ownPages.some((i) => !isEmptyMargins(own[i]!));
  const runDisabled =
    mode === "auto"
      ? !plan || autoCroppable(undefined) === 0
      : noEdgeSet || misfit !== null;

  return (
    <div className="flex flex-col gap-5">
      <FileHeader pdf={pdf} />

      <RunnerSection
        title="Crop margins"
        aside={
          <span className="text-muted text-xs">
            Pages never crop below {MIN_CROP_DIMENSION} pt
          </span>
        }
      >
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <SegmentedControl
              label="Crop mode"
              value={mode}
              onChange={(value) => {
                setMode(value);
                if (value === "per-side" && Object.keys(own).length === 0)
                  setMargins((m) => (m === START ? NO_CROP : m));
                // "All sides" shows one value, so Uniform must crop with
                // exactly that value on every edge — never with per-side
                // values the person can no longer see. Pinned by
                // crop-runner.test.tsx.
                if (value === "uniform") {
                  setOwn((o) =>
                    Object.fromEntries(
                      Object.entries(o).map(([page, m]) => [
                        page,
                        {
                          top: m.top,
                          right: m.top,
                          bottom: m.top,
                          left: m.top,
                        },
                      ]),
                    ),
                  );
                  setMargins((m) =>
                    m === NO_CROP
                      ? START
                      : m.right === m.top &&
                          m.bottom === m.top &&
                          m.left === m.top
                        ? m
                        : {
                            top: m.top,
                            right: m.top,
                            bottom: m.top,
                            left: m.top,
                          },
                  );
                }
              }}
              options={[
                { value: "uniform", label: "Uniform" },
                { value: "per-side", label: "Per side" },
                { value: "auto", label: "Auto" },
              ]}
            />
            {mode !== "auto" && (
              <SegmentedControl
                label="Units"
                value={unit}
                onChange={setUnit}
                options={LENGTH_UNITS.map((u) => ({ value: u, label: u }))}
              />
            )}
          </div>
          {mode === "uniform" && (
            <MarginField
              label="All sides"
              value={active.top}
              max={allSidesLimit}
              unit={unit}
              why={limitWhy(uniformLimit)}
              onChange={(value) =>
                setActive(() => ({
                  top: value,
                  right: value,
                  bottom: value,
                  left: value,
                }))
              }
            />
          )}
          {mode === "per-side" && (
            <div className="grid gap-5 sm:grid-cols-2">
              {(["top", "right", "bottom", "left"] as const).map((edge) => (
                <MarginField
                  key={edge}
                  label={edge.charAt(0).toUpperCase() + edge.slice(1)}
                  value={active[edge]}
                  max={limits[edge]}
                  unit={unit}
                  why={limitWhy((size) => edgeLimits(size, active)[edge])}
                  onChange={(value) =>
                    setActive((m) => ({ ...m, [edge]: value }))
                  }
                />
              ))}
            </div>
          )}
          {mode !== "auto" && pdf.pageCount > 1 && inScope && (
            <CheckboxField
              label={`Page ${shownPage + 1} has its own margins`}
              checked={editing}
              onChange={(on) =>
                setOwn((o) => {
                  const next = { ...o };
                  if (on) next[shownPage] = { ...margins };
                  else delete next[shownPage];
                  return next;
                })
              }
              hint={OWN_MARGINS_HINT}
            />
          )}
          {mode !== "auto" && ownPages.length > 0 && (
            <p className="text-muted text-xs" role="status">
              {`Own margins on page${ownPages.length === 1 ? "" : "s"} ${ownPages.map((i) => i + 1).join(", ")}; every other page uses the shared ones.`}
            </p>
          )}
          {mode === "auto" && (
            <AutoPanel
              auto={shownAuto}
              stale={staleAuto}
              noPages={chosenForAuto !== null && chosenForAuto.size === 0}
              apply={autoApply}
              onApply={setAutoApply}
              onDetect={() => void detect()}
            />
          )}
        </div>
      </RunnerSection>

      <RunnerSection title="Pages">
        <div className="flex flex-col gap-4">
          <SegmentedControl
            label="Page scope"
            value={scope}
            onChange={(next) => {
              setScope(next);
              // Show the first page the new scope crops.
              if (next === "odd") setPreviewPage(0);
              if (next === "even") setPreviewPage(1);
            }}
            options={[
              { value: "all", label: "All pages" },
              ...(pdf.pageCount > 1
                ? ([
                    { value: "odd", label: "Odd pages" },
                    { value: "even", label: "Even pages" },
                  ] as const)
                : []),
              { value: "range", label: "Selected pages" },
            ]}
          />
          {scope === "range" && (
            <TextField
              label="Pages"
              value={rangeInput}
              onChange={(value) => {
                setRangeInput(value);
                setRangeError(null);
              }}
              placeholder="e.g. 1-3, 5"
            />
          )}
        </div>
      </RunnerSection>

      {rangeError && <ErrorNote message={rangeError} />}

      <RunnerSection
        title="Crop preview"
        aside={
          <span className="text-muted tnum text-xs">
            Page {shownPage + 1} of {pdf.pageCount}
          </span>
        }
      >
        <div className="border-line bg-canvas rounded-panel flex flex-col items-center gap-3 border p-5">
          {preview ? (
            <div
              ref={sheetRef}
              data-crop-sheet=""
              className="rounded-sheet relative w-full max-w-[200px] overflow-hidden bg-white/90 shadow-sm ring-1 ring-black/10"
              style={{ aspectRatio: `${preview.width} / ${preview.height}` }}
            >
              {pageImage && (
                <img
                  src={pageImage.url}
                  alt={pageImage.note ?? ""}
                  className="absolute inset-0 size-full object-fill"
                />
              )}
              {preview.box && (
                <span
                  aria-hidden
                  data-crop-box=""
                  className="border-accent/40 bg-accent/10 rounded-ctl absolute border border-dashed"
                  style={{
                    top: `${preview.box.top}%`,
                    right: `${preview.box.right}%`,
                    bottom: `${preview.box.bottom}%`,
                    left: `${preview.box.left}%`,
                  }}
                />
              )}
              {mode !== "auto" &&
                preview.box &&
                EDGES.map((edge) => (
                  <EdgeHandle
                    key={edge}
                    edge={edge}
                    box={preview.box!}
                    points={active[edge]}
                    max={mode === "uniform" ? allSidesLimit : limits[edge]}
                    unit={unit}
                    page={preview}
                    sheetRef={sheetRef}
                    onChange={(points) => setEdge(edge, points)}
                  />
                ))}
            </div>
          ) : (
            // Still, and the preview frame's own shape — not the pulsing box
            // #184 removed from Edit, Annotate and Redact. Held there by
            // e2e/editor-arrival.spec.ts.
            <div className="bg-wash rounded-sheet relative aspect-[3/4] w-full max-w-[200px] overflow-hidden" />
          )}
          {mode !== "auto" && preview?.box && (
            <p className="text-muted max-w-xs text-center text-xs">
              {EDGE_HINT}
            </p>
          )}
          {!inScope && (
            <p className="text-muted text-xs" role="status">
              {OUT_OF_SCOPE_NOTE}
            </p>
          )}
          {mode === "auto" && plan && inScope && (
            <p className="text-muted text-xs" role="status">
              {plan.blank.includes(shownPage)
                ? "This page looks blank, so it is left uncropped."
                : plan.unread.includes(shownPage)
                  ? "This page could not be read, so it is left uncropped."
                  : plan.wholeNote && plan.whole.includes(shownPage)
                    ? plan.wholeNote.page
                    : "The dashed box is what this page keeps."}
            </p>
          )}
          {pdf.pageCount > 1 && (
            <div className="flex items-center gap-2">
              <ChipButton
                onClick={() => setPreviewPage((p) => Math.max(0, p - 1))}
                disabled={shownPage === 0}
              >
                <ChevronLeft className="size-3.5" aria-hidden />
                Previous page
              </ChipButton>
              <ChipButton
                onClick={() =>
                  setPreviewPage((p) => Math.min(pdf.pageCount - 1, p + 1))
                }
                disabled={shownPage >= pdf.pageCount - 1}
              >
                Next page
                <ChevronRight className="size-3.5" aria-hidden />
              </ChipButton>
            </div>
          )}
        </div>
      </RunnerSection>

      <PrivacyLine>
        Cropping happens on your device — your PDF never leaves the browser.
      </PrivacyLine>

      {misfit !== null && (
        <ErrorNote
          message={`These margins would leave page ${misfit + 1} narrower or shorter than ${MIN_CROP_DIMENSION} points. Make them smaller, or choose pages they fit.`}
        />
      )}
      {error && <ErrorNote message={error} />}

      <RunBar>
        <div className="flex justify-end">
          <RunReason
            reason={
              noEdgeSet ? "Set a margin on at least one edge first." : null
            }
          >
            {(describedBy) => (
              <RunButton
                onClick={onRun}
                busy={busy}
                describedBy={describedBy}
                disabled={runDisabled}
                busyLabel="Cropping…"
              >
                <Crop className="size-4" aria-hidden />
                Crop PDF
              </RunButton>
            )}
          </RunReason>
        </div>
      </RunBar>
    </div>
  );
}

/**
 * One edge of the manual crop box, as a slider over that edge's margin: drag
 * it on the page, or focus it and use the arrow keys. Pointer moves are read
 * against the sheet's on-screen size, so a pixel is the same share of the
 * page the preview draws (the page's displayed frame, as `cropPdf` crops).
 */
function EdgeHandle({
  edge,
  box,
  points,
  max,
  unit,
  page,
  sheetRef,
  onChange,
}: {
  edge: Edge;
  box: Record<Edge, number>;
  points: number;
  /** The most this edge can take (`edgeLimits`). */
  max: number;
  unit: LengthUnit;
  page: { width: number; height: number };
  sheetRef: React.RefObject<HTMLDivElement | null>;
  onChange: (points: number) => void;
}) {
  const drag = useRef<{ x: number; y: number; points: number } | null>(null);
  const clamp = (pt: number) =>
    Math.max(0, Math.min(max, Math.round(pt * 100) / 100));
  const vertical = edge === "top" || edge === "bottom";
  const position: React.CSSProperties =
    edge === "top"
      ? { top: `${box.top}%`, left: "50%" }
      : edge === "bottom"
        ? { top: `${100 - box.bottom}%`, left: "50%" }
        : edge === "left"
          ? { left: `${box.left}%`, top: "50%" }
          : { left: `${100 - box.right}%`, top: "50%" };
  return (
    <span
      role="slider"
      tabIndex={0}
      aria-label={edgeLabel(edge)}
      aria-orientation={vertical ? "vertical" : "horizontal"}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={points}
      aria-valuetext={formatLength(points, unit)}
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        drag.current = { x: event.clientX, y: event.clientY, points };
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        const rect = sheetRef.current?.getBoundingClientRect();
        if (!start || !rect || rect.width <= 0 || rect.height <= 0) return;
        const dx = ((event.clientX - start.x) * page.width) / rect.width;
        const dy = ((event.clientY - start.y) * page.height) / rect.height;
        const inward =
          edge === "top"
            ? dy
            : edge === "bottom"
              ? -dy
              : edge === "left"
                ? dx
                : -dx;
        onChange(clamp(start.points + inward));
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 10 : 1;
        // Along the edge's own axis the edge moves the way the arrow points
        // on screen: Down/Right move the top/left edges in, Up/Left the
        // bottom/right ones. The two cross-axis keys keep the slider
        // convention (Up/Right add margin) so every arrow does something.
        const by: Record<string, number> =
          edge === "top"
            ? {
                ArrowDown: step,
                ArrowUp: -step,
                ArrowRight: step,
                ArrowLeft: -step,
              }
            : edge === "bottom"
              ? {
                  ArrowUp: step,
                  ArrowDown: -step,
                  ArrowRight: step,
                  ArrowLeft: -step,
                }
              : edge === "left"
                ? {
                    ArrowRight: step,
                    ArrowLeft: -step,
                    ArrowUp: step,
                    ArrowDown: -step,
                  }
                : {
                    ArrowLeft: step,
                    ArrowRight: -step,
                    ArrowUp: step,
                    ArrowDown: -step,
                  };
        let next: number | null = null;
        if (event.key in by) next = points + by[event.key]!;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = max;
        if (next === null) return;
        event.preventDefault();
        onChange(clamp(next));
      }}
      className={cn(
        "tap focus-visible:ring-accent/50 rounded-tag absolute z-10 grid size-6 -translate-x-1/2 -translate-y-1/2 touch-none place-items-center outline-none focus-visible:ring-2",
        vertical ? "cursor-ns-resize" : "cursor-ew-resize",
      )}
      style={position}
    >
      <span
        aria-hidden
        className={cn(
          "bg-accent rounded-tag ring-canvas shadow-sm ring-2",
          vertical ? "h-1.5 w-5" : "h-5 w-1.5",
        )}
      />
    </span>
  );
}

/** Auto mode's controls: find the margins, then choose how to apply them. */
function AutoPanel({
  auto,
  stale,
  noPages,
  apply,
  onApply,
  onDetect,
}: {
  auto: AutoState;
  /** The pages chosen changed since the margins were found. */
  stale: boolean;
  /** Selected pages names no page yet. */
  noPages: boolean;
  apply: AutoApply;
  onApply: (value: AutoApply) => void;
  onDetect: () => void;
}) {
  const plan = auto.status === "done" ? auto.plan : null;
  const inked = plan ? plan.perPage.filter((m) => m !== null).length : 0;
  // The pages looked at: the chosen ones, not the whole file.
  const scanned = plan ? plan.perPage.length - plan.skipped.length : 0;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-muted text-xs leading-relaxed">
        Looks at every page you chose under Pages for marks — text, lines,
        images — and proposes a crop that keeps them with a small white border.
        Review each page below before you crop.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <ChipButton
          onClick={onDetect}
          disabled={auto.status === "detecting" || noPages}
        >
          <ScanSearch className="size-3.5" aria-hidden />
          {plan ? "Find margins again" : "Find white margins"}
        </ChipButton>
        {auto.status === "detecting" && (
          <span className="text-muted tnum text-xs" role="status">
            Reading page {Math.min(auto.done + 1, auto.total)} of {auto.total}…
          </span>
        )}
      </div>
      {stale && (
        <p className="text-muted text-xs" role="status">
          The pages you chose have changed. Find the margins again for them.
        </p>
      )}
      {auto.status === "error" && <ErrorNote message={auto.message} />}
      {plan && (
        <>
          <p className="text-fg text-xs" role="status">
            {inked === 0
              ? "No marks found on any page, so there is nothing to crop."
              : `Found the content on ${inked} of ${scanned} page${scanned === 1 ? "" : "s"}${plan.skipped.length > 0 ? " you chose" : ""}.`}
          </p>
          {(plan.blank.length > 0 ||
            plan.unread.length > 0 ||
            plan.wholeNote) && (
            <div
              role="alert"
              className="border-warn/40 bg-warn/10 text-warn rounded-panel flex items-start gap-3 border px-4 py-3 text-xs"
            >
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              <p className="leading-relaxed">
                {plan.blank.length > 0 &&
                  `${pageList(plan.blank).replace(/^p/, "P")} ${plan.blank.length === 1 ? "looks" : "look"} blank and ${plan.blank.length === 1 ? "is" : "are"} left uncropped. `}
                {plan.unread.length > 0 &&
                  `${pageList(plan.unread).replace(/^p/, "P")} could not be read and ${plan.unread.length === 1 ? "is" : "are"} left uncropped. `}
                {plan.wholeNote?.summary}
              </p>
            </div>
          )}
          {inked > 1 && (
            <SegmentedControl
              label="Apply auto-crop"
              value={apply}
              onChange={onApply}
              options={[
                { value: "per-page", label: "Each page its own box" },
                { value: "uniform", label: "Same box on every page" },
              ]}
            />
          )}
        </>
      )}
    </div>
  );
}

export default CropRunner;
