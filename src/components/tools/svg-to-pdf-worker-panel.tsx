"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Download,
  PenLine,
  ShieldCheck,
  Timer,
  X,
} from "lucide-react";
import {
  DEFAULT_SVG_TO_PDF_OPTIONS,
  densityCounts,
  DRAWING_DENSITIES,
  DRAWING_DENSITY_LABEL,
  DRAWING_FIT_LABEL,
  DRAWING_FITS,
  DRAWING_PAGE_LABEL,
  DRAWING_PAGES,
  DRAWING_TURN_LABEL,
  DRAWING_TURNS,
  MAX_DRAWINGS,
  PIXELS_LABEL,
  SVG_TO_PDF_TOOL,
  type SvgToPdfOptions,
} from "@/lib/jobs/svg-to-pdf-options";
import { DEFAULT_RETENTION } from "@/lib/jobs/types";
import { downloadBytes } from "@/lib/pdf/browser";
import type { Tool } from "@/lib/tools/types";
import type { PickRefusal } from "@/lib/uploads/pick-check";
import { formatBytes } from "@/lib/utils";
import { warmJobRun } from "@/lib/workers/job-run-lazy";
import { resumeSecurityJob } from "@/lib/workers/pdf-security-client";
import {
  canRunSvgToPdf,
  runWorkerSvgToPdf,
  type SvgToPdfWorkerResult,
} from "@/lib/workers/svg-to-pdf-client";
import { reorder } from "./runner/list-utils";
import {
  DownloadCta,
  Dropzone,
  ResultCard,
  WorkerRunButton,
} from "./runner/runner-kit";
import { pdfReadySentence, pdfResultLines } from "./svg-to-pdf-lines";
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
const RUN_LABEL = "Convert to PDF";
const ICON_BUTTON =
  "text-muted hover:text-fg aria-disabled:opacity-40 grid size-11 shrink-0 place-items-center transition";

