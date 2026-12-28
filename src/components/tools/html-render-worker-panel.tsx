"use client";

import { usePickFacts, usePickRefusal } from "@/components/tools/use-pick";
import { RunReason } from "@/components/tools/runner/run-reason";
import {
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import dynamic from "next/dynamic";
import {
  BookOpen,
  Download,
  FileCode,
  Globe,
  ShieldCheck,
  Timer,
} from "lucide-react";
import { DEFAULT_RETENTION } from "@/lib/jobs/types";
import {
  WEBPAGE_ADDRESS_PREFIX,
  collapseRepeatedScheme,
  normalizeWebpageAddress,
  webpageAddressProblem,
} from "./webpage-address";
import {
  canRunHtmlRender,
  runWorkerEpubToPdf,
  runWorkerHtmlToPdf,
  runWorkerWebpageToPdf,
  type HtmlRenderWorkerResult,
} from "@/lib/workers/html-render-client";
import { downloadBytes } from "@/lib/pdf/browser";
import type { Tool } from "@/lib/tools/types";
import { formatBytes } from "@/lib/utils";
import {
  DownloadCta,
  ResultCard,
  TEXT_BUTTON,
  WorkerRunButton,
} from "./runner/runner-kit";
import { jobBusyLabel, useWorkerJob, WorkerJobStatus } from "./worker-job";
import { resumeSecurityJob } from "@/lib/workers/pdf-security-client";
import type { HtmlSourceState } from "./html-source-area";
import { useStagedHandoff } from "./use-staged-handoff";
import {
  HtmlRenderLayoutOptions,
  layoutForWorker,
} from "./html-render-layout-options";
import { WebpageCaptureGroup } from "./webpage-capture-options";
import {
  DEFAULT_WEBPAGE_CAPTURE_OPTIONS,
  webpageCaptureOptionsBag,
  type WebpageCaptureOptions,
} from "@/lib/jobs/webpage-capture-options";
import { EpubLayoutOptions } from "./epub-layout-options";
import { EpubFilePicker } from "./epub-file-picker";
import { EpubResultNote, epubResultSentence } from "./epub-result-note";
import { untaggedSentence } from "./untagged-note";
import {
  DEFAULT_EPUB_RENDER_OPTIONS,
  epubRenderOptionsBag,
  type EpubRenderOptions,
} from "@/lib/jobs/epub-render-options";
import {
  DEFAULT_HTML_RENDER_OPTIONS,
  HTML_START_VIEWPORT,
  HTML_PAGE_SIZES,
  htmlRenderOptionsBag,
  type HtmlPageSize,
  type HtmlRenderOptions,
} from "@/lib/jobs/html-render-options";
import { regionalChoice, useRegionalPaper } from "./use-regional-paper";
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

type Mode = "html" | "url" | "epub";

const modeOf = (slug: string): Mode =>
  slug === "webpage-to-pdf" ? "url" : slug === "epub-to-pdf" ? "epub" : "html";

export function HtmlRenderWorkerPanel({ tool }: { tool: Tool }) {
  const mode = modeOf(tool.slug);
  const Icon = mode === "url" ? Globe : mode === "epub" ? BookOpen : FileCode;
  // The ceiling the page computed on the server (`ToolRun.pick`): read
  // here until 2026-11-09 through `toolFileCeilingBytes`, which brought every
  // runner kind's ceiling and every worker engine's tool list into this
  // page's first load for one number.
  const ceilingBytes = usePickFacts(tool)?.ceilingBytes ?? null;

  return (
    <WorkerPanelShell
      tool={tool}
      engine={{
        label: mode === "epub" ? "E-book printing" : "Web page capture",
        icon: Icon,
      }}
      description={
        mode === "epub" ? (
          <>
            Chromium prints each chapter of your EPUB, in reading order, to one
            PDF on our isolated server, with the book&apos;s table of contents
            as bookmarks. Scripts in the book do not run, and nothing outside
            the book is fetched.
          </>
        ) : (
          <>
            Chromium renders{" "}
            {mode === "url"
              ? "the public URL"
              : "your HTML file or pasted code (or, when our server can open ZIP files, the page in your ZIP)"}{" "}
            to a real print PDF on our isolated server. It produces a PDF
            artifact or fails honestly — no screenshot placeholder and no
            browser-side fake.
          </>
        )
      }
      canRun={canRunHtmlRender}
      specRows={[
        {
          icon: Icon,
          label: "You add",
          value:
            mode === "url"
              ? "One or more public URLs"
              : mode === "epub"
                ? "One or more DRM-free EPUB files"
                : // Static, so hedged: whether ZIP is offered is the live
                  // status's to say, and the drop box below says it.
                  "One HTML file or pasted code; a ZIP when our server can open ZIP files",
        },
        { icon: Download, label: "You get", value: "PDF" },
        {
          icon: Timer,
          label: "Your files",
          value: `Input wiped after processing · output ${DEFAULT_RETENTION.outputTtlMinutes} min`,
        },
        // The per-file cap, only where there IS a file. This row stated
        // "100.0 MB/file" on `webpage-to-pdf` too — three rows under an
        // Input row then reading "One public URL", for a tool the API
        // refuses uploads for outright (`parseCreateUploadSessionRequest`
        // answers `unprocessable_entity` on any `files` for a url-input
        // tool). A per-file ceiling on a tool with no file input is not a
        // conservative claim, it is a meaningless one, and it was the only
        // size figure on that page.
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
      <HtmlRenderRunArea mode={mode} tool={tool} />
    </WorkerPanelShell>
  );
}

/**
 * Two or more books on EPUB to PDF: the worker batch (batch plan P3), its
 * own chunk, fetched only when they arrive. HTML to PDF stays one file at a
 * time; Webpage to PDF's list of addresses is `WebpageBatch` below.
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

/** A list that did not download says so in the list's own place. */
const ListNote = ({ children }: { children: ReactNode }) => <>{children}</>;

/**
 * Webpage to PDF's list of addresses (audit webpage-to-pdf#6), its own
 * chunk, fetched when a list is opened or pasted. The panel keeps the list's
 * text, so a failed download, or closing the list, loses none of it.
 */
const WebpageBatch = dynamic(
  lazyPart(
    () => import("./runner/batch/webpage-batch").then((m) => m.WebpageBatch),
    { frame: ListNote },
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

/** A line that starts a site of its own, not a long link's second half. */
const SITE_LINE =
  /^\s*(?!\S*\.(?:pdf|html?|php|aspx?|docx?|jpe?g|png)\s*$)[^\s:/?#.]+(?:\.[^\s:/?#.]+)*\.[a-z\u0080-\uffff][^\s:/?#.]+(?:[:/?#]\S*)?\s*$/i;

/**
 * A pasted LIST, not one long link broken over two lines: two addresses with
 * their schemes, two lines with no scheme at all, or a full address with
 * bare ones under it.
 */
const isList = (text: string) =>
  (text.match(/(?:^|[\s,;<"'(])https?:\/\//gi)?.length ?? 0) > 1 ||
  (!text.includes("://")
    ? /\S[^\S\n]*\n\s*\S/.test(text)
    : text.split("\n").some((line) => SITE_LINE.test(line)));

/**
 * HTML to PDF's input — a file, pasted code, or a ZIP of a page — in its own
 * chunk (`./html-source-area`): this panel also serves Webpage and EPUB to
 * PDF, whose pages load none of it. Server-rendered, so the drop box is in
 * the page's HTML as it was — and with NO `loading` option, deliberately:
 * with one, the prerendered page carried the placeholder in its shell and
 * the drop box in a deferred segment at the end of the document
 * (`<div hidden id="S:0">`, measured 2026-11-14), and the first-visit e2e
 * found no drop area on the first screen. Without it the box is inline, as
 * the outer panel loaders' content is.
 */
const HtmlSourceArea = dynamic(
  lazyPart(() =>
    import("./html-source-area").then(({ HtmlSourceArea }) => HtmlSourceArea),
  ),
);

/** An HTML file or pasted code: nothing to wait for, run as a file. */
const FILE_SOURCE: HtmlSourceState = { blocked: null };

const RENDER_LABEL = "Render PDF";
/** EPUB to PDF's button: a book is converted, not a page rendered. */
const CONVERT_LABEL = "Convert to PDF";

/** The button's label while the job runs, per mode. */
const BUSY: Record<Mode, { running: string }> = {
  html: { running: "Rendering PDF…" },
  url: { running: "Rendering PDF…" },
  epub: { running: "Converting to PDF…" },
};

function HtmlRenderRunArea({ mode, tool }: { mode: Mode; tool: Tool }) {
  const pickRefuse = usePickRefusal(tool);
  const RUN_LABEL = mode === "epub" ? CONVERT_LABEL : RENDER_LABEL;
  const { available, status } = useWorkerPanel();
  const [file, setFile] = useState<File | null>(null);
  const [batch, setBatch] = useState<File[] | null>(null);
  const [url, setUrl] = useState(WEBPAGE_ADDRESS_PREFIX);
  const urlId = useId();
  const [list, setList] = useState("");
  const [listOpen, setListOpen] = useState(false);
  // What the field held when the list last took it, or gave it: any other
  // address there was typed since, and joins the list as it opens again.
  const listed = useRef("");
  // The list closed: the field it gave way to has the reader's place.
  const listClosed = useRef(false);
  const job = useWorkerJob<HtmlRenderWorkerResult>({
    tool: tool.slug,
    resume: (id, controls) =>
      resumeSecurityJob(id, {
        ...controls,
        tool: tool.slug,
      }),
  });
  const { busy, outcome, setOutcome, run } = job;
  const untagged =
    outcome?.ok === true && untaggedSentence(outcome.job, mode === "url");
  const [source, setSource] = useState<HtmlSourceState>(FILE_SOURCE);
  const ceilingBytes = usePickFacts(tool)?.ceilingBytes ?? null;
  const onHtmlFile = useCallback(
    (next: File | null) => {
      setOutcome(null);
      setFile(next);
    },
    [setOutcome],
  );
  // A URL tool takes no file, so nothing can be carried to it: the hook
  // stays idle there (its capability is `none`).
  const staged = useStagedHandoff(tool.slug, RUN_LABEL, (files) => {
    setOutcome(null);
    // Two or more carried books open the batch, as a drop of them does
    // (batch plan P6). Only EPUB to PDF has one, so only it is carried
    // more than one file (`handoffCapabilityFor`); never while a job runs.
    if (mode === "epub" && files.length > 1 && !busy) setBatch(files);
    else setFile(files[0] ?? null);
  });

  // The layout the job API defaults to, except the paper: it starts on the
  // browser region's (A4, or Letter in a Letter country) until Page size is
  // changed, and "As the page sets it" stays one choice away (audit backlog
  // #5). `pageSize: null` = not chosen yet.
  const regional = useRegionalPaper();
  const [chosenLayout, setLayout] = useState<
    Omit<HtmlRenderOptions, "pageSize"> & { pageSize: HtmlPageSize | null }
  >({
    ...DEFAULT_HTML_RENDER_OPTIONS,
    // Webpage to PDF starts on Desktop (audit webpage-to-pdf#5): sent in
    // the bag, since it differs from the job API's default.
    viewport: HTML_START_VIEWPORT[mode === "url" ? "site" : "file"],
    pageSize: null,
  });
  // The large margin and the wait (audit html-to-pdf#6): offered, and sent,
  // only while the live worker proves `htmlPrintWait`.
  const waitOffered = mode !== "epub" && status?.htmlPrintWait === true;
  const layout = useMemo<HtmlRenderOptions>(
    () =>
      layoutForWorker(
        {
          ...chosenLayout,
          pageSize:
            chosenLayout.pageSize ?? regionalChoice(HTML_PAGE_SIZES, regional),
        },
        waitOffered,
      ),
    [chosenLayout, regional, waitOffered],
  );
  const [bookLayout, setBookLayout] = useState<EpubRenderOptions>(
    DEFAULT_EPUB_RENDER_OPTIONS,
  );
  const [capture, setCapture] = useState<WebpageCaptureOptions>(
    DEFAULT_WEBPAGE_CAPTURE_OPTIONS,
  );

  // "Hide common ads" (audit wave 2 webpage-to-pdf#1): offered, and sent,
  // only while the live worker proves `htmlAdBlock`; an older image would
  // ignore the key and print every ad under a ticked box.
  const adsOffered = mode === "url" && status?.htmlAdBlock === true;
  const address = normalizeWebpageAddress(url);
  // What every address of a run is sent with, one or ten.
  const webpageBag = useMemo(
    () => ({
      ...htmlRenderOptionsBag(layout),
      ...webpageCaptureOptionsBag({
        ...capture,
        hideAds: adsOffered && capture.hideAds,
      }),
    }),
    [layout, capture, adsOffered],
  );
  const runAddress = useCallback(
    (one: string, controls: Parameters<typeof runWorkerWebpageToPdf>[1]) =>
      runWorkerWebpageToPdf(one, controls, webpageBag),
    [webpageBag],
  );
  const start = useCallback(async () => {
    if (!available) return;
    // Only what differs from the defaults travels, so an untouched layout
    // sends the request these tools always sent.
    const bag =
      mode === "epub"
        ? epubRenderOptionsBag(bookLayout)
        : htmlRenderOptionsBag(layout);
    await run(async (controls) => {
      if (mode === "url")
        return runWorkerWebpageToPdf(address, controls, webpageBag);
      if (!file)
        return {
          ok: false as const,
          message:
            mode === "epub"
              ? "Choose an EPUB file first."
              : "Choose an HTML file first.",
        };
      const input = {
        filename: file.name,
        bytes: new Uint8Array(await file.arrayBuffer()),
        layout: bag,
      };
      if (mode === "epub") return runWorkerEpubToPdf(input, controls);
      // A ZIP runs its own way (the page to print travels with the job).
      return source.run
        ? source.run(input, controls)
        : runWorkerHtmlToPdf(input, controls);
    });
  }, [
    file,
    mode,
    address,
    run,
    available,
    layout,
    bookLayout,
    webpageBag,
    source,
  ]);

  // The address is checked HERE, in words, before any job exists: a length
  // check used to let `https://https://…` and bare `example.com` through to
  // the API's developer message (audit #33, 2026-11-06).
  const addressProblem = mode === "url" ? webpageAddressProblem(address) : null;
  // Why Run waits, in words: the address, or (HTML to PDF) the source — a
  // ZIP still being read, or one whose page is not chosen yet.
  const runReason =
    mode === "url"
      ? addressProblem
      : mode === "html" && file
        ? source.blocked
        : null;
  const missing =
    mode === "url" ? addressProblem !== null : !file || runReason !== null;
  const detail =
    status?.daemon.detail ?? "Our secure server is not drainable here.";

  const bookOptions = (
    <EpubLayoutOptions
      value={bookLayout}
      disabled={busy}
      onChange={(next) => {
        setBookLayout(next);
        setOutcome(null);
      }}
    />
  );
  if (batch && mode === "epub")
    return (
      <div className="flex flex-col gap-4">
        {staged}
        <WorkerBatch
          tool={tool}
          files={batch}
          onReset={() => setBatch(null)}
          onSingle={(one) => {
            setBatch(null);
            setFile(one);
          }}
          run={(input, controls) =>
            runWorkerEpubToPdf(
              { ...input, layout: epubRenderOptionsBag(bookLayout) },
              controls,
            )
          }
          settings={bookOptions}
          // Each finished book says what its card would (the FAQ points at
          // this note for a batch too: wave 3 review).
          rowNote={(result) => epubResultSentence(result.job) ?? undefined}
        />
      </div>
    );

  const pageOptions = mode !== "epub" && (
    <HtmlRenderLayoutOptions
      value={layout}
      waitOffered={waitOffered}
      disabled={busy}
      onChange={(next) => {
        // A change of another field keeps the paper unchosen, so it
        // still follows the region; a change of Page size records it.
        setLayout({
          ...next,
          pageSize:
            next.pageSize === layout.pageSize
              ? chosenLayout.pageSize
              : next.pageSize,
        });
        setOutcome(null);
      }}
    />
  );
  const captureOptions = mode === "url" && (
    <WebpageCaptureGroup
      value={capture}
      hidden={adsOffered ? [] : ["hideAds"]}
      disabled={busy}
      onChange={(next) => {
        setCapture(next);
        setOutcome(null);
      }}
    />
  );
  if (listOpen)
    return (
      <WebpageBatch
        text={list}
        onText={setList}
        onAddress={(first) => {
          listed.current = first;
          setUrl(first);
        }}
        onClose={() => {
          listClosed.current = true;
          setListOpen(false);
        }}
        run={runAddress}
        settings={
          <>
            {pageOptions}
            {captureOptions}
          </>
        }
      />
    );
  const openList = (text: string) => {
    setList(text);
    listed.current = url.trim();
    setOutcome(null);
    setListOpen(true);
  };

  return (
    <div className="flex flex-col gap-4">
      {staged}
      {mode === "url" ? (
        // Named by a visible label: the placeholder used to be the field's
        // only name, and it vanishes on the first keystroke. A form, so
        // paste-then-Enter (a phone's Go key) starts the render; noValidate,
        // because the address is checked in words below, not by a bubble.
        <form
          noValidate
          className="flex flex-col gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy && available && !missing) void start();
          }}
        >
          <label htmlFor={urlId} className="text-fg text-xs font-medium">
            Web address
          </label>
          <input
            id={urlId}
            ref={(field) => {
              if (field && listClosed.current) {
                listClosed.current = false;
                field.focus();
              }
            }}
            type="url"
            inputMode="url"
            enterKeyHint="go"
            autoComplete="url"
            autoCapitalize="none"
            spellCheck={false}
            value={url}
            onChange={(event) => {
              // A link pasted after the prefix loses the doubled scheme at
              // once, in the field the user is looking at.
              setUrl(collapseRepeatedScheme(event.target.value));
              setOutcome(null);
            }}
            onPaste={(event) => {
              // The field would run a pasted list together into one address.
              const pasted = event.clipboardData.getData("text");
              if (busy || !isList(pasted)) return;
              event.preventDefault();
              openList(pasted);
            }}
            className="border-line text-fg placeholder:text-muted focus:border-accent/40 focus:ring-accent/50 bg-panel rounded-ctl w-full border px-3.5 py-2.5 text-sm transition outline-none focus:ring-2"
            placeholder="https://example.com"
          />
          <button
            type="button"
            aria-disabled={busy || undefined}
            onClick={() => {
              if (busy) return;
              const typed = url.trim();
              openList(
                [
                  list,
                  typed === WEBPAGE_ADDRESS_PREFIX || typed === listed.current
                    ? ""
                    : typed,
                ]
                  .filter((part) => part.trim() !== "")
                  .join("\n"),
              );
            }}
            className={`${TEXT_BUTTON} self-start text-xs`}
          >
            Add several addresses
          </button>
        </form>
      ) : mode === "epub" ? (
        <EpubFilePicker
          tool={tool}
          file={file}
          busy={busy}
          onFile={(next) => {
            setOutcome(null);
            setFile(next);
          }}
          onMany={setBatch}
        />
      ) : (
        <HtmlSourceArea
          tool={tool}
          file={file}
          busy={busy}
          zipOffered={status?.htmlZip === true}
          ceilingBytes={ceilingBytes}
          refuse={pickRefuse}
          onFile={onHtmlFile}
          onState={setSource}
        />
      )}

      {mode === "epub" ? bookOptions : pageOptions}
      {captureOptions}

      <WorkerGate
        reserve={STATUS_SLOT}
        job={job}
        bytes={mode === "url" ? undefined : file?.size}
        run={(ready) => (
          <RunReason after reason={ready ? runReason : null}>
            {(describedBy) => (
              <WorkerRunButton
                onClick={start}
                busy={busy}
                describedBy={describedBy}
                disabled={!ready || missing}
                busyLabel={jobBusyLabel(job.phase, BUSY[mode].running)}
                icon={mode === "epub" ? BookOpen : FileCode}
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
            {mode === "url"
              ? `Pressing ${RUN_LABEL} starts a private secure-server job. Only public http(s) URLs are accepted; private/localhost targets are rejected.`
              : mode === "epub"
                ? `Your EPUB uploads to a private secure-server job only when you press ${RUN_LABEL}. It is stored only for the short server lifecycle and wiped after processing. While it prints, nothing outside the book is fetched.`
                : status?.htmlZip === true
                  ? // A ZIP is offered: its own files ARE uploaded and served,
                    // so the one-file advice is for an HTML file only (hostile
                    // review round 3, 2026-11-14: it was shown for a picked
                    // ZIP, under the ZIP's own note to add files to it).
                    `Your HTML file or ZIP uploads to a private secure-server job only when you press ${RUN_LABEL}. It is stored only for the short server lifecycle and wiped after processing. An HTML file or pasted code is uploaded on its own, so embed its images and stylesheets or link them with full https:// addresses; a ZIP's files go with it and are served at their paths.`
                  : `Your HTML uploads to a private secure-server job only when you press ${RUN_LABEL}. It is stored only for the short server lifecycle and wiped after processing. Only the file itself is uploaded, so embed its images and stylesheets or link them with full https:// addresses.`}
          </p>
        }
        off={
          <>
            <p className="text-muted text-sm leading-relaxed">{detail}</p>
            <p className="text-muted text-xs leading-relaxed">
              {RUN_LABEL} stays off until our server is ready, so {tool.name}{" "}
              never pretends to process input it cannot actually render.
            </p>
          </>
        }
      />
      {outcome?.ok === true && (
        <ResultCard
          announce="Your PDF is ready."
          output={workerOutput(outcome.output, outcome.artifact)}
          inputBytes={mode === "url" ? undefined : file?.size}
        >
          <p className="text-ok text-sm">Your PDF is ready.</p>
          {mode === "epub" && <EpubResultNote job={outcome.job} />}
          {untagged && (
            <p role="status" className="text-muted text-sm leading-relaxed">
              {untagged}
            </p>
          )}
          <DownloadCta
            onClick={() =>
              downloadBytes(outcome.output, outcome.artifact.filename)
            }
          >
            Download {outcome.artifact.filename}
          </DownloadCta>
        </ResultCard>
      )}
    </div>
  );
}

export default HtmlRenderWorkerPanel;
