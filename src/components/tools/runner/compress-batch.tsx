"use client";

import { useCallback, useId, useMemo, useState } from "react";
import { Info, ServerCog } from "lucide-react";
import {
  optimizeLossless,
  savedShare,
  worthwhileSaving,
  type LosslessResult,
} from "@/lib/pdf/analyze";
import {
  classifyPdfAccess,
  LOCKED_PDF_COPY,
  type PdfAccess,
} from "@/lib/pdf/encryption";
import { PdfEngineError, loadPdf } from "@/lib/pdf/engine";
import { loadPdfLib } from "@/lib/pdf/pdf-lib";
import { countSignatures } from "@/lib/pdf/signed";
import { DEEP_KEPT_SENTENCES } from "@/lib/pdf/compress-deep-copy";
import { DEEP_COMPRESSION_PRESETS } from "@/lib/pdf/offered-kinds";
import { DEEP_COMPRESSION_GRAYSCALE_HINT } from "@/lib/pdf/compress-grayscale";
import { runWorkerCompression } from "@/lib/workers/client";
import {
  BATCH_DEEP_LABEL,
  BATCH_LOSSLESS_LABEL,
  BATCH_MODE_HEADING,
  BATCH_RESTRICTED_NOTE,
  BATCH_TARGET_INVALID,
  BATCH_TARGET_NOTE,
  batchTargetAlreadyFits,
} from "@/lib/pdf/compress-batch-copy";
import {
  DEFAULT_IMAGE_QUALITY,
  imageQualityNotApplied,
  type ImageQuality,
} from "@/lib/pdf/compress-image-quality";
import {
  TARGET_SIZE_HINT,
  alreadyFits,
  batchTargetBytes,
  targetOutcome,
  type TargetChoice,
} from "@/lib/pdf/compress-target";
import {
  PICTURES_KEPT_NOTE,
  PICTURES_KEPT_UNCHANGED,
} from "@/lib/pdf/pictures-kept-copy";
import { capBatchFiles } from "@/lib/batch/limits";
import { reportToolFailed } from "@/lib/telemetry/tool-outcome";
import { useWorkerStatus } from "../use-worker-status";
import { canRunDeepCompression, qualityChipTitle } from "./compress-deep-gate";
import {
  ImageQualityControl,
  TargetSizeControl,
} from "./compress-deep-options";
import { readFileBytes } from "@/lib/pdf/browser";
import { outputName } from "@/lib/pdf/files";
import { formatBytes } from "@/lib/utils";
import type { Arrival } from "./handoff-notice";
import { ChipButton, failureCode } from "./runner-kit";
import { BatchView } from "./batch/batch-view";
import { useBatchRunner, type BatchUnit } from "./use-batch-runner";

/** Deterministic, on-device result of losslessly repacking one PDF. */
export interface CompressResult {
  outputName: string;
  bytes: Uint8Array;
  originalBytes: number;
  optimizedBytes: number;
  savedBytes: number;
  /**
   * True when `bytes` are the input exactly as it came in: the repack was not
   * smaller, so there is nothing better to hand back.
   */
  unchanged: boolean;
  /**
   * Digital signatures the delivered bytes invalidate: every one in the input
   * when the repack is delivered, none when the original is.
   */
  signatureCount: number;
  /**
   * The deep path only: the input could not be read in the browser (an
   * encrypted file), so its signatures were not counted.
   */
  signaturesUnchecked?: boolean;
  /**
   * The deep path with a Target size only: what the row says about it. Read
   * from the bytes the browser received and the job record, as the
   * single-file panel reads it (`targetOutcome`); or, for a file that
   * already fit and was sent without the target, the row's plain note.
   */
  target?: { met: boolean; text: string };
  /** The deep path only: the job record does not show the level sent. */
  imageQualityIgnored?: ImageQuality;
  /** The deep path only: compressing lost a picture, so every one was kept. */
  picturesKept?: true;
}

/**
 * A batch row's refusal of a locked file, in the single-file path's words. A
 * restricted file is pointed at the single-file panel, the one place that
 * warns before our server writes a copy without the owner's restrictions.
 */
function lockedRefusal(
  kind: Exclude<PdfAccess["kind"], "unencrypted">,
): PdfEngineError {
  return new PdfEngineError(
    kind === "restricted"
      ? `${LOCKED_PDF_COPY.restricted} ${BATCH_RESTRICTED_NOTE}`
      : LOCKED_PDF_COPY[kind],
    { kind: "encrypted" },
  );
}

/**
 * The repack, with an encrypted file's refusal told apart by what a reader can
 * open — the same classification, and the same words, as the single-file path.
 */
