"use client";

import dynamic from "next/dynamic";
import { usePickRefusal } from "@/components/tools/use-pick";
import { useCallback, useState } from "react";
import { TABLE_OCR_HINT } from "@/lib/jobs/office-export-ocr";
import { OcrFirstSwitch, useOcrFirstChoice } from "./ocr-first-switch";
import { usePdfOpenPassword } from "./pdf-open-password";
import { Download, ShieldCheck, Table, Timer } from "lucide-react";
import { DEFAULT_RETENTION, JOB_LIMITS } from "@/lib/jobs/types";
import {
  canRunTableExtract,
  runWorkerTableExtract,
  type TableExtractWorkerResult,
} from "@/lib/workers/table-extract-client";
import { downloadBytes } from "@/lib/pdf/browser";
import type { Tool } from "@/lib/tools/types";
import type { PickRefusal } from "@/lib/uploads/pick-check";
import { formatBytes } from "@/lib/utils";
import {
  DownloadCta,
  Dropzone,
  ResultCard,
  WorkerRunButton,
} from "./runner/runner-kit";
import { ChosenFileTarget } from "./chosen-file-target";
import { jobBusyLabel, useWorkerJob, WorkerJobStatus } from "./worker-job";
import { resumeSecurityJob } from "@/lib/workers/pdf-security-client";
import { useStagedHandoff } from "./use-staged-handoff";
import {
  useWorkerPanel,
  WorkerGate,
  WorkerPanelShell,
  workerOutput,
} from "./worker-panel-shell";
import { OfficeExportNextStep } from "./office-export-notices";
import { COMBINE_TABLES_HINT } from "@/lib/jobs/extract-tables-options";
import {
  TableExtractFindings,
  TableExtractNoTablesStep,
  tablesReadySentence,
} from "./table-extract-findings";

/**
 * The status slot's reserved height (see `WorkerStatusSlot` and
 * `WorkerGate`): the tallest state it shows — checking, a failed check,
 * not enabled, ready — at the narrowest width of each breakpoint.
 *
 * Refitted 2026-10-21 (WP-10), when the slot came to hold Run, the docket
 * and what the check said, the drop zone having moved out of it: the
 * tallest state, the larger of Windows and Linux (CI's SLOT_NATURAL lines
 * on 507b6383), is 527.5px at 360, 439.5px at 640, 457.5px at 1024;
 * x1.035, to the half rem, then up to a value another panel's slot already
 * uses, so the thirteen share a handful of classes. A first fit from
 * Windows alone (x1.06) left PowerPoint to PDF and PDF to PowerPoint
 * short on Linux at 360. The check: `e2e/tool-layout.mobile.spec.ts`.
 *
 * Refitted 2026-10-23, when the stage list stopped being drawn before a
 * job (one "What happens to your file" press stands in for it): the
 * tallest state is now not-enabled, off 508/527.5px at 360 (Windows/Linux;
 * Linux from CI's SLOT_NATURAL lines on 0504da27, a state this change
 * did not touch), x1.035 to the half rem, then up to a value another
 * panel already uses.
 *
 * Refitted 2026-10-24, when the not-enabled box became one sentence,
 * Why?, Try again and Notify me (the reason one press away): the
 * tallest state, Windows / Linux (CI's SLOT_NATURAL lines on
 * 28af68e1), is 338/357.5px at 360-390, 225.5/225.5px at 640,
 * 230.5/230.5px at 1024; the larger x1.035, to the half rem.
 */
const STATUS_SLOT = "min-h-[23.5rem] sm:min-h-[15rem] lg:min-h-[15rem]";