/** SVG to PDF (audit catalogue-missing-tools#10, 2026-12-27). */
export function SvgToPdfWorkerPanel({ tool }: { tool: Tool }) {
  const refuse = usePickRefusal(tool);
  const ceilingBytes = usePickFacts(tool)?.ceilingBytes ?? null;
  return (
    <WorkerPanelShell
      tool={tool}
      engine={{ label: "Chromium", icon: PenLine }}
      description="Our server prints each drawing on a page of its own size: lines stay lines, and text stays text you can select."
      canRun={canRunSvgToPdf}
      specRows={[
        {
          icon: Download,
          label: "You get",
          value: "One PDF, a page for each drawing",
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
      <SvgToPdfRunArea tool={tool} refuse={refuse} />
    </WorkerPanelShell>
  );
}

interface Picked {
  id: number;
  file: File;
}
let nextId = 0;

function SvgToPdfRunArea({
  tool,
  refuse,
}: {
  tool: Tool;
  refuse: PickRefusal;
}) {
  const { available } = useWorkerPanel();
  const [picked, setPicked] = useState<readonly Picked[]>([]);
  const [leftOut, setLeftOut] = useState<string[]>([]);
  const [moved, setMoved] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const nextFocus = useRef<number | null>(null);
  const [options, setOptions] = useState<SvgToPdfOptions>(
    DEFAULT_SVG_TO_PDF_OPTIONS,
  );
  const job = useWorkerJob<SvgToPdfWorkerResult>({
    tool: tool.slug,
    resume: (jobId, controls) =>
      resumeSecurityJob(jobId, { ...controls, tool: SVG_TO_PDF_TOOL }),
  });
  const { busy, outcome, setOutcome, run } = job;

  // Every change makes a finished PDF one of other choices.
  const change = (list: readonly Picked[]) => {
    if (busy) return;
    setOutcome(null);
    setLeftOut([]);
    setMoved("");
    setPicked(list);
  };
  const move = (from: number, to: number) => {
    if (busy || !picked[to]) return;
    change(reorder(picked, from, to));
    setMoved(
      `${picked[from]!.file.name} is now page ${to + 1} of ${picked.length}.`,
    );
  };
  // The pressed Remove goes with its row, and the browser would send the
  // keyboard to the top of the page: it goes to the next row, or to Run.
  const remove = (id: number, at: number) => {
    if (busy) return;
    nextFocus.current = Math.min(at, picked.length - 2);
    change(picked.filter((p) => p.id !== id));
  };
  useEffect(() => {
    const at = nextFocus.current;
    nextFocus.current = null;
    if (at === null) return;
    const area = root.current?.querySelectorAll<HTMLElement>(
      at < 0 ? "[data-run-trigger]" : "[data-remove]",
    );
    area?.[Math.max(at, 0)]?.focus();
  }, [picked]);
  const add = (files: readonly File[]) => {
    if (busy) return;
    const all = [
      ...picked,
      ...files.map((file) => ({ id: (nextId += 1), file })),
    ];
    change(all.slice(0, MAX_DRAWINGS));
    setLeftOut(all.slice(MAX_DRAWINGS).map(({ file }) => file.name));
  };
  const choose = (part: Partial<SvgToPdfOptions>) => {
    if (busy) return;
    setOutcome(null);
    setOptions({ ...options, ...part });
  };
  const staged = useStagedHandoff(tool.slug, RUN_LABEL, add);
  const some = picked.length > 0;
  useEffect(() => {
    if (some) warmJobRun();
  }, [some]);

  const start = useCallback(async () => {
    if (!some || !available) return;
    await run((controls) =>
      runWorkerSvgToPdf(
        { files: picked.map(({ file }) => file), options },
        controls,
      ),
    );
  }, [some, picked, available, run, options]);

  const bytes = picked.reduce((sum, { file }) => sum + file.size, 0);
  const found =
    outcome?.ok === true ? outcome.job?.results?.drawings : undefined;
  const ready = pdfReadySentence(found);
  return (
    <div ref={root} className="flex flex-col gap-4">
      {staged}
      <Dropzone
        pageTarget
        busy={busy}
        refuse={refuse}
        onFiles={add}
        accept="image/svg+xml,.svg,.svgz"
        compact
        title={some ? "Add more SVG files, or" : "Add your SVG files, or"}
        hint={`Up to ${MAX_DRAWINGS} files, .svg or .svgz`}
      />
      {leftOut.length > 0 && (
        <p role="status" className="text-warn text-sm leading-relaxed">
          One PDF takes {MAX_DRAWINGS} drawings. Not added:{" "}
          {leftOut.slice(0, 5).join(", ")}
          {leftOut.length > 5 ? ` and ${leftOut.length - 5} more` : ""}.
        </p>
      )}
      <p role="status" className="sr-only">
        {moved}
      </p>
      {some && (
        <ol aria-label="Pages, in order" className="flex flex-col gap-2">
          {picked.map(({ id, file }, i) => (
            <li
              key={id}
              className="border-line bg-wash rounded-ctl flex items-center border pl-3 text-sm"
            >
              <span className="text-muted w-7 shrink-0 text-xs">{i + 1}</span>
              <span className="text-fg min-w-0 flex-1 truncate">
                {file.name}
              </span>
              <span className="text-muted hidden px-2 text-xs sm:inline">
                {formatBytes(file.size)}
              </span>
              {picked.length > 1 && (
                <>
                  <button
                    type="button"
                    className={ICON_BUTTON}
                    aria-label={`Move ${file.name} up`}
                    aria-disabled={i === 0 || busy || undefined}
                    onClick={() => move(i, i - 1)}
                  >
                    <ArrowUp className="size-4" aria-hidden />
                  </button>
                  <button
                    type="button"
                    className={ICON_BUTTON}
                    aria-label={`Move ${file.name} down`}
                    aria-disabled={i === picked.length - 1 || busy || undefined}
                    onClick={() => move(i, i + 1)}
                  >
                    <ArrowDown className="size-4" aria-hidden />
                  </button>
                </>
              )}
              <button
                type="button"
                className={ICON_BUTTON}
                data-remove
                aria-label={`Remove ${file.name}`}
                aria-disabled={busy || undefined}
                onClick={() => remove(id, i)}
              >
                <X className="size-4" aria-hidden />
              </button>
            </li>
          ))}
        </ol>
      )}
      <div className="border-line rounded-panel flex flex-col gap-4 border p-3">
        <Choice
          label="Page size"
          values={DRAWING_PAGES}
          names={DRAWING_PAGE_LABEL}
          value={options.page}
          busy={busy}
          onChange={(page) => choose({ page })}
        />
        {options.page !== "drawing" && (
          <>
            <Choice
              label="Direction"
              values={DRAWING_TURNS}
              names={DRAWING_TURN_LABEL}
              value={options.turn}
              busy={busy}
              onChange={(turn) => choose({ turn })}
            />
            <Choice
              label="Size of the drawing"
              values={DRAWING_FITS}
              names={DRAWING_FIT_LABEL}
              value={options.fit}
              busy={busy}
              onChange={(fit) => choose({ fit })}
            />
          </>
        )}
        {densityCounts(options) && (
          <Choice
            label={PIXELS_LABEL}
            hint="Only for drawings whose size is in pixels. A size in mm, cm, inches or points stays as it is."
            values={DRAWING_DENSITIES}
            names={DRAWING_DENSITY_LABEL}
            value={options.density}
            busy={busy}
            onChange={(density) => choose({ density })}
          />
        )}
      </div>
      <WorkerGate
        reserve={STATUS_SLOT}
        job={job}
        bytes={some ? bytes : undefined}
        run={(usable) => (
          <WorkerRunButton
            onClick={start}
            busy={busy}
            disabled={!usable || !some}
            busyLabel={jobBusyLabel(job.phase, "Printing the drawings…")}
            icon={PenLine}
          >
            {RUN_LABEL}
          </WorkerRunButton>
        )}
        jobStatus={<WorkerJobStatus job={job} />}
        note={
          <p className="text-info flex items-start gap-1.5 text-xs leading-relaxed">
            <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            Your files upload to a private secure-server job only when you press{" "}
            {RUN_LABEL}. The server deletes them when the job finishes, and the
            link to the result stops working after{" "}
            {DEFAULT_RETENTION.outputTtlMinutes} minutes.
          </p>
        }
        off={
          <p className="text-muted text-sm leading-relaxed">
            Our server cannot print SVG files right now. You can save the
            drawing as a PNG and use{" "}
            <Link
              href="/tools/png-to-pdf"
              className="text-accent underline underline-offset-4"
            >
              PNG to PDF
            </Link>
            , in your browser.
          </p>
        }
      />
      {outcome?.ok === true && (
        <ResultCard
          announce={ready}
          output={workerOutput(outcome.output, outcome.artifact)}
          inputBytes={bytes}
        >
          <p className="text-ok text-sm">{ready}</p>
          <div className="text-muted flex flex-col gap-2 text-sm leading-relaxed">
            {pdfResultLines(found).map(({ size, lines }) => (
              <div key={size} className="flex flex-col gap-1">
                <p className="text-fg">{size}</p>
                {lines.map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </div>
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

/** One setting, as a row of radio buttons. */
function Choice<T extends string>({
  label,
  hint,
  values,
  names,
  value,
  busy,
  onChange,
}: {
  label: string;
  hint?: string;
  values: readonly T[];
  names: Readonly<Record<T, string>>;
  value: T;
  busy: boolean;
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <fieldset aria-describedby={hint ? `${id}-hint` : undefined}>
      <legend className="text-fg mb-1.5 text-xs font-medium">{label}</legend>
      <div className="flex flex-wrap gap-x-5 gap-y-1.5">
        {values.map((choice) => (
          <label
            key={choice}
            className="text-fg tap-row flex items-center gap-2 text-sm"
          >
            <input
              type="radio"
              name={id}
              checked={value === choice}
              // Guarded, never `disabled`: focus stays put mid-run (#46).
              onChange={() => onChange(choice)}
              aria-disabled={busy || undefined}
              className="accent-accent size-4 shrink-0"
            />
            {names[choice]}
          </label>
        ))}
      </div>
      {hint && (
        <p
          id={`${id}-hint`}
          className="text-muted mt-1.5 text-xs leading-relaxed"
        >
          {hint}
        </p>
      )}
    </fieldset>
  );
}

export default SvgToPdfWorkerPanel;
