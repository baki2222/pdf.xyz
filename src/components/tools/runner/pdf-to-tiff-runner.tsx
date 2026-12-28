"use client";

import { useEffect, useRef, useState } from "react";
import { Download, FileArchive, Files, TriangleAlert } from "lucide-react";
import { announceOutcome } from "@/components/a11y/live-region";
import { downloadBlob } from "@/lib/pdf/browser";
import {
  cancelledRunNote,
  rasterCapNote,
  rasterPageSelection,
  skippedPagesNote,
  type RasterPageChoice,
} from "@/lib/pdf/pdf-to-image";
// Type-only: the converter loads when a run starts, not with the page.
import type { TiffRunPage } from "@/lib/pdf/pdf-to-tiff";
import type { TiffPageMode } from "@/lib/pdf/tiff-encode";
import {
  DEFAULT_TIFF_COLOR,
  DEFAULT_TIFF_FILES,
  DEFAULT_TIFF_RESOLUTION_ID,
  TIFF_COLORS,
  TIFF_FILES,
  TIFF_FILES_LABEL,
  TIFF_MAX_DEVICE_PX,
  TIFF_PREVIEW_LIMIT,
  TIFF_RESOLUTIONS,
  tiffBlackNote,
  tiffColor,
  tiffFullNote,
  tiffOutputName,
  tiffPageFacts,
  tiffPageName,
  tiffResolution,
  tiffShadeNote,
  tiffZipName,
  type TiffFilesId,
  type TiffResolutionId,
} from "@/lib/pdf/pdf-to-tiff-options";
import { buttonVariants } from "@/components/ui/button";
import { formatBytes } from "@/lib/utils";
import {
  ChipButton,
  ErrorNote,
  ResultPanel,
  RunButton,
  RunnerSection,
  Spinner,
  UndecodedImagesNotice,
  outputFile,
  useAsyncRun,
} from "./runner-kit";
import { RunBar } from "./run-bar";
import { FileHeader, SinglePdfRunner } from "./single-pdf-runner";
import { OwnerPasswordDoor } from "./owner-password-door";
import type { LoadedPdf } from "./use-single-pdf";
import { useZipDownload } from "./use-zip-download";
import { LazyPagePicker } from "./page-picker-lazy";
import { pageListText, pagesInText } from "./page-picker-text";

type Converter = typeof import("@/lib/pdf/pdf-to-tiff");

interface TiffResult {
  pages: TiffRunPage[];
  /** What Download saves: one TIFF, or one for each page. */
  files: { name: string; blob: Blob }[];
  mode: TiffPageMode;
  dpi: number;
  asked: number;
  failedPages: number[];
  cancelled: boolean;
  full: boolean;
  converter: Converter;
}

/** PDF to TIFF (audit catalogue-missing-tools#4, search-demand#9). */
export function PdfToTiffRunner() {
  return (
    <OwnerPasswordDoor
      tool="pdf-to-tiff"
      toolName="PDF to TIFF"
      writesPdf={false}
      editor={(pdf, reset) => <TiffEditor pdf={pdf} onStartOver={reset} />}
    >
      {(errorAside, editor) => (
        <SinglePdfRunner
          hint="One PDF · its pages become one TIFF, or a TIFF each, made in your browser"
          handoffSlug="pdf-to-tiff"
          toolName="PDF to TIFF"
          writesPdf={false}
          reader="pdfjs"
          errorAside={errorAside}
        >
          {editor}
        </SinglePdfRunner>
      )}
    </OwnerPasswordDoor>
  );
}

