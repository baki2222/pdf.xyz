"use client";

import { usePickFacts, usePickRefusal } from "@/components/tools/use-pick";
import {
  Fragment,
  useCallback,
  useId,
  useState,
  type ComponentProps,
} from "react";
import dynamic from "next/dynamic";
import { Download, FileText, ShieldCheck, Timer } from "lucide-react";
import { DEFAULT_RETENTION } from "@/lib/jobs/types";
import {
  EXTENSIONS_BY_FORMAT,
  MIME_BY_FORMAT,
} from "@/lib/jobs/mime-by-format";
import {
  canRunOfficeConversion,
  runWorkerOfficeToPdf,
  type OfficeConversionWorkerResult,
} from "@/lib/workers/office-conversion-client";
import { downloadBytes } from "@/lib/pdf/browser";
import type { Tool } from "@/lib/tools/types";
import { formatBytes } from "@/lib/utils";
import { OFFICE_CONVERSION_RUN_LABEL } from "@/lib/tools/office-run-label";
import {
  DOCUMENT_NOUNS,
  type OfficeToPdfTool,
} from "@/lib/workers/office-conversion/tools";
import {
  FIT_COLUMNS_TO_WIDTH_OPTION,
  ONE_PAGE_PER_SHEET_OPTION,
  ORIENTATION_LABEL,
  PAGE_SETUP_XLSX_ONLY_NOTE,
  SHEET_LAYOUT_CHECKBOXES,
  SHEET_ORIENTATIONS,
  acceptsPageSetup,
  type SheetOrientation,
} from "@/lib/workers/office-conversion/sheet-layout";
import type { DeckHandout } from "@/lib/pdf/deck-handout-options";
import {
  HANDOUT_AGAIN,
  HANDOUT_FAILED,
  INCLUDE_HIDDEN_SLIDES_OPTION,
  INCLUDE_NOTES_OPTION,
  NOTES_OR_HANDOUT,
  SLIDE_EXPORT_CHECKBOXES,
} from "@/lib/workers/office-conversion/slide-export";
import {
  WORD_PDF_TYPES,
  WORD_PDF_TYPE_LABEL,
  type WordPdfType,
} from "@/lib/workers/office-conversion/word-export";
import {
  CSV_CHARSETS,
  CSV_CHARSET_LABEL,
  CSV_DELIMITERS,
  CSV_DELIMITER_LABEL,
  CSV_IMPORT_HINT,
  acceptsCsvImport,
  type CsvCharset,
  type CsvDelimiter,
} from "@/lib/workers/office-conversion/csv-import";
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
import { lazyPart } from "./lazy-part";

/**
 * The status slot's reserved height (see `WorkerStatusSlot` and
 * `WorkerGate`): the tallest state it shows — checking, a failed check,
 * not enabled, ready — at the narrowest width of each breakpoint.
 *
 * Refitted 2026-10-21 (WP-10), when the slot came to hold Run, the docket
 * and what the check said, the drop zone having moved out of it: the
 * tallest state, the larger of Windows and Linux (CI's SLOT_NATURAL lines
 * on 507b6383), is 547px at 360, 439.5px at 640, 457.5px at 1024;
 * x1.035, to the half rem, then up to a value another panel's slot already
 * uses, so the thirteen share a handful of classes. A first fit from
 * Windows alone (x1.06) left PowerPoint to PDF and PDF to PowerPoint
 * short on Linux at 360. The check: `e2e/tool-layout.mobile.spec.ts`.
 *
 * Refitted 2026-10-23, when the stage list stopped being drawn before a
 * job (one "What happens to your file" press stands in for it): the
 * tallest state is now not-enabled, off 508/547px at 360 (Windows/Linux;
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

type OfficeTool = OfficeToPdfTool;

function isOfficeTool(slug: string): slug is OfficeTool {
  return (
    slug === "word-to-pdf" ||
    slug === "excel-to-pdf" ||
    slug === "powerpoint-to-pdf"
  );
}

/**
 * The file picker's `accept`: each catalogue format's extensions and MIME
 * types, from the tables the server validates with. Typed per tool until
 * 2026-11-04, when ODT, RTF, ODS and ODP joined the catalogue rows and the
 * typed lists would have hidden them in the picker.
 */
