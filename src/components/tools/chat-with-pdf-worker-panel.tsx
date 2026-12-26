"use client";

import { usePickRefusal } from "@/components/tools/use-pick";
import dynamic from "next/dynamic";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  Download,
  MessageSquare,
  ShieldCheck,
  Sparkles,
  Timer,
} from "lucide-react";
import { DEFAULT_RETENTION, JOB_LIMITS } from "@/lib/jobs/types";
import { MAX_QUESTION_CHARS } from "@/lib/jobs/chat-with-pdf";
import { citedPageIndex } from "@/lib/jobs/chat-citations";
import { aiReadLimitFor } from "@/lib/jobs/ai-read-limit";
import {
  CHAT_RETRIEVAL_ANCHOR_SHARE,
  chatRetrievalPanelLine,
} from "@/lib/pdf/chat-retrieval-anchor";
import {
  aiDailyAllowanceNote,
  aiToolUnavailableDetail,
} from "@/lib/workers/ai-tool-availability";
import {
  canRunChatWithPdf,
  measureChatDocument,
  runWorkerChatWithPdf,
  type ChatDocumentMeasurement,
  chatWithPdfDeps,
  type ChatWithPdfWorkerResult,
} from "@/lib/workers/chat-with-pdf-client";
import { extractPdfText } from "@/lib/pdf/text";
import {
  buildChatContext,
  readAnswerFromPackage,
  type ChatExchange,
} from "@/lib/workers/chat-with-pdf-conversation";
import { downloadBytes } from "@/lib/pdf/browser";
import type { Tool } from "@/lib/tools/types";
import type { PickRefusal } from "@/lib/uploads/pick-check";
import { formatBytes } from "@/lib/utils";
import { Dropzone, WorkerRunButton } from "./runner/runner-kit";
import { ChosenFileTarget } from "./chosen-file-target";
import { jobBusyLabel, useWorkerJob, WorkerJobStatus } from "./worker-job";
import { resumeSecurityJob } from "@/lib/workers/pdf-security-client";
import { TruncationNotice } from "./truncation-notice";
import { PlainCitedAnswer } from "./citation-buttons";
import { CHAT_STARTER_QUESTIONS } from "./chat-starter-questions";
import type { Job } from "@/lib/jobs/types";
import { useStagedHandoff } from "./use-staged-handoff";
import {
  useWorkerPanel,
  WorkerGate,
  WorkerPanelShell,
} from "./worker-panel-shell";
import { lazyPart } from "./lazy-part";
import { NOTE_DIALOG } from "./lazy-part-dialog";

type AiResultViews = typeof import("./ai-result-views");

/**
 * The page a citation opens (audit #30, 2026-11-15): Delete Pages' own zoom
 * dialog, without its selection toggle. Loaded on the first press, as the
 * page boards load it (runner/page-zoom-lazy.tsx). Its own loader rather than
 * that module's: this panel can be in its page's first load, and it needs no
 * tile button.
 */
const PageZoomDialog = dynamic(
  lazyPart(
    () =>
      import("./runner/page-zoom-dialog").then(
        ({ PageZoomDialog }) => PageZoomDialog,
      ),
    NOTE_DIALOG,
  ),
  { ssr: false },
);

/**
 * One press to Summarize PDF; its own chunk, fetched with a chosen file. An
 * extra: if it does not arrive the chat works as before, so nothing is said.
 */
const ChatSummarizeHandoff = dynamic(
  lazyPart(
    () =>
      import("./chat-summarize-handoff").then((m) => m.ChatSummarizeHandoff),
    () => null,
  ),
  { loading: () => null },
);