async function repackOrExplain(bytes: Uint8Array): Promise<LosslessResult> {
  try {
    return await optimizeLossless(bytes);
  } catch (err) {
    if (err instanceof PdfEngineError && err.kind === "encrypted") {
      const access = await classifyPdfAccess(bytes);
      if (access.kind !== "unencrypted") throw lockedRefusal(access.kind);
    }
    throw err;
  }
}

/**
 * One batch row's work: read, repack, and say what came of it.
 *
 * A repack that is not smaller, or by a few bytes only
 * (`worthwhileSaving`), is never delivered. pdf-lib rewrites the
 * Producer/Creator/dates and the cross-reference, so a small, already-compact
 * file can come back LARGER. Until 2026-11-06 (audit #20) the batch shipped it
 * anyway, as "-optimized.pdf", under a row that said "no change"; the
 * single-file path has always offered the original instead, and so does this.
 */
export async function compressBatchFile(file: File): Promise<CompressResult> {
  const bytes = await readFileBytes(file);
  const { bytes: optimized, signatureCount } = await repackOrExplain(bytes);
  const savedBytes = worthwhileSaving(bytes.byteLength, optimized.byteLength);
  if (savedBytes === 0) {
    return {
      outputName: file.name,
      bytes,
      originalBytes: bytes.byteLength,
      optimizedBytes: bytes.byteLength,
      savedBytes: 0,
      unchanged: true,
      // The file's own bytes: its signatures are exactly as they were.
      signatureCount: 0,
    };
  }
  return {
    outputName: outputName(file.name, "optimized"),
    bytes: optimized,
    originalBytes: bytes.byteLength,
    optimizedBytes: optimized.byteLength,
    savedBytes,
    unchanged: false,
    signatureCount,
  };
}

/**
 * One setting for every file of a deep batch (audit compress-pdf#5), with
 * the single-file panel's Image quality and Target size (audit backlog #15).
 */
export interface BatchDeepOptions {
  targetDpi: number;
  grayscale: boolean;
  /** Absent ⇒ the preset's own level (Medium), and nothing extra is sent. */
  imageQuality?: ImageQuality;
  /**
   * The size EACH file should fit, in bytes; absent ⇒ no target. A file
   * that already fits it is sent without it (`alreadyFits`): our server
   * refuses such a target, and there is nothing to aim for.
   */
  targetBytes?: number;
}

/** Signatures in `bytes`, or `null` when the browser cannot read the file. */
async function signaturesIn(bytes: Uint8Array): Promise<number | null> {
  try {
    const lib = await loadPdfLib();
    return countSignatures(lib, await loadPdf(bytes));
  } catch {
    return null;
  }
}

/**
 * A deep row up to the upload: read the file, and refuse a locked one.
 *
 * Read the lock BEFORE anything is uploaded (review of cb0eb82e).
 * Ghostscript writes an unencrypted copy, so a restricted file would come
 * back with its author's restrictions gone and no owner password given; the
 * single-file panel shows a warning first, a batch row cannot. A file that
 * needs a password to open cannot be compressed by anyone. Both get the
 * lossless batch's own words, and none of their bytes leave. An "unreadable"
 * file still goes: pdf.js failing to open it is not a lock, and our server
 * may read what the browser cannot.
 *
 * Every failure HERE is reported here, once. A deep row's outcome is
 * otherwise reported only by `runWorkerCompression` (`withToolOutcome`), and
 * the batch runs deep rows with `reportsOutcome: false` so a server file is
 * not counted twice — so a file that never reaches the worker client (locked,
 * or no longer readable: moved, or its permission revoked) would otherwise be
 * reported by nobody. `compress-batch-deep-report.dom.test.tsx` counts them.
 */
async function preflightDeep(file: File): Promise<Uint8Array> {
  try {
    const bytes = await readFileBytes(file);
    const access = await classifyPdfAccess(bytes);
    if (access.kind === "restricted" || access.kind === "password-required")
      throw lockedRefusal(access.kind);
    return bytes;
  } catch (err) {
    reportToolFailed({ code: failureCode(err) });
    throw err;
  }
}

/**
 * One batch row on our secure server (audit compress-pdf#5): the same job
 * the single-file panel runs, one file at a time. As there, a file that did
 * not get smaller comes back as it came in, except on a Grayscale run,
 * whose gray file is a different document and always ships.
 */
