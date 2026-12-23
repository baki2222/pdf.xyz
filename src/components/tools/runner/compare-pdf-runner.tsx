"use client";

import { createElement, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeftRight,
  Download,
  FileDiff,
  FileText,
  Plus,
  ShieldCheck,
  X,
} from "lucide-react";
import { downloadBlob, readFileBytes } from "@/lib/pdf/browser";
import { partitionPdfFiles } from "@/lib/pdf/files";
import { countPagesWithPdfjs } from "@/lib/pdf/pdfjs-page-count";
import { extractPdfText, type ExtractedPdfText } from "@/lib/pdf/text";
import {
  compareOutputName,
  fileWithoutText,
  type ComparablePdfText,
  type CompareVerdict,
  type PdfCompareResult,
} from "@/lib/pdf/compare-pdf";
import type { CompareOptions } from "@/lib/pdf/compare/lines";
import { buttonVariants } from "@/components/ui/button";
import { cn, formatBytes, formatSignedBytes } from "@/lib/utils";
import { NAME_WRAP } from "@/components/ui/name-wrap";
import {
  Dropzone,
  ErrorNote,
  ResultPanel,
  RunButton,
  RunnerSection,
  errorMessage,
  useAsyncRun,
  textOutputFile,
} from "./runner-kit";
import { RunBar } from "./run-bar";
import {
  HandoffLoadedBadge,
  HandoffLoading,
  HandoffProblem,
} from "./handoff-notice";
import { useToolHandoff } from "./use-tool-handoff";
import {
  loadedPreflightHint,
  readPreflight,
} from "@/components/intent/preflight-hint-chunk";
import type { PdfProbe } from "@/lib/pdf/probe-result";
import { OCR_TOOL_HREF } from "./no-text-note";

export interface CompareItem {
  id: string;
  name: string;
  size: number;
  bytes: Uint8Array;
  pageCount: number;
  /** The file itself, for a preflight hint to carry onward. */
  file?: File;
  /** What the preflight probe read (E.9): a scan is told to OCR first. */
  probe?: PdfProbe | null;
}

interface Rejection {
  name: string;
  reason: string;
}