/**
 * The status slot's reserved height (see `WorkerStatusSlot` and
 * `WorkerGate`): the tallest state it shows — checking, a failed check,
 * not enabled, ready — at the narrowest width of each breakpoint.
 *
 * Refitted 2026-10-21 (WP-10), when the slot came to hold Run, the docket
 * and what the check said, the drop zone having moved out of it: the
 * tallest state, the larger of Windows and Linux (CI's SLOT_NATURAL lines
 * on 507b6383), is 687.5px at 360, 517px at 640, 574px at 1024;
 * x1.035, to the half rem, then up to a value another panel's slot already
 * uses, so the thirteen share a handful of classes. A first fit from
 * Windows alone (x1.06) left PowerPoint to PDF and PDF to PowerPoint
 * short on Linux at 360. The check: `e2e/tool-layout.mobile.spec.ts`.
 *
 * Refitted 2026-10-23, when the stage list stopped being drawn before a
 * job (one "What happens to your file" press stands in for it): the
 * tallest state is now not-enabled, off 621.8/660.8px at 360 (Windows/Linux;
 * Linux from CI's SLOT_NATURAL lines on 0504da27, a state this change
 * did not touch), x1.035 to the half rem, then up to a value another
 * panel already uses.
 *
 * Refitted 2026-10-24, when the not-enabled box became one sentence,
 * Why?, Try again and Notify me (the reason one press away): the
 * tallest state, Windows / Linux (CI's SLOT_NATURAL lines on
 * 28af68e1), is 439.5/439.5px at 360-390, 303/303px at 640,
 * 342/342px at 1024; the larger x1.035, to the half rem.
 *
 * NOT refitted for the page-selection line (audit #30, slice 3): that
 * line is drawn only when the observed worker proves `chatRetrieval`, so
 * while no image does, growing this reserve would grow every reader's
 * slot for a line none of them sees. The line's own reserve is
 * {@link RETRIEVAL_SLOT_STYLE}, applied only with the line.
 */
const STATUS_SLOT = "min-h-[28.5rem] sm:min-h-[20rem] lg:min-h-[22.5rem]";

/**
 * The slot's reserve while the page-selection line is drawn (an OBSERVED
 * `chatRetrieval: true`), and only then. Measured 2026-11-16 with the line
 * on, the ready state is the tallest: 506px at 360, 350px at 640, 369.5px
 * at 1024 (Windows; CI's SLOT_NATURAL "chat-with-pdf+chatRetrieval" lines
 * are the Linux column to re-read); x1.035, to the half rem: 33rem below
 * 640px, 23rem from 640px, 25rem from 1024px, the same breakpoints as
 * {@link STATUS_SLOT}. The 1024 tier was 24rem until CI's Linux runner
 * measured 389px there (run 43791629897: the line wraps once more under its
 * fonts), which 384px could not hold; 25rem = 400px does, with the 1%
 * headroom the check asks for.
 *
 * An inline style, not utility classes: the shared stylesheet is at its
 * size ceiling, and a new arbitrary min-height per breakpoint would add
 * rules every page downloads for a line no image yet draws. An inline
 * style cannot hold a media query, so the breakpoints are a step function
 * of the viewport width: `(640px - 100vw) * 9999` is hugely positive below
 * 640px and zero or negative from it (likewise 1023px for 1024px), so each
 * `min`/`max` pair selects one tier. Viewport units and media queries
 * measure the same width (scrollbar included). Inline wins over the
 * reserve's classes, so it replaces them while drawn. The check is the
 * chatRetrieval case in `e2e/tool-layout.mobile.spec.ts`.
 */
const RETRIEVAL_SLOT_STYLE: CSSProperties = {
  minHeight:
    "max(min(25rem, max(23rem, (100vw - 1023px) * 9999)), min(33rem, (640px - 100vw) * 9999))",
};

/**
 * Shown under every answer. The only safeguard against a wrong answer is an
 * instruction in the prompt; nothing checks the answer against the text, so
 * the chat bubble — the one surface everyone reads — must not read as a
 * guarantee. Exported for its test.
 */
export const AI_ANSWER_CAVEAT =
  "AI-generated. Check it against your PDF before relying on it.";

/** The job driver. A prop, not a module mock, so a test can stub it without
 * leaving this panel cached against a stub for the next test file (see
 * src/tests/mock-isolation.test.ts). The page never passes it; the default
 * calls through `chatWithPdfDeps`, the client module's own swappable seam. */