export async function compressBatchFileDeep(
  file: File,
  options: BatchDeepOptions,
  signal?: AbortSignal,
): Promise<CompressResult> {
  const bytes = await preflightDeep(file);
  const asked = options.targetBytes;
  const sentTarget =
    asked !== undefined && !alreadyFits(asked, bytes.byteLength)
      ? asked
      : undefined;
  const res = await runWorkerCompression(
    {
      filename: file.name,
      bytes,
      profile: "deep",
      targetDpi: options.targetDpi,
      grayscale: options.grayscale,
      ...(options.imageQuality ? { imageQuality: options.imageQuality } : {}),
      ...(sentTarget !== undefined ? { targetBytes: sentTarget } : {}),
    },
    signal ? { signal } : {},
  );
  if (!res.ok) throw new Error(res.message);
  const output = res.output;
  // A file that did not get smaller comes back as it came in, except on a
  // Grayscale run, whose gray file is a different document and always ships.
  const savedBytes = worthwhileSaving(
    bytes.byteLength,
    output.byteLength,
    sentTarget,
  );
  const keepOriginal = !options.grayscale && savedBytes === 0;
  const compression = res.job?.results?.compression;
  // The row's truth about the target, as the single-file panel tells it:
  // `met` from the bytes received, "not applied" from the job record.
  const target =
    sentTarget !== undefined
      ? targetOutcome({
          targetBytes: sentTarget,
          outputBytes: output.byteLength,
          appliedTargetBytes: compression?.target?.targetBytes ?? null,
          grayscale: options.grayscale || compression?.picturesKept === true,
        })
      : asked !== undefined
        ? batchTargetAlreadyFits(
            asked,
            keepOriginal ? bytes.byteLength : output.byteLength,
            keepOriginal,
          )
        : undefined;
  const level = options.imageQuality ?? DEFAULT_IMAGE_QUALITY;
  const notes = {
    ...(target ? { target } : {}),
    ...(compression?.picturesKept
      ? { picturesKept: true as const }
      : level !== DEFAULT_IMAGE_QUALITY && compression?.imageQuality !== level
        ? { imageQualityIgnored: level }
        : {}),
  };
  if (keepOriginal) {
    return {
      outputName: file.name,
      bytes,
      originalBytes: bytes.byteLength,
      optimizedBytes: bytes.byteLength,
      savedBytes: 0,
      unchanged: true,
      signatureCount: 0,
      ...notes,
    };
  }
  const signatures = await signaturesIn(bytes);
  return {
    outputName: res.artifact.filename || outputName(file.name, "compressed"),
    bytes: output,
    originalBytes: bytes.byteLength,
    optimizedBytes: output.byteLength,
    savedBytes,
    unchanged: false,
    signatureCount: signatures ?? 0,
    ...(signatures === null ? { signaturesUnchecked: true } : {}),
    ...notes,
  };
}

/**
 * A finished row as the batch keeps it: the result's facts, and its file as a
 * Blob. The input's bytes are let go as the row settles, so a batch holds one
 * decoded input at a time, never all of them.
 */
type CompressRow = Omit<CompressResult, "bytes"> & { blob: Blob };

function toRow({ bytes, ...facts }: CompressResult): CompressRow {
  return {
    ...facts,
    blob: new Blob([bytes as BlobPart], { type: "application/pdf" }),
  };
}

/** A finished row's detail line: what it saved, and what to know about it. */
function describeRow(r: CompressRow) {
  const saved = r.unchanged ? (
    <>Nothing came out smaller — your file, unchanged</>
  ) : r.savedBytes === 0 ? (
    // Only a Grayscale run hands over a file that is no smaller.
    <span className="text-ok">
      {`Converted to grayscale, not smaller · ${formatBytes(r.optimizedBytes)}`}
    </span>
  ) : (
    <span className="text-ok">
      {`−${formatBytes(r.savedBytes)} (${savedShare(r.savedBytes, r.originalBytes)}) · ${formatBytes(r.optimizedBytes)}`}
    </span>
  );
  // The deep run's own notes, in the single-file panel's words: whether the
  // file is under the Target size, and a level the worker did not apply.
  const size = (
    <>
      {saved}
      {r.target && (
        <>
          {" · "}
          <span
            data-target-met={r.target.met}
            className={r.target.met ? "text-ok" : "text-warn"}
          >
            {r.target.text}
          </span>
        </>
      )}
      {r.picturesKept && (
        <>
          {" · "}
          <span className="text-warn">
            {r.unchanged ? PICTURES_KEPT_UNCHANGED : PICTURES_KEPT_NOTE}
          </span>
        </>
      )}
      {r.imageQualityIgnored && (
        <>
          {" · "}
          <span className="text-warn">
            {imageQualityNotApplied(r.imageQualityIgnored)}
          </span>
        </>
      )}
    </>
  );
  if (r.signaturesUnchecked) {
    return (
      <>
        {size} ·{" "}
        <span className="text-warn">
          encrypted, so not checked for digital signatures
        </span>
      </>
    );
  }
  if (r.signatureCount === 0) return size;
  return (
    <>
      {size} ·{" "}
      <span className="text-warn">
        {r.signatureCount} digital signature
        {r.signatureCount === 1 ? "" : "s"} will show as invalid
      </span>
    </>
  );
}