function TiffEditor({
  pdf,
  onStartOver,
}: {
  pdf: LoadedPdf;
  onStartOver: () => void;
}) {
  const { busy, error, result, run, reset } = useAsyncRun<TiffResult | null>();
  const [resolutionId, setResolutionId] = useState<TiffResolutionId>(
    DEFAULT_TIFF_RESOLUTION_ID,
  );
  const [mode, setMode] = useState<TiffPageMode>(DEFAULT_TIFF_COLOR);
  const [files, setFiles] = useState<TiffFilesId>(DEFAULT_TIFF_FILES);
  const [pageChoice, setPageChoice] = useState<RasterPageChoice>({
    mode: "all",
    range: "",
  });
  const [progress, setProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // Stopped by the reader, told apart from an unmount, which keeps nothing.
  const cancelledRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);

  let selection: number[] = [];
  let rangeError: string | null = null;
  try {
    selection = rasterPageSelection(pageChoice, pdf.pageCount);
  } catch (err) {
    rangeError = err instanceof Error ? err.message : String(err);
  }
  const count = selection.length;

  const onRun = () => {
    if (count === 0) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const { dpi } = tiffResolution(resolutionId);
    setProgress({ done: 0, total: count });
    void run(async () => {
      const failedPages: number[] = [];
      let firstFailure = "";
      const converter = await import("@/lib/pdf/pdf-to-tiff");
      const { pages, full } = await converter.convertPdfToTiff(pdf.bytes, {
        mode,
        dpi,
        pages: selection,
        signal: controller.signal,
        onProgress: (done, total) => setProgress({ done, total }),
        onPageFailed: ({ index, message }) => {
          failedPages.push(index);
          firstFailure ||= message;
        },
      });
      const cancelled = cancelledRef.current === controller;
      if (controller.signal.aborted && !cancelled)
        throw new Error("Converting was cancelled.");
      if (pages.length === 0) {
        if (cancelled) {
          // Nothing was made: `reset` ends the run as stopped, not "done".
          setProgress(null);
          reset();
          announceOutcome(
            "Converting was stopped before the first page was finished.",
          );
          return null;
        }
        throw new Error(
          `No pages could be converted from this PDF. ${firstFailure} A lower resolution may work.`,
        );
      }
      const source = pdf.file.name;
      const pageFile = (page: TiffRunPage) => ({
        name: tiffPageName(source, page.index, pdf.pageCount),
        blob: converter.assembleTiff([page]),
      });
      return {
        pages,
        files:
          files === "each" || pages.length === 1
            ? pages.map(pageFile)
            : [
                {
                  name: tiffOutputName(source),
                  blob: converter.assembleTiff(pages),
                },
              ],
        mode,
        dpi,
        asked: selection.length,
        failedPages,
        cancelled,
        full,
        converter,
      };
    });
  };

  const onCancel = () => {
    const controller = abortRef.current;
    if (!controller || controller.signal.aborted) return;
    cancelledRef.current = controller;
    controller.abort();
  };

  // Cancel goes away with the run. When no result takes the focus, it goes
  // back to Convert, not to the top of the page.
  const runRowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (busy || !cancelledRef.current) return;
    cancelledRef.current = null;
    const active = document.activeElement;
    if (active === null || active === document.body)
      runRowRef.current
        ?.querySelector<HTMLElement>("[data-run-trigger]")
        ?.focus();
  }, [busy]);

  if (result) {
    return (
      <TiffResultPanel
        pdf={pdf}
        result={result}
        onAdjust={() => {
          reset();
          setProgress(null);
        }}
        onStartOver={onStartOver}
      />
    );
  }

  const changePages = (next: RasterPageChoice) => {
    if (!busy) setPageChoice(next);
  };

  return (
    <div className="flex flex-col gap-5">
      <FileHeader pdf={pdf} />

      <RunnerSection title="Colour">
        <div role="group" aria-label="Colour" className="flex flex-wrap gap-2">
          {TIFF_COLORS.map((c) => (
            <ChipButton
              key={c.id}
              onClick={() => setMode(c.id)}
              disabled={busy}
              active={c.id === mode}
            >
              {c.label}
            </ChipButton>
          ))}
        </div>
        <p data-tiff-color-hint="" className="text-muted text-xs">
          {tiffColor(mode).hint}
        </p>
      </RunnerSection>

      <RunnerSection title="Resolution">
        <div
          role="group"
          aria-label="Resolution"
          className="flex flex-wrap gap-2"
        >
          {TIFF_RESOLUTIONS.map((r) => (
            <ChipButton
              key={r.id}
              onClick={() => setResolutionId(r.id)}
              disabled={busy}
              active={r.id === resolutionId}
            >
              {r.label}
              <span className="text-muted text-[10px]">{r.dpi} DPI</span>
            </ChipButton>
          ))}
        </div>
      </RunnerSection>

      <RunnerSection title="Pages">
        <div role="group" aria-label="Pages" className="flex flex-wrap gap-2">
          <ChipButton
            onClick={() => changePages({ ...pageChoice, mode: "all" })}
            disabled={busy}
            active={pageChoice.mode === "all"}
          >
            All pages
          </ChipButton>
          <ChipButton
            onClick={() => changePages({ ...pageChoice, mode: "range" })}
            disabled={busy}
            active={pageChoice.mode === "range"}
          >
            Select pages
          </ChipButton>
        </div>
        {pageChoice.mode === "range" && (
          <>
            <label className="flex flex-col gap-2">
              <span className="text-muted text-sm">
                Pages to convert (of {pdf.pageCount})
              </span>
              <input
                type="text"
                inputMode="numeric"
                value={pageChoice.range}
                onChange={(e) =>
                  changePages({ mode: "range", range: e.target.value })
                }
                readOnly={busy}
                placeholder="e.g. 1-3, 5"
                spellCheck={false}
                aria-invalid={rangeError ? true : undefined}
                className="bg-canvas/60 border-line text-fg focus:border-accent/40 focus:ring-accent/50 rounded-ctl w-full max-w-xs border px-3.5 py-2.5 text-sm transition outline-none focus:ring-2"
              />
            </label>
            {rangeError && pageChoice.range.trim() && (
              <ErrorNote message={rangeError} />
            )}
            <LazyPagePicker
              bytes={pdf.bytes}
              pageCount={pdf.pageCount}
              rotations={pdf.rotations}
              mode="select"
              label="Pages: press a page to convert it or leave it out"
              value={pagesInText(pageChoice.range, pdf.pageCount)}
              onChange={(next) =>
                changePages({ mode: "range", range: pageListText(next) })
              }
              disabled={busy}
            />
          </>
        )}
      </RunnerSection>

      <RunnerSection title={TIFF_FILES_LABEL}>
        <div
          role="group"
          aria-label={TIFF_FILES_LABEL}
          className="flex flex-wrap gap-2"
        >
          {TIFF_FILES.map((f) => (
            <ChipButton
              key={f.id}
              onClick={() => setFiles(f.id)}
              disabled={busy}
              active={f.id === files}
            >
              {f.label}
            </ChipButton>
          ))}
        </div>
        <p className="text-muted text-xs">
          {files === "one"
            ? "Every page in one multi-page TIFF."
            : "Each page is its own TIFF. More than one arrives as a ZIP."}
        </p>
      </RunnerSection>

      {error && <ErrorNote message={error} />}

      <RunBar>
        <div
          ref={runRowRef}
          className="flex flex-wrap items-start justify-end gap-3"
        >
          {busy && (
            <button
              type="button"
              onClick={onCancel}
              className={buttonVariants({ variant: "secondary", size: "lg" })}
            >
              Cancel
            </button>
          )}
          <RunButton
            onClick={onRun}
            busy={busy}
            busyLabel="Converting to TIFF…"
            progress={progress && { ...progress, unit: "pages" }}
            disabled={count === 0}
          >
            <Files className="size-4" aria-hidden />
            Convert {count} page{count === 1 ? "" : "s"}
          </RunButton>
        </div>
      </RunBar>
    </div>
  );
}

