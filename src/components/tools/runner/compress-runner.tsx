"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import {
  AlertTriangle,
  Boxes,
  FileText,
  Gauge,
  ImageIcon,
  Info,
  Lock,
  ServerCog,
  Sparkles,
} from "lucide-react";
import {
  analyzePdf,
  savedShare,
  summarizeAnalysis,
  worthwhileSaving,
  type AnalyzeResult,
  type OptimizeRecommendation,
} from "@/lib/pdf/analyze";
import { downloadBytes } from "@/lib/pdf/browser";
import {
  CLEANUP_EXTRA_OPTIONS,
  NO_EXTRAS,
  extrasLine,
  removedAnyExtra,
  removedLine,
  type CleanupExtras,
} from "@/lib/pdf/compress-cleanup";
import { DEEP_KEPT_SENTENCES } from "@/lib/pdf/compress-deep-copy";
import { LOCKED_PDF_COPY } from "@/lib/pdf/encryption";
import { DEEP_COMPRESSION_PRESETS } from "@/lib/pdf/offered-kinds";
import { DEEP_COMPRESSION_GRAYSCALE_HINT } from "@/lib/pdf/compress-grayscale";
import { BATCH_DEEP_LABEL } from "@/lib/pdf/compress-batch-copy";
import {
  DEFAULT_IMAGE_QUALITY,
  imageQualityNotApplied,
  type ImageQuality,
} from "@/lib/pdf/compress-image-quality";
import {
  KB,
  MIN_TARGET_BYTES,
  TARGET_SIZE_HINT,
  TARGET_SIZE_PRESETS,
  alreadyFits,
  chosenTargetBytes,
  maxTargetKb,
  targetOutcome,
  type TargetChoice,
} from "@/lib/pdf/compress-target";
import {
  PICTURES_KEPT_NOTE,
  PICTURES_KEPT_UNCHANGED,
} from "@/lib/pdf/pictures-kept-copy";
import { outputName, partitionPdfFiles } from "@/lib/pdf/files";
import { COMPRESS_TABLE_SIZES, parseSizeParam } from "@/lib/pdf/size-targets";
import {
  runWorkerCompression,
  type CompressWorkerResult,
} from "@/lib/workers/client";
import type { WorkerStatus } from "@/lib/workers/status";
import { warmJobRun } from "@/lib/workers/job-run-lazy";
import {
  reportToolCompleted,
  reportToolFailed,
} from "@/lib/telemetry/tool-outcome";
import { cn, formatBytes } from "@/lib/utils";
import { NAME_WRAP } from "@/components/ui/name-wrap";
import {
  ChipButton,
  DownloadCta,
  Dropzone,
  ErrorNote,
  ResultCard,
  RunEnding,
  Spinner,
  WorkerRunButton,
  endingReady,
  errorMessage,
  failureCode,
  outputFile,
  useOutcomeFocus,
  warmEnding,
} from "./runner-kit";
import { canRunDeepCompression, qualityChipTitle } from "./compress-deep-gate";
import {
  ImageQualityControl,
  TargetSizeControl,
} from "./compress-deep-options";

// Moved to `./compress-deep-gate` (audit compress-pdf#5) so the batch runner
// reads the same gate and titles without importing this module back.
export { canRunDeepCompression, qualityChipTitle };
import {
  HandoffLoadedBadge,
  HandoffLoading,
  HandoffProblem,
  type Arrival,
} from "./handoff-notice";
import { FileHeader, SignedInputNotice } from "./single-pdf-runner";
import { holdRunnerStage } from "./stage-hold";
import { useSinglePdf, type LoadedPdf, type LockedPdf } from "./use-single-pdf";
import { useToolHandoff } from "./use-tool-handoff";
import { useWorkerStatus } from "../use-worker-status";
import { lazyPart } from "../lazy-part";

/**
 * The batch (two or more files) as its own chunk: its view, its rows, the
 * archive button and the batch limits load only when a second file arrives,
 * not with every visit to Compress PDF (batch plan P0b). While it loads, the
 * stage keeps a quiet box in its place.
 */
const CompressBatchRunner = dynamic(
  lazyPart(() => import("./compress-batch").then((m) => m.CompressBatchRunner)),
  {
    loading: () => (
      <div
        aria-hidden
        className="border-line bg-wash rounded-panel h-40 w-full border"
      />
    ),
  },
);

/** Where a PDF that needs a password gets unlocked; pinned to the catalog by the runner test. */
export const UNLOCK_TOOL_HREF = "/tools/unlock-pdf";

interface Rejection {
  name: string;
  reason: string;
}

/**
 * Compress accepts one or more PDFs. A single file gets the full on-device
 * analyzer (image share, lossless repack, and the honest secure-worker deep
 * path). Two or more route to the in-browser batch runner (lossless per file).
 * Files can arrive via the picker or be handed off from the workspace — either
 * way they stay in the browser and are never uploaded.
 */
export function CompressRunner() {
  const handoff = useToolHandoff("compress-pdf");
  const [files, setFiles] = useState<File[]>([]);
  const [rejections, setRejections] = useState<Rejection[]>([]);

  // Seed from a workspace hand-off exactly once.
  const seededRef = useRef(false);
  useEffect(() => {
    if (seededRef.current) return;
    if (handoff.status === "ready" && handoff.files.length > 0) {
      seededRef.current = true;
      queueMicrotask(() => {
        setFiles(handoff.files);
      });
    }
  }, [handoff.status, handoff.files]);

  const addFiles = useCallback((incoming: File[]) => {
    const { accepted, rejected } = partitionPdfFiles(incoming);
    setRejections(
      rejected.map((r) => ({ name: r.file.name, reason: r.reason })),
    );
    if (accepted.length > 0) setFiles((prev) => [...prev, ...accepted]);
  }, []);

  // A batch narrowed to one file by Remove hands it back here; the single
  // panel then takes focus, since the button that had it is gone.
  const [narrowed, setNarrowed] = useState(false);
  const narrowTo = useCallback((file: File) => {
    setNarrowed(true);
    setFiles([file]);
  }, []);

  const reset = useCallback(() => {
    setFiles([]);
    setRejections([]);
    setNarrowed(false);
  }, []);

  // The analysis starts with the file, so the result's ending is fetched as
  // the file arrives — picked, dropped, pasted or handed over — not when the
  // analysis starts: by the time it is worked out, the ending is here, and
  // it is drawn without waiting (`endingReady`).
  const hasFiles = files.length > 0;
  useEffect(() => {
    if (hasFiles) void warmEnding().catch(() => {});
  }, [hasFiles]);

  // Where the files came from, once they did — the badge's first sentence.
  const arrival =
    handoff.status === "ready"
      ? { origin: handoff.origin, skipped: handoff.skipped }
      : null;

  if (files.length >= 2) {
    return (
      <CompressBatchRunner
        files={files}
        onReset={reset}
        onSingle={narrowTo}
        arrival={arrival}
      />
    );
  }

  if (files.length === 1) {
    return (
      <CompressSingle
        file={files[0]!}
        onReset={reset}
        arrival={arrival}
        takeFocus={narrowed}
      />
    );
  }

  if (handoff.status === "loading") return <HandoffLoading />;

  return (
    <div data-single-pdf-runner="empty" className="flex flex-col gap-4">
      <HandoffProblem handoff={handoff} toolName="Compress PDF" />
      <Dropzone
        pageTarget
        onFiles={addFiles}
        accept="application/pdf"
        multiple
        hint="One or more PDFs · analyzed privately in your browser"
      />
      <RejectionsNote
        rejections={rejections}
        onDismiss={() => setRejections([])}
      />
    </div>
  );
}

