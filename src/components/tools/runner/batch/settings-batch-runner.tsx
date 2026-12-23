"use client";

import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import { Info } from "lucide-react";
import { withNote, type BatchItemStatus, type NotedResult } from "@/lib/batch";
import {
  BATCH_LIMITS,
  capBatchFiles,
  type BatchRejection,
} from "@/lib/batch/limits";
import { partitionPdfFiles } from "@/lib/pdf/files";
import { formatBytes } from "@/lib/utils";
import type { Arrival } from "../handoff-notice";
import { useBatchRunner, type BatchUnit } from "../use-batch-runner";
import { BatchView, type BatchRowNote } from "./batch-view";
import { batchHalt } from "./halt";
import {
  explainLocked,
  openForBatch,
  refuseEncrypted,
  type OpenedPdf,
} from "./open-for-batch";

/** What a tool's work hands back for one file. */
export interface BatchFileOutput {
  /** The saved file's name: the single-file panel's own download name. */
  name: string;
  bytes: Uint8Array;
  /** The row's detail line once it is done ("3 pages rotated"). */
  detail: string;
  /** A sentence that is not a failure ("No form fields to flatten"). */
  note?: string;
}

/**
 * A finished row as the batch keeps it: its file as a Blob, and the facts
 * its line and the receipt read. The input's bytes are let go as the row
 * settles, so the batch holds one decoded input at a time.
 */
export interface SettingsBatchRow {
  name: string;
  blob: Blob;
  inputBytes: number;
  signatureCount: number;
  detail: string;
}

// The out-of-memory halt every browser batch shares (`./halt`), re-exported
// where the settings batch's tests first found it.
export { BATCH_OUT_OF_MEMORY, batchHalt } from "./halt";

/** One row of the list as a tool that reads the whole list sees it. */
export interface BatchListRow {
  file: File;
  status: BatchItemStatus;
  /** Digital signatures its finished copy invalidates; 0 until it is done. */
  signatures: number;
}

/**
 * For a tool whose files are one set, not each on its own (Add Page Numbers
 * counting on from file to file): the rows can be reordered before Run, and
 * the tool reads the list, in its order, for each row's line and for what
 * the list as a whole says. `process` is handed the same order.
 */
export interface BatchAsSet {
  rowNote: (
    index: number,
    rows: readonly BatchListRow[],
  ) => BatchRowNote | null;
  /** Why Run is held for this list, or null. */
  blocked: (rows: readonly BatchListRow[]) => string | null;
  /** Above the list, in every phase. */
  listNote: (rows: readonly BatchListRow[]) => ReactNode;
  /** Under the controls once the batch has settled. */
  afterRun: (rows: readonly BatchListRow[]) => ReactNode;
}

/** The files a settings batch takes, and the rest with their reasons. */
export function sortBatchPdfs(
  files: readonly File[],
  maxFiles: number = BATCH_LIMITS.clientMaxFiles,
): { accepted: File[]; rejected: BatchRejection<File>[] } {
  const pdfOnly = partitionPdfFiles([...files]);
  const capped = capBatchFiles(pdfOnly.accepted, {
    maxFiles,
    maxTotalBytes: BATCH_LIMITS.clientMaxTotalBytes,
  });
  return {
    accepted: capped.accepted,
    rejected: [
      ...pdfOnly.rejected,
      ...capped.rejected,
    ] as BatchRejection<File>[],
  };
}

export interface SettingsBatchRunnerProps {
  files: File[];
  onReset: () => void;
  /** A Remove left one file: it goes back to the tool's single-file panel. */
  onSingle?: (file: File) => void;
  /** Set when the files were handed over from another page. */
  arrival?: Arrival | null;
  /** The tool's name, as its page names it ("Rotate PDF"). */
  toolName: string;
  /** The Run button's verb: "Rotate" gives "Rotate 3 PDFs". */
  verb: string;
  /** A running row: "Rotating…". */
  runningLabel: string;
  /** The archive "Download all" saves (`SETTINGS_BATCH_TOOLS`). */
  zipName: string;
  /** The tool's own settings, shown above the list before Run. */
  settings?: ReactNode;
  /** Why Run cannot be pressed yet, or null when it can. */
  runBlocked?: string | null;
  /** One more sentence for the banner ("Numbering restarts in each file."). */
  appliesNote?: string;
  /** Said after the lock note on a restricted file, when the tool has more. */
  restrictedNote?: string;
  /**
   * How many files one batch takes (`batchMaxFilesFor`): a raster batch
   * takes `BATCH_LIMITS.rasterMaxFiles`, every other the client cap.
   */
  maxFiles?: number;
  /**
   * Refuse an encrypted file before `process` runs, for a tool whose engine
   * is pdf.js, which draws a restricted file without asking
   * (`refuseEncrypted`). A pdf-lib engine refuses every encrypted file on
   * its own.
   */
  checkAccessFirst?: boolean;
  /** One file's work, on its bytes; `order` is the list as it runs. */
  process: (
    opened: OpenedPdf,
    signal: AbortSignal,
    order: readonly File[],
  ) => Promise<BatchFileOutput>;
  /** Set when the files are one set (`BatchAsSet`). */
  asSet?: BatchAsSet | null;
}

const pdfs = (n: number) => `${n} PDF${n === 1 ? "" : "s"}`;

/** A finished row's line: what came of it, and a signed file's warning. */
function describeRow(row: SettingsBatchRow): ReactNode {
  const size = `${row.detail} · ${formatBytes(row.blob.size)}`;
  if (row.signatureCount === 0) return size;
  return (
    <>
      {size} ·{" "}
      <span className="text-warn">
        {row.signatureCount} digital signature
        {row.signatureCount === 1 ? "" : "s"} will show as invalid
      </span>
    </>
  );
}

