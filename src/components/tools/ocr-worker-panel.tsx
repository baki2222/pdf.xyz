"use client";

import { usePickRefusal } from "@/components/tools/use-pick";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useCallback, useId, useMemo, useState, type ReactNode } from "react";
import { FileDown, FileUp, ScanText, ShieldCheck, Timer } from "lucide-react";
import { DEFAULT_RETENTION, JOB_LIMITS } from "@/lib/jobs/types";
import {
  DEFAULT_OCR_OUTPUT_MODE,
  OCR_MAX_INPUT_FILES,
  OCR_OUTPUT_MODES,
  REDO_OCR_SCOPE,
  describeOcrRequest,
  ocrSendsPhotoAsPdf,
  ocrOutputsForMode,
  parseOcrOptions,
  type OcrOptions,
  type OcrOutputMode,
} from "@/lib/jobs/ocr";
import { OcrLanguagePicker, useOcrLanguageChoice } from "./ocr-language-picker";
import { OcrCleanChoice } from "./ocr-clean-choice";
import {
  resumeWorkerOcr,
  runWorkerOcr,
  type OcrWorkerResult,
} from "@/lib/workers/ocr-client";
import type { Tool } from "@/lib/tools/types";
import type { PickRefusal } from "@/lib/uploads/pick-check";
import { cn, formatBytes } from "@/lib/utils";
import {
  DownloadCta,
  Dropzone,
  ResultCard,
  WorkerRunButton,
} from "./runner/runner-kit";
import { RunReason } from "./runner/run-reason";
import { ChosenFileTarget } from "./chosen-file-target";
import type { OcrOwnerState } from "./ocr-owner-password";
import type { OcrSignedState } from "./ocr-signed-copy";
import { jobBusyLabel, useWorkerJob, WorkerJobStatus } from "./worker-job";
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
 * on 507b6383), is 496.3px at 360, 439.5px at 640, 457.5px at 1024;
 * x1.035, to the half rem, then up to a value another panel's slot already
 * uses, so the thirteen share a handful of classes. A first fit from
 * Windows alone (x1.06) left PowerPoint to PDF and PDF to PowerPoint
 * short on Linux at 360. The check: `e2e/tool-layout.mobile.spec.ts`.
 *
 * Refitted 2026-10-23, when the stage list stopped being drawn before a
 * job (one "What happens to your file" press stands in for it): the
 * tallest state is now not-enabled, off 460.3/479.8px at 360 (Windows/Linux;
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

const CONTENT_TYPE_BY_EXT: Record<string, string> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
};

function contentTypeFor(file: File): string {
  if (file.type) return file.type;
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  return CONTENT_TYPE_BY_EXT[ext] ?? "application/pdf";
}

/**
 * Whether the worker will read this file as an IMAGE (Tesseract), from the
 * same content type the upload sends — so the panel and the worker's
 * `isImageInput` decide from one value, not two guesses.
 */
function isImageFile(file: File): boolean {
  return contentTypeFor(file).toLowerCase().startsWith("image/");
}

/**
 * Premium, OCR-specific secure-worker panel for `/tools/ocr-pdf`.
 *
 * The tool page mounts it from the panel registry (`./worker-panels`), which
 * since WP-06 has no generic preview to fall back to: every worker tool has a
 * real panel, and `tool-page-registry.test.ts` holds that. It lets the user
 * configure a real OCR request (languages, output, redo-OCR) that is
 * validated with the shared `parseOcrOptions` contract, takes the file at
 * once, and shows exactly what a secure worker does with it — encrypted
 * upload → scan → recognition → download → auto-delete — as a live docket.
 * It never fabricates recognized text or a searchable PDF: the run, the only
 * thing that uploads, waits for the live, presence-only `/api/worker/status`
 * check to report OCR available, and otherwise the panel says so plainly.
 */