export function TiffResultPanel({
  pdf,
  result,
  onAdjust,
  onStartOver,
}: {
  pdf: LoadedPdf;
  result: TiffResult;
  onAdjust: () => void;
  onStartOver: () => void;
}) {
  const { pages, files, converter } = result;
  const { zipping, zipError, downloadZip } = useZipDownload((entries) =>
    converter.zipBlobs(entries),
  );
  const zip = files.length > 1;
  const single = files[0]!;
  const color = tiffColor(result.mode);
  const lower = TIFF_RESOLUTIONS.filter((r) => r.dpi < result.dpi).at(-1);
  const notes = [
    result.cancelled && cancelledRunNote(pages.length, result.asked),
    result.full && tiffFullNote(pages.length, result.asked),
    skippedPagesNote(result.failedPages, lower?.label),
    rasterCapNote(pages, result.dpi, TIFF_MAX_DEVICE_PX),
    tiffBlackNote(pages),
    tiffShadeNote(pages),
  ].filter((note): note is string => !!note);
  const shown = pages.slice(0, TIFF_PREVIEW_LIMIT);

  return (
    <ResultPanel
      title={
        zip
          ? `${files.length} TIFF files ready`
          : `TIFF ready, ${pages.length} page${pages.length === 1 ? "" : "s"}`
      }
      summary={`${color.label} · ${color.compression} · ${result.dpi} DPI · ${formatBytes(files.reduce((sum, f) => sum + f.blob.size, 0))}`}
      onReset={onStartOver}
      output={files.map((f) => outputFile(f.blob, f.name))}
      onAdjust={onAdjust}
    >
      <div className="flex w-full flex-col gap-5">
        <UndecodedImagesNotice
          count={pages.reduce((sum, p) => sum + p.undecodedImages, 0)}
        />
        {notes.map((note) => (
          <div
            key={note}
            role="status"
            className="border-warn/40 bg-warn/10 text-warn rounded-panel flex items-start gap-3 border px-4 py-3.5 text-sm"
          >
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            <p className="leading-relaxed">{note}</p>
          </div>
        ))}
        {zipError && <ErrorNote message={zipError} />}
        <div>
          <button
            type="button"
            // `aria-disabled`, not `disabled`, so zipping keeps the focus.
            onClick={() => {
              if (zipping) return;
              if (zip) void downloadZip(files, tiffZipName(pdf.file.name));
              else downloadBlob(single.blob, single.name);
            }}
            aria-disabled={zipping || undefined}
            aria-busy={zipping}
            className={buttonVariants({ variant: "primary", size: "lg" })}
          >
            {zipping ? (
              <>
                <Spinner />
                Preparing ZIP…
              </>
            ) : zip ? (
              <>
                <FileArchive className="size-4" aria-hidden />
                Download ZIP ({files.length} TIFFs)
              </>
            ) : (
              <>
                <Download className="size-4" aria-hidden />
                Download TIFF
              </>
            )}
          </button>
        </div>

        <ul
          aria-label="Pages in the TIFF"
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
        >
          {shown.map((page) => (
            <li
              key={page.index}
              className="border-line bg-wash rounded-panel flex flex-col overflow-hidden border"
            >
              {page.preview && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={page.preview}
                  alt={`Page ${page.index + 1}`}
                  className="bg-canvas h-40 w-full object-contain"
                />
              )}
              <div className="flex items-center justify-between gap-2 p-2.5">
                <div className="flex min-w-0 flex-col gap-1">
                  <span className="text-fg text-xs font-medium">
                    Page {page.index + 1} · {formatBytes(page.data.size)}
                  </span>
                  <span className="text-muted text-xs">
                    {tiffPageFacts(page)}
                  </span>
                </div>
                {pages.length > 1 && (
                  <button
                    type="button"
                    onClick={() =>
                      downloadBlob(
                        converter.assembleTiff([page]),
                        tiffPageName(pdf.file.name, page.index, pdf.pageCount),
                      )
                    }
                    aria-label={`Download page ${page.index + 1} as its own TIFF`}
                    className="border-line bg-wash text-muted hover:text-fg rounded-ctl inline-grid size-11 shrink-0 place-items-center border transition"
                  >
                    <Download className="size-4" aria-hidden />
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
        {pages.length > shown.length && (
          <p className="text-muted text-xs">
            Showing the first {shown.length} pages. All {pages.length} are in
            the download.
          </p>
        )}
      </div>
    </ResultPanel>
  );
}

export default PdfToTiffRunner;