/*
 * A PICKED FILE'S STAGE IS NOT HELD BY THIS RUNNER (2026-10-11). It was:
 * from the commit the file arrived in, a layout effect set the stage's
 * min-height to what was left of the screen below it, capped at
 * `STAGE_HOLD_REM` (28 rem, then 27.4375 — 439 px, the one whole pixel
 * between the shortest analysis and the top of the About section, refitted
 * once already when #178 shortened the worker card's sentence by a line).
 * The analysis then drew into space already on screen, and its arrival
 * moved nothing (0.1357 -> 0 at 1280 x 900).
 *
 * But the hold moved the About section ITSELF, at the pick: from under the
 * drop sheet to under the held stage, off the bottom of the screen. Through
 * the system dialog that move falls in the pick's input window; a file
 * dropped, pasted or handed over opens none, and it was counted — page CLS
 * after a pick 0.0567 at 1280 x 900, 0.1212 at 768 x 1024 (over Google's
 * 0.1), and every one of the eight sizes over 0.01. A hold sized at the
 * pick can only choose WHEN the content under the runner moves, never
 * whether.
 *
 * Now the page holds the first screen (`data-first-screen` in
 * `app/tools/[slug]/page.tsx`): the panel reaches the bottom of the screen
 * from the first paint, so nothing under the runner is on screen to move,
 * and this stage grows into the panel it is drawn in — "Reading…" and
 * "Analyzing…" fill it, as the drop sheet did, and the analysis draws from
 * its top. `e2e/continue-chain.spec.ts` holds the page at eight sizes.
 */

/** Load one File into the on-device analyzer. */
function CompressSingle({
  file,
  onReset,
  arrival,
  takeFocus = false,
}: {
  file: File;
  onReset: () => void;
  arrival: Arrival | null;
  /** Arrived from a batch by Remove: the stage takes the focus that was lost. */
  takeFocus?: boolean;
}) {
  // Opted in: Compress has a path that does not need pdf-lib to rewrite the
  // file (the secure worker), so an encrypted file is classified rather than
  // refused wholesale.
  const { pdf, locked, loading, error, open } = useSinglePdf({
    classifyLocked: true,
  });

  useEffect(() => {
    void open(file);
  }, [file, open]);

  const lockedNow = Boolean(locked && !loading);

  const stage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (takeFocus) stage.current?.focus();
  }, [takeFocus]);

  // The stage grows into the panel's first screen; see above.
  return (
    <div
      ref={stage}
      tabIndex={takeFocus ? -1 : undefined}
      data-compress-stage=""
      className="flex grow flex-col outline-none"
    >
      {error ? (
        <div className="flex flex-col gap-4">
          <ErrorNote message={error.message} cause={error} />
          <button
            type="button"
            onClick={onReset}
            className="text-muted hover:text-fg self-start text-xs font-medium transition"
          >
            Try another file
          </button>
        </div>
      ) : lockedNow && locked ? (
        <div className="flex flex-col gap-4">
          {arrival && (
            <HandoffLoadedBadge
              origin={arrival.origin}
              count={1}
              skipped={arrival.skipped}
            />
          )}
          <CompressLocked locked={locked} onReset={onReset} />
        </div>
      ) : !pdf || loading ? (
        arrival ? (
          <HandoffLoading />
        ) : (
          <Pending>Reading your PDF…</Pending>
        )
      ) : (
        <CompressLoaded pdf={pdf} onReset={onReset} arrival={arrival} />
      )}
    </div>
  );
}

/**
 * A file's stage while it is read or analysed: the block fills the stage,
 * which fills the rest of the panel's first screen, so it stands where the
 * drop sheet stood and the analysis draws from the same top.
 */
function Pending({ children }: { children: ReactNode }) {
  return (
    <div className="border-line bg-wash text-muted rounded-panel flex flex-1 items-center justify-center gap-2 border px-6 py-12 text-sm">
      <Spinner />
      {children}
    </div>
  );
}

function CompressLoaded({
  pdf,
  onReset,
  arrival,
}: {
  pdf: LoadedPdf;
  onReset: () => void;
  arrival: Arrival | null;
}) {
  return (
    <div data-single-pdf-runner="loaded" className="flex flex-1 flex-col gap-4">
      {arrival && (
        <HandoffLoadedBadge
          origin={arrival.origin}
          count={1}
          skipped={arrival.skipped}
        />
      )}
      {/* Compress uses the single-file hook directly rather than
          SinglePdfRunner, so it carries the same notice itself. */}
      {pdf.digitalSignatures > 0 && (
        <SignedInputNotice
          count={pdf.digitalSignatures}
          toolName="Compress PDF"
        />
      )}
      <CompressEditor
        key={`${pdf.file.name}:${pdf.file.size}`}
        pdf={pdf}
        onReset={onReset}
      />
    </div>
  );
}