export function ComparePdfRunner({
  extract,
}: {
  /** Reads each PDF's text. Only a test passes this; see `ComparePdfEditor`. */
  extract?: (bytes: Uint8Array) => Promise<ExtractedPdfText>;
} = {}) {
  const [items, setItems] = useState<CompareItem[]>([]);
  const [rejections, setRejections] = useState<Rejection[]>([]);
  const [loading, setLoading] = useState(0);
  const idRef = useRef(0);
  // The slots already spoken for — loaded cards AND files still loading — and
  // the order each was added in. Counted here, not from `items.length`: a
  // second pick that lands while the first is loading would read 0 cards,
  // be granted a slot, and push out a file the person picked first.
  const reservedRef = useRef(new Set<string>());
  const seqOf = useRef(new Map<string, number>());
  const handoff = useToolHandoff("compare-pdf");
  const preloadedRef = useRef(false);

  const addFiles = useCallback(async (files: File[]) => {
    const { accepted, rejected } = partitionPdfFiles(files);
    if (rejected.length > 0) {
      setRejections((prev) => [
        ...prev,
        ...rejected.map((r) => ({ name: r.file.name, reason: r.reason })),
      ]);
    }
    const slots = accepted.slice(0, Math.max(0, 2 - reservedRef.current.size));
    if (accepted.length > slots.length) {
      setRejections((prev) => [
        ...prev,
        ...accepted.slice(slots.length).map((file) => ({
          name: file.name,
          reason:
            "Compare PDF uses exactly two PDF files. Remove one before adding another.",
        })),
      ]);
    }
    const reserved = slots.map((file) => {
      const seq = idRef.current++;
      const id = `compare-${seq}`;
      reservedRef.current.add(id);
      seqOf.current.set(id, seq);
      return { file, id, seq };
    });
    setLoading((n) => n + slots.length);
    for (const { file, id, seq } of reserved) {
      try {
        const bytes = await readFileBytes(file);
        // The probe reads beside the page count, so a scan's hint is
        // drawn with its card, not after it. The count is pdf.js's, the
        // library the comparison reads with: pdf-lib refused any /Encrypt,
        // so a PDF that opens without a password but carries its author's
        // restrictions was skipped here until 2026-11-08 (audit
        // compare-pdf#5), although nothing is written and pdf.js reads it.
        // One that needs a password is still refused, in pdf.js's words.
        // Only the count: no page is opened (`pdfjs-page-count.ts`).
        const [pageCount, probe] = await Promise.all([
          countPagesWithPdfjs(bytes),
          readPreflight(bytes, "image-only"),
        ]);
        // Cleared or removed while loading: its slot is no longer held.
        if (!reservedRef.current.has(id)) continue;
        const card: CompareItem = {
          id,
          name: file.name,
          size: file.size,
          bytes,
          pageCount,
          file,
          probe,
        };
        // In the order the files were added, whatever order they load in.
        setItems((prev) => {
          const at = prev.findIndex(
            (other) => (seqOf.current.get(other.id) ?? -1) > seq,
          );
          return at === -1
            ? [...prev, card]
            : [...prev.slice(0, at), card, ...prev.slice(at)];
        });
      } catch (err) {
        reservedRef.current.delete(id);
        setRejections((prev) => [
          ...prev,
          { name: file.name, reason: errorMessage(err) },
        ]);
      } finally {
        setLoading((n) => n - 1);
      }
    }
  }, []);

  useEffect(() => {
    if (preloadedRef.current) return;
    if (handoff.status === "ready" && handoff.files.length > 0) {
      preloadedRef.current = true;
      void addFiles(handoff.files.slice(0, 2));
    }
  }, [addFiles, handoff.files, handoff.status]);

  if (handoff.status === "loading") return <HandoffLoading />;

  return (
    <div className="flex flex-col gap-4">
      <HandoffProblem handoff={handoff} toolName="Compare PDF" />
      {handoff.status === "ready" && (
        <HandoffLoadedBadge
          origin={handoff.origin}
          count={Math.min(2, handoff.files.length)}
          skipped={handoff.skipped}
        />
      )}
      <ComparePdfEditor
        items={items}
        loading={loading}
        rejections={rejections}
        onFiles={addFiles}
        onRemove={(id) => {
          reservedRef.current.delete(id);
          setItems((prev) => prev.filter((item) => item.id !== id));
        }}
        onSwap={() =>
          setItems((prev) => (prev.length === 2 ? [prev[1]!, prev[0]!] : prev))
        }
        onClearRejections={() => setRejections([])}
        onClear={() => {
          // A file still loading keeps no slot either: it is dropped on arrival.
          reservedRef.current = new Set();
          setItems([]);
          setRejections([]);
        }}
        extract={extract}
      />
    </div>
  );
}

/** The comparison and its changes view: the runner's one lazy chunk. */
type CompareResultModule = typeof import("./compare/compare-result");

let compareResult: Promise<CompareResultModule> | null = null;

/**
 * Fetch the comparison chunk once, whoever asks first: the Compare press
 * (beside the two extractions, never after them), a pointer or focus
 * reaching it, or the second file landing. A failed fetch is forgotten, so
 * the next press tries again and `useAsyncRun` shows that one's error.
 */
function loadCompareResult(): Promise<CompareResultModule> {
  compareResult ??= import("./compare/compare-result").catch((err) => {
    compareResult = null;
    throw err;
  });
  return compareResult;
}

/** Fetch it ahead of the press; a failure here is the press's to report. */
function warmCompareResult(load: () => Promise<CompareResultModule>): void {
  void load().catch(() => {});
}

/** One finished run: what it compared, the module it used, what it found. */
interface CompareRun {
  mod: CompareResultModule;
  /** Each with its bytes, for the page view (opened only when asked for). */
  left: ComparablePdfText & { bytes: Uint8Array };
  right: ComparablePdfText & { bytes: Uint8Array };
  result: PdfCompareResult;
}

/**
 * Where a PDF with no selectable text should go next — the one constant the
 * other no-text panels link to, re-exported rather than typed a second time.
 */
export { OCR_TOOL_HREF };

/**
 * What the result panel says for each verdict. A run that found no text to
 * compare is not a success: it gets the warn panel every no-text outcome gets
 * (PDF to Text, PDF to Markdown — `no-text-note.test.tsx`), never the green
 * check, and a title that says what is missing instead of "Differences found".
 */