export function OcrWorkerPanel({ tool }: { tool: Tool }) {
  // Here, not in the body: the spec rows under the run area name it too.
  const [outputMode, setOutputMode] = useState<OcrOutputMode>(
    DEFAULT_OCR_OUTPUT_MODE,
  );
  const outputs = ocrOutputsForMode(outputMode).join(", ");
  return (
    <WorkerPanelShell
      tool={tool}
      engine={{ label: "Text recognition", icon: ScanText }}
      description={
        <>
          Optical character recognition needs a native OCR engine, so it runs on
          an isolated, auto-deleting server rather than in your browser.
          Configure the recognition below — we&apos;ll show exactly what happens
          to your file, and never fake a result.
        </>
      }
      canRun={(status) => status.ocr.available}
      readyLabel="Available"
      specRows={[
        { icon: FileUp, label: "Inputs", value: tool.accept.join(", ") },
        { icon: FileDown, label: "Outputs", value: outputs },
        {
          icon: Timer,
          label: "Your files",
          value: `Inputs wiped after processing · outputs ${DEFAULT_RETENTION.outputTtlMinutes} min`,
        },
        {
          icon: ShieldCheck,
          label: "Limits",
          // OCR's own per-job count, not the platform's JOB_LIMITS.maxInputFiles:
          // this row said "up to 20 files" above an uploader that kept one.
          value: `${formatBytes(JOB_LIMITS.maxFileBytes)}/file · ${OCR_MAX_INPUT_FILES} ${OCR_MAX_INPUT_FILES === 1 ? "file" : "files"} per job`,
        },
      ]}
      footer={
        <p className="text-muted text-xs leading-relaxed">
          No account required. OCR runs on a separate processing server, not in
          your browser: files travel over an encrypted connection, are
          recognized in a temporary per-job folder that is erased when the job
          ends, and are deleted automatically. It&apos;s enabled per deployment;
          the{" "}
          <Link
            href="/privacy#files"
            className="text-accent underline underline-offset-4"
          >
            privacy policy
          </Link>{" "}
          says what happens to an uploaded file and when it is deleted.
        </p>
      }
    >
      <OcrBody
        tool={tool}
        outputMode={outputMode}
        setOutputMode={setOutputMode}
      />
    </WorkerPanelShell>
  );
}

