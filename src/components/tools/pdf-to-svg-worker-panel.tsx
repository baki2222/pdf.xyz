"use client";

import Link from "next/link";
import { useCallback, useId, useState } from "react";
import { Download, PenLine, ShieldCheck, Timer } from "lucide-react";
import {
  MAX_SVG_PAGES_TEXT,
  PDF_TO_SVG_TOOL,
  SVG_LETTERS,
  SVG_LETTERS_HINT,
  SVG_LETTERS_LABEL,
  type SvgLetters,
} from "@/lib/jobs/pdf-to-svg-options";
import { DEFAULT_RETENTION } from "@/lib/jobs/types";
import { downloadBytes } from "@/lib/pdf/browser";
import type { Tool } from "@/lib/tools/types";
import type { PickRefusal } from "@/lib/uploads/pick-check";
import { formatBytes } from "@/lib/utils";
import { resumeSecurityJob } from "@/lib/workers/pdf-security-client";
import {
  canRunPdfToSvg,
  runWorkerPdfToSvg,
  type PdfToSvgWorkerResult,
} from "@/lib/workers/pdf-to-svg-client";
import { ChosenFileTarget } from "./chosen-file-target";
import { OfficeExportNextStep } from "./office-export-notices";
import { usePdfOpenPassword } from "./pdf-open-password";
import { svgReadySentence, svgResultLines } from "./pdf-to-svg-lines";
import {
  DownloadCta,
  Dropzone,
  ResultCard,
  WorkerRunButton,
} from "./runner/runner-kit";
import { usePickFacts, usePickRefusal } from "./use-pick";
import { useStagedHandoff } from "./use-staged-handoff";
import { jobBusyLabel, useWorkerJob, WorkerJobStatus } from "./worker-job";
import {
  useWorkerPanel,
  WorkerGate,
  WorkerPanelShell,
  workerOutput,
} from "./worker-panel-shell";

/** The status slot's reserved height: Extract Tables', whose states it has. */
const STATUS_SLOT = "min-h-[23.5rem] sm:min-h-[15rem] lg:min-h-[15rem]";
const RUN_LABEL = "Convert to SVG";

/** PDF to SVG (audit catalogue-missing-tools#4, 2026-12-27). */
export function PdfToSvgWorkerPanel({ tool }: { tool: Tool }) {
  const refuse = usePickRefusal(tool);
  const ceilingBytes = usePickFacts(tool)?.ceilingBytes ?? null;
  return (
    <WorkerPanelShell
      tool={tool}
      engine={{ label: "MuPDF", icon: PenLine }}
      description="Our server draws each page as an SVG: lines stay lines, areas stay areas, and photos go in as pictures."
      canRun={canRunPdfToSvg}
      specRows={[
        {
          icon: Download,
          label: "You get",
          value: "One SVG, or a ZIP with one for each page",
        },
        {
          icon: Timer,
          label: "Your files",
          value: `Input wiped after processing · output ${DEFAULT_RETENTION.outputTtlMinutes} min`,
        },
        ...(ceilingBytes !== null
          ? [
              {
                icon: ShieldCheck,
                label: "Largest file",
                value: `${formatBytes(ceilingBytes)}/file`,
              },
            ]
          : []),
      ]}
    >
      <PdfToSvgRunArea tool={tool} refuse={refuse} />
    </WorkerPanelShell>
  );
}

