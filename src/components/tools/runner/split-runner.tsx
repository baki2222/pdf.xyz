"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { AlertTriangle, Download, Scissors } from "lucide-react";
import { splitPdf } from "@/lib/pdf/engine";
// Type-only: the split modes (with the page assembler they copy pages
// through, ~7.6 KB gz) load with the document, not with the page.
import type { OutlineBookmark } from "@/lib/pdf/split-modes";
const loadSplitModes = () => import("@/lib/pdf/split-modes");
import {
  formatPageNumbers,
  parseRanges,
  rangeToIndices,
  rangesEveryN,
  rangesFromStarts,
  rangesPerPage,
} from "@/lib/pdf/ranges";
import { buildSplitParts, oddEvenParts } from "@/lib/pdf/split-parts";
import type { NamedBytes, SplitPart } from "@/lib/pdf/types";
import { planTextSplit } from "@/lib/pdf/split-text";
import {
  SPLIT_NAME_TOKENS,
  matchedTextTitle,
  splitFileNames,
} from "@/lib/pdf/split-names";
import {
  SPLIT_MODE_LABEL,
  SPLIT_MODES,
  type SplitMode,
} from "@/lib/pdf/offered-kinds";
import { downloadBytes, totalBytes } from "@/lib/pdf/browser";
import {
  SPLIT_MB,
  SPLIT_SIZE_LABEL,
  SPLIT_SIZE_MIN_MB,
  SPLIT_SIZE_STEP_MB,
} from "@/lib/pdf/split-size";
import { baseName, outputName } from "@/lib/pdf/files";
import { buttonVariants } from "@/components/ui/button";
import { cn, formatBytes } from "@/lib/utils";
import {
  ChipButton,
  ErrorNote,
  ResultPanel,
  RunButton,
  RunnerSection,
  Spinner,
  errorMessage,
  useAsyncRun,
  outputFile,
} from "./runner-kit";
import { RunBar } from "./run-bar";
import { FileHeader, SinglePdfRunner } from "./single-pdf-runner";
import { OwnerPasswordDoor } from "./owner-password-door";
import type { LoadedPdf } from "./use-single-pdf";
import { useZipDownload } from "./use-zip-download";
import { NoSelectableTextNote } from "./no-text-note";
import { LazyPagePicker } from "./page-picker-lazy";
import {
  cutsInRanges,
  pageListText,
  pagesInText,
  partsOfEachPage,
  rangesTextFromCuts,
} from "./page-picker-text";

/** The modes offered — the same list the tool page counts (`offered-kinds`). */
const MODES: { id: SplitMode; label: string }[] = SPLIT_MODES.map((id) => ({
  id,
  label: SPLIT_MODE_LABEL[id],
}));

/** Under the cut picker (audit split-pdf#3); the tool page's step agrees. */
export const CUT_NOTE =
  "Or press the scissors under a page to cut after it. A cut rewrites the ranges above so that they cover every page, one file per run of pages between cuts; the badge on each page is the file it lands in, or the files where ranges overlap.";

/**
 * Under the picker while Merge is ticked. The run makes ONE file, so there is
 * nothing to cut and no file to badge: the pages are picked instead, and a
 * press writes the field in page order (`pageListText`), which is the order
 * the merged file then holds them in.
 */
export const MERGE_PICK_NOTE =
  "Or press the pages to pick them. With Merge ticked there is one file, so nothing is cut: a press rewrites the ranges above in page order, and the file holds the pressed pages from first to last. Type the ranges to set another order.";

/** What a split produced, and what the receipt has to say about it. */
interface SplitOutcome {
  files: NamedBytes[];
  /** 1-based pages that alone are over a by-size target. */
  oversized: number[];
  /** The pages the split meant to write, for the receipt's re-count. */
  expectedPages: number;
}

/**
 * A previewed part, with the bookmark that starts it in "By bookmarks", and
 * the title its file may be named after (a bookmark's, or By text's match).
 */
type PreviewPart = SplitPart & { label?: string; title?: string };

/** Under the name pattern field: what each placeholder becomes. */
export const NAME_PATTERN_NOTE = `Leave it empty for the usual names. ${SPLIT_NAME_TOKENS[0]} is your file's name, ${SPLIT_NAME_TOKENS[1]} the file's number, ${SPLIT_NAME_TOKENS[2]} its pages and ${SPLIT_NAME_TOKENS[3]} its bookmark or matched text. A name used twice gets a number added.`;