function OcrBody({
  tool,
  outputMode,
  setOutputMode,
}: {
  tool: Tool;
  outputMode: OcrOutputMode;
  setOutputMode: (mode: OcrOutputMode) => void;
}) {
  const pickRefuse = usePickRefusal(tool);
  const { status } = useWorkerPanel();
  const languageChoice = useOcrLanguageChoice(status);
  const { selected, installed } = languageChoice;
  const [redoOcr, setRedoOcr] = useState(false);
  const [deskewChoice, setDeskew] = useState(false);
  const deskewId = useId();
  // A JPG or PNG with either box ticked is put on a PDF page in the browser
  // and sent as a PDF (audit ocr-pdf#2, `ocrSendsPhotoAsPdf`), so both boxes
  // apply to a photo as to a scan. Until 2026-11-22 they were off for one.
  const [file, setFile] = useState<File | null>(null);
  const imageChosen = file !== null && isImageFile(file);
  const deskewBlocked = redoOcr;
  const deskew = deskewChoice && !deskewBlocked;
  // "Turn pages upright" (--rotate-pages) pairs with both other boxes.
  const [rotateChoice, setRotate] = useState(false);
  const rotatePages = rotateChoice;
  // "Clean up noisy scans" (--clean) pairs with all three other boxes. Only
  // while the live worker proves it: an older image would drop the choice
  // without a word (`ocrClean`, src/lib/workers/ocr-clean-capability.ts).
  const [cleanChoice, setClean] = useState(false);
  const cleanOffered = status ? status.ocrClean === true : null;
  const cleanScan = cleanChoice && cleanOffered === true;
  // The Owner password field (competitor-audit backlog #11): offered only
  // while the live worker proves `ocrOwnerPassword`, for a PDF, and drawn
  // by its own chunk only once the file is found to be restricted. Its
  // state belongs to the file it was typed for.
  const ownerOffered =
    status?.ocrOwnerPassword === true && file !== null && !imageChosen;
  const [ownerState, setOwnerState] = useState<OcrOwnerState | null>(null);
  const owner =
    ownerOffered && ownerState?.file === file && ownerState.restricted
      ? ownerState
      : null;
  // Until the field's probe has answered for THIS file, nobody knows whether
  // it needs the owner password, so Run waits (review finding, 2026-11-18):
  // for about 0.7 s after a restricted PDF was chosen Run was live, and a
  // click sent the job with no password, which the worker then refused as
  // restricted. The probe answers for every file, also when it cannot read
  // one (as "not restricted"), so this always ends.
  const ownerPending = ownerOffered && ownerState?.file !== file;

  // A signed PDF (audit ocr-pdf#8): the choice, drawn by its own chunk once
  // the file is found to be signed. Run waits for that look, as it does for
  // the owner password's, and then for the box.
  const pdfChosen = file !== null && !imageChosen;
  const [signedState, setSignedState] = useState<OcrSignedState | null>(null);
  const signed = pdfChosen && signedState?.file === file ? signedState : null;
  const signedHeld = signed?.held(redoOcr, outputMode === "text") ?? null;

  // Run the free-form options through the real contract validator, so the "what
  // will happen" summary and any submitted job carry exactly the validated value.
  const parsed = useMemo(
    () =>
      parseOcrOptions({
        languages: selected,
        outputMode,
        redoOcr,
        deskew,
        rotatePages,
        cleanScan,
      }),
    [selected, outputMode, redoOcr, deskew, rotatePages, cleanScan],
  );
  const request: OcrOptions = parsed.ok
    ? parsed.value
    : {
        languages: selected,
        outputMode,
        redoOcr,
        deskew,
        rotatePages,
        ...(cleanScan ? { cleanScan } : {}),
      };
  // A worker reporting no pack at all can run nothing; say so rather than
  // submit a job it will refuse.
  const runnable =
    parsed.ok && request.languages.every((code) => installed.has(code));
  // Sent with this file's job only: never part of the shared request a
  // batch reuses.
  const ownerPassword = owner && !owner.problem ? owner.password : null;

  // The file comes first, then what to recognise in it, then Run: a
  // visitor meets the drop area at the top of the panel (owner,
  // 2026-10-23). Until then the settings stood above it, and the drop
  // area started below a 1440 x 900 screen.
  const settings = (
    <div className="bg-panel border-line rounded-panel flex flex-col gap-4 border p-4 sm:p-5">
      <h3 className="text-faint kicker">Recognition settings</h3>

      {/* Languages */}
      <OcrLanguagePicker choice={languageChoice} />

      {/* Output mode */}
      <div className="flex flex-col gap-2">
        <span className="text-muted text-xs font-medium">Output</span>
        <div
          className="flex flex-wrap gap-1.5"
          role="radiogroup"
          aria-label="OCR output"
        >
          {OCR_OUTPUT_MODES.map((mode) => {
            const active = outputMode === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setOutputMode(mode.id)}
                title={mode.description}
                className={cn(
                  "rounded-tag inline-flex h-11 items-center gap-1.5 border px-3 py-1.5 text-xs font-medium transition",
                  active
                    ? "border-accent/40 bg-accent/10 text-accent"
                    : "border-line bg-wash text-muted hover:border-line-strong hover:bg-wash hover:text-fg",
                )}
              >
                {mode.label}
              </button>
            );
          })}
        </div>
        <p className="text-muted text-xs leading-relaxed">
          {OCR_OUTPUT_MODES.find((mode) => mode.id === outputMode)?.description}
        </p>
      </div>

      {/*
          Redo toggle. Until 2026-09-27 this was "Skip pages that already have
          text", off by default, and its copy described the off state as
          re-recognizing those pages. Off actually passed no flag at all, and
          OCRmyPDF aborted the whole job on the first page with text. Keeping
          existing text is now the default, and the only opt-in is the
          non-destructive redo (never --force-ocr, which rasterizes pages).
        */}
      <label className="text-muted flex items-start gap-2.5 text-sm">
        <input
          type="checkbox"
          checked={redoOcr}
          // Guarded, never `disabled`: focus stays put (#46). Off while
          // "Straighten crooked pages" is on — OCRmyPDF refuses the pair.
          onChange={(event) => {
            if (!deskew) setRedoOcr(event.target.checked);
          }}
          aria-disabled={deskew || undefined}
          className="border-line-strong bg-wash accent-accent rounded-ctl mt-0.5 size-4 aria-disabled:opacity-50"
        />
        <span className="flex flex-col gap-0.5">
          <span className="text-fg font-medium">Redo existing OCR</span>
          <span className="text-muted text-xs leading-relaxed">
            Pages that already have text keep it, and only the pages without
            text are recognized. Turn this on when a PDF&apos;s existing OCR
            text is poor, and those pages are recognized again. {REDO_OCR_SCOPE}{" "}
            Text typed into the document is kept either way. PDFs only.
          </span>
        </span>
      </label>

      {/*
          Deskew (2026-11-01): OCRmyPDF's --deskew. Each limit in the hint is
          the engine's: it straightens only the pages it recognizes (a page
          with text is copied through), it redraws that page's image, it
          rejects --redo-ocr with --deskew, and images never reach it. The
          two boxes turn each other off rather than both being on, and
          parseOcrOptions refuses the pair on the server as well.
        */}
      <label className="text-muted flex items-start gap-2.5 text-sm">
        <input
          type="checkbox"
          checked={deskew}
          // Guarded, never `disabled`, as the redo box above.
          onChange={(event) => {
            if (!deskewBlocked) setDeskew(event.target.checked);
          }}
          aria-disabled={deskewBlocked || undefined}
          // Named by its label alone: the hint names the other box, and a
          // name that contains "Redo existing OCR" would answer for both.
          aria-labelledby={`${deskewId}-name`}
          aria-describedby={`${deskewId}-hint`}
          className="border-line-strong bg-wash accent-accent rounded-ctl mt-0.5 size-4 aria-disabled:opacity-50"
        />
        <span className="flex flex-col gap-0.5">
          <span id={`${deskewId}-name`} className="text-fg font-medium">
            Straighten crooked pages
          </span>
          <span
            id={`${deskewId}-hint`}
            className="text-muted text-xs leading-relaxed"
          >
            For scanned pages and photos without text; each one it levels is
            saved as a new image. Not with Redo existing OCR.
          </span>
        </span>
      </label>

      {/*
          Rotate (2026-11-01): OCRmyPDF's --rotate-pages, at a threshold the
          worker sets (ocr-native.ts). The hint's limits are the engine's:
          scanned pages without text only (--skip-text copies a text page
          through), and images never reach it.
        */}
      <label className="text-muted flex items-start gap-2.5 text-sm">
        <input
          type="checkbox"
          checked={rotatePages}
          // Guarded, never `disabled`, as the boxes above.
          onChange={(event) => setRotate(event.target.checked)}
          className="border-line-strong bg-wash accent-accent rounded-ctl mt-0.5 size-4 aria-disabled:opacity-50"
        />
        <span className="flex flex-col gap-0.5">
          <span className="text-fg font-medium">Turn pages upright</span>
          <span className="text-muted text-xs leading-relaxed">
            Sideways or upside-down scanned pages and photos without text.
          </span>
        </span>
      </label>

      {/*
          Clean-up (2026-12-23, audit ocr-pdf#7): OCRmyPDF's --clean, which
          reads a cleaned copy and leaves the page alone. Not --clean-final:
          see src/lib/jobs/ocr-clean.ts.
        */}
      <OcrCleanChoice
        checked={cleanScan}
        onChange={setClean}
        offered={cleanOffered}
      />
      {/* Nothing here whitens the page itself. Only this order keeps the
          words: Grayscale PDF makes each page a picture. */}
      <p className="text-muted text-xs leading-relaxed">
        <Link
          href="/tools/grayscale-pdf"
          className="text-accent underline underline-offset-4"
        >
          Grayscale PDF
        </Link>{" "}
        with Black and white makes the paper white. Run it first: after OCR, it
        removes the searchable text.
      </p>
      {imageChosen && (deskew || rotatePages || cleanScan) && <OcrNote />}

      <p className="border-line bg-wash text-muted rounded-ctl border px-3 py-2 text-xs">
        <span className="text-muted font-medium">This request:</span>{" "}
        {describeOcrRequest(request)}
        {redoOcr ? " · redo existing OCR" : ""}
        {request.deskew ? " · straighten crooked pages" : ""}
        {request.rotatePages ? " · turn pages upright" : ""}
        {request.cleanScan ? " · clean up noisy scans" : ""}
      </p>
    </div>
  );

  return (
    <OcrRunArea
      tool={tool}
      request={request}
      contentTypeOf={contentTypeFor}
      refuse={pickRefuse}
      runnable={runnable}
      settings={settings}
      file={file}
      setFile={setFile}
      ownerPassword={ownerPassword}
      signedCopy={signed?.signed === true && signed.agreed}
      checking={ownerPending || (pdfChosen && signed === null)}
      held={owner?.problem ?? signedHeld}
      ownerField={
        <>
          {ownerOffered && file && (
            <OcrOwnerPassword file={file} onChange={setOwnerState} />
          )}
          {pdfChosen && (
            <OcrSignedCopy
              file={file}
              redoOcr={redoOcr}
              textOnly={outputMode === "text"}
              onChange={setSignedState}
            />
          )}
        </>
      }
    />
  );
}