function PdfToSvgRunArea({
  tool,
  refuse,
}: {
  tool: Tool;
  refuse: PickRefusal;
}) {
  const { available, status } = useWorkerPanel();
  const id = useId();
  const [file, setFile] = useState<File | null>(null);
  const [letters, setLetters] = useState<SvgLetters>("shapes");
  const [pages, setPages] = useState("");
  const running = useWorkerJob<PdfToSvgWorkerResult>({
    tool: tool.slug,
    resume: (jobId, controls) =>
      resumeSecurityJob(jobId, { ...controls, tool: PDF_TO_SVG_TOOL }),
  });
  const { outcome, setOutcome, run } = running;
  const choose = (files: readonly File[]) => {
    setOutcome(null);
    setFile(files[0] ?? null);
  };
  const staged = useStagedHandoff(tool.slug, RUN_LABEL, choose);
  const openPassword = usePdfOpenPassword(status, file, running);
  const { job, password, blocked } = openPassword;
  const { busy } = job;

  const start = useCallback(async () => {
    if (!file || !available || blocked) return;
    await run(async (controls) => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (pages.trim()) {
        const problem = await import("./svg-page-check").then(
          (check) => check.typedPagesProblem(bytes, pages),
          // Our server checks them too.
          () => null,
        );
        if (problem) return { ok: false, message: problem };
      }
      return runWorkerPdfToSvg(
        { filename: file.name, bytes, letters, pages, password },
        controls,
      );
    });
  }, [file, available, blocked, run, letters, pages, password]);

  const ready =
    outcome?.ok === true ? svgReadySentence(outcome.job?.results?.svg) : "";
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
          onReplace={choose}
        >
          <div className="border-line bg-wash text-fg rounded-ctl flex flex-wrap items-center justify-between gap-2 border px-3 py-2 text-sm">
            <span className="truncate">{file.name}</span>
            <button
              type="button"
              onClick={() => choose([])}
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
          onFiles={choose}
          accept="application/pdf,.pdf"
          multiple={false}
          compact
          title="Add your PDF, or"
          hint="One PDF"
        />
      )}
      {openPassword.field}
      <div className="border-line rounded-panel flex flex-col gap-4 border p-3">
        <fieldset className="flex flex-col gap-1.5">
          <legend className="text-fg mb-1.5 text-xs font-medium">
            Letters
          </legend>
          {SVG_LETTERS.map((choice) => (
            <div key={choice} className="flex flex-col">
              <label className="text-fg tap-row flex items-start gap-2.5 text-sm">
                <input
                  type="radio"
                  name={`${id}-letters`}
                  checked={letters === choice}
                  // Guarded, never `disabled`: focus stays put mid-run (#46).
                  onChange={() => {
                    if (busy) return;
                    // A finished file was made with the other choice.
                    setOutcome(null);
                    setLetters(choice);
                  }}
                  aria-disabled={busy || undefined}
                  aria-describedby={`${id}-${choice}`}
                  className="accent-accent mt-0.5 size-4 shrink-0"
                />
                <span>{SVG_LETTERS_LABEL[choice]}</span>
              </label>
              <p
                id={`${id}-${choice}`}
                className="text-muted pl-6.5 text-xs leading-relaxed"
              >
                {SVG_LETTERS_HINT[choice]}
              </p>
            </div>
          ))}
        </fieldset>
        <label className="text-muted flex flex-col gap-1 text-xs">
          Pages (optional)
          <input
            type="text"
            inputMode="text"
            value={pages}
            onChange={(event) => {
              if (busy) return;
              setOutcome(null);
              setPages(event.target.value.slice(0, MAX_SVG_PAGES_TEXT));
            }}
            maxLength={MAX_SVG_PAGES_TEXT}
            placeholder="e.g. 1-3, 8"
            aria-describedby={`${id}-pages`}
            className="border-line bg-wash text-fg placeholder:text-muted focus:border-accent/40 rounded-ctl border px-3 py-1.5 text-sm outline-none"
          />
          <span id={`${id}-pages`}>Leave empty for the whole document.</span>
        </label>
      </div>
      <WorkerGate
        reserve={STATUS_SLOT}
        job={job}
        bytes={file?.size}
        run={(usable) => (
          <WorkerRunButton
            onClick={() => openPassword.press(start)}
            busy={busy}
            disabled={!usable || !file || blocked}
            busyLabel={
              openPassword.checking
                ? "Checking the PDF…"
                : jobBusyLabel(job.phase, "Drawing the pages…")
            }
            icon={PenLine}
          >
            {RUN_LABEL}
          </WorkerRunButton>
        )}
        jobStatus={
          <>
            {openPassword.note}
            <WorkerJobStatus job={job} />
            {outcome?.ok === false && !outcome.stillRunning && (
              <OfficeExportNextStep
                code={outcome.code}
                message={outcome.message}
              />
            )}
          </>
        }
        note={
          <p className="text-info flex items-start gap-1.5 text-xs leading-relaxed">
            <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            Your PDF uploads to a private secure-server job only when you press{" "}
            {RUN_LABEL}. The server deletes it when the job finishes, and the
            link to the result stops working after{" "}
            {DEFAULT_RETENTION.outputTtlMinutes} minutes.
          </p>
        }
        off={
          <p className="text-muted text-sm leading-relaxed">
            Our server cannot make SVG files right now.{" "}
            <Link
              href="/tools/pdf-to-png"
              className="text-accent underline underline-offset-4"
            >
              PDF to PNG
            </Link>{" "}
            still works, in your browser.
          </p>
        }
      />
      {outcome?.ok === true && (
        <ResultCard
          announce={ready}
          output={workerOutput(outcome.output, outcome.artifact)}
          inputBytes={file?.size}
        >
          <p className="text-ok text-sm">{ready}</p>
          <div className="text-muted flex flex-col gap-1 text-sm leading-relaxed">
            {svgResultLines(outcome.job?.results?.svg).map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
          <DownloadCta
            onClick={() =>
              downloadBytes(
                outcome.output,
                outcome.artifact.filename,
                outcome.artifact.contentType,
              )
            }
          >
            Download {outcome.artifact.filename}
          </DownloadCta>
        </ResultCard>
      )}
    </div>
  );
}

export default PdfToSvgWorkerPanel;