/**
 * An encrypted PDF the in-browser engine cannot rewrite, told apart by what a
 * reader can open.
 *
 * Until 2026-09-27 every one of these read "This PDF is password-protected"
 * and dead-ended, including the owner-password-only files that open in every
 * viewer with no prompt. Those are RESTRICTED: the lossless repack still cannot
 * rewrite them (pdf-lib does not decrypt), so the secure worker is offered as
 * the one path that might. Only a file that really needs a password to open is
 * sent to Unlock — Unlock asks for that password, which is exactly why it is no
 * help to a file that has none.
 *
 * "Might" is the claim, not "can". The first version of this notice said the
 * worker "opens files the way a PDF viewer does"; nothing had run a restricted
 * file through a worker, and the one composed test that later did found the
 * no-shrink branch reporting the person's own file as "an unreadable PDF"
 * (fixed in the compression engine). Whether Ghostscript on the production
 * image compresses these files is still unproven, so the copy says the worker
 * may not be able to — and the runner test pins that it says so.
 */
function CompressLocked({
  locked,
  onReset,
}: {
  locked: LockedPdf;
  onReset: () => void;
}) {
  const { access, file } = locked;
  const tryAnother = (
    <button
      type="button"
      onClick={onReset}
      className="text-muted hover:text-fg self-start text-xs font-medium transition"
    >
      Try another file
    </button>
  );

  if (access.kind !== "restricted") {
    return (
      <div className="flex flex-col gap-4">
        <ErrorNote message={LOCKED_PDF_COPY[access.kind]} />
        {access.kind === "password-required" && (
          <Link
            href={UNLOCK_TOOL_HREF}
            className="text-accent self-start text-sm font-medium underline underline-offset-2"
          >
            Unlock PDF with its password
          </Link>
        )}
        {tryAnother}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <FileHeader pdf={{ file, pageCount: access.pageCount }} />
      <div
        role="status"
        aria-label="This PDF has permission restrictions"
        className="border-info/40 bg-info/10 rounded-panel flex items-start gap-3 border p-5"
      >
        <span className="bg-wash text-info rounded-panel grid size-10 shrink-0 place-items-center">
          <Lock className="size-5" aria-hidden />
        </span>
        <div className="flex flex-col gap-1">
          <h3 className="text-fg text-base font-semibold">
            This PDF has permission restrictions
          </h3>
          <p className="text-muted/90 text-sm">
            {LOCKED_PDF_COPY.restricted} You can still try our secure server
            below, but it may not be able to process an encrypted file. If it
            can&apos;t, it will say so, and your file stays as it is. If it can,
            the compressed copy is a new file, and the owner&apos;s restrictions
            may not carry over to it.
          </p>
        </div>
      </div>
      <WorkerDeepPanel
        file={file}
        bytes={locked.bytes}
        originalBytes={file.size}
        signatureCount={null}
        signaturesConfirmed
      />
      {tryAnother}
    </div>
  );
}

const HEADLINES: Record<
  OptimizeRecommendation,
  { title: string; tone: string; icon: typeof Sparkles }
> = {
  "lossless-helps": {
    title: "Lossless cleanup shrank this file",
    tone: "border-ok/40 bg-ok/10 text-ok",
    icon: Sparkles,
  },
  "needs-worker": {
    title: "This PDF is image-heavy",
    tone: "border-info/40 bg-info/10 text-info",
    icon: ImageIcon,
  },
  "already-lean": {
    title: "This PDF is already lean",
    tone: "border-line-strong bg-wash text-muted",
    icon: Gauge,
  },
};

function pct(ratio: number): number {
  return Math.round(ratio * 100);
}

/** What an image-heavy file is told, under either headline it can get. */
function imageAdvice(imageShare: number): string {
  return `About ${pct(imageShare)}% of this file is images. Real size wins come from downsampling them, which runs on our secure server below.`;
}

/**
 * The headline, qualified for a signed file. "Lossless" is true of every page
 * a reader sees and false of the file a signature validator reads, so a signed
 * file's repack is called what it is: visually lossless.
 */
function headlineTitle(
  recommendation: OptimizeRecommendation,
  signatureCount: number,
): string {
  if (signatureCount > 0 && recommendation === "lossless-helps") {
    return "Visually lossless cleanup shrank this file";
  }
  return HEADLINES[recommendation].title;
}

function signatureNoun(count: number): string {
  return count === 1 ? "digital signature" : "digital signatures";
}

function CompressEditor({
  pdf,
  onReset,
}: {
  pdf: LoadedPdf;
  onReset: () => void;
}) {
  const [state, setState] = useState<{
    result: AnalyzeResult | null;
    error: string | null;
    busy: boolean;
  }>({ result: null, error: null, busy: true });
  // Keyed by file (see CompressSingle), so a new file always starts unconfirmed.
  const [signaturesConfirmed, setSignaturesConfirmed] = useState(false);
  // REMOVE EXTRAS (audit compress-pdf#6): opt-in, each off by default. A
  // ticked option runs the same browser pass again with it; the first run's
  // result stays on screen meanwhile, and the downloads wait for the new one.
  const [extras, setExtras] = useState<CleanupExtras>(NO_EXTRAS);
  const anyExtras = Object.values(extras).some(Boolean);
  const [cleaned, setCleaned] = useState<{
    extras: CleanupExtras;
    result: AnalyzeResult | null;
    error: string | null;
  } | null>(null);
  useEffect(() => {
    if (!Object.values(extras).some(Boolean)) return;
    let active = true;
    void analyzePdf(pdf.bytes, extras).then(
      (r) => {
        if (active) setCleaned({ extras, result: r, error: null });
      },
      (err: unknown) => {
        if (active)
          setCleaned({ extras, result: null, error: errorMessage(err) });
      },
    );
    return () => {
      active = false;
    };
  }, [pdf.bytes, extras]);

  useEffect(() => {
    let active = true;
    const started = Date.now();
    void warmEnding().catch(() => {});
    // This is the tool's in-browser run — the analysis IS the lossless
    // recompression, and its output is the download below. It holds its own
    // state rather than `useAsyncRun`'s, so it reports its own outcome (see
    // `@/lib/telemetry/tool-outcome`); a superseded run reports nothing.
    void analyzePdf(pdf.bytes)
      .then(async (r) => {
        if (!active) return;
        reportToolCompleted({ elapsedMs: Date.now() - started });
        // The analysis is drawn WITH its receipt and rows, not before them:
        // it is drawn after the pick's input window has closed, so an
        // ending inserted after it painted was a shift every visit paid for
        // (it pushed the worker card below off screen). See `endingReady`.
        // The wait is the "Analyzing…" block's, and moves nothing.
        await endingReady();
        if (active) setState({ result: r, error: null, busy: false });
      })
      .catch((err) => {
        if (active) {
          setState({ result: null, error: errorMessage(err), busy: false });
          reportToolFailed({ code: failureCode(err) });
        }
      });
    return () => {
      active = false;
    };
  }, [pdf.bytes]);

  const { result, error, busy } = state;

  /**
   * The analysis headline is this tool's first outcome — it replaces a spinner
   * that ran for as long as the PDF took to inspect, so it is a completion in
   * every sense that matters to someone who cannot see it appear.
   *
   * Declared here, above the early returns, because hooks cannot follow one.
   * `useOutcomeFocus` only takes focus when focus was orphaned, and after a file
   * picker it is still on the input — so in practice this announces rather than
   * yanking the user out of the upload control, which is what we want.
   */
  const analysisHeadline = result
    ? headlineTitle(
        summarizeAnalysis(result.analysis).recommendation,
        result.analysis.signatureCount,
      )
    : "";
  const analysisOutcome = useOutcomeFocus(
    Boolean(result),
    `Analysis complete. ${analysisHeadline}.`,
  );

  if (busy) {
    return (
      <div className="flex flex-1 flex-col gap-5">
        <FileHeader pdf={pdf} />
        <Pending>Analyzing your PDF…</Pending>
      </div>
    );
  }

  if (error || !result) {
    return (
      <div className="flex flex-col gap-5">
        <FileHeader pdf={pdf} />
        {error && <ErrorNote message={error} />}
        <button
          type="button"
          onClick={onReset}
          className="text-muted hover:text-fg self-start text-xs font-medium transition"
        >
          Try another file
        </button>
      </div>
    );
  }

  // What is shown and downloaded: the first run, or the run with the ticked
  // extras once it is in. Until it is, nothing is offered for download.
  const cleanedNow = anyExtras && cleaned?.extras === extras ? cleaned : null;
  const extrasPending = anyExtras && cleanedNow === null;
  const shown = cleanedNow?.result ?? result;
  const { analysis } = shown;
  const extrasSaved = result.analysis.optimizedBytes - analysis.optimizedBytes;
  const summary = summarizeAnalysis(analysis);
  const headline = HEADLINES[summary.recommendation];
  const HeadlineIcon = headline.icon;
  const title = headlineTitle(summary.recommendation, analysis.signatureCount);
  const signed = analysis.signatureCount > 0;
  // A file the person asked to clean is offered even when it is no smaller.
  const cleanedByRequest = removedAnyExtra(analysis.extras);
  const canDownload = summary.savedBytes > 0 || cleanedByRequest;
  const offerDownload = !extrasPending && !cleanedNow?.error;

  return (
    <div className="flex flex-col gap-5">
      <FileHeader pdf={pdf} />

      <div
        {...analysisOutcome}
        role="group"
        aria-label={`Analysis complete. ${title}.`}
        className={cn(
          "focus-visible:ring-ok/50 rounded-panel flex items-start gap-3 border p-5 outline-none focus-visible:ring-2",
          headline.tone,
        )}
      >
        <span className="bg-wash rounded-panel grid size-10 shrink-0 place-items-center">
          <HeadlineIcon className="size-5" aria-hidden />
        </span>
        <div className="flex flex-col gap-1">
          <h3 className="text-fg text-base font-semibold">{title}</h3>
          <p className="text-muted/90 text-sm">
            {summary.recommendation === "lossless-helps" &&
              (signed
                ? `Repacking this PDF saved ${formatBytes(summary.savedBytes)} (${savedShare(summary.savedBytes, analysis.originalBytes)}) without changing how any page looks.`
                : `Repacking this PDF losslessly saved ${formatBytes(summary.savedBytes)} (${savedShare(summary.savedBytes, analysis.originalBytes)}) — no quality lost.`)}
            {/* An image-heavy file hears about its images whichever headline
                it got: a small lossless gain must not hide the step that can
                shrink the bulk of the file (audit compress-pdf#7). */}
            {summary.recommendation === "lossless-helps" &&
              summary.imageHeavy &&
              ` ${imageAdvice(summary.imageShare)}`}
            {summary.recommendation === "needs-worker" &&
              imageAdvice(summary.imageShare)}
            {summary.recommendation === "already-lean" &&
              "There's little structural overhead to remove, and images aren't the bulk of the file. Deeper compression would trade away quality."}
          </p>
        </div>
      </div>

      {signed && (
        <SignatureWarning
          count={analysis.signatureCount}
          confirmed={signaturesConfirmed}
          onConfirm={setSignaturesConfirmed}
        />
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatTile
          icon={FileText}
          label="Current size"
          value={formatBytes(analysis.originalBytes)}
        />
        <StatTile
          icon={Boxes}
          label="Pages"
          value={String(analysis.pageCount)}
        />
        <StatTile
          icon={ImageIcon}
          label="Images"
          value={String(analysis.imageCount)}
          hint={
            analysis.imageCount > 0
              ? `${pct(summary.imageShare)}% of file`
              : "none found"
          }
        />
        <StatTile
          icon={Gauge}
          label={signed ? "Visually lossless" : "Lossless result"}
          value={
            summary.savedBytes > 0
              ? `−${formatBytes(summary.savedBytes)}`
              : "No change"
          }
          hint={
            summary.savedBytes > 0
              ? `${savedShare(summary.savedBytes, analysis.originalBytes)} smaller`
              : undefined
          }
        />
      </div>

      {/* What the repack dropped that no page shows (audit compress-pdf#6),
          counted from the run itself; nothing is said when it was nothing. */}
      <div
        role="group"
        aria-label="Remove extras"
        className="flex flex-col gap-3"
      >
        <p className="text-fg text-sm font-medium">Remove extras (optional)</p>
        {CLEANUP_EXTRA_OPTIONS.map((option) => (
          <label
            key={option.key}
            className="text-muted flex items-start gap-2.5 text-sm"
          >
            <input
              type="checkbox"
              checked={extras[option.key]}
              onChange={(event) => {
                const checked = event.target.checked;
                setExtras((was) => ({ ...was, [option.key]: checked }));
              }}
              className="border-line-strong bg-wash accent-accent rounded-ctl mt-0.5 size-4"
            />
            <span className="flex flex-col gap-0.5">
              <span className="text-fg font-medium">{option.label}</span>
              <span className="text-muted text-xs leading-relaxed">
                {option.hint}
              </span>
            </span>
          </label>
        ))}
        {extrasPending && <Pending>Removing what you ticked…</Pending>}
        {cleanedNow?.error && <ErrorNote message={cleanedNow.error} />}
        {cleanedNow?.result &&
          extrasLine(analysis.extras, extrasSaved, extras) && (
            <p
              data-extras-removed=""
              className="text-muted text-xs leading-relaxed"
            >
              {extrasLine(analysis.extras, extrasSaved, extras)}
            </p>
          )}
      </div>

      {removedLine(analysis.removed) && (
        <p className="text-muted text-xs leading-relaxed">
          {removedLine(analysis.removed)}
        </p>
      )}

      {/* EVERY ENDING IS A FORK, a saving or not. With nothing saved there
          is still a file — often one carried here from Merge PDF and never
          downloaded — so the ending offers it as it came in, said to be
          unchanged, and carries it on. Until 2026-10-17 both the Download
          and the ending were inside the branch below, and an already-lean
          analysis ended at "Analyze another file" (batch C review). Not
          gated on a signature's confirmation: these are the file's own
          bytes, its signatures as they were. */}
      {offerDownload && !canDownload && (
        <>
          <div className="flex flex-col gap-1.5">
            <DownloadCta
              size="lg"
              onClick={() => downloadBytes(pdf.bytes, pdf.file.name)}
            >
              {/* One line of text, the button's one flex item, and the
                  figure in it never broken from its unit (it was at 390:
                  "(1.9" / "KB)", PR #180 review). */}
              <span>
                Download unchanged PDF{" "}
                <span className="whitespace-nowrap">
                  ({formatBytes(analysis.originalBytes)})
                </span>
              </span>
            </DownloadCta>
            <p className="text-muted text-xs leading-5">
              Nothing came out smaller, so this is your file exactly as it came
              in.
            </p>
          </div>
          <RunEnding
            output={outputFile(pdf.bytes, pdf.file.name)}
            expectedPages={analysis.pageCount}
          />
        </>
      )}

      {offerDownload && canDownload && (!signed || signaturesConfirmed) && (
        <>
          <DownloadCta
            size="lg"
            onClick={() =>
              downloadBytes(
                shown.optimized,
                outputName(pdf.file.name, "optimized"),
              )
            }
          >
            <span>
              Download optimized PDF{" "}
              <span className="whitespace-nowrap">
                ({formatBytes(analysis.optimizedBytes)})
              </span>
            </span>
          </DownloadCta>
          {/* The repack's receipt — before and after to one scale, the
              pages re-counted — and where the smaller file can go next. */}
          <RunEnding
            output={outputFile(
              shown.optimized,
              outputName(pdf.file.name, "optimized"),
            )}
            inputBytes={analysis.originalBytes}
            expectedPages={analysis.pageCount}
          />
        </>
      )}

      <WorkerDeepPanel
        file={pdf.file}
        bytes={pdf.bytes}
        originalBytes={analysis.originalBytes}
        signatureCount={analysis.signatureCount}
        signaturesConfirmed={!signed || signaturesConfirmed}
      />

      <button
        type="button"
        onClick={onReset}
        className="text-muted hover:text-fg tap-row inline-flex items-center gap-1.5 self-start text-xs font-medium transition"
      >
        Analyze another file
      </button>
    </div>
  );
}

/**
 * The Target size a guide's link asks for, as this panel's initial state: a
 * preset the file is over, or Custom with a value the box accepts. Anything
 * else (no link, a preset the file is already under, a Custom value the box
 * would warn about) leaves "No target", exactly as without a link.
 */
function linkedTarget(
  bytes: number | null,
  originalBytes: number,
): { target: TargetChoice; customKb: string } {
  const none = { target: "none" as const, customKb: "" };
  if (bytes === null) return none;
  if (TARGET_SIZE_PRESETS.some((p) => p.bytes === bytes)) {
    return alreadyFits(bytes, originalBytes)
      ? none
      : { target: bytes, customKb: "" };
  }
  const customKb = String(bytes / KB);
  return chosenTargetBytes("custom", customKb, originalBytes) === "invalid"
    ? none
    : { target: "custom", customKb };
}

/** Quality presets for deep compression, mapped to a target image DPI. */
const DEEP_QUALITY = DEEP_COMPRESSION_PRESETS;

/**
 * The secure-worker "deep compression" path. It stays honest about the boundary:
 * this analysis runs on-device, but real image downsampling requires a native
 * engine on a worker. The panel asks `/api/worker/status` and only offers the
 * upload-backed run when a worker is genuinely available — otherwise it explains
 * exactly why (not configured, no pipeline, or no native engine installed).
 */
function WorkerDeepPanel({
  file,
  bytes,
  originalBytes,
  signatureCount,
  signaturesConfirmed,
}: {
  file: File;
  bytes: Uint8Array;
  originalBytes: number;
  /**
   * Signatures the worker's rewrite will invalidate; `null` when they could not
   * be counted (an encrypted file, which pdf-lib cannot read). The worker
   * re-serialises the file too, so the same warning applies to its output.
   */
  signatureCount: number | null;
  /** False while a known-signed file's warning is unconfirmed: the run waits. */
  signaturesConfirmed: boolean;
}) {
  // The page's one shared check (`../use-worker-status`): `undefined` while
  // it is out, `null` when it failed — the two states this panel draws.
  const shared = useWorkerStatus();
  const status: WorkerStatus | null | undefined =
    shared.phase === "loading"
      ? undefined
      : shared.phase === "error"
        ? null
        : shared.status;
  const [dpi, setDpi] = useState<number>(150);
  const [grayscale, setGrayscale] = useState(false);
  const [imageQuality, setImageQuality] = useState<ImageQuality>(
    DEFAULT_IMAGE_QUALITY,
  );
  // A guide's `?size=` link (audit #2), read once when this panel mounts,
  // which is only after a file is added, on the client. It sets a size the
  // reader could have chosen here, and nothing else: never a preset the file
  // is already under (that chip is disabled), and never a Custom value the
  // box would warn about. A later click wins, since this is initial state.
  const [linked] = useState(() =>
    linkedTarget(
      typeof window === "undefined"
        ? null
        : parseSizeParam(window.location.search, COMPRESS_TABLE_SIZES),
      originalBytes,
    ),
  );
  const [target, setTarget] = useState<TargetChoice>(linked.target);
  const [customKb, setCustomKb] = useState(linked.customKb);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<CompressWorkerResult | null>(null);
  // What the run that drew `outcome` asked for — not the toggle's state now,
  // which the reader may have changed since.
  const [ranGrayscale, setRanGrayscale] = useState(false);
  const [ranTarget, setRanTarget] = useState<number | null>(null);
  const [ranImageQuality, setRanImageQuality] = useState<ImageQuality>(
    DEFAULT_IMAGE_QUALITY,
  );
  const targetBytes = chosenTargetBytes(target, customKb, originalBytes);

  const canRunDeep = canRunDeepCompression(status);
  // A run still in flight when the panel unmounts settles its hold then.
  const holding = useRef<(() => void) | null>(null);
  useEffect(() => () => holding.current?.(), []);
  // The deep run's upload and polling load on demand
  // (`@/lib/workers/job-run-lazy`): fetched once a file is here AND the
  // worker can take it, so they are in hand when the button is pressed.
  useEffect(() => {
    if (canRunDeep) warmJobRun();
  }, [canRunDeep]);

  async function run() {
    // Held from the press, like every runner's (`./stage-hold`): the card
    // this run draws is under a reader who scrolled down to the worker.
    const settled = holdRunnerStage();
    holding.current = settled;
    setBusy(true);
    setOutcome(null);
    void warmEnding().catch(() => {});
    try {
      const res = await runWorkerCompression({
        filename: file.name,
        bytes,
        profile: "deep",
        targetDpi: dpi,
        grayscale,
        imageQuality,
        ...(typeof targetBytes === "number" ? { targetBytes } : {}),
      });
      // Its card draws with its ending (`endingReady`).
      if (res.ok) await endingReady();
      setRanGrayscale(grayscale);
      setRanImageQuality(imageQuality);
      setRanTarget(typeof targetBytes === "number" ? targetBytes : null);
      setOutcome(res);
    } catch {
      // A rejected fetch — offline, DNS failure, a reset connection, CORS. There
      // is no response to read, so there is nothing honest to say beyond this.
      setOutcome({
        ok: false,
        message:
          "Lost the connection before the job finished. Check your network and try again.",
      });
    } finally {
      setBusy(false);
      settled();
      if (holding.current === settled) holding.current = null;
    }
  }

  return (
    <div className="bg-panel border-line rounded-panel flex flex-col gap-3 border p-4">
      <div className="flex items-start gap-2.5">
        <ServerCog className="text-info mt-0.5 size-4 shrink-0" aria-hidden />
        <div className="flex flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-fg text-sm font-medium">
              Deep image compression (secure server)
            </span>
            <WorkerBadge status={status} canRunDeep={canRunDeep} />
          </div>
          <p className="text-muted text-sm leading-relaxed">
            Aggressive image downsampling and re-encoding can&apos;t be done
            reliably in the browser, so it runs on an auto-deleting server. The
            analysis above stays 100% on your device.
          </p>
          <p className="text-muted text-xs leading-relaxed">
            {DEEP_KEPT_SENTENCES}
          </p>
          {signatureCount === null && (
            <p className="text-warn text-xs leading-relaxed">
              We can&apos;t check an encrypted file for digital signatures in
              your browser. If this one is signed, the compressed copy&apos;s
              signatures will show as invalid.
            </p>
          )}
        </div>
      </div>

      {status === undefined ? (
        <p className="text-muted inline-flex items-center gap-2 pl-6 text-xs">
          <Spinner size="size-3" />
          Checking whether a secure server is available…
        </p>
      ) : canRunDeep ? (
        <DeepRunControls
          localDevOnly={status?.localDevOnly ?? false}
          dpi={dpi}
          onDpi={setDpi}
          grayscale={grayscale}
          onGrayscale={setGrayscale}
          imageQuality={imageQuality}
          onImageQuality={setImageQuality}
          ranGrayscale={ranGrayscale}
          ranImageQuality={ranImageQuality}
          target={target}
          onTarget={setTarget}
          customKb={customKb}
          onCustomKb={setCustomKb}
          targetInvalid={targetBytes === "invalid"}
          ranTarget={ranTarget}
          busy={busy}
          outcome={outcome}
          onRun={run}
          filename={file.name}
          originalBytes={originalBytes}
          blockedBySignatures={!signaturesConfirmed}
        />
      ) : (
        <p className="text-muted pl-6 text-xs leading-relaxed">
          {status?.detail ??
            "Our secure server isn't enabled in this environment, so deep compression isn't available here."}
        </p>
      )}
    </div>
  );
}

/** Small status pill: honest about disabled / local-dev / not-enabled. */
function WorkerBadge({
  status,
  canRunDeep,
}: {
  status: WorkerStatus | null | undefined;
  canRunDeep: boolean;
}) {
  if (status === undefined) return null;
  if (status?.mode === "local-dev") {
    return (
      <span className="border-warn/40 bg-warn/10 text-warn rounded-tag inline-flex items-center gap-1.5 border px-2.5 py-0.5 text-[11px] font-medium">
        <span className="bg-warn size-1.5 rounded-full" aria-hidden />
        Local-dev server
      </span>
    );
  }
  if (canRunDeep) {
    return (
      <span className="border-ok/40 bg-ok/10 text-ok rounded-tag inline-flex items-center gap-1.5 border px-2.5 py-0.5 text-[11px] font-medium">
        <span className="bg-ok size-1.5 rounded-full" aria-hidden />
        Secure server
      </span>
    );
  }
  return (
    <span className="border-line bg-wash text-muted rounded-tag inline-flex items-center gap-1.5 border px-2.5 py-0.5 text-[11px] font-medium">
      <span className="bg-faint size-1.5 rounded-full" aria-hidden />
      Not enabled
    </span>
  );
}

function DeepRunControls({
  localDevOnly,
  dpi,
  onDpi,
  grayscale,
  onGrayscale,
  imageQuality,
  onImageQuality,
  ranGrayscale,
  ranImageQuality,
  target,
  onTarget,
  customKb,
  onCustomKb,
  targetInvalid,
  ranTarget,
  busy,
  outcome,
  onRun,
  filename,
  originalBytes,
  blockedBySignatures,
}: {
  localDevOnly: boolean;
  dpi: number;
  onDpi: (dpi: number) => void;
  grayscale: boolean;
  onGrayscale: (on: boolean) => void;
  imageQuality: ImageQuality;
  onImageQuality: (quality: ImageQuality) => void;
  /** Whether the run that drew `outcome` asked for grayscale. */
  ranGrayscale: boolean;
  /** The JPEG level the run that drew `outcome` asked for. */
  ranImageQuality: ImageQuality;
  target: TargetChoice;
  onTarget: (choice: TargetChoice) => void;
  customKb: string;
  onCustomKb: (kb: string) => void;
  /** The chosen target is one the worker would refuse; the run waits. */
  targetInvalid: boolean;
  /** The target the run that drew `outcome` asked for, in bytes. */
  ranTarget: number | null;
  busy: boolean;
  outcome: CompressWorkerResult | null;
  onRun: () => void;
  filename: string;
  originalBytes: number;
  blockedBySignatures: boolean;
}) {
  const savedBytes =
    outcome?.ok === true
      ? worthwhileSaving(originalBytes, outcome.output.byteLength, ranTarget)
      : 0;
  /**
   * The "nothing to gain" outcome is a COMPLETED run that produces no emerald
   * card and no download — so neither structural guard can see it, and it was
   * the one completion surface in the codebase that three independent design
   * passes all missed. It is announced here by hand.
   *
   * Unlike `ResultPanel`, this panel stays mounted across runs, which is why the
   * hook is keyed on a condition rather than on mount.
   */
  // A grayscale run's file is a different document from the original even
  // when it is not smaller, so it always gets the card and the download.
  const showCard = outcome?.ok === true && (savedBytes > 0 || ranGrayscale);
  // Our server saw a picture go missing and sent the lossless file instead.
  const picturesKept =
    outcome?.ok === true &&
    outcome.job?.results?.compression?.picturesKept === true;
  // Read from the bytes the browser received, and from whether the job
  // record says the worker applied the target at all (`compress-target.ts`).
  const reached =
    outcome?.ok === true && ranTarget !== null
      ? targetOutcome({
          targetBytes: ranTarget,
          outputBytes: outcome.output.byteLength,
          appliedTargetBytes:
            outcome.job?.results?.compression?.target?.targetBytes ?? null,
          // Grayscale is no way out for this file: it would lose the picture.
          grayscale: ranGrayscale || picturesKept,
        })
      : null;
  // A level other than the default that the job record does not show was
  // ignored by the worker (an image older than the option): said so, rather
  // than letting the card pass the file off as that level.
  const qualityIgnored =
    outcome?.ok === true &&
    ranImageQuality !== DEFAULT_IMAGE_QUALITY &&
    outcome.job?.results?.compression?.imageQuality !== ranImageQuality;
  const noGainTarget = reached
    ? `${reached.text} ${picturesKept ? PICTURES_KEPT_UNCHANGED : "Your original came back unchanged, so there is no smaller file to download."}`
    : picturesKept
      ? PICTURES_KEPT_UNCHANGED
      : null;
  const noGain = useOutcomeFocus<HTMLParagraphElement>(
    outcome?.ok === true && !showCard,
    `Compression finished. ${noGainTarget ?? "Our server could not shrink this file further without losing quality — the original is already efficient."}`,
  );

  return (
    <div className="flex flex-col gap-3 pl-6">
      <p className="text-warn flex items-start gap-1.5 text-xs leading-relaxed">
        <Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        {localDevOnly
          ? "This runs on your local-dev server — the file is sent to the in-process server on this machine, not to any third party."
          : "Running this uploads your file to our secure server."}
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted text-[11px] font-medium tracking-wide uppercase">
          Quality
        </span>
        {DEEP_QUALITY.map((q) => (
          <ChipButton
            key={q.dpi}
            onClick={() => onDpi(q.dpi)}
            active={dpi === q.dpi}
            disabled={busy}
            title={qualityChipTitle(q.dpi)}
          >
            {q.label}
          </ChipButton>
        ))}
      </div>

      <TargetSizeControl
        target={target}
        onTarget={onTarget}
        customKb={customKb}
        onCustomKb={onCustomKb}
        invalid={targetInvalid}
        invalidText={`Enter a whole number of KB from ${MIN_TARGET_BYTES / KB} to ${maxTargetKb(originalBytes)}.`}
        hint={TARGET_SIZE_HINT}
        placeholderKb={Math.min(150, maxTargetKb(originalBytes))}
        presetOutOfReach={(bytes) => alreadyFits(bytes, originalBytes)}
        busy={busy}
      />

      <label className="text-muted flex items-start gap-2.5 text-sm">
        <input
          type="checkbox"
          checked={grayscale}
          // readOnly-style guard rather than `disabled`: a disabled input
          // drops focus mid-run (the #46 rule).
          onChange={(event) => {
            if (!busy) onGrayscale(event.target.checked);
          }}
          aria-disabled={busy || undefined}
          className="border-line-strong bg-wash accent-accent rounded-ctl mt-0.5 size-4"
        />
        <span className="flex flex-col gap-0.5">
          <span className="text-fg font-medium">Grayscale</span>
          <span className="text-muted text-xs leading-relaxed">
            {DEEP_COMPRESSION_GRAYSCALE_HINT}
          </span>
        </span>
      </label>

      <ImageQualityControl
        imageQuality={imageQuality}
        onImageQuality={onImageQuality}
        busy={busy}
      />

      <WorkerRunButton
        onClick={onRun}
        busy={busy}
        disabled={blockedBySignatures || targetInvalid}
        busyLabel="Compressing on our secure server…"
        icon={ServerCog}
      >
        {BATCH_DEEP_LABEL}
      </WorkerRunButton>
      {blockedBySignatures && (
        <p className="text-muted text-xs">
          Confirm the digital-signature warning above to run this.
        </p>
      )}

      {outcome?.ok === false && <ErrorNote message={outcome.message} />}

      {outcome?.ok === true &&
        (showCard ? (
          <ResultCard
            announce={`${
              savedBytes > 0
                ? `Compression finished. Our server shrank this file by ${formatBytes(savedBytes)}${ranGrayscale ? " and converted it to grayscale" : ""} — ${formatBytes(outcome.output.byteLength)} final.`
                : `Compression finished. Our server converted this file to grayscale — ${formatBytes(outcome.output.byteLength)} final. It did not get smaller.`
            }${reached ? ` ${reached.text}` : ""}${picturesKept ? ` ${PICTURES_KEPT_NOTE}` : ""}`}
            output={outputFile(
              outcome.output,
              outcome.artifact.filename || outputName(filename, "compressed"),
            )}
            inputBytes={originalBytes}
          >
            {reached && (
              <p
                data-target-met={reached.met}
                className={cn(
                  "tnum text-sm font-medium",
                  reached.met ? "text-ok" : "text-warn",
                )}
              >
                {reached.text}
              </p>
            )}
            {picturesKept && (
              <p className="text-warn text-sm">{PICTURES_KEPT_NOTE}</p>
            )}
            {qualityIgnored && !picturesKept && (
              <p className="text-warn text-sm">
                {imageQualityNotApplied(ranImageQuality)}
              </p>
            )}
            {savedBytes > 0 ? (
              <p className="text-ok text-sm">
                Our server shrank this file by {formatBytes(savedBytes)} (
                {savedShare(savedBytes, originalBytes)})
                {ranGrayscale ? " and converted it to grayscale" : ""} —{" "}
                {formatBytes(outcome.output.byteLength)} final.
              </p>
            ) : (
              <p className="text-ok text-sm">
                Our server converted this file to grayscale —{" "}
                {formatBytes(outcome.output.byteLength)} final. It did not get
                smaller.
              </p>
            )}
            {/* The percentage above is computed from two byte counts. It is a
                COMPRESSION figure only when our server proved the output still
                holds the input's pages; when the input could not be counted it
                is a size difference between two files whose relationship was
                never established, and saying so is cheaper than being wrong. */}
            {outcome.job?.results?.compression?.pageCheck === "unverified" && (
              <p
                role="status"
                className="border-warn/40 bg-warn/10 text-warn rounded-panel flex items-start gap-2 border px-4 py-3 text-sm"
              >
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                <span>
                  <strong className="font-semibold">
                    This file could not be checked page-for-page.
                  </strong>{" "}
                  The size went down; we could not confirm the result still has
                  every page the original did. Open it before deleting your
                  copy.
                </span>
              </p>
            )}
            <DownloadCta
              onClick={() =>
                downloadBytes(
                  outcome.output,
                  // Prefer the worker's safe artifact filename; fall back to a
                  // locally-derived name only if the server didn't provide one.
                  outcome.artifact.filename ||
                    outputName(filename, "compressed"),
                )
              }
            >
              Download compressed PDF
            </DownloadCta>
          </ResultCard>
        ) : (
          <p
            {...noGain}
            role="group"
            aria-label="Compression finished with no size reduction"
            className="border-line bg-wash text-muted focus-visible:ring-ok/50 rounded-panel border p-4 text-sm outline-none focus-visible:ring-2"
          >
            {noGainTarget ?? (
              <>
                Our server couldn&apos;t shrink this file further without losing
                quality — the original is already efficient.
              </>
            )}
          </p>
        ))}
    </div>
  );
}

/**
 * The warning a signed file gets before either output is one click away.
 *
 * A signature covers exact byte ranges of the file, so ANY rewrite — the
 * lossless repack here, or Ghostscript on the worker — makes every signature
 * report "the document has been altered", however identical the pages look.
 * The confirmation is the gate: the download and the worker run both wait on
 * it (see CompressEditor).
 */
function SignatureWarning({
  count,
  confirmed,
  onConfirm,
}: {
  count: number;
  confirmed: boolean;
  onConfirm: (confirmed: boolean) => void;
}) {
  const id = useId();
  const noun = signatureNoun(count);
  return (
    <div
      role="group"
      aria-label={`This PDF has ${count} ${noun}`}
      className="border-warn/40 bg-warn/10 text-warn rounded-panel flex flex-col gap-3 border px-4 py-3 text-sm"
    >
      <p className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span>
          <strong className="font-semibold">
            This PDF has {count} {noun}.
          </strong>{" "}
          A signature covers the file&apos;s exact bytes, so any change to the
          file — this repack included, and our secure server&apos;s compression
          too — makes {count === 1 ? "it" : "them"} show as invalid, even though
          every page looks the same. Keep your original if the {noun} matter.
        </span>
      </p>
      <label htmlFor={id} className="text-fg flex items-start gap-2 pl-6">
        <input
          id={id}
          type="checkbox"
          checked={confirmed}
          onChange={(e) => onConfirm(e.target.checked)}
          className="mt-0.5"
        />
        <span>
          Compress anyway — I understand the {noun} will show as invalid
        </span>
      </label>
    </div>
  );
}

function StatTile({
  icon: Icon,
  label,
  value,
  hint,
}: {
  icon: typeof Info;
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="border-line bg-wash rounded-panel flex flex-col gap-1 border p-3.5">
      <span className="text-muted inline-flex items-center gap-1.5 text-[11px] font-medium tracking-wide uppercase">
        <Icon className="size-3.5" aria-hidden />
        {label}
      </span>
      <span className="text-fg tnum text-lg font-semibold">{value}</span>
      {hint && <span className="text-muted text-xs">{hint}</span>}
    </div>
  );
}

/** Per-file rejection list for the compress intake (non-PDF / too large). */
function RejectionsNote({
  rejections,
  onDismiss,
}: {
  rejections: Rejection[];
  onDismiss: () => void;
}) {
  if (rejections.length === 0) return null;
  return (
    <div
      role="alert"
      className="border-warn/40 bg-warn/10 text-warn rounded-panel flex flex-col gap-2 border px-4 py-3 text-sm"
    >
      <div className="flex items-start justify-between gap-3">
        <span className="flex items-center gap-2 font-medium">
          <AlertTriangle className="size-4 shrink-0" aria-hidden />
          {rejections.length} file{rejections.length === 1 ? "" : "s"}{" "}
          couldn&apos;t be added
        </span>
        <button
          type="button"
          onClick={onDismiss}
          className="text-warn hover:bg-warn/10 hover:text-warn rounded-ctl shrink-0 px-2 py-0.5 text-xs transition"
        >
          Dismiss
        </button>
      </div>
      <ul className="text-warn flex flex-col gap-1 pl-6 text-xs">
        {rejections.map((r, i) => (
          <li key={`${r.name}-${i}`} className={cn("list-disc", NAME_WRAP)}>
            <span className="text-warn font-medium">{r.name}</span> — {r.reason}
          </li>
        ))}
      </ul>
    </div>
  );
}

export default CompressRunner;