type RunChat = typeof runWorkerChatWithPdf;
const runThroughDeps: RunChat = (input, options) =>
  chatWithPdfDeps.run(input, options);

/** How the panel counts a document before a question is sent; a prop for the
 * same reason as `runChat`. The page never passes it. */
type MeasureChat = (bytes: Uint8Array) => Promise<ChatDocumentMeasurement>;
const measureWithPdfText: MeasureChat = (bytes) =>
  measureChatDocument(bytes, extractPdfText);

/** Picks up a job the tab stopped waiting for; a prop for the same reason as
 * `runChat`, for tests only. The page never passes it, and with none the
 * panel calls `resumeSecurityJob` BY NAME — not through a defaulted prop, so
 * run-outcome-coverage's call walk still sees the reporter it reaches. */
type ResumeChat = typeof resumeSecurityJob;

export function ChatWithPdfWorkerPanel({
  tool,
  runChat = runThroughDeps,
  measureChat = measureWithPdfText,
  resumeChat,
}: {
  tool: Tool;
  runChat?: RunChat;
  measureChat?: MeasureChat;
  resumeChat?: ResumeChat;
}) {
  const pickRefuse = usePickRefusal(tool);
  return (
    <WorkerPanelShell
      tool={tool}
      tone="accent"
      engine={{ label: "AI chat", icon: Sparkles }}
      description={
        <>
          Our server extracts your PDF&apos;s selectable text and asks a
          configured AI model to answer your question using only that text —
          with inline page citations when the document has page-level text —
          then returns an answer package (the model&apos;s answer, a plain-text
          copy, and a manifest recording the model and scope). With no AI model
          configured, a scanned PDF with no selectable text, or an empty model
          reply, the job fails instead of guessing. The model is instructed to
          use only the document&apos;s text, but AI answers can still be wrong,
          so check important answers against your PDF.
        </>
      }
      canRun={canRunChatWithPdf}
      specRows={[
        {
          icon: Download,
          label: "You get",
          value: "ZIP · answer.md + answer.txt + manifest",
        },
        {
          icon: Timer,
          label: "Your files",
          value: `Input wiped after processing · output ${DEFAULT_RETENTION.outputTtlMinutes} min`,
        },
        {
          icon: ShieldCheck,
          label: "Largest file",
          value: `${formatBytes(JOB_LIMITS.maxFileBytes)}/file · up to ${aiReadLimitFor(tool.slug).toLocaleString("en-US")} characters per question, conversation included`,
        },
      ]}
    >
      <ChatBuilder
        tool={tool}
        refuse={pickRefuse}
        runChat={runChat}
        measureChat={measureChat}
        resumeChat={resumeChat}
      />
    </WorkerPanelShell>
  );
}

/**
 * The outcome of a run that ended before anything was sent because the file
 * was swapped. Never shown: the caller clears any outcome for a file that is
 * no longer on screen.
 */
const NOT_SENT = {
  ok: false as const,
  message: "The document changed before the question was sent.",
};

/** Shown instead of uploading a PDF the browser found no text in. */
const NO_TEXT_MESSAGE =
  "This PDF has no selectable text to ask about. It may be a scan or an image-only PDF — run OCR PDF first, then chat with the result. Nothing was uploaded, and nothing was charged to the daily AI allowance.";

