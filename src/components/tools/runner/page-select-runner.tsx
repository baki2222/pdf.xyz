"use client";

import { RunReason } from "@/components/tools/runner/run-reason";
import { useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { Download, FileOutput, MousePointerClick, Trash2 } from "lucide-react";
import { deletePages, extractPages } from "@/lib/pdf/engine";
import { parsePageList } from "@/lib/pdf/ranges";
import { downloadBytes } from "@/lib/pdf/browser";
import { outputName } from "@/lib/pdf/files";
import { buttonVariants } from "@/components/ui/button";
import { formatBytes } from "@/lib/utils";
import {
  ChipButton,
  ErrorNote,
  PreviewStatus,
  ResultPanel,
  RunButton,
  RunnerSection,
  errorMessage,
  outputFile,
  useAsyncRun,
} from "./runner-kit";
import { RunBar } from "./run-bar";
import {
  allIndices,
  evenPages,
  invertSelection,
  isAllSelected,
  oddPages,
  selectRange,
  toggleIndex,
} from "./selection";
import { PageTile } from "./page-tile";
import { LazyPageZoomDialog, ZoomButton } from "./page-zoom-lazy";
import { FileHeader, SinglePdfRunner } from "./single-pdf-runner";
import { usePdfThumbnails } from "./use-pdf-thumbnails";
import type { LoadedPdf } from "./use-single-pdf";
import { lazyPart } from "../lazy-part";

type Mode = "extract" | "delete";

interface ModeConfig {
  actionIcon: typeof FileOutput;
  actionLabel: (n: number) => string;
  busyLabel: string;
  helper: (selected: number) => string;
  emptyHint: string;
  /** Suffix appended to the source name for the download, e.g. "extracted". */
  outputSuffix: string;
  resultTitle: string;
  resultSummary: (selected: number, total: number) => string;
  /** Delete can't remove every page, so it disables when all are selected. */
  disallowSelectAll: boolean;
}

const CONFIG: Record<Mode, ModeConfig> = {
  extract: {
    actionIcon: FileOutput,
    actionLabel: (n) => `Extract ${n} page${n === 1 ? "" : "s"}`,
    busyLabel: "Extracting…",
    helper: (n) =>
      n === 0
        ? "Select the pages to pull into a new PDF."
        : `${n} page${n === 1 ? "" : "s"} will be exported.`,
    emptyHint: "One PDF · pick the pages to keep",
    outputSuffix: "extracted",
    resultTitle: "Pages extracted",
    resultSummary: (n) =>
      `${n} page${n === 1 ? "" : "s"} exported to a new PDF`,
    disallowSelectAll: false,
  },
  delete: {
    actionIcon: Trash2,
    actionLabel: (n) => `Delete ${n} page${n === 1 ? "" : "s"}`,
    busyLabel: "Deleting…",
    helper: (n) =>
      n === 0
        ? "Select the pages to remove."
        : `${n} page${n === 1 ? "" : "s"} will be removed.`,
    emptyHint: "One PDF · pick the pages to remove",
    outputSuffix: "pages-removed",
    resultTitle: "Pages removed",
    resultSummary: (n, total) =>
      `${n} removed · ${total - n} page${total - n === 1 ? "" : "s"} remaining`,
    disallowSelectAll: true,
  },
};

/**
 * The two tools' names, as the catalogue spells them — not a second spelling:
 * this read "Remove Pages" while the catalogue, the H1 and every link said
 * "Delete Pages". WAS a lookup in the tool directory (`getToolEntry`), which
 * put every tool's row in these pages' first load for one name; since
 * 2026-11-09 the names are here and `linked-tool-names.test.ts` holds each
 * to the catalogue.
 */
export const PAGE_SELECT_TOOLS = {
  extract: { slug: "extract-pages", name: "Extract Pages" },
  delete: { slug: "remove-pages", name: "Delete Pages" },
} as const satisfies Record<Mode, { slug: string; name: string }>;

/**
 * The owner-password field, its refusal and the opened file's note
 * (`./owner-password-pdf`, over `./owner-password`), fetched only when an
 * encrypted file has been refused, or the field opened one.
 */
const OwnerPdfRefusal = dynamic(
  lazyPart(() => import("./owner-password-pdf").then((m) => m.OwnerPdfRefusal)),
  { loading: () => null },
);
const OwnedPdf = dynamic(
  lazyPart(() => import("./owner-password-pdf").then((m) => m.OwnedPdf)),
  { loading: () => null },
);

/**
 * An encrypted PDF is refused as it opens; under the refusal, the
 * owner-password field (competitor-audit backlog #11). The extracted or
 * remaining pages are a NEW file with no encryption, so only the owner
 * password may open it here (`openForCopy`): the open password of a file
 * whose author restricts it, or none, is refused with the reason. The open
 * password of a file whose author restricts NOTHING opens it, and the new
 * PDF drops that password: no restriction is lifted, as in Grayscale PDF.
 */
export function PageSelectRunner({ mode }: { mode: Mode }) {
  const config = CONFIG[mode];
  const { slug: handoffSlug, name: toolName } = PAGE_SELECT_TOOLS[mode];
  const [owned, setOwned] = useState<LoadedPdf | null>(null);
  if (owned)
    return (
      <OwnedPdf
        pdf={owned}
        tool={handoffSlug}
        toolName={toolName}
        onReset={() => setOwned(null)}
      >
        <PageSelectEditor
          pdf={owned}
          onReset={() => setOwned(null)}
          config={config}
        />
      </OwnedPdf>
    );
  return (
    <SinglePdfRunner
      hint={config.emptyHint}
      handoffSlug={handoffSlug}
      toolName={toolName}
      errorAside={(error) =>
        error.kind === "encrypted" ? (
          <OwnerPdfRefusal
            error={error}
            tool={handoffSlug}
            onOpened={setOwned}
          />
        ) : null
      }
    >
      {(pdf, reset) => (
        <PageSelectEditor pdf={pdf} onReset={reset} config={config} />
      )}
    </SinglePdfRunner>
  );
}

function PageSelectEditor({
  pdf,
  onReset,
  config,
}: {
  pdf: LoadedPdf;
  onReset: () => void;
  config: ModeConfig;
}) {
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [rangeInput, setRangeInput] = useState("");
  const [rangeError, setRangeError] = useState<string | null>(null);
  const anchorRef = useRef<number | null>(null);
  /**
   * The ticks as they were before the page box made its own; null while the
   * ticks are not the box's. They come back when the box is erased.
   */
  const beforeBoxRef = useRef<Set<number> | null>(null);
  // The page open in the enlarge dialog, if any.
  const [zoom, setZoom] = useState<number | null>(null);
  const { busy, error, result, run, reset } = useAsyncRun<Uint8Array>();
  const { thumbs, rendered, status, capped, eagerCount, requestPage, retry } =
    usePdfThumbnails(pdf.bytes, pdf.pageCount);

  const selectedList = useMemo(
    () => [...selected].sort((a, b) => a - b),
    [selected],
  );

  // THE BOX AND THE TICKS NEVER DISAGREE WHILE THE BUTTON IS ON (organize-1,
  // 2026-12-28: "10-12" in the box, "Delete 3 pages" on the button, and pages
  // 3 to 5 gone). A range that reads as pages is ticked as it is typed; text
  // that does not turns the button off; and ticks made any other way, all
  // through `tick`, empty the box.
  const tick = (next: Set<number> | ((prev: Set<number>) => Set<number>)) => {
    setSelected(next);
    beforeBoxRef.current = null;
    setRangeInput("");
    setRangeError(null);
  };

  // Click / Enter / Space toggles a page; holding Shift selects the range from
  // the last-touched page to this one (mouse or keyboard).
  const onSelectPage = (index: number, shiftKey: boolean) => {
    tick((prev) =>
      shiftKey && anchorRef.current !== null
        ? selectRange(prev, anchorRef.current, index, pdf.pageCount)
        : toggleIndex(prev, index),
    );
    anchorRef.current = index;
  };

  const selectAll = () => {
    tick(allIndices(pdf.pageCount));
    anchorRef.current = null;
  };
  const clear = () => {
    tick(new Set());
    anchorRef.current = null;
  };
  const invert = () => tick((prev) => invertSelection(prev, pdf.pageCount));
  // Pages 1, 3, 5… or 2, 4, 6… in one press: the fronts or the backs of a
  // duplex scan (audits extract-pages#4, remove-pages#2). The same helpers
  // and labels as Rotate PDF.
  const pickOdd = () => {
    tick(oddPages(pdf.pageCount));
    anchorRef.current = null;
  };
  const pickEven = () => {
    tick(evenPages(pdf.pageCount));
    anchorRef.current = null;
  };

  /** Enter and Select: the ticks are there already; say what is wrong. */
  const checkBox = () => {
    try {
      parsePageList(rangeInput, pdf.pageCount);
      setRangeError(null);
    } catch (err) {
      setRangeError(errorMessage(err));
    }
  };

  /** The pages the box names, or what is wrong with it; null when empty. */
  const readBox = (text: string): number[] | string | null => {
    if (text.trim() === "") return null;
    try {
      return parsePageList(text, pdf.pageCount);
    } catch (err) {
      return errorMessage(err);
    }
  };
  const box = readBox(rangeInput);
  const boxProblem = typeof box === "string" ? box : null;

  const onRangeInput = (text: string) => {
    setRangeInput(text);
    // An error waits until the box is left: "2-" is on its way to "2-4".
    setRangeError(null);
    const pages = readBox(text);
    if (Array.isArray(pages)) {
      beforeBoxRef.current ??= selected;
      setSelected(new Set(pages));
      anchorRef.current = null;
    } else if (beforeBoxRef.current) {
      // Erased, or no longer a range: "99" of 40 pages leaves no tick on 9.
      setSelected(beforeBoxRef.current);
      beforeBoxRef.current = null;
    }
  };

  const onRun = () =>
    run(() =>
      config === CONFIG.extract
        ? extractPages(pdf.bytes, selectedList)
        : deletePages(pdf.bytes, selectedList),
    );

  const allSelected = isAllSelected(selected, pdf.pageCount);
  const disabled =
    boxProblem !== null ||
    selected.size === 0 ||
    (config.disallowSelectAll && allSelected);

  if (result) {
    return (
      <ResultPanel
        title={config.resultTitle}
        summary={`${config.resultSummary(selected.size, pdf.pageCount)} · ${formatBytes(result.byteLength)}`}
        onReset={onReset}
        output={outputFile(
          result,
          outputName(pdf.file.name, config.outputSuffix),
        )}
        onAdjust={reset}
        expectedPages={
          config === CONFIG.extract
            ? selected.size
            : pdf.pageCount - selected.size
        }
      >
        <button
          type="button"
          onClick={() =>
            downloadBytes(
              result,
              outputName(pdf.file.name, config.outputSuffix),
            )
          }
          className={buttonVariants({ variant: "primary", size: "lg" })}
        >
          <Download className="size-4" aria-hidden />
          Download PDF
        </button>
      </ResultPanel>
    );
  }

  const ActionIcon = config.actionIcon;

  return (
    <div className="flex flex-col gap-5">
      <FileHeader pdf={pdf} />

      <RunnerSection
        title="Select pages"
        aside={
          <span className="text-muted text-xs">
            {config.helper(selected.size)}
          </span>
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          <ChipButton onClick={selectAll}>Select all</ChipButton>
          <ChipButton onClick={clear} disabled={selected.size === 0}>
            Clear
          </ChipButton>
          <ChipButton onClick={invert}>Invert</ChipButton>
          <ChipButton onClick={pickOdd}>Odd pages</ChipButton>
          <ChipButton onClick={pickEven} disabled={pdf.pageCount < 2}>
            Even pages
          </ChipButton>
          <span className="bg-wash mx-1 h-4 w-px" aria-hidden />
          <input
            type="text"
            value={rangeInput}
            onChange={(e) => onRangeInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && checkBox()}
            // Not on the way to a button here: most of them empty the box,
            // and an error drawn above a tile moves it from under the press.
            onBlur={(e) => {
              const to = e.relatedTarget;
              if (!to || to.hasAttribute("data-run-trigger"))
                setRangeError(boxProblem);
            }}
            placeholder="e.g. 1-3, 5"
            spellCheck={false}
            aria-label="Select pages by range"
            className="bg-canvas/60 border-line text-fg focus:border-accent/40 focus:ring-accent/50 rounded-ctl w-36 border px-3.5 py-1.5 text-xs transition outline-none focus:ring-2"
          />
          <ChipButton onClick={checkBox}>
            <MousePointerClick className="size-3.5" aria-hidden />
            Select
          </ChipButton>
        </div>
      </RunnerSection>

      {rangeError && <ErrorNote message={rangeError} />}

      <PreviewStatus
        rendered={rendered}
        total={pdf.pageCount}
        status={status}
        capped={capped}
        eager={eagerCount}
        onRetry={retry}
      />

      <div
        role="group"
        aria-label={`Pages — select the ones to ${config === CONFIG.extract ? "extract" : "remove"}. Shift-click to select a range.`}
        className="border-line bg-wash rounded-panel grid max-h-[58vh] grid-cols-2 gap-3 overflow-auto border p-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-8"
      >
        {pdf.rotations.map((rotation, i) => (
          // The enlarge button sits beside the tile, not inside it: the tile
          // is itself a button, and a button may not hold another.
          <div key={i} className="relative">
            <PageTile
              label={`Page ${i + 1}`}
              ariaLabel={`Page ${i + 1}`}
              rotation={rotation}
              thumbnail={thumbs[i]}
              loading={status === "rendering"}
              onEnterView={capped ? () => requestPage(i) : undefined}
              selectable
              selected={selected.has(i)}
              onSelect={(shiftKey) => onSelectPage(i, shiftKey)}
              className="h-full"
            />
            <span className="absolute top-2 right-2 z-10">
              <ZoomButton pageNumber={i + 1} onClick={() => setZoom(i)} />
            </span>
          </div>
        ))}
      </div>

      {zoom !== null && (
        <LazyPageZoomDialog
          bytes={pdf.bytes}
          pageCount={pdf.pageCount}
          index={zoom}
          onIndex={setZoom}
          selected={selected.has(zoom)}
          onToggle={() => {
            tick((prev) => toggleIndex(prev, zoom));
            anchorRef.current = zoom;
          }}
          onClose={() => setZoom(null)}
        />
      )}

      {error && <ErrorNote message={error} />}

      <RunBar>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          {config.disallowSelectAll && allSelected && (
            <p className="text-warn text-xs">
              You can&apos;t delete every page — deselect at least one.
            </p>
          )}
          <div className="sm:ml-auto">
            <RunReason
              reason={
                boxProblem !== null
                  ? "Check the page box first."
                  : selected.size === 0
                    ? "Select at least one page first."
                    : null
              }
            >
              {(describedBy) => (
                <RunButton
                  onClick={onRun}
                  busy={busy}
                  describedBy={describedBy}
                  disabled={disabled}
                  busyLabel={config.busyLabel}
                >
                  <ActionIcon className="size-4" aria-hidden />
                  {config.actionLabel(selected.size)}
                </RunButton>
              )}
            </RunReason>
          </div>
        </div>
      </RunBar>
    </div>
  );
}

export default PageSelectRunner;