export function SplitRunner() {
  return (
    <OwnerPasswordDoor
      tool="split-pdf"
      toolName="Split PDF"
      editor={(pdf, reset) => <SplitEditor pdf={pdf} onReset={reset} />}
    >
      {(errorAside, editor) => (
        <SinglePdfRunner
          hint="One PDF · it stays on your device"
          handoffSlug="split-pdf"
          toolName="Split PDF"
          errorAside={errorAside}
        >
          {editor}
        </SinglePdfRunner>
      )}
    </OwnerPasswordDoor>
  );
}

/** A first target near half the file, so the default size split is ~2 parts. */
function defaultTargetMb(bytes: number): number {
  return Math.max(0.1, Math.round((bytes / SPLIT_MB / 2) * 10) / 10);
}

export function SplitEditor({
  pdf,
  onReset,
}: {
  pdf: LoadedPdf;
  onReset: () => void;
}) {
  const [mode, setMode] = useState<SplitMode>("ranges");
  const [rangeInput, setRangeInput] = useState(() => {
    const half = Math.max(1, Math.ceil(pdf.pageCount / 2));
    return pdf.pageCount > 1 ? `1-${half}, ${half + 1}-${pdf.pageCount}` : "1";
  });
  const [mergeRanges, setMergeRanges] = useState(false);
  // The raw text of "Pages per file", validated where it is used: coercing it
  // on every keystroke snapped a cleared field back to 1, so typing 5 made 15.
  const [sizeInput, setSizeInput] = useState("1");
  const [targetMb, setTargetMb] = useState(() =>
    String(defaultTargetMb(pdf.file.size)),
  );
  // `null` while the outline is read; a PDF that cannot be read for it has
  // no bookmarks to offer.
  // Every bookmark down to the deepest level offered, with its level.
  const [marks, setMarks] = useState<OutlineBookmark[] | null>(null);
  // By bookmarks: the level it cuts at (audit split-pdf#7). Level 1, the
  // top-level bookmarks, is what By bookmarks always cut at.
  const [bookmarkLevel, setBookmarkLevel] = useState(1);
  const { zipping, zipError, downloadZip } = useZipDownload();
  const { busy, error, result, run, reset } = useAsyncRun<SplitOutcome>();
  const mergeId = useId();
  const bookmarksNoteId = useId();
  const textCaseId = useId();
  // By bookmarks: name each file after its bookmark (audit split-pdf#5).
  const [nameByBookmark, setNameByBookmark] = useState(true);
  const nameByBookmarkId = useId();
  const levelLabelId = useId();
  // By text: name each file after the text its first page matched.
  const [nameByText, setNameByText] = useState(true);
  const nameByTextId = useId();
  // Every mode: a name pattern such as {name}-part-{n} (audit split-pdf#5).
  const [namePattern, setNamePattern] = useState("");
  const namePatternId = useId();
  const namePatternNoteId = useId();
  const [textQuery, setTextQuery] = useState("");
  const [textCase, setTextCase] = useState(false);
  // Each page's selectable text, read the first time "By text" is chosen.
  const [pageTexts, setPageTexts] = useState<
    { pageNumber: number; text: string }[] | null
  >(null);
  const [textError, setTextError] = useState<string | null>(null);

  useEffect(() => {
    if (mode !== "text" || pageTexts !== null || textError !== null) return;
    let live = true;
    const read = async () => {
      const { extractPdfText } = await import("@/lib/pdf/text");
      return extractPdfText(pdf.bytes);
    };
    read()
      .then((done) => live && setPageTexts(done.pages))
      .catch((err: unknown) => live && setTextError(errorMessage(err)));
    return () => {
      live = false;
    };
  }, [mode, pageTexts, textError, pdf.bytes]);

  const textPlan = useMemo(
    () =>
      pageTexts && mode === "text"
        ? planTextSplit(pageTexts, textQuery, textCase)
        : null,
    [pageTexts, mode, textQuery, textCase],
  );

  useEffect(() => {
    let live = true;
    loadSplitModes()
      .then(({ readOutlineBookmarks }) => readOutlineBookmarks(pdf.bytes))
      .then((found) => live && setMarks(found))
      .catch(() => live && setMarks([]));
    return () => {
      live = false;
    };
  }, [pdf.bytes]);

  // Offered when ANY level has a bookmark that opens a page: a book's title
  // bookmark often opens nothing and only holds the chapters (review of
  // split-pdf#7, 2026-12-06: this asked for level 1 and greyed that out).
  const noBookmarks = marks !== null && marks.length === 0;
  // The levels this PDF has bookmarks at, top first: the choice is offered
  // only when there is more than one.
  const bookmarkLevels = useMemo(
    () => [...new Set((marks ?? []).map((m) => m.level))].sort((a, b) => a - b),
    [marks],
  );
  // The level chosen, or the shallowest one this PDF has.
  const level = bookmarkLevels.includes(bookmarkLevel)
    ? bookmarkLevel
    : (bookmarkLevels[0] ?? 1);
  // Every bookmark down to the level: a childless top-level bookmark (an
  // appendix) still starts a file at level 2. Two on one page start one
  // file, named after the deeper one (a chapter, not its part).
  const levelMarks = useMemo(() => {
    if (!marks) return null;
    const byPage = new Map<number, OutlineBookmark>();
    for (const m of marks) {
      const seen = byPage.get(m.pageIndex);
      if (m.level <= level && (!seen || m.level > seen.level)) {
        byPage.set(m.pageIndex, m);
      }
    }
    return [...byPage.values()];
  }, [marks, level]);
  const targetBytes = Number(targetMb) * SPLIT_MB;
  const size = Number(sizeInput);
  const sizeValid =
    sizeInput.trim() !== "" && Number.isInteger(size) && size >= 1;

  const { parts, previewError } = useMemo((): {
    parts: PreviewPart[];
    previewError: string | null;
  } => {
    const base = baseName(pdf.file.name);
    function planParts(base: string): {
      parts: PreviewPart[];
      previewError: string | null;
    } {
      try {
        if (mode === "ranges") {
          if (mergeRanges) {
            return {
              parts: [
                {
                  name: outputName(pdf.file.name, "split"),
                  indices: parseRanges(rangeInput, pdf.pageCount).flatMap(
                    rangeToIndices,
                  ),
                },
              ],
              previewError: null,
            };
          }
          return {
            parts: buildSplitParts(
              base,
              parseRanges(rangeInput, pdf.pageCount),
            ),
            previewError: null,
          };
        }
        if (mode === "everyN") {
          if (!sizeValid) {
            return {
              parts: [],
              previewError:
                "Enter a whole number of pages per file, 1 or more.",
            };
          }
          return {
            parts: buildSplitParts(base, rangesEveryN(pdf.pageCount, size)),
            previewError: null,
          };
        }
        if (mode === "size") {
          // The parts are only known once each is built and measured.
          return {
            parts: [],
            previewError:
              Number.isFinite(targetBytes) && targetBytes > 0
                ? null
                : "Enter a maximum size per file greater than zero.",
          };
        }
        if (mode === "bookmarks") {
          if (!levelMarks || levelMarks.length === 0) {
            return { parts: [], previewError: null };
          }
          const ranges = rangesFromStarts(
            levelMarks.map((m) => m.pageIndex),
            pdf.pageCount,
          );
          const titleAt = new Map<number, string>();
          for (const m of levelMarks) {
            if (!titleAt.has(m.pageIndex)) titleAt.set(m.pageIndex, m.title);
          }
          const titles = ranges.map((r) => titleAt.get(r.start));
          return {
            parts: buildSplitParts(
              base,
              ranges,
              nameByBookmark ? titles : undefined,
            ).map((part, i) => ({
              ...part,
              label:
                titleAt.get(ranges[i]!.start) ?? "Before the first bookmark",
              title: nameByBookmark ? titles[i] : undefined,
            })),
            previewError: null,
          };
        }
        if (mode === "oddEven") {
          return {
            parts: oddEvenParts(base, pdf.pageCount),
            previewError: null,
          };
        }
        if (mode === "text") {
          if (!textPlan || textPlan.ranges.length === 0) {
            return { parts: [], previewError: null };
          }
          const matched = new Set(textPlan.matched);
          return {
            parts: buildSplitParts(base, textPlan.ranges).map((part, i) => {
              const start = textPlan.ranges[i]!.start;
              const text = pageTexts?.find(
                (page) => page.pageNumber === start + 1,
              )?.text;
              return {
                ...part,
                label: matched.has(start)
                  ? `Starts at page ${start + 1}, which contains the text`
                  : "Before the first page with the text",
                title:
                  nameByText && matched.has(start) && text !== undefined
                    ? matchedTextTitle(text, textQuery, textCase)
                    : undefined,
              };
            }),
            previewError: null,
          };
        }
        return {
          parts: buildSplitParts(base, rangesPerPage(pdf.pageCount)),
          previewError: null,
        };
      } catch (err) {
        return { parts: [], previewError: errorMessage(err) };
      }
    }
    const planned = planParts(base);
    // A typed pattern renames every part; By text's matched-text names need
    // no pattern. The default names are untouched otherwise.
    const titled = planned.parts.some((part) => part.title !== undefined);
    if (!namePattern.trim() && !(mode === "text" && titled)) return planned;
    const names = splitFileNames(base, planned.parts, namePattern);
    return {
      ...planned,
      parts: planned.parts.map((part, i) => ({ ...part, name: names[i]! })),
    };
  }, [
    pdf,
    mode,
    rangeInput,
    mergeRanges,
    size,
    sizeValid,
    levelMarks,
    nameByBookmark,
    targetBytes,
    textPlan,
    nameByText,
    pageTexts,
    textQuery,
    textCase,
    namePattern,
  ]);

  const onSplit = () =>
    run(async (): Promise<SplitOutcome> => {
      if (mode === "size") {
        const { splitPdfBySize } = await loadSplitModes();
        const { files, oversized } = await splitPdfBySize(
          pdf.bytes,
          targetBytes,
          baseName(pdf.file.name),
        );
        const names = namePattern.trim()
          ? splitFileNames(baseName(pdf.file.name), files, namePattern)
          : files.map((file) => file.name);
        return {
          files: files.map(({ bytes }, i) => ({ name: names[i]!, bytes })),
          oversized: oversized.map((i) => i + 1),
          expectedPages: pdf.pageCount,
        };
      }
      if (mode === "ranges" && mergeRanges) {
        const part = parts[0]!;
        const { combineRanges } = await loadSplitModes();
        const bytes = await combineRanges(
          pdf.bytes,
          parseRanges(rangeInput, pdf.pageCount),
        );
        return {
          files: [{ name: part.name, bytes }],
          oversized: [],
          expectedPages: part.indices.length,
        };
      }
      return {
        files: await splitPdf(pdf.bytes, parts),
        oversized: [],
        expectedPages: parts.reduce((n, part) => n + part.indices.length, 0),
      };
    });

  const downloadResult = async (files: NamedBytes[]) => {
    if (files.length === 1) {
      downloadBytes(files[0]!.bytes, files[0]!.name);
      return;
    }
    await downloadZip(files, outputName(pdf.file.name, "split", "zip"));
  };

  if (result) {
    const { files, oversized } = result;
    return (
      <ResultPanel
        title="PDF split"
        summary={`${files.length} file${files.length === 1 ? "" : "s"} created · ${formatBytes(totalBytes(files))} total`}
        onReset={onReset}
        // Each part, as the PDF it is (several download as one ZIP).
        output={files.map((part) => outputFile(part.bytes, part.name))}
        onAdjust={reset}
        expectedPages={result.expectedPages}
      >
        {oversized.length > 0 && (
          <p
            role="status"
            className="border-warn/40 bg-warn/10 text-warn rounded-panel flex items-start gap-2 border px-4 py-3 text-sm"
          >
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              {oversized.length === 1 ? "Page" : "Pages"}{" "}
              {formatPageNumbers(oversized)}{" "}
              {oversized.length === 1 ? "is" : "are"} bigger than {targetMb} MB
              on {oversized.length === 1 ? "its" : "their"} own, so{" "}
              {oversized.length === 1 ? "it is" : "each is"} a file of{" "}
              {oversized.length === 1 ? "its" : "their"} own over that size.
              Splitting cannot make one page smaller; Compress PDF can.
            </span>
          </p>
        )}
        {zipError && <ErrorNote message={zipError} />}
        <button
          type="button"
          onClick={() => {
            if (!zipping) void downloadResult(files);
          }}
          aria-disabled={zipping || undefined}
          aria-busy={zipping}
          className={buttonVariants({ variant: "primary", size: "lg" })}
        >
          {zipping ? (
            <>
              <Spinner />
              Zipping…
            </>
          ) : (
            <>
              <Download className="size-4" aria-hidden />
              {files.length === 1
                ? "Download PDF"
                : `Download ZIP (${files.length} files)`}
            </>
          )}
        </button>
      </ResultPanel>
    );
  }

  const runLabel =
    mode === "size"
      ? `Split by size`
      : `Split into ${parts.length} file${parts.length === 1 ? "" : "s"}`;
  const cannotRun =
    Boolean(previewError) || (mode === "size" ? false : parts.length === 0);

  return (
    <div className="flex flex-col gap-5">
      <FileHeader pdf={pdf} />

      <RunnerSection title="How to split">
        <div className="border-line bg-wash rounded-ctl inline-flex flex-wrap gap-1 border p-1">
          {MODES.map((m) => {
            const off = m.id === "bookmarks" && noBookmarks;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => {
                  if (!off) setMode(m.id);
                }}
                aria-pressed={mode === m.id}
                aria-disabled={off || undefined}
                aria-describedby={off ? bookmarksNoteId : undefined}
                className={cn(
                  "rounded-tag h-11 px-3.5 py-1.5 text-xs font-medium transition",
                  mode === m.id ? "bg-invert text-fg-invert" : "text-muted",
                  // One hover ink per branch: cn() joins, it does not merge.
                  off
                    ? "cursor-not-allowed opacity-50 hover:text-current"
                    : mode !== m.id && "hover:text-fg",
                )}
              >
                {m.label}
              </button>
            );
          })}
        </div>
        {noBookmarks && (
          <p id={bookmarksNoteId} className="text-muted mt-2 text-xs">
            By bookmarks is unavailable: none of this PDF&apos;s bookmarks, down
            to level 3, opens one of its pages.
          </p>
        )}
      </RunnerSection>

      {mode === "ranges" && (
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-2">
            <span className="text-muted text-sm">
              {mergeRanges
                ? "Page ranges — all in one file"
                : "Page ranges — one file per range"}
            </span>
            <input
              type="text"
              value={rangeInput}
              onChange={(e) => setRangeInput(e.target.value)}
              placeholder="e.g. 1-3, 4-6, 7-"
              spellCheck={false}
              className="bg-canvas/60 border-line text-fg focus:border-accent/40 focus:ring-accent/50 rounded-ctl h-11 border px-3.5 py-2.5 text-sm transition outline-none focus:ring-2"
            />
            <span className="text-muted text-xs">
              Use commas to separate ranges. Ranges are inclusive, e.g.{" "}
              <code className="text-muted">1-3, 8, 10-</code>.
            </span>
          </label>
          <label
            htmlFor={mergeId}
            className="text-fg flex items-start gap-2 text-sm"
          >
            <input
              id={mergeId}
              type="checkbox"
              checked={mergeRanges}
              onChange={(e) => setMergeRanges(e.target.checked)}
              className="mt-0.5"
            />
            <span>
              Merge selected ranges into one file
              <span className="text-muted block text-xs">
                The ranges&apos; pages, in the order you typed them.
              </span>
            </span>
          </label>
          {pdf.pageCount > 1 && !mergeRanges && (
            <div className="flex flex-col gap-2">
              <p className="text-muted text-xs">{CUT_NOTE}</p>
              <LazyPagePicker
                bytes={pdf.bytes}
                pageCount={pdf.pageCount}
                rotations={pdf.rotations}
                mode="cut"
                label="Pages — cut after a page to start a new file"
                value={cutsInRanges(rangeInput, pdf.pageCount)}
                partOf={partsOfEachPage(rangeInput, pdf.pageCount)}
                onChange={(cuts) =>
                  setRangeInput(rangesTextFromCuts(cuts, pdf.pageCount))
                }
              />
            </div>
          )}
          {pdf.pageCount > 1 && mergeRanges && (
            <div className="flex flex-col gap-2">
              <p className="text-muted text-xs">{MERGE_PICK_NOTE}</p>
              <LazyPagePicker
                bytes={pdf.bytes}
                pageCount={pdf.pageCount}
                rotations={pdf.rotations}
                mode="select"
                label="Pages — press a page to put it in the one file"
                value={pagesInText(rangeInput, pdf.pageCount)}
                onChange={(pages) => setRangeInput(pageListText(pages))}
              />
            </div>
          )}
        </div>
      )}

      {mode === "everyN" && (
        <label className="flex flex-col gap-2">
          <span className="text-muted text-sm">Pages per file</span>
          <input
            type="number"
            min={1}
            max={pdf.pageCount}
            step={1}
            inputMode="numeric"
            value={sizeInput}
            onChange={(e) => setSizeInput(e.target.value)}
            className="bg-canvas/60 border-line text-fg focus:border-accent/40 focus:ring-accent/50 rounded-ctl w-32 border px-3.5 py-2.5 text-sm transition outline-none focus:ring-2"
          />
        </label>
      )}

      {mode === "oddEven" && (
        <p className="text-muted text-sm">
          Pages 1, 3, 5 and so on go into one file, pages 2, 4, 6 and so on into
          another: the fronts and the backs of a double-sided scan.
          {pdf.pageCount < 2 && " This PDF has one page, so there is one file."}
        </p>
      )}

      {mode === "perPage" && (
        <p className="text-muted text-sm">
          Every page becomes its own PDF — {pdf.pageCount} files in total.
        </p>
      )}

      {mode === "size" && (
        <label className="flex flex-col gap-2">
          <span className="text-muted text-sm">{SPLIT_SIZE_LABEL}</span>
          <input
            type="number"
            min={SPLIT_SIZE_MIN_MB}
            step={SPLIT_SIZE_STEP_MB}
            inputMode="decimal"
            value={targetMb}
            onChange={(e) => setTargetMb(e.target.value)}
            className="bg-canvas/60 border-line text-fg focus:border-accent/40 focus:ring-accent/50 rounded-ctl w-32 border px-3.5 py-2.5 text-sm transition outline-none focus:ring-2"
          />
          <span className="text-muted text-xs">
            Pages stay in order. Each file gets as many pages as fit, measured
            by building the file, not estimated. A page bigger than the limit on
            its own becomes a file of its own, and the result says so.
          </span>
        </label>
      )}

      {mode === "bookmarks" && marks === null && (
        <p className="text-muted inline-flex items-center gap-2 text-sm">
          <Spinner />
          Reading bookmarks…
        </p>
      )}
      {mode === "bookmarks" && marks !== null && marks.length > 0 && (
        <p className="text-muted text-sm">
          {level === 1
            ? "A new file starts at each top-level bookmark's page."
            : `A new file starts at the page of every bookmark down to level ${level}. When two start on the same page, the file is named after the deeper one.`}{" "}
          Pages before the first bookmark become a file of their own.
        </p>
      )}
      {mode === "bookmarks" && bookmarkLevels.length > 1 && (
        <div className="flex flex-col gap-2">
          <span id={levelLabelId} className="text-muted text-sm">
            Bookmark level
          </span>
          <div
            role="group"
            aria-labelledby={levelLabelId}
            className="flex flex-wrap gap-2"
          >
            {bookmarkLevels.map((choice) => (
              <ChipButton
                key={choice}
                onClick={() => setBookmarkLevel(choice)}
                disabled={busy}
                active={choice === level}
              >
                {choice === 1 ? "1 (top level)" : String(choice)}
              </ChipButton>
            ))}
          </div>
          <span className="text-muted text-xs">
            Level 2 is the bookmarks inside the top-level ones, such as the
            chapters under a book&apos;s title.
          </span>
        </div>
      )}
      {mode === "bookmarks" && marks !== null && marks.length > 0 && (
        <label
          htmlFor={nameByBookmarkId}
          className="text-fg flex min-h-11 items-center gap-2 text-sm"
        >
          <input
            id={nameByBookmarkId}
            type="checkbox"
            checked={nameByBookmark}
            onChange={(e) => setNameByBookmark(e.target.checked)}
          />
          <span>Name each file after its bookmark</span>
        </label>
      )}

      {mode === "text" && (
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-2">
            <span className="text-muted text-sm">
              Start a new file at every page containing
            </span>
            <input
              type="text"
              value={textQuery}
              onChange={(e) => setTextQuery(e.target.value)}
              placeholder="e.g. Invoice number"
              spellCheck={false}
              className="bg-canvas/60 border-line text-fg focus:border-accent/40 focus:ring-accent/50 rounded-ctl h-11 border px-3.5 py-2.5 text-sm transition outline-none focus:ring-2"
            />
          </label>
          <label
            htmlFor={textCaseId}
            className="text-fg flex items-start gap-2 text-sm"
          >
            <input
              id={textCaseId}
              type="checkbox"
              checked={textCase}
              onChange={(e) => setTextCase(e.target.checked)}
              className="mt-0.5"
            />
            <span>Match case</span>
          </label>
          <label
            htmlFor={nameByTextId}
            className="text-fg flex min-h-11 items-center gap-2 text-sm"
          >
            <input
              id={nameByTextId}
              type="checkbox"
              checked={nameByText}
              onChange={(e) => setNameByText(e.target.checked)}
            />
            <span>Name each file after the text it starts with</span>
          </label>
          {pageTexts === null && textError === null && (
            <p className="text-muted inline-flex items-center gap-2 text-sm">
              <Spinner />
              Reading the PDF&apos;s text…
            </p>
          )}
          {textError && (
            <>
              <ErrorNote message={textError} />
              <button
                type="button"
                onClick={() => setTextError(null)}
                className="text-fg min-h-11 self-start text-sm font-semibold underline underline-offset-2"
              >
                Try again
              </button>
            </>
          )}
          {textPlan && textPlan.noText.length === pdf.pageCount && (
            <NoSelectableTextNote extra="Then split the recognized copy here." />
          )}
          {textPlan &&
            textPlan.noText.length > 0 &&
            textPlan.noText.length < pdf.pageCount && (
              <p className="text-muted text-xs">
                {textPlan.noText.length === 1 ? "Page" : "Pages"}{" "}
                {formatPageNumbers(textPlan.noText)}{" "}
                {textPlan.noText.length === 1 ? "has" : "have"} no selectable
                text, so {textPlan.noText.length === 1 ? "it" : "they"}{" "}
                can&apos;t start a file and{" "}
                {textPlan.noText.length === 1 ? "stays" : "stay"} with the pages
                before {textPlan.noText.length === 1 ? "it" : "them"}.
              </p>
            )}
          {textPlan &&
            textQuery.trim().length > 0 &&
            textPlan.matched.length === 0 &&
            textPlan.noText.length < pdf.pageCount && (
              <p className="text-muted text-sm" role="status">
                No page contains “{textQuery.trim()}”.
              </p>
            )}
        </div>
      )}

      <label htmlFor={namePatternId} className="flex flex-col gap-2">
        <span className="text-muted text-sm">File names (optional)</span>
        <input
          id={namePatternId}
          type="text"
          value={namePattern}
          onChange={(e) => setNamePattern(e.target.value)}
          placeholder="e.g. {name}-part-{n}"
          spellCheck={false}
          aria-describedby={namePatternNoteId}
          className="bg-canvas/60 border-line text-fg focus:border-accent/40 focus:ring-accent/50 rounded-ctl h-11 border px-3.5 py-2.5 text-sm transition outline-none focus:ring-2"
        />
        <span id={namePatternNoteId} className="text-muted text-xs">
          {NAME_PATTERN_NOTE}
        </span>
      </label>

      {previewError ? (
        <ErrorNote message={previewError} />
      ) : (
        parts.length > 0 && (
          <RunnerSection
            title={`Preview · ${parts.length} file${parts.length === 1 ? "" : "s"}`}
          >
            {/* Nothing inside takes focus, so the list itself does: a
                keyboard can scroll it (axe scrollable-region-focusable). */}
            <ul
              aria-label="Files this split will make"
              tabIndex={0}
              className="focus-visible:ring-ok/50 flex max-h-52 flex-col gap-1.5 overflow-auto pr-1 outline-none focus-visible:ring-2"
            >
              {parts.map((part, i) => (
                <li
                  key={part.name}
                  className="border-line bg-wash rounded-ctl flex items-center gap-3 border px-3 py-2 text-sm"
                >
                  <span className="bg-wash text-muted rounded-tag tnum grid size-6 shrink-0 place-items-center text-xs font-semibold">
                    {i + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="text-muted block truncate">
                      {part.name}
                    </span>
                    {part.label !== undefined && (
                      <span className="text-muted block truncate text-xs">
                        {part.label || "Untitled bookmark"}
                      </span>
                    )}
                  </span>
                  <span className="text-muted shrink-0 text-xs">
                    {part.indices.length} page
                    {part.indices.length === 1 ? "" : "s"}
                  </span>
                </li>
              ))}
            </ul>
          </RunnerSection>
        )
      )}

      {error && <ErrorNote message={error} />}

      <RunBar>
        <div className="flex justify-end">
          <RunButton
            onClick={onSplit}
            busy={busy}
            disabled={cannotRun}
            busyLabel="Splitting…"
          >
            <Scissors className="size-4" aria-hidden />
            {runLabel}
          </RunButton>
        </div>
      </RunBar>
    </div>
  );
}

export default SplitRunner;