const rowOutputs = (r: CompressRow) => [
  { name: r.outputName, blob: r.blob, signatureCount: r.signatureCount },
];

const pdfs = (n: number) => `${n} PDF${n === 1 ? "" : "s"}`;

/**
 * Batch compress: run the **lossless** structural repack (pdf-lib) over several
 * PDFs, one at a time, entirely in the browser. This is the only deterministic,
 * no-input compression we can honestly do client-side — it never re-encodes
 * images, so we say so plainly and point image-heavy files at the secure worker.
 * Nothing is uploaded. The rows, controls and downloads are the generic batch
 * view's (`./batch/batch-view`); this module brings Compress's work and words.
 */
export function CompressBatchRunner({
  files,
  onReset,
  onSingle,
  arrival = null,
}: {
  files: File[];
  onReset: () => void;
  /**
   * A Remove left one file: it goes back to the single-file panel, with its
   * analysis and every option, rather than staying a batch of one.
   */
  onSingle?: (file: File) => void;
  /** Set when the files were handed over from another page. */
  arrival?: Arrival | null;
}) {
  // A batch takes up to `BATCH_LIMITS.clientMaxFiles` files and
  // `clientMaxTotalBytes` in all; every file past either is listed with its
  // reason, never dropped silently.
  const { accepted, rejected } = useMemo(() => capBatchFiles(files), [files]);
  const units = useMemo<BatchUnit[]>(
    () =>
      accepted.map((file, i) => ({
        id: `${file.name}-${file.size}-${file.lastModified}-${i}`,
        name: file.name,
        file,
      })),
    [accepted],
  );

  // Where the batch runs: the lossless repack in this browser (the default),
  // or, opted into, our secure server with one Quality, Target size,
  // Grayscale and Image quality for every file (audit compress-pdf#5,
  // backlog #15). Offered only when a server can take the jobs: the
  // single-file panel's own gate, which is also the only gate it puts on
  // Target size and Image quality. A worker image older than either option
  // ignores it, and its row says so from the job record, as that panel does.
  const shared = useWorkerStatus();
  const deepAvailable =
    shared.phase !== "loading" &&
    shared.phase !== "error" &&
    canRunDeepCompression(shared.status);
  const [mode, setMode] = useState<"lossless" | "deep">("lossless");
  const [dpi, setDpi] = useState<number>(150);
  const [grayscale, setGrayscale] = useState(false);
  const [imageQuality, setImageQuality] = useState<ImageQuality>(
    DEFAULT_IMAGE_QUALITY,
  );
  const [target, setTarget] = useState<TargetChoice>("none");
  const [customKb, setCustomKb] = useState("");
  const targetBytes = batchTargetBytes(target, customKb);
  const deep = mode === "deep" && deepAvailable;
  const modeName = useId();

  const process = useCallback(
    async (file: File, signal: AbortSignal): Promise<CompressRow> =>
      toRow(
        deep
          ? await compressBatchFileDeep(
              file,
              {
                targetDpi: dpi,
                grayscale,
                imageQuality,
                ...(typeof targetBytes === "number" ? { targetBytes } : {}),
              },
              signal,
            )
          : await compressBatchFile(file),
      ),
    [deep, dpi, grayscale, imageQuality, targetBytes],
  );

  // A deep row runs inside `runWorkerCompression`, which reports its own
  // outcome (`withToolOutcome`); the batch reporting it too counted every
  // server file twice. The lossless repack reports nowhere else.
  const runner = useBatchRunner<CompressRow>(units, process, {
    reportsOutcome: !deep,
  });

  const totalSaved = runner.state.items.reduce(
    (sum, item) => sum + (item.result?.savedBytes ?? 0),
    0,
  );

  const banner = (
    <div className="bg-panel border-line rounded-panel flex items-start gap-2.5 border p-4">
      {deep ? (
        <ServerCog className="text-info mt-0.5 size-4 shrink-0" aria-hidden />
      ) : (
        <Info className="text-accent mt-0.5 size-4 shrink-0" aria-hidden />
      )}
      <p className="text-muted text-sm leading-relaxed">
        {deep ? (
          <>
            <span className="text-fg">Deep image compression</span> downsamples
            and re-encodes each PDF&apos;s images on our secure server, one file
            at a time, with the settings below. A file that does not get smaller
            comes back unchanged. {DEEP_KEPT_SENTENCES} A digitally signed file
            is flagged, because any rewrite makes its signatures show as
            invalid.
          </>
        ) : (
          <>
            Batch <span className="text-fg">lossless compression</span> repacks
            each PDF&apos;s structure in your browser — every page looks the
            same, and nothing is uploaded. A digitally signed file is flagged,
            because any rewrite makes its signatures show as invalid. It
            doesn&apos;t re-encode images
            {deepAvailable
              ? `; for image-heavy files, choose “${BATCH_DEEP_LABEL}” below.`
              : "."}
          </>
        )}
      </p>
    </div>
  );

  const settings = deepAvailable ? (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-muted mb-1 text-[11px] font-medium tracking-wide uppercase">
        {BATCH_MODE_HEADING}
      </legend>
      <label className="text-fg flex min-h-11 items-center gap-2.5 text-sm">
        <input
          type="radio"
          name={modeName}
          checked={mode === "lossless"}
          onChange={() => setMode("lossless")}
          className="accent-accent size-4"
        />
        {BATCH_LOSSLESS_LABEL}
      </label>
      <label className="text-fg flex min-h-11 items-center gap-2.5 text-sm">
        <input
          type="radio"
          name={modeName}
          checked={mode === "deep"}
          onChange={() => setMode("deep")}
          className="accent-accent size-4"
        />
        {BATCH_DEEP_LABEL}
      </label>
      {deep && (
        <div className="flex flex-col gap-3 pl-6">
          <p className="text-warn text-xs leading-relaxed">
            Running this uploads each file to our secure server, one at a time.
          </p>
          <div
            role="group"
            aria-label="Quality"
            className="flex flex-wrap items-center gap-2"
          >
            <span className="text-muted text-[11px] font-medium tracking-wide uppercase">
              Quality
            </span>
            {DEEP_COMPRESSION_PRESETS.map((q) => (
              <ChipButton
                key={q.dpi}
                onClick={() => setDpi(q.dpi)}
                active={dpi === q.dpi}
                title={qualityChipTitle(q.dpi)}
              >
                {q.label}
              </ChipButton>
            ))}
          </div>
          <TargetSizeControl
            target={target}
            onTarget={setTarget}
            customKb={customKb}
            onCustomKb={setCustomKb}
            invalid={targetBytes === "invalid"}
            invalidText={BATCH_TARGET_INVALID}
            hint={`${TARGET_SIZE_HINT} ${BATCH_TARGET_NOTE}`}
            placeholderKb={150}
          />
          <label className="text-muted flex min-h-11 items-start gap-2.5 text-sm">
            <input
              type="checkbox"
              checked={grayscale}
              onChange={(event) => setGrayscale(event.target.checked)}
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
            onImageQuality={setImageQuality}
          />
        </div>
      )}
    </fieldset>
  ) : null;

  return (
    <BatchView<CompressRow>
      runner={runner}
      arrivedCount={files.length}
      arrival={arrival}
      rejected={rejected}
      banner={banner}
      settings={settings}
      runBlocked={
        deep && targetBytes === "invalid" ? BATCH_TARGET_INVALID : null
      }
      countLabel={pdfs}
      runLabel={(n) => `Compress ${pdfs(n)}${deep ? " on our server" : ""}`}
      runningLabel="Compressing…"
      errorFallback="Couldn’t compress"
      progressLabel="Batch compression progress"
      footnote={
        deep
          ? "Files are uploaded and compressed one at a time, on our secure server."
          : "Files are processed one at a time, on your device."
      }
      outputs={rowOutputs}
      describe={describeRow}
      downloadLabel={(item, r) =>
        `Download ${r.unchanged ? "unchanged" : "compressed"} ${item.name}`
      }
      doneSentence={(p) =>
        `Batch complete. ${p.done} compressed, ${p.error} failed.`
      }
      settledSummary={
        totalSaved > 0 ? (
          <span className="text-ok font-medium">
            −{formatBytes(totalSaved)} total
          </span>
        ) : null
      }
      inputBytes={(r) => r.originalBytes}
      zipName="pdfxyz-compressed.zip"
      // Every file in the ZIP has its own download button above: a signed
      // one only once it is opted in, which is also when it joins the ZIP.
      zipFallback="If it keeps failing, download the files one at a time above."
      onReset={onReset}
      {...(onSingle
        ? {
            onOneLeft: (id: string) => {
              const unit = units.find((u) => u.id === id);
              if (unit) onSingle(unit.file);
            },
          }
        : {})}
    />
  );
}