export function TableExtractWorkerPanel({ tool }: { tool: Tool }) {
  const pickRefuse = usePickRefusal(tool);
  return (
    <WorkerPanelShell
      tool={tool}
      engine={{ label: "Table detection", icon: Table }}
      // CHANGED 2026-11-08 (audit extract-tables#3): "Scanned PDFs and PDFs
      // without tables fail honestly." — before the OCR switch below.
      description="Our server reads the PDF’s selectable text with its page positions, detects aligned table grids, and returns a ZIP of CSV files plus a combined Excel workbook. Turn on OCR below for a scan; a PDF without tables fails honestly."
      canRun={canRunTableExtract}
      specRows={[
        { icon: Download, label: "You get", value: "ZIP · CSV + XLSX" },
        {
          icon: Timer,
          label: "Your files",
          value: `Input wiped after processing · output ${DEFAULT_RETENTION.outputTtlMinutes} min`,
        },
        {
          icon: ShieldCheck,
          label: "Largest file",
          value: `${formatBytes(JOB_LIMITS.maxFileBytes)}/file`,
        },
      ]}
    >
      <TableExtractRunArea tool={tool} refuse={pickRefuse} />
    </WorkerPanelShell>
  );
}

/**
 * The first rows of each table (competitor audit #22, 2026-11-17), read in
 * the browser from the ZIP already downloaded for Download. Its own chunk
 * (JSZip and a CSV reader with it), fetched when a result arrives.
 */
const TableExtractPreview = dynamic(() => import("./table-extract-preview"), {
  loading: () => null,
});

const RUN_LABEL = "Extract tables";