const rowOutputs = (row: SettingsBatchRow) => [
  { name: row.name, blob: row.blob, signatureCount: row.signatureCount },
];

/**
 * The batch for a tool with one setting for every file (batch plan P1):
 * Rotate, Flatten, Add Page Numbers, Add Watermark, Split Pages in Half, and
 * (batch plan P2) Grayscale PDF. The
 * files are read one at a time, in this browser, through the tool's own
 * engine; nothing is uploaded. Every file the batch cannot take — not a PDF,
 * past the count or the total — is listed with its reason, never dropped.
 *
 * A file is read as the single-file panel reads it (`openForBatch`), and an
 * encrypted one fails its own row in that panel's words (`explainLocked`): a
 * batch never opens a file that needs a password, and never lifts an
 * author's restrictions.
 */
export function SettingsBatchRunner({
  files,
  onReset,
  onSingle,
  arrival = null,
  toolName,
  verb,
  runningLabel,
  zipName,
  settings,
  runBlocked = null,
  appliesNote,
  restrictedNote,
  maxFiles = BATCH_LIMITS.clientMaxFiles,
  checkAccessFirst = false,
  process,
  asSet = null,
}: SettingsBatchRunnerProps) {
  const { accepted, rejected } = useMemo(
    () => sortBatchPdfs(files, maxFiles),
    [files, maxFiles],
  );
  const units = useMemo<BatchUnit[]>(
    () =>
      accepted.map((file, i) => ({
        id: `${file.name}-${file.size}-${file.lastModified}-${i}`,
        name: file.name,
        file,
      })),
    [accepted],
  );

  // The list's order as last drawn, for `process`: it cannot change once a
  // run has started.
  const orderRef = useRef<readonly File[]>(accepted);
  const run = useCallback(
    async (
      file: File,
      signal: AbortSignal,
    ): Promise<SettingsBatchRow | NotedResult<SettingsBatchRow>> => {
      const opened = await openForBatch(file);
      if (checkAccessFirst) await refuseEncrypted(opened.bytes, restrictedNote);
      const out = await explainLocked(
        opened.bytes,
        () => process(opened, signal, orderRef.current),
        restrictedNote,
      );
      const row: SettingsBatchRow = {
        name: out.name,
        blob: new Blob([out.bytes as BlobPart], { type: "application/pdf" }),
        inputBytes: opened.bytes.byteLength,
        signatureCount: opened.signatures,
        detail: out.detail,
      };
      return out.note ? withNote(row, out.note) : row;
    },
    [process, restrictedNote, checkAccessFirst],
  );

  const runner = useBatchRunner<SettingsBatchRow>(units, run, {
    haltOn: batchHalt,
  });
  const count = runner.state.items.length;
  const { items, phase } = runner.state;
  const rows = useMemo<BatchListRow[]>(() => {
    const byId = new Map(units.map((unit) => [unit.id, unit.file]));
    return items.flatMap((item) => {
      const file = byId.get(item.id);
      return file
        ? [
            {
              file,
              status: item.status,
              signatures: item.result?.signatureCount ?? 0,
            },
          ]
        : [];
    });
  }, [units, items]);
  useLayoutEffect(() => {
    orderRef.current = rows.map((row) => row.file);
  }, [rows]);

  const banner = (
    <div className="bg-panel border-line rounded-panel flex items-start gap-2.5 border p-4">
      <Info className="text-accent mt-0.5 size-4 shrink-0" aria-hidden />
      <p className="text-muted text-sm leading-relaxed">
        <span className="text-fg">{toolName}</span> works on each PDF in turn,
        in your browser, with the settings below — nothing is uploaded.
        {appliesNote ? ` ${appliesNote}` : ""} A digitally signed file is
        flagged, because any rewrite makes its signatures show as invalid.
      </p>
    </div>
  );

  return (
    <BatchView<SettingsBatchRow>
      runner={runner}
      arrivedCount={files.length}
      arrival={arrival}
      rejected={rejected}
      banner={banner}
      settings={
        settings ? (
          <fieldset className="flex flex-col gap-4">
            <legend className="text-muted mb-1 text-[11px] font-medium tracking-wide uppercase">
              Applied to all {pdfs(count)}
            </legend>
            {settings}
          </fieldset>
        ) : undefined
      }
      runBlocked={
        runBlocked ?? (phase === "idle" ? asSet?.blocked(rows) : null)
      }
      movable={asSet !== null}
      listNote={asSet?.listNote(rows)}
      afterRun={asSet?.afterRun(rows)}
      {...(asSet
        ? {
            rowNote: (item: { id: string }) =>
              asSet.rowNote(
                items.findIndex((other) => other.id === item.id),
                rows,
              ),
          }
        : {})}
      countLabel={pdfs}
      runLabel={(n) => `${verb} ${pdfs(n)}`}
      runningLabel={runningLabel}
      errorFallback={`Couldn’t ${verb.toLowerCase()} this file`}
      progressLabel={`${toolName} batch progress`}
      footnote="Files are processed one at a time, on your device."
      outputs={rowOutputs}
      describe={describeRow}
      // The saved file's own name ("Download invoice-rotated.pdf"): a word
      // like "flattened" would be false of a file that had no form.
      downloadLabel={(_item, row) => `Download ${row.name}`}
      doneSentence={(p) =>
        `Batch complete. ${p.done} done, ${p.error} failed${p.skipped > 0 ? `, ${p.skipped} skipped` : ""}.`
      }
      inputBytes={(row) => row.inputBytes}
      zipName={zipName}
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