/**
 * The Owner password field, its own chunk (`./ocr-owner-password`): fetched
 * only while the live worker proves it can use one and a PDF is chosen.
 */
const OcrOwnerPassword = dynamic(
  lazyPart(() =>
    import("./ocr-owner-password").then((m) => m.OcrOwnerPassword),
  ),
  { loading: () => null },
);

/** A signed PDF's choice, its own chunk, fetched when a PDF is chosen. */
const OcrSignedCopy = dynamic(
  lazyPart(() => import("./ocr-signed-copy").then((m) => m.OcrSignedCopy)),
  { loading: () => null },
);

const RUN_LABEL = "Recognize text";

/**
 * What a finished job reports (pages, languages, confidence), its own chunk:
 * it is drawn only under a result, so the page's first load does not carry it.
 * Run asks for it too, so it is here when the job ends.
 */
const OcrResultSummary = dynamic(
  lazyPart(() =>
    import("./ocr-result-summary").then((m) => m.OcrResultSummary),
  ),
  { loading: () => null },
);

/**
 * Said under the boxes when a photo will be sent as a PDF (ocr-pdf#2), and,
 * with `dropped`, beside a running job. One part for both, which this page's
 * first load needed the bytes of.
 */
const OcrNote = dynamic(
  lazyPart(() => import("./ocr-result-summary").then((m) => m.OcrNote)),
  { loading: () => null },
);