function TableExtractRunArea({
  tool,
  refuse,
}: {
  tool: Tool;
  refuse: PickRefusal;
}) {
  const { available, status } = useWorkerPanel();
  const [file, setFile] = useState<File | null>(null);
  const [combine, setCombine] = useState(false);
  // Whether the last run had the OCR switch on: its no-tables step then
  // does not send the reader to OCR PDF for pages OCR already read. null
  // until this mount starts a run: a job resumed after a reload carries no
  // options, and the saved job holds its id only (never the options, as
  // /privacy says), so whether OCR ran is unknown and OCR PDF is not offered.
  const [ranWithOcr, setRanWithOcr] = useState<boolean | null>(null);
  const running = useWorkerJob<TableExtractWorkerResult>({
    tool: "extract-tables",
    resume: (id, controls) =>
      resumeSecurityJob(id, { ...controls, tool: "extract-tables" }),
  });
  const { outcome, setOutcome, run } = running;
  const staged = useStagedHandoff(tool.slug, RUN_LABEL, (files) => {
    setOutcome(null);
    setFile(files[0] ?? null);
  });
  // OCR first, in the same job (2026-11-08, audit extract-tables#3).
  const ocr = useOcrFirstChoice(status);
  const ocrRequest = ocr.request;
  // The password of a PDF that needs one to open (2026-12-23), for one file.
  const openPassword = usePdfOpenPassword(status, file, running);
  // A press of Run waits here for the check, so the panel draws ITS job.
  const { job, password, refuse: refusePassword } = openPassword;
  const { busy } = job;
  const blocked = ocr.blocked || openPassword.blocked;
  const start = useCallback(async () => {
    if (!file || !available || blocked) return;
    setRanWithOcr(ocrRequest !== undefined);
    await run(async (controls) => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      // A mistyped password is said before anything uploads.
      const wrong = await refusePassword?.(bytes);
      if (wrong) return { ok: false, message: wrong };
      const result = await runWorkerTableExtract(
        {
          filename: file.name,
          bytes,
          password,
          ...(combine ? { combine: true } : {}),
          ...(ocrRequest ? { ocr: ocrRequest } : {}),
        },
        controls,
      );
      return result;
    });
  }, [
    file,
    run,
    available,
    combine,
    blocked,
    ocrRequest,
    password,
    refusePassword,
  ]);
  // Read only once the status says this panel cannot run.
  const unavailableDetail =
    status?.daemon.detail ?? "Our secure server is not drainable here.";

  return (
    <div className="flex flex-col gap-4">
      {staged}
      {file ? (
        <ChosenFileTarget
          file={file}
          accept="application/pdf,.pdf"
          // Not while a press waits for the password check: another file
          // then replaces this one, and drops the press.
          busy={running.busy}
          refuse={refuse}
          onReplace={(files) => {
            setOutcome(null);
            setFile(files[0] ?? null);
          }}
        >
          <div className="border-line bg-wash text-fg rounded-ctl flex flex-wrap items-center justify-between gap-2 border px-3 py-2 text-sm">
            <span className="truncate">{file.name}</span>
            <button
              type="button"
              onClick={() => {
                setFile(null);
                setOutcome(null);
              }}
              className="text-muted hover:text-fg tap-y shrink-0 text-sm font-medium transition"
            >
              Remove
            </button>
          </div>
        </ChosenFileTarget>
      ) : (
        <Dropzone
          pageTarget
          refuse={refuse}
          onFiles={(files) => setFile(files[0] ?? null)}
          accept="application/pdf,.pdf"
          multiple={false}
          compact
          title="Add your PDF, or"
          hint="Selectable PDF"
        />
      )}
      {openPassword.field}
      <label className="border-line rounded-panel text-muted flex min-h-11 items-start gap-2.5 border p-3 text-sm">
        <input
          type="checkbox"
          checked={combine}
          // Guarded, never `disabled`: focus stays put mid-run (#46).
          onChange={(event) => {
            if (!busy) setCombine(event.target.checked);
          }}
          aria-disabled={busy || undefined}
          className="border-line-strong bg-wash accent-accent rounded-ctl mt-0.5 size-4"
        />
        <span className="flex flex-col gap-0.5">
          <span className="text-fg font-medium">
            Combine tables into one sheet
          </span>
          <span className="text-muted text-xs leading-relaxed">
            {COMBINE_TABLES_HINT}
          </span>
        </span>
      </label>
      <OcrFirstSwitch choice={ocr} busy={busy} hint={TABLE_OCR_HINT} />
      <WorkerGate
        reserve={STATUS_SLOT}
        job={job}
        bytes={file?.size}
        run={(ready) => (
          <WorkerRunButton
            onClick={() => openPassword.press(start)}
            busy={busy}
            disabled={!ready || !file || blocked}
            busyLabel={
              openPassword.checking
                ? "Checking the PDF…"
                : jobBusyLabel(job.phase, "Extracting tables…")
            }
            icon={Table}
          >
            {RUN_LABEL}
          </WorkerRunButton>
        )}
        jobStatus={
          <>
            {openPassword.checking}
            <WorkerJobStatus job={job} />
            {outcome?.ok === false && !outcome.stillRunning && (
              <>
                <OfficeExportNextStep
                  code={outcome.code}
                  message={outcome.message}
                />
                <TableExtractNoTablesStep
                  code={outcome.code}
                  ocrRan={ranWithOcr !== false}
                />
              </>
            )}
          </>
        }
        note={
          <p className="text-info flex items-start gap-1.5 text-xs leading-relaxed">
            <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            Your PDF uploads to a private secure-server job only when you press{" "}
            {RUN_LABEL}. Only aligned tables in selectable text are extracted; a
            scan needs the OCR switch on.
          </p>
        }
        off={
          <>
            <p className="text-muted text-sm leading-relaxed">
              {unavailableDetail}
            </p>
            <p className="text-muted text-xs leading-relaxed">
              {RUN_LABEL} stays off until our server is ready, so {tool.name}{" "}
              never pretends to detect tables it cannot actually extract.
            </p>
          </>
        }
      />
      {outcome?.ok === true && (
        <ResultCard
          announce={tablesReadySentence(outcome.job)}
          output={workerOutput(outcome.output, outcome.artifact)}
          inputBytes={file?.size}
        >
          <p className="text-ok text-sm">{tablesReadySentence(outcome.job)}</p>
          <TableExtractFindings job={outcome.job} />
          <DownloadCta
            onClick={() =>
              downloadBytes(outcome.output, outcome.artifact.filename)
            }
          >
            Download {outcome.artifact.filename}
          </DownloadCta>
          <TableExtractPreview
            zip={outcome.output}
            ocrRan={outcome.job?.results?.ocr !== undefined}
          />
        </ResultCard>
      )}
    </div>
  );
}