function acceptFor(tool: Tool): string {
  const tokens = tool.accept.flatMap((format) => [
    ...(EXTENSIONS_BY_FORMAT[format] ?? []).map((ext) => `.${ext}`),
    ...(MIME_BY_FORMAT[format] ?? []),
  ]);
  return [...new Set(tokens)].join(",");
}

/**
 * The drop zone's hint: the catalogue row's formats, "XLSX, XLS, CSV or ODS
 * file". It read "Office document" on all three pages, a deck page included
 * (audits excel-to-pdf#5, powerpoint-to-pdf#7).
 */
function formatsHint(tool: Tool): string {
  const formats = tool.accept;
  const listed =
    formats.length <= 1
      ? formats.join("")
      : `${formats.slice(0, -1).join(", ")} or ${formats[formats.length - 1]}`;
  return `One or more ${listed} files`;
}

export function OfficeConversionWorkerPanel({ tool }: { tool: Tool }) {
  // The ceiling the page computed on the server (`ToolRun.pick`): read
  // here until 2026-11-09 through `toolFileCeilingBytes`, which brought every
  // runner kind's ceiling and every worker engine's tool list into this
  // page's first load for one number.
  const ceilingBytes = usePickFacts(tool)?.ceilingBytes ?? null;
  const officeTool: OfficeTool = isOfficeTool(tool.slug)
    ? tool.slug
    : "word-to-pdf";

  return (
    <WorkerPanelShell
      tool={tool}
      engine={{ label: "Office conversion", icon: FileText }}
      description={`LibreOffice turns your ${DOCUMENT_NOUNS[officeTool]} into a PDF on our secure server. If it cannot, you will see why.`}
      canRun={(status) =>
        canRunOfficeConversion(status) && isOfficeTool(tool.slug)
      }
      specRows={[
        { icon: Download, label: "You get", value: "PDF" },
        {
          icon: Timer,
          label: "Your files",
          value: `Input wiped after processing · output ${DEFAULT_RETENTION.outputTtlMinutes} min`,
        },
        // LibreOffice's own gate, not the worker's global one. This row
        // read `JOB_LIMITS.maxFileBytes` — "100.0 MB/file" — on three
        // pages whose engine refuses above 50 MB.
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
      <OfficeRunArea
        tool={officeTool}
        catalogTool={tool}
        accept={acceptFor(tool)}
      />
    </WorkerPanelShell>
  );
}

const RUN_LABEL = OFFICE_CONVERSION_RUN_LABEL;

/**
 * Two or more documents: the worker batch (batch plan P3), its own chunk,
 * fetched only when they arrive.
 */
const WorkerBatch = dynamic(
  lazyPart(() =>
    import("./runner/batch/worker-batch-runner").then(
      (m) => m.WorkerBatchRunner,
    ),
  ),
  {
    loading: () => (
      <div
        aria-hidden
        className="border-line bg-wash rounded-panel h-40 w-full border"
      />
    ),
  },
);

/** The converted PDF, as the server made it. */
function PdfResult({
  output,
  artifact,
  inputBytes,
  note,
}: {
  output: Uint8Array;
  artifact: { filename: string; contentType: string };
  inputBytes?: number;
  note?: string;
}) {
  return (
    <ResultCard
      announce="Your PDF is ready."
      output={workerOutput(output, artifact)}
      inputBytes={inputBytes}
    >
      <p className="text-ok text-sm">Your PDF is ready.</p>
      {note && <p className="text-fg text-sm leading-relaxed">{note}</p>}
      <DownloadCta onClick={() => downloadBytes(output, artifact.filename)}>
        Download {artifact.filename}
      </DownloadCta>
    </ResultCard>
  );
}

/*
 * PowerPoint to PDF's handout (audit powerpoint-to-pdf#3): the choice and
 * its result are one chunk, fetched once the worker is ready. When the
 * result's part cannot be fetched, the converted PDF is shown instead, with
 * a sentence: the job is spent, so its file is never lost.
 */
const DeckHandoutOptions = dynamic(
  lazyPart(() => import("./deck-handout-ui").then((m) => m.DeckHandoutOptions)),
  { loading: () => <div aria-hidden className="h-24" /> },
);
type HandoutResultProps = ComponentProps<typeof PdfResult> & {
  handout: DeckHandout;
};
const DeckHandoutResult = dynamic<HandoutResultProps>(
  lazyPart<HandoutResultProps>(
    () => import("./deck-handout-ui").then((m) => m.DeckHandoutResult),
    ({ output, artifact, inputBytes }) => (
      <PdfResult {...{ output, artifact, inputBytes }} note={HANDOUT_FAILED} />
    ),
  ),
  { loading: () => <div aria-hidden className="h-24" /> },
);

/** PowerPoint to PDF's joined batch download (audit powerpoint-to-pdf#1). */
const COMBINED_DECKS_NAME = "pdfxyz-presentations.pdf";

function OfficeRunArea({
  tool,
  catalogTool,
  accept,
}: {
  tool: OfficeTool;
  catalogTool: Tool;
  accept: string;
}) {
  const pickRefuse = usePickRefusal(catalogTool);
  const { available, status } = useWorkerPanel();
  const [file, setFile] = useState<File | null>(null);
  const [batch, setBatch] = useState<File[] | null>(null);
  // Excel to PDF only (audit excel-to-pdf#1): each checkbox's state keyed by
  // its own option, and the orientation select (null keeps the file's).
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [orientation, setOrientation] = useState<SheetOrientation | null>(null);
  const layoutId = useId();
  // A .csv's Delimiter and Character set (competitor audit #18); null is
  // Auto. Offered only while the live worker proves `csvImportOptions`: an
  // older image would drop both and read the file as comma separated.
  const [delimiter, setDelimiter] = useState<CsvDelimiter | null>(null);
  const [charset, setCharset] = useState<CsvCharset | null>(null);
  const csvOffered =
    tool === "excel-to-pdf" && status?.csvImportOptions === true;
  const csv = csvOffered ? { delimiter, charset } : undefined;
  const onePagePerSheet = checked[ONE_PAGE_PER_SHEET_OPTION] === true;
  // Orientation and fit for a .csv, .xls or .ods (audit wave 2
  // excel-to-pdf#1): offered only while the live worker proves
  // `sheetPageSetupAnyFormat`; an older image refuses them on any file but
  // .xlsx, and the panel then shows the .xlsx-only note instead.
  const pageSetupAnyFormat =
    tool === "excel-to-pdf" && status?.sheetPageSetupAnyFormat === true;
  // Page setup does nothing beside one page per sheet, and is sent only
  // for a file the live worker can apply it to (`sheet-layout.ts`).
  const pageSetupShown = !onePagePerSheet;
  const pageSetupFits =
    !file || acceptsPageSetup(file.name, pageSetupAnyFormat);
  const pageSetupSent = pageSetupShown && pageSetupFits;
  // PowerPoint to PDF's two boxes (audit wave 2 powerpoint-to-pdf#3):
  // offered only while the live worker proves `pptExportOptions`; an older
  // image would ignore them and print the default.
  const slidesOffered =
    tool === "powerpoint-to-pdf" && status?.pptExportOptions === true;
  const slides = slidesOffered
    ? {
        notes: checked[INCLUDE_NOTES_OPTION] === true,
        hidden: checked[INCLUDE_HIDDEN_SLIDES_OPTION] === true,
      }
    : undefined;
  // Its handout: the browser lays the finished PDF out, so the job knows
  // nothing of it, and choosing another keeps the PDF that is here. Never
  // beside notes pages, which follow the slides in the same PDF.
  const [handout, setHandout] = useState<DeckHandout | null>(null);
  const notesOn = slides?.notes === true;
  const laidOut = notesOn ? null : handout;
  // Word to PDF's PDF type (audit wave 2 word-to-pdf#7): offered only while
  // the live worker proves `wordExportOptions`; an older image would ignore
  // the choice and return an ordinary PDF. Null is Standard PDF.
  const [pickedType, setPickedType] = useState<WordPdfType | null>(null);
  const wordOffered =
    tool === "word-to-pdf" && status?.wordExportOptions === true;
  const wordPdfType = wordOffered ? pickedType : null;
  const job = useWorkerJob<OfficeConversionWorkerResult>({
    tool: tool,
    resume: (id, controls) =>
      resumeSecurityJob(id, { ...controls, tool: tool }),
  });
  const { busy, outcome, setOutcome, run } = job;
  const staged = useStagedHandoff(catalogTool.slug, RUN_LABEL, (files) => {
    setOutcome(null);
    // Two or more carried files open the batch, as a drop of them does
    // (batch plan P6) — never while a job runs, as the drop zone says.
    if (files.length > 1 && !busy) setBatch(files);
    else setFile(files[0] ?? null);
  });
  const start = useCallback(async () => {
    if (!file || !available) return;
    await run(async (controls) => {
      const result = await runWorkerOfficeToPdf(
        {
          tool,
          filename: file.name,
          bytes: new Uint8Array(await file.arrayBuffer()),
          layout: {
            onePagePerSheet,
            orientation: pageSetupSent ? orientation : null,
            fitColumnsToWidth:
              pageSetupSent && checked[FIT_COLUMNS_TO_WIDTH_OPTION] === true,
          },
          csv: csvOffered ? { delimiter, charset } : undefined,
          pageSetupAnyFormat,
          wordPdfType,
          slides: slidesOffered
            ? {
                notes: checked[INCLUDE_NOTES_OPTION] === true,
                hidden: checked[INCLUDE_HIDDEN_SLIDES_OPTION] === true,
              }
            : undefined,
        },
        controls,
      );
      return result;
    });
  }, [
    wordPdfType,
    slidesOffered,
    file,
    tool,
    run,
    available,
    onePagePerSheet,
    orientation,
    pageSetupSent,
    pageSetupAnyFormat,
    checked,
    delimiter,
    charset,
    csvOffered,
  ]);

  const orientationId = `${layoutId}-orientation`;

  const layoutOptions =
    tool === "excel-to-pdf" &&
    SHEET_LAYOUT_CHECKBOXES.map((choice) => {
      const isPageSetup = choice.option === FIT_COLUMNS_TO_WIDTH_OPTION;
      if (isPageSetup && !pageSetupShown) return null;
      if (isPageSetup && !pageSetupFits)
        return (
          <p key={choice.option} className="text-muted text-xs leading-relaxed">
            {PAGE_SETUP_XLSX_ONLY_NOTE}
          </p>
        );
      const hintId = `${layoutId}-${choice.option}-hint`;
      return (
        <Fragment key={choice.option}>
          {isPageSetup && (
            <div className="flex flex-col gap-1">
              <label
                htmlFor={orientationId}
                className="text-fg text-sm font-medium"
              >
                {ORIENTATION_LABEL}
              </label>
              <select
                id={orientationId}
                value={orientation ?? ""}
                aria-disabled={busy}
                onChange={(e) => {
                  // Locked while a job runs, but kept in the focus order.
                  if (busy) return;
                  setOutcome(null);
                  setOrientation(
                    e.target.value === ""
                      ? null
                      : (e.target.value as SheetOrientation),
                  );
                }}
                className="border-line bg-wash text-fg focus:border-accent/40 rounded-ctl min-h-11 border px-3 py-1.5 text-sm outline-none"
              >
                {SHEET_ORIENTATIONS.map((o) => (
                  <option key={o.label} value={o.value ?? ""}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="flex flex-col gap-1">
            <label className="text-fg flex min-h-11 items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={checked[choice.option] === true}
                aria-disabled={busy}
                aria-describedby={hintId}
                onChange={(e) => {
                  // Locked while a job runs, but kept in the focus order.
                  if (busy) return;
                  setOutcome(null);
                  const value = e.target.checked;
                  setChecked((prev) => ({
                    ...prev,
                    [choice.option]: value,
                  }));
                }}
                className="accent-accent size-4"
              />
              {choice.label}
            </label>
            <p id={hintId} className="text-muted text-xs leading-relaxed">
              {choice.hint}
            </p>
          </div>
        </Fragment>
      );
    });
  const slideOptions =
    slidesOffered &&
    SLIDE_EXPORT_CHECKBOXES.map((choice) => {
      const hintId = `${layoutId}-${choice.option}-hint`;
      const off = !!laidOut && choice.option === INCLUDE_NOTES_OPTION;
      return (
        <div key={choice.option} className="flex flex-col gap-1">
          <label
            className={`text-fg flex min-h-11 items-center gap-2 text-sm ${off ? "opacity-60" : ""}`}
          >
            <input
              type="checkbox"
              checked={checked[choice.option] === true}
              aria-disabled={busy || off}
              aria-describedby={hintId}
              onChange={(e) => {
                // Locked while a job runs or a handout is chosen, but kept in
                // the focus order.
                if (busy || off) return;
                setOutcome(null);
                const value = e.target.checked;
                setChecked((prev) => ({
                  ...prev,
                  [choice.option]: value,
                }));
              }}
              className="accent-accent size-4"
            />
            {choice.label}
          </label>
          <p id={hintId} className="text-muted text-xs leading-relaxed">
            {off ? NOTES_OR_HANDOUT : choice.hint}
          </p>
        </div>
      );
    });
  const deckOptions = tool === "powerpoint-to-pdf" && (
    <>
      {slideOptions}
      {available && (
        <DeckHandoutOptions
          value={handout}
          onChange={setHandout}
          notes={notesOn}
        />
      )}
    </>
  );
  const typeId = `${layoutId}-pdf-type`;
  const wordOptions = wordOffered && (
    <div className="flex flex-col gap-1">
      <label htmlFor={typeId} className="text-fg text-sm font-medium">
        {WORD_PDF_TYPE_LABEL}
      </label>
      <select
        id={typeId}
        value={pickedType ?? ""}
        aria-disabled={busy}
        aria-describedby={`${typeId}-hint`}
        onChange={(e) => {
          // Locked while a job runs, but kept in the focus order.
          if (busy) return;
          setOutcome(null);
          setPickedType(
            e.target.value === "" ? null : (e.target.value as WordPdfType),
          );
        }}
        className="border-line bg-wash text-fg focus:border-accent/40 rounded-ctl min-h-11 border px-3 py-1.5 text-sm outline-none"
      >
        {WORD_PDF_TYPES.map((t) => (
          <option key={t.label} value={t.value ?? ""}>
            {t.label}
          </option>
        ))}
      </select>
      <p id={`${typeId}-hint`} className="text-muted text-xs leading-relaxed">
        {WORD_PDF_TYPES.find((t) => t.value === pickedType)?.hint}
      </p>
    </div>
  );
  // Shown only once a .csv is chosen (in a batch, once any is): no other
  // file takes them, and the client sends them only for a .csv.
  const csvShown =
    csvOffered &&
    (batch
      ? batch.some((f) => acceptsCsvImport(f.name))
      : !!file && acceptsCsvImport(file.name));
  const csvHintId = `${layoutId}-csv-hint`;
  const csvSelects = csvShown && (
    <div className="flex flex-col gap-1">
      {(
        [
          {
            key: "delimiter",
            label: CSV_DELIMITER_LABEL,
            value: delimiter,
            choices: CSV_DELIMITERS,
            set: (v: string) =>
              setDelimiter(v === "" ? null : (v as CsvDelimiter)),
          },
          {
            key: "charset",
            label: CSV_CHARSET_LABEL,
            value: charset,
            choices: CSV_CHARSETS,
            set: (v: string) => setCharset(v === "" ? null : (v as CsvCharset)),
          },
        ] as const
      ).map((field) => {
        const id = `${layoutId}-csv-${field.key}`;
        return (
          <div key={field.key} className="flex flex-col gap-1">
            <label htmlFor={id} className="text-fg text-sm font-medium">
              {field.label}
            </label>
            <select
              id={id}
              value={field.value ?? ""}
              aria-disabled={busy}
              aria-describedby={csvHintId}
              onChange={(e) => {
                // Locked while a job runs, but kept in the focus order.
                if (busy) return;
                setOutcome(null);
                field.set(e.target.value);
              }}
              className="border-line bg-wash text-fg focus:border-accent/40 rounded-ctl min-h-11 border px-3 py-1.5 text-sm outline-none"
            >
              {field.choices.map((c) => (
                <option key={c.label} value={c.value ?? ""}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
        );
      })}
      <p id={csvHintId} className="text-muted text-xs leading-relaxed">
        {CSV_IMPORT_HINT}
      </p>
    </div>
  );
  if (batch)
    return (
      <div className="flex flex-col gap-4">
        {staged}
        <WorkerBatch
          tool={catalogTool}
          files={batch}
          onReset={() => setBatch(null)}
          onSingle={(one) => {
            setBatch(null);
            setFile(one);
          }}
          run={(input, controls) =>
            runWorkerOfficeToPdf(
              {
                ...input,
                tool,
                layout: {
                  onePagePerSheet,
                  orientation,
                  fitColumnsToWidth:
                    checked[FIT_COLUMNS_TO_WIDTH_OPTION] === true,
                },
                csv,
                // Each row is judged by its own name against what the live
                // worker proves, as a single file is (office-conversion-
                // client.ts `officeJobOptions`).
                pageSetupAnyFormat,
                slides,
                wordPdfType,
              },
              controls,
            )
          }
          {...(tool === "powerpoint-to-pdf"
            ? {
                combine: { fileName: COMBINED_DECKS_NAME },
                keep: { key: JSON.stringify([slides]), note: HANDOUT_AGAIN },
                ...(laidOut
                  ? {
                      finish: (result) =>
                        import("./deck-handout-ui")
                          .then((m) => m.handoutRow(result, laidOut))
                          .catch(() => ({ ...result, note: HANDOUT_FAILED })),
                    }
                  : {}),
              }
            : {})}
          settings={
            tool === "excel-to-pdf" ? (
              <>
                {layoutOptions}
                {csvSelects}
              </>
            ) : deckOptions ? (
              deckOptions
            ) : wordOptions ? (
              wordOptions
            ) : undefined
          }
        />
      </div>
    );
  return (
    <div className="flex flex-col gap-4">
      {staged}
      {file ? (
        <ChosenFileTarget
          file={file}
          accept={accept}
          busy={busy}
          refuse={pickRefuse}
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
          busy={busy}
          refuse={pickRefuse}
          onFiles={(files) => {
            // An over-ceiling or wrong-format file never gets here: `refuse`
            // turned it away at the pick, before it was read or uploaded.
            setOutcome(null);
            // Never to the batch while a job runs (one resumed after a reload
            // has no file in hand, so this zone shows): a second job would
            // start beside it, its status hidden behind the list.
            if (files.length > 1 && !busy) setBatch(files);
            else setFile(files[0] ?? null);
          }}
          accept={accept}
          compact
          title={`Add your ${DOCUMENT_NOUNS[tool]}, or`}
          hint={formatsHint(catalogTool)}
        />
      )}
      {layoutOptions}
      {csvSelects}
      {deckOptions}
      {wordOptions}
      <WorkerGate
        reserve={STATUS_SLOT}
        job={job}
        bytes={file?.size}
        run={(ready) => (
          <WorkerRunButton
            onClick={start}
            busy={busy}
            disabled={!ready || !file}
            busyLabel={jobBusyLabel(job.phase, "Converting to PDF…")}
            icon={FileText}
          >
            {RUN_LABEL}
          </WorkerRunButton>
        )}
        jobStatus={<WorkerJobStatus job={job} />}
        note={
          <p className="text-info flex items-start gap-1.5 text-xs leading-relaxed">
            <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            Your document uploads to our secure server only when you press{" "}
            {RUN_LABEL}. It is stored only for the short server lifecycle and
            wiped after processing.
          </p>
        }
        off={
          <>
            {/* Plain words (audit word-to-pdf#5): this read the daemon's
                account of queues and object storage, or "not drainable". */}
            <p className="text-muted text-sm leading-relaxed">
              Conversion is unavailable right now.
            </p>
            <p className="text-muted text-xs leading-relaxed">
              {RUN_LABEL} stays off until our server is ready.
            </p>
          </>
        }
      />
      {outcome?.ok === true &&
        (laidOut ? (
          <DeckHandoutResult
            output={outcome.output}
            artifact={outcome.artifact}
            inputBytes={file?.size}
            handout={laidOut}
          />
        ) : (
          <PdfResult
            output={outcome.output}
            artifact={outcome.artifact}
            inputBytes={file?.size}
          />
        ))}
    </div>
  );
}

export default OfficeConversionWorkerPanel;