/** One answered question, kept so the conversation can be shown and carried forward. */
interface TranscriptEntry {
  id: number;
  question: string;
  /**
   * The model's answer, read back out of the returned package. `null` when it could not
   * be recovered — the package still downloads, but that turn is NOT carried into the
   * next question rather than sending a guess at what the model said.
   */
  answer: string | null;
  filename: string;
  output: Uint8Array;
  /**
   * The completed job for THIS question. Kept per entry, not per panel: each
   * question is its own job, and the window a given answer was produced from is
   * a fact about that answer.
   */
  job: Job;
  /**
   * The file token (`fileToken`) of the document this answer was asked about,
   * or null for an answer picked up with Keep waiting. A citation opens a
   * page only when this equals the held document's token: the panel holds ONE
   * document, and an entry that cannot prove it is about that document keeps
   * its markers as text (review finding, 2026-11-15: a resumed answer about
   * file A, landing after a swap to B, opened B's page 2). Null rather than
   * the token at resume time: after a reload the question was asked of a file
   * this tab never held, and "same token" cannot tell the two cases apart.
   */
  docToken: number | null;
}

function ChatBuilder({
  tool,
  refuse,
  runChat,
  measureChat,
  resumeChat,
}: {
  tool: Tool;
  refuse: PickRefusal;
  runChat: RunChat;
  measureChat: MeasureChat;
  resumeChat: ResumeChat | undefined;
}) {
  const { available, status } = useWorkerPanel();
  const [file, setFile] = useState<File | null>(null);
  const [question, setQuestion] = useState("");
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([]);
  /** The question the job in flight (or left running) is answering. */
  const asking = useRef<string | null>(null);
  // The conversation belongs to one document; swapping the file must not let turns
  // about the old PDF be sent as context for the new one.
  /**
   * Identifies which document the in-flight request belongs to.
   *
   * A job takes seconds to minutes, and nothing stops the user swapping the PDF while
   * one is running — the uploader and the Remove button both stay live. Without this,
   * a result that lands after a swap appends the OLD document's exchange to the
   * just-cleared transcript, and the next follow-up sends it as context for the NEW
   * PDF: the model is asked about one document while being shown another, and the
   * panel displays it as if it belonged to the file on screen.
   */
  const fileToken = useRef(0);
  /**
   * The document the answers on screen are about, as this browser holds it:
   * what a citation opens. Set only when the file was COUNTED (its physical
   * page count is what `[p.N]` numbers) and still on screen; cleared with the
   * file. ONE array per file token, kept from its first question — the page
   * preview re-renders whenever its bytes change identity, so a fresh array
   * per question (or per render) would redraw, or never settle. Never set by
   * a resumed job: the file does not survive a reload, so a resumed answer's
   * citations stay text.
   */
  const [doc, setDoc] = useState<{
    token: number;
    bytes: Uint8Array;
    pageCount: number;
  } | null>(null);
  /** The 0-based page the citation dialog shows, or null when it is shut. */
  const [zoom, setZoom] = useState<number | null>(null);

  /**
   * Add a resumed job's answer to the transcript — unless the file was
   * swapped since the resume began (`startedFor`), exactly as `start` drops a
   * live answer: it would join, and travel as context for, another file's
   * conversation.
   */
  const record = useCallback(
    async (
      result: ChatWithPdfWorkerResult,
      asked: string,
      startedFor: number,
    ) => {
      if (!result.ok || fileToken.current !== startedFor) return;
      const answer = await readAnswerFromPackage(result.output, asked);
      if (fileToken.current !== startedFor) return;
      setTranscript((prev) => [
        ...prev,
        {
          id: prev.length,
          question: asked,
          answer,
          filename: result.artifact.filename,
          output: result.output,
          job: result.job,
          docToken: null,
        },
      ]);
    },
    [],
  );

  const job = useWorkerJob<ChatWithPdfWorkerResult>({
    tool: "chat-with-pdf",
    // Picking up an answer the browser stopped waiting for. After a reload
    // the question is no longer on screen, and the transcript says so rather
    // than inventing it.
    resume: async (id, controls) => {
      const startedFor = fileToken.current;
      const options = { ...controls, tool: "chat-with-pdf" as const };
      const result = resumeChat
        ? await resumeChat(id, options)
        : await resumeSecurityJob(id, options);
      await record(
        result,
        asking.current ?? "Your earlier question",
        startedFor,
      );
      if (result.ok && fileToken.current === startedFor) setQuestion("");
      return result;
    },
  });
  const { busy, setOutcome, run } = job;

  /**
   * Copy answer, Copy conversation and the Markdown download, the box that
   * caps a long answer, and the answer drawn formatted with its page buttons:
   * the AI result views chunk, fetched as a question
   * is asked (or an answer is picked up) and never with the page. A failed
   * fetch is tried again the next time either happens.
   */
  const [views, setViews] = useState<AiResultViews | null>(null);
  useEffect(() => {
    if (views !== null || (!busy && transcript.length === 0)) return;
    let live = true;
    void import("./ai-result-views").then(
      (loaded) => {
        if (live) setViews(() => loaded);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [views, busy, transcript.length]);

  const requestReady = question.trim().length > 0;
  const canRun = file != null && !busy && requestReady;

  // Only exchanges whose answer was actually recovered can become prior turns.
  const carryable = useMemo<ChatExchange[]>(
    () =>
      transcript
        .filter((entry) => entry.answer !== null)
        .map((entry) => ({
          question: entry.question,
          answer: entry.answer as string,
        })),
    [transcript],
  );
  // Recomputed rather than stored so what the panel SAYS it will send and what it
  // actually sends come from one call, not two that can drift apart. Sized around
  // the question being typed, which travels in the same byte-capped `options`.
  const context = useMemo(
    () => buildChatContext(carryable, question),
    [carryable, question],
  );

  /**
   * The document's measurement, ONCE per file — keyed by the same token, so a
   * swapped PDF is measured afresh and a follow-up does not re-parse it. A
   * promise rather than a value, so two quick questions share one parse.
   */
  const measurement = useRef<{
    token: number;
    result: Promise<ChatDocumentMeasurement>;
  } | null>(null);

  const chooseFile = useCallback(
    (next: File | null) => {
      fileToken.current += 1;
      setFile(next);
      setTranscript([]);
      setDoc(null);
      setZoom(null);
      setOutcome(null);
    },
    [setOutcome],
  );
  /**
   * Show a cited page. The dialog's chunk starts loading when it renders, and
   * the renderer starts HERE, beside it, rather than after the dialog has
   * loaded and asked for it — two round trips in parallel, not in a row.
   */
  const openCitation = useCallback((page: number) => {
    void import("@/lib/pdf/render").catch(() => {});
    setZoom(citedPageIndex(page));
  }, []);

  const staged = useStagedHandoff(tool.slug, "Ask the PDF", (files) =>
    chooseFile(files[0] ?? null),
  );

  const start = useCallback(async () => {
    if (!file || !requestReady || !available) return;
    const asked = question.trim();
    const startedFor = fileToken.current;
    asking.current = asked;
    const outcome = await run(async (controls) => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      // MEASURED BEFORE ANYTHING IS SPENT, and declared with the job. Without
      // the count every question reserved a whole call's worth — a third of
      // the day for a question about one page.
      if (measurement.current?.token !== startedFor) {
        measurement.current = {
          token: startedFor,
          result: measureChat(bytes),
        };
      }
      const measured = await measurement.current.result;
      // Nothing has been sent yet. A file swapped during the measurement ends
      // the run here; the outcome is cleared below, as any other outcome for a
      // file no longer on screen is.
      if (fileToken.current !== startedFor) return NOT_SENT;
      if (measured.kind === "no-text")
        return { ok: false as const, message: NO_TEXT_MESSAGE };
      if (measured.kind === "counted") {
        const { pageCount } = measured.count;
        setDoc((prev) =>
          prev?.token === startedFor
            ? prev
            : { token: startedFor, bytes, pageCount },
        );
      }
      const result = await runChat(
        {
          filename: file.name,
          bytes,
          question: asked,
          ...(context.turns.length > 0 ? { context: context.turns } : {}),
          // Only the DOCUMENT is declared: the route measures the question and
          // the carried turns off the job's options and charges them itself.
          documentCharacters:
            measured.kind === "counted" ? measured.count.characters : null,
        },
        controls,
      );
      // The document changed while this was running: the answer is about a
      // file the user has already replaced, so it belongs to no transcript on
      // screen. Drop it rather than showing it under the wrong PDF.
      if (fileToken.current !== startedFor) return result;
      // Re-checked after the await: reading the package is itself asynchronous.
      if (result.ok) {
        const answer = await readAnswerFromPackage(result.output, asked);
        if (fileToken.current === startedFor) {
          setTranscript((prev) => [
            ...prev,
            {
              id: prev.length,
              question: asked,
              answer,
              filename: result.artifact.filename,
              output: result.output,
              job: result.job,
              docToken: startedFor,
            },
          ]);
          setQuestion("");
        }
      }
      return result;
    });
    // Whatever came back for a file that is no longer on screen — an answer
    // or an error — is not about the document the user is looking at.
    if (outcome && fileToken.current !== startedFor) setOutcome(null);
  }, [
    file,
    question,
    requestReady,
    context,
    run,
    setOutcome,
    runChat,
    measureChat,
    available,
  ]);

  return (
    <div className="flex flex-col gap-4">
      {staged}
      {file ? (
        <ChosenFileTarget
          file={file}
          accept="application/pdf,.pdf"
          busy={busy}
          refuse={refuse}
          onReplace={(files) => {
            chooseFile(files[0] ?? null);
          }}
        >
          <div className="border-line bg-wash text-fg rounded-ctl flex flex-wrap items-center justify-between gap-2 border px-3 py-2 text-sm">
            <span className="truncate">{file.name}</span>
            <button
              type="button"
              onClick={() => chooseFile(null)}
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
          onFiles={(files) => chooseFile(files[0] ?? null)}
          accept="application/pdf,.pdf"
          multiple={false}
          compact
          title="Add your PDF, or"
          hint="PDF with selectable text to ask about"
        />
      )}
      {/* Beside the chip, never in it: the chip draws its children again when
          its drop target arrives, and a press on the first copy is lost. */}
      {file && <ChatSummarizeHandoff file={file} busy={busy} />}

      {/* Always mounted. Gating this on `transcript.length > 0` inserted the live
          region and its first answer in the same commit to the DOM, and a region
          that arrives already containing its text is not a change — nothing is
          spoken. The empty list costs nothing and is what makes the log work. */}
      <Transcript
        entries={transcript}
        doc={doc}
        onOpen={openCitation}
        views={views}
      />
      {views !== null && transcript.length > 0 && (
        <views.ConversationActions
          entries={transcript.map((entry) => ({
            question: entry.question,
            answer: entry.answer,
            filename: entry.filename,
            pageCount:
              doc !== null && entry.docToken === doc.token
                ? doc.pageCount
                : null,
          }))}
        />
      )}
      {zoom !== null && doc && (
        <PageZoomDialog
          bytes={doc.bytes}
          pageCount={doc.pageCount}
          index={zoom}
          onIndex={setZoom}
          onClose={() => setZoom(null)}
        />
      )}

      <label className="text-muted flex flex-col gap-1 text-xs">
        {transcript.length > 0 ? "Ask a follow-up" : "Your question"}
        <textarea
          value={question}
          onChange={(e) =>
            setQuestion(e.target.value.slice(0, MAX_QUESTION_CHARS))
          }
          maxLength={MAX_QUESTION_CHARS}
          rows={3}
          placeholder={
            transcript.length > 0
              ? "e.g. And what is the payment method?"
              : "e.g. What is the total amount due, and when is it due?"
          }
          className="border-line bg-wash text-fg placeholder:text-muted focus:border-accent/40 rounded-ctl border px-3 py-2 text-sm outline-none"
        />
      </label>

      {/* Before the first question only. A click fills the box and nothing
          else: the question is sent when the reader presses Ask, exactly as a
          typed one (chat-starter-questions.ts). */}
      {transcript.length === 0 && (
        <div
          role="group"
          aria-label="Example questions"
          className="flex flex-wrap gap-2"
        >
          {CHAT_STARTER_QUESTIONS.map((starter) => (
            <button
              key={starter}
              type="button"
              onClick={() => setQuestion(starter)}
              className="border-line text-muted hover:text-fg rounded-ctl inline-flex items-center gap-1.5 border px-2.5 py-1.5 text-xs"
            >
              {starter}
            </button>
          ))}
        </div>
      )}

      {transcript.length > 0 && (
        <ContextNote
          context={context}
          unreadable={transcript.length - carryable.length}
          fileBytes={file?.size}
        />
      )}

      <WorkerGate
        reserve={STATUS_SLOT}
        {...(status?.chatRetrieval === true
          ? { reserveStyle: RETRIEVAL_SLOT_STYLE }
          : {})}
        job={job}
        bytes={file?.size}
        run={(ready) => (
          <WorkerRunButton
            onClick={start}
            busy={busy}
            // `canRun` already folds in `!busy`; both go through one blocked branch.
            disabled={!ready || !canRun}
            busyLabel={jobBusyLabel(job.phase, "Answering…")}
            icon={MessageSquare}
          >
            {transcript.length > 0 ? "Send follow-up" : "Ask the PDF"}
          </WorkerRunButton>
        )}
        jobStatus={<WorkerJobStatus job={job} />}
        note={
          <div className="flex flex-col gap-2">
            <p className="text-accent flex items-start gap-1.5 text-xs leading-relaxed">
              <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              Your PDF uploads to a private secure-server job only when you ask.
              Our server sends only the PDF&apos;s selectable text to a
              configured AI model — it does not read scanned images (run OCR
              first) — and the model is told to answer only from that text. AI
              answers can still be wrong.
            </p>
            {/* Said only when the panel can run, inside the reserved slot:
                above it, it pushed the whole slot down as the status
                answered (Chat with PDF read CLS 0.0241 at 390, 2026-10-10). */}
            <p className="text-muted text-xs leading-relaxed">
              {aiDailyAllowanceNote(tool.slug)}
            </p>
            {/* How a longer file's pages are chosen is a claim about ONE
                image's algorithm, so it is said only when the observed
                worker proves it (`chatRetrieval`, brief step 6): absent,
                false or unobserved says nothing. Inside the reserved slot
                for the same reason as the note above: the status answers
                after first paint, and a line above the slot would push it
                down when it did. */}
            {status?.chatRetrieval === true && (
              <p className="text-muted text-xs leading-relaxed">
                {chatRetrievalPanelLine(CHAT_RETRIEVAL_ANCHOR_SHARE)}
              </p>
            )}
          </div>
        }
        off={
          <>
            <p className="text-muted text-sm leading-relaxed">
              {aiToolUnavailableDetail(status)}
            </p>
            <p className="text-muted text-xs leading-relaxed">
              Asking stays off until our server is ready, so {tool.name} never
              pretends to answer from a document it cannot actually read.
            </p>
          </>
        }
      />
    </div>
  );
}

/** The conversation so far: each question, the model's real answer, and its package. */
function Transcript({
  entries,
  doc,
  onOpen,
  views,
}: {
  entries: TranscriptEntry[];
  /** The document held, if any: only its own answers' citations open it. */
  doc: { token: number; pageCount: number } | null;
  onOpen: (page: number) => void;
  /** The lazy result views, once fetched: the formatted answer, Copy answer and the cap. */
  views: AiResultViews | null;
}) {
  return (
    /* `log` rather than `status`: answers arrive in sequence and the order is
       meaningful, and unlike a focus move it never interrupts someone midway
       through typing their follow-up. */
    // The log is a wrapper, not the list: `role` on the <ol> erased its list
    // semantics, leaving every <li> an orphan listitem (axe, 2026-11-15).
    <div role="log" aria-live="polite">
      <ol className="flex flex-col gap-3">
        {entries.map((entry) => (
          <li
            key={entry.id}
            className="border-line bg-wash rounded-panel flex flex-col gap-2 border p-4"
          >
            <p className="text-fg text-sm font-medium">{entry.question}</p>
            {/* Before the answer, not after: a reader who stops at the answer is
              exactly the reader the notice is for. */}
            <TruncationNotice
              job={entry.job}
              consequence="An answer that says the document does not mention something may only mean it is not in the pages that were read."
            />
            {entry.answer !== null ? (
              // The model's answer as shipped in the package — never a
              // paraphrase, and never anything the panel composed itself:
              // formatted, with its page buttons, by the lazy views; as it is,
              // with the same buttons, until they arrive or if they never do.
              <>
                {views ? (
                  <views.ChatAnswer
                    answer={views.cutForPage(entry.answer).shown}
                    pageCount={doc?.pageCount ?? null}
                    onOpen={
                      doc !== null && entry.docToken === doc.token
                        ? onOpen
                        : null
                    }
                  />
                ) : (
                  <PlainCitedAnswer
                    answer={entry.answer}
                    pageCount={doc?.pageCount ?? null}
                    onOpen={
                      doc !== null && entry.docToken === doc.token
                        ? onOpen
                        : null
                    }
                  />
                )}
                {views && <views.TextCutNote text={entry.answer} />}
                {/* Under EVERY answer, and not conditional on citations: an
                  ungrounded answer has none to point at. */}
                <p className="text-muted text-xs leading-relaxed">
                  {AI_ANSWER_CAVEAT}
                </p>
              </>
            ) : (
              <p className="text-warn text-sm leading-relaxed">
                The answer package came back, but its answer could not be read
                here — so nothing is shown rather than guessed, and this
                exchange is left out of follow-up context. Download it to read
                the answer.
              </p>
            )}
            {views && entry.answer !== null && (
              <views.CopyAnswer answer={entry.answer} />
            )}
            <button
              type="button"
              onClick={() => downloadBytes(entry.output, entry.filename)}
              className="border-line text-muted hover:border-line-strong hover:text-fg rounded-tag inline-flex items-center gap-2 self-start border px-3 py-1.5 text-xs font-medium transition"
            >
              <Download className="size-3.5" aria-hidden />
              {entry.filename}
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}

/**
 * States exactly what the next question will carry. The bounds are the contract's
 * (`MAX_CONTEXT_TURNS`, `MAX_TURN_CHARS`), and a transcript longer than they allow
 * would otherwise imply the model is being told more than it is.
 */
function ContextNote({
  context,
  unreadable,
  fileBytes,
}: {
  context: ReturnType<typeof buildChatContext>;
  unreadable: number;
  /** What the next question uploads: the whole file, every time. */
  fileBytes: number | undefined;
}) {
  const exchanges = context.turns.length / 2;
  const notes: string[] = [];
  if (context.droppedExchanges > 0) {
    notes.push(
      `the ${context.droppedExchanges} oldest ${context.droppedExchanges === 1 ? "exchange is" : "exchanges are"} left out`,
    );
  }
  if (context.shortenedTurns > 0) {
    notes.push(
      `${context.shortenedTurns} long ${context.shortenedTurns === 1 ? "message is" : "messages are"} shortened`,
    );
  }
  if (unreadable > 0) {
    notes.push(
      `${unreadable} unreadable ${unreadable === 1 ? "answer is" : "answers are"} excluded`,
    );
  }

  return (
    <p className="text-muted text-xs leading-relaxed">
      {exchanges === 0
        ? "Your next question is sent on its own — no earlier exchange is carried."
        : `Your next question is sent with the previous ${exchanges === 1 ? "exchange" : `${exchanges} exchanges`} as context.`}
      {notes.length > 0
        ? ` To stay within the request limits, ${notes.join(", and ")}.`
        : ""}{" "}
      The PDF is re-sent and re-read each time
      {fileBytes === undefined
        ? ""
        : `, an upload of ${formatBytes(fileBytes)} per question`}
      . Our server does not link one question to the next.
    </p>
  );
}

export default ChatWithPdfWorkerPanel;