function verdictPresentation(
  result: Pick<PdfCompareResult, "verdict" | "leftName" | "rightName">,
): { title: string; tone: "ok" | "warn" } {
  const presentations: Record<
    CompareVerdict,
    { title: string; tone: "ok" | "warn" }
  > = {
    identical: { title: "Selectable text matches", tone: "ok" },
    different: { title: "Differences found", tone: "ok" },
    "no-text": { title: "No text to compare", tone: "warn" },
    "left-no-text": {
      title: `${result.leftName} has no selectable text`,
      tone: "warn",
    },
    "right-no-text": {
      title: `${result.rightName} has no selectable text`,
      tone: "warn",
    },
  };
  return presentations[result.verdict];
}

export function ComparePdfEditor({
  items,
  loading,
  rejections,
  onFiles,
  onRemove,
  onSwap,
  onClearRejections,
  onClear,
  extract = extractPdfText,
  loadResult = loadCompareResult,
}: {
  items: CompareItem[];
  loading: number;
  rejections: Rejection[];
  onFiles: (files: File[]) => void;
  onRemove: (id: string) => void;
  /**
   * Puts PDF 2 in the PDF 1 slot and back. PDF 1 is the baseline every delta
   * is signed from, and picking both at once fills the slots in whatever
   * order the file picker returns. The runner always passes it.
   */
  onSwap?: () => void;
  onClearRejections: () => void;
  /**
   * Empties both file slots, so "Start over" lands on the empty runner. It
   * used to reload the page instead (start-over.test.ts).
   */
  onClear: () => void;
  /** Reads each PDF's text. Only a test passes this; see `extractPdfText`. */
  extract?: (bytes: Uint8Array) => Promise<ExtractedPdfText>;
  /** Fetches the comparison chunk. Only a test passes this. */
  loadResult?: () => Promise<CompareResultModule>;
}) {
  const { busy, error, result: done, run, reset } = useAsyncRun<CompareRun>();
  const canCompare = items.length === 2;
  // The two ignore options. A toggle re-compares the texts the run already
  // read — no second extraction — and the next run starts from them.
  const [options, setOptions] = useState<CompareOptions>({});
  const [adjusted, setAdjusted] = useState<{
    run: CompareRun;
    result: PdfCompareResult;
  } | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [redlineError, setRedlineError] = useState<string | null>(null);
  const result =
    done && adjusted?.run === done ? adjusted.result : (done?.result ?? null);
  // The second file is in: the chunk is fetched now, not when Compare is
  // pressed (each lazy chunk is one request the press would otherwise wait on).
  useEffect(() => {
    if (canCompare) warmCompareResult(loadResult);
  }, [canCompare, loadResult]);
  // Fetched with each file's probe (`readPreflight`), before its card is drawn.
  // A stable component from a module held once, not one made during render.
  const hint = loadedPreflightHint();
  const onRun = () =>
    run(async () => {
      const [left, right] = items;
      if (!left || !right) throw new Error("Add two PDFs to compare.");
      // The chunk is fetched WITH the extractions, in one Promise.all: an
      // `await import()` after them would add a round trip to every run.
      const [leftText, rightText, mod] = await Promise.all([
        extract(left.bytes),
        extract(right.bytes),
        loadResult(),
      ]);
      const a = { ...left, extracted: leftText };
      const b = { ...right, extracted: rightText };
      setOptionsError(null);
      setRedlineError(null);
      return {
        mod,
        left: a,
        right: b,
        result: await mod.compareInSteps(a, b, options),
      };
    });
  // A toggle re-compares in steps, off the click's own task; a second
  // toggle before the first lands wins, and the first is dropped.
  const latest = useRef(0);
  const onOptions = (next: CompareOptions) => {
    setOptions(next);
    if (!done) return;
    const asked = ++latest.current;
    done.mod.compareInSteps(done.left, done.right, next).then(
      (result) => {
        if (asked !== latest.current) return;
        setAdjusted({ run: done, result });
        setOptionsError(null);
      },
      (err: unknown) => {
        if (asked === latest.current) setOptionsError(errorMessage(err));
      },
    );
  };

  if (result) {
    const { title, tone } = verdictPresentation(result);
    const compared = result.hasComparableText;
    const scanned = fileWithoutText(result);
    const ignoring = done?.mod.ignoringSummary(result);
    const warmRedline = () => {
      void done?.mod.loadCompareRedline().catch(() => {});
    };
    const ocrLink = (
      <Link href={OCR_TOOL_HREF} className="text-fg underline">
        OCR PDF
      </Link>
    );
    return (
      <ResultPanel
        title={title}
        // Two scanned PDFs "match" only in having no text; that is not a
        // success a reader should see in green.
        tone={tone}
        announcement={
          compared
            ? undefined
            : `${title}. Run OCR PDF to compare their text, or compare the pages visually.`
        }
        summary={
          compared ? (
            `${result.summary.changedLines} changed lines · pages ${result.leftPageCount} vs ${result.rightPageCount}${ignoring ? ` · ${ignoring}` : ""}`
          ) : scanned ? (
            <>
              {scanned} looks scanned or image-only, so its text cannot be
              compared with the other file. Run {ocrLink} on it first, then
              compare again.
            </>
          ) : (
            <>
              No selectable text found in either PDF — scanned or image-only
              pages need {ocrLink} before their text can be compared.
            </>
          )
        }
        onReset={() => {
          reset();
          setAdjusted(null);
          setRedlineError(null);
          onClear();
        }}
        output={textOutputFile(
          result,
          result.report,
          compareOutputName(result.leftName, result.rightName),
        )}
        // Both files stay in their slots: swap one and compare again.
        onAdjust={reset}
      >
        <div className="flex flex-col gap-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <Metric
              label="Pages"
              value={`${result.leftPageCount} → ${result.rightPageCount}`}
            />
            <Metric
              label="Size delta"
              value={formatSignedBytes(result.sizeDelta)}
            />
            <Metric
              label="Changed lines"
              value={
                compared
                  ? result.summary.changedLines.toLocaleString("en-US")
                  : "Not compared"
              }
            />
          </div>
          {compared && done ? (
            <done.mod.CompareChanges
              result={result}
              options={options}
              onOptions={onOptions}
              pages={done}
            />
          ) : (
            // No text was compared: the report is a few lines saying why,
            // and the pages can still be overlaid.
            <>
              {/* Focusable and named so a keyboard can scroll it (axe
                  scrollable-region-focusable). */}
              <section
                aria-label="Comparison report"
                tabIndex={0}
                className="border-line text-fg bg-canvas rounded-panel focus-visible:ring-ok/50 max-h-80 overflow-auto border p-4 font-mono text-xs leading-5 whitespace-pre-wrap outline-none focus-visible:ring-2"
              >
                {result.report}
              </section>
              {done && <done.mod.CompareVisualRoute pages={done} />}
            </>
          )}
          {optionsError && <ErrorNote message={optionsError} />}
          {redlineError && <ErrorNote message={redlineError} />}
          {/* `data-download` on each: the result is kept once downloaded
              (runner-kit.tsx), and client-outputs.test.tsx discovers every
              download by it and holds the set to the catalogue's outputs. */}
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              data-download=""
              onClick={() =>
                downloadBlob(
                  new Blob([result.report], {
                    type: "text/plain;charset=utf-8",
                  }),
                  compareOutputName(result.leftName, result.rightName),
                )
              }
              className={buttonVariants({ variant: "primary", size: "lg" })}
            >
              <Download className="size-4" aria-hidden />
              Download comparison report
            </button>
            {done && (
              <button
                type="button"
                data-download=""
                // Fetch the redline's chunk as the pointer or focus arrives,
                // so the press rarely waits on it (the download must start
                // within the click's activation window).
                onPointerEnter={warmRedline}
                onFocus={warmRedline}
                onClick={() => {
                  // The result ON SCREEN: after an option toggle, the
                  // adjusted one, exactly as the report above follows it.
                  const shown = result;
                  done.mod.loadCompareRedline().then(
                    (m) => {
                      setRedlineError(null);
                      downloadBlob(
                        new Blob([m.buildRedlineHtml(shown)], {
                          type: "text/html;charset=utf-8",
                        }),
                        compareOutputName(
                          shown.leftName,
                          shown.rightName,
                          "html",
                        ),
                      );
                    },
                    (err: unknown) =>
                      setRedlineError(
                        `${errorMessage(err)} Press Download redline (HTML) to try again.`,
                      ),
                  );
                }}
                className={buttonVariants({ variant: "secondary", size: "lg" })}
              >
                <Download className="size-4" aria-hidden />
                Download redline (HTML)
              </button>
            )}
          </div>
        </div>
      </ResultPanel>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <Dropzone
        pageTarget
        busy={busy}
        onFiles={onFiles}
        multiple
        title="Drop two PDFs here, or"
        hint="Compares page count, file size, and selectable text locally"
      />

      <RunnerSection
        title="Files to compare"
        aside={
          <span className="text-muted text-xs">
            {items.length}/2 selected{loading ? ` · loading ${loading}` : ""}
          </span>
        }
      >
        {/* `grid-cols-1`: an implicit column is sized to its widest word,
            and a file's name is one word (see NAME_WRAP). */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {[0, 1].map((slot) => {
            const item = items[slot];
            return item ? (
              <div
                key={item.id}
                className="border-line bg-wash rounded-panel flex min-w-0 items-start justify-between gap-3 border p-4"
              >
                <div className={NAME_WRAP}>
                  <p className="text-fg font-medium">{item.name}</p>
                  <p className="text-muted mt-1 text-xs">
                    {item.pageCount} page{item.pageCount === 1 ? "" : "s"} ·{" "}
                    {formatBytes(item.size)}
                  </p>
                  {item.file &&
                    hint &&
                    createElement(hint, {
                      slug: "compare-pdf",
                      className: "mt-1",
                      probe: item.probe,
                      file: item.file,
                    })}
                </div>
                <button
                  type="button"
                  onClick={() => onRemove(item.id)}
                  className="text-muted hover:bg-wash hover:text-fg rounded-ctl shrink-0 p-2"
                >
                  <X className="size-4" aria-hidden />
                  <span className="sr-only">Remove {item.name}</span>
                </button>
              </div>
            ) : (
              <div
                key={slot}
                className="border-line-strong bg-wash text-muted rounded-panel flex min-h-24 items-center justify-center border border-dashed text-sm"
              >
                <Plus className="mr-2 size-4" aria-hidden />
                PDF {slot + 1}
              </div>
            );
          })}
        </div>
        {onSwap && items.length === 2 && (
          <button
            type="button"
            onClick={() => {
              if (!busy) onSwap();
            }}
            aria-disabled={busy || undefined}
            className={buttonVariants({
              variant: "secondary",
              className: "mt-3",
            })}
          >
            <ArrowLeftRight className="size-4" aria-hidden />
            Swap PDF 1 and PDF 2
          </button>
        )}
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <InfoTile
            icon={ShieldCheck}
            title="Private"
            body="Both PDFs stay in your browser."
          />
          <InfoTile
            icon={FileText}
            title="Text diff"
            body="Uses embedded selectable text; scanned pages need OCR first, or can be overlaid instead."
          />
          <InfoTile
            icon={FileDiff}
            title="Honest"
            body="Overlay pages compares ink in grayscale at about 150 dpi, not every pixel or colour."
          />
        </div>
      </RunnerSection>

      {rejections.length > 0 && (
        <div className="border-warn/40 bg-warn/10 text-warn rounded-panel border p-4 text-sm">
          <div className="mb-2 flex items-center justify-between gap-3">
            <strong>Some files were skipped</strong>
            <button
              type="button"
              onClick={onClearRejections}
              className="text-xs underline"
            >
              Dismiss
            </button>
          </div>
          <ul className="list-disc space-y-1 pl-5">
            {rejections.map((r, i) => (
              <li key={`${r.name}-${i}`} className={NAME_WRAP}>
                {r.name}: {r.reason}
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && <ErrorNote message={error} />}

      <RunBar>
        <div
          className="flex justify-end"
          // A pointer or focus reaching Compare fetches the chunk it needs.
          onPointerDownCapture={() => warmCompareResult(loadResult)}
          onFocusCapture={() => warmCompareResult(loadResult)}
        >
          <RunButton
            onClick={onRun}
            disabled={!canCompare}
            busy={busy}
            busyLabel="Comparing…"
          >
            <FileDiff className="size-4" aria-hidden />
            Compare PDFs
          </RunButton>
        </div>
      </RunBar>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="border-line bg-wash rounded-panel border p-4">
      <p className="text-muted text-xs tracking-wide uppercase">{label}</p>
      <p className="text-fg mt-1 text-lg font-semibold">{value}</p>
    </div>
  );
}

function InfoTile({
  icon: Icon,
  title,
  body,
}: {
  icon: typeof FileText;
  title: string;
  body: string;
}) {
  return (
    <div className={cn("border-line bg-wash rounded-panel border p-4")}>
      <div className="text-fg mb-2 flex items-center gap-2 text-sm font-semibold">
        <Icon className="text-accent size-4" aria-hidden />
        {title}
      </div>
      <p className="text-muted text-xs leading-relaxed">{body}</p>
    </div>
  );
}

export default ComparePdfRunner;