/** The photo-to-PDF builder's own chunk (`@/lib/pdf/ocr-photo-pdf`). */
const loadOcrPhotoPdf = () => import("@/lib/pdf/ocr-photo-pdf");

/** Run is held while a selected language has no pack on our server. */
const NO_PACK =
  "This server reports no recognition pack for the selected language, so OCR can’t run here right now.";

/**
 * Two or more files: OCR PDF's batch (batch plan P5), its own chunk,
 * fetched only when they arrive. The recognition settings above apply to
 * every file, and each file is one of today's single OCR jobs.
 */
const OcrBatch = dynamic(
  lazyPart(() => import("./runner/batch/ocr-batch").then((m) => m.OcrBatch)),
  {
    loading: () => (
      <div
        aria-hidden
        className="border-line bg-wash rounded-panel h-40 w-full border"
      />
    ),
  },
);

/**
 * The drop zone, the run and the result. The drop zone takes a file from the
 * first paint; Run drives the real, documented job flow via
 * {@link runWorkerOcr} only once the status endpoint honestly reports OCR
 * available. Every result here is real output downloaded from the worker,
 * never fabricated.
 */
function OcrRunArea({
  tool,
  request,
  contentTypeOf,
  refuse,
  runnable,
  settings,
  file,
  setFile,
  ownerPassword,
  signedCopy,
  checking,
  held,
  ownerField,
}: {
  tool: Tool;
  request: OcrOptions;
  /** The content type the upload sends for a file. */
  contentTypeOf: (file: File) => string;
  refuse: PickRefusal;
  /** False when the request names a language the worker reports it lacks. */
  runnable: boolean;
  /** The recognition settings, drawn between the file and Run. */
  settings: ReactNode;
  /** The chosen file; owned by the body, whose settings depend on its kind. */
  file: File | null;
  setFile: (file: File | null) => void;
  /** A restricted PDF's owner password, sent with this file's job only. */
  ownerPassword: string | null;
  /** A signed PDF's box is ticked: sent with this file's job only. */
  signedCopy: boolean;
  /** The chosen file is still being looked at for a restriction or a signature. */
  checking: boolean;
  /** What a restricted or a signed PDF still needs before Run, or null: said beside Run. */
  held: string | null;
  /** The Owner password field and a signed PDF's box, under the chosen file. */
  ownerField: ReactNode;
}) {
  const { available, status } = useWorkerPanel();
  // How many files a drop brought beyond the first while a job runs: two or
  // more open the batch, but never beside a running job (one resumed after
  // a reload has no file in hand), so the rest are named, never dropped
  // without a word.
  const [discarded, setDiscarded] = useState(0);
  const [batch, setBatch] = useState<File[] | null>(null);
  const job = useWorkerJob<OcrWorkerResult>({
    tool: "ocr-pdf",
    resume: (id, controls) => resumeWorkerOcr(id, controls),
  });
  const { busy, outcome, setOutcome, run } = job;
  // Two or more files open the batch, unless a job is running — dropped
  // or carried here (batch plan P6): one fork for both.
  const take = (files: File[]) => {
    setOutcome(null);
    if (files.length > 1 && !busy) {
      setDiscarded(0);
      setFile(null);
      setBatch(files);
      return;
    }
    setFile(files[0] ?? null);
    setDiscarded(Math.max(0, files.length - OCR_MAX_INPUT_FILES));
  };
  const staged = useStagedHandoff(tool.slug, RUN_LABEL, take);

  const start = useCallback(async () => {
    if (!file || !available) return;
    // A failure here is the part's own to answer, when it is drawn.
    void import("./ocr-result-summary").catch(() => {});
    await run(async (controls) => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const contentType = contentTypeFor(file);
      // A photo with Straighten, Turn or Clean up ticked goes as a one-page
      // PDF made here, so the worker's PDF path applies it (ocr-pdf#2).
      const upload = ocrSendsPhotoAsPdf(contentType, request)
        ? await loadOcrPhotoPdf().then(async (m) => ({
            filename: m.ocrPdfName([file]),
            bytes: await m.buildOcrPdf([
              { name: file.name, type: contentType, bytes },
            ]),
            contentType: "application/pdf",
          }))
        : { filename: file.name, bytes, contentType };
      const result = await runWorkerOcr(
        {
          ...upload,
          options: {
            ...request,
            ...(ownerPassword ? { ownerPassword } : {}),
            ...(signedCopy ? { signedCopy: true as const } : {}),
          },
        },
        controls,
      );
      return result;
    });
  }, [file, request, run, available, ownerPassword, signedCopy]);

  if (batch)
    return (
      <div className="flex flex-col gap-3">
        {staged}
        <OcrBatch
          tool={tool}
          files={batch}
          onReset={() => setBatch(null)}
          onSingle={(one) => {
            setBatch(null);
            setFile(one);
          }}
          request={request}
          settings={settings}
          runBlocked={runnable ? null : NO_PACK}
          contentTypeOf={contentTypeOf}
        />
      </div>
    );

  return (
    <div className="flex flex-col gap-3">
      {staged}
      {file ? (
        <ChosenFileTarget
          file={file}
          accept="application/pdf,image/jpeg,image/png"
          busy={busy}
          refuse={refuse}
          onReplace={take}
        >
          <div className="border-line bg-wash text-fg rounded-ctl flex flex-wrap items-center justify-between gap-2 border px-3 py-2 text-sm">
            <span className="truncate">{file.name}</span>
            <button
              type="button"
              onClick={() => {
                setFile(null);
                setDiscarded(0);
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
          busy={busy}
          onFiles={take}
          accept="application/pdf,image/jpeg,image/png"
          compact
          title="Add a scan to OCR, or"
          hint="One or more PDFs, JPGs or PNGs"
        />
      )}

      {file && ownerField}

      {discarded > 0 && <OcrNote dropped={discarded} />}

      {settings}

      {available && !runnable && (
        <p className="text-warn text-xs leading-relaxed">{NO_PACK}</p>
      )}

      <WorkerGate
        reserve={STATUS_SLOT}
        job={job}
        bytes={file?.size}
        run={(ready) => (
          <RunReason after reason={ready && runnable && !busy ? held : null}>
            {(describedBy) => (
              <WorkerRunButton
                onClick={start}
                busy={busy}
                describedBy={describedBy}
                disabled={
                  !ready || !file || !runnable || checking || held !== null
                }
                busyLabel={jobBusyLabel(
                  job.phase,
                  "Recognizing text on our secure server…",
                )}
                icon={ScanText}
              >
                {RUN_LABEL}
              </WorkerRunButton>
            )}
          </RunReason>
        )}
        jobStatus={<WorkerJobStatus job={job} />}
        note={
          <p className="text-info flex items-start gap-1.5 text-xs leading-relaxed">
            <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            {status?.localDevOnly
              ? `This runs on your local-dev server on this machine when you press ${RUN_LABEL}.`
              : `Your file uploads only when you press ${RUN_LABEL}. Our secure server recognizes text and then deletes the input.`}
          </p>
        }
        off={
          // Drawn only once the server has answered, so there is a status.
          <p className="text-warn text-sm leading-relaxed">
            {status?.ocr.detail}
          </p>
        }
      />

      {outcome?.ok === true && (
        <ResultCard
          announce={`OCR complete — ${outcome.artifacts.length} file${outcome.artifacts.length === 1 ? "" : "s"} ready.`}
          output={outcome.artifacts.map((entry) =>
            workerOutput(entry.bytes, entry.artifact),
          )}
          inputBytes={file?.size}
        >
          <p className="text-ok text-sm">
            OCR complete — {outcome.artifacts.length} file
            {outcome.artifacts.length === 1 ? "" : "s"} ready.
          </p>
          <div className="flex flex-wrap gap-2">
            {outcome.artifacts.map((entry) => (
              <DownloadCta
                key={entry.artifact.artifactId}
                href={entry.artifact.url}
                download={entry.artifact.filename}
                size="inline"
              >
                Download {entry.artifact.filename}
              </DownloadCta>
            ))}
          </div>
          {outcome.job.results?.ocr && (
            <OcrResultSummary meta={outcome.job.results.ocr} />
          )}
        </ResultCard>
      )}
    </div>
  );
}

export default OcrWorkerPanel;
