"use client";

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Download, Info } from "lucide-react";
import { BATCH_LIMITS } from "@/lib/batch/limits";
import { ADDRESS_BATCH_TOOLS } from "@/lib/batch/tools";
import {
  ADDRESS_LIST_ACCOUNT,
  ADDRESS_LIST_CLOSE,
  ADDRESS_LIST_HINT,
  ADDRESS_LIST_LABEL,
  ADDRESS_OUTPUTS,
  ADDRESS_OUTPUT_HINT,
  ADDRESS_OUTPUT_LABEL,
  ADDRESS_RETRY_COST,
  joinedPdfLabel,
  joinedPdfMissing,
} from "@/lib/batch/webpage-copy";
import type { CapturedPage } from "@/lib/batch/webpage-pdf";
import { workerBatchJobsSentence } from "@/lib/batch/worker-copy";
import { downloadBytes } from "@/lib/pdf/browser";
import type { LeftOutEntry } from "@/lib/pdf/left-out-page";
import { formatBytes } from "@/lib/utils";
import {
  resumeSecurityJob,
  type PdfSecurityWorkerOptions,
} from "@/lib/workers/pdf-security-client";
import type { WorkerJobPhase } from "@/lib/workers/job-polling";
import { buttonVariants } from "@/components/ui/button";
import { NAME_WRAP } from "@/components/ui/name-wrap";
import { cn } from "@/lib/utils";
import { jobBusyLabel } from "../../worker-job";
import { useWorkerPanel } from "../../worker-panel-shell";
import { Spinner } from "../runner-kit";
import { withNote } from "@/lib/batch";
import { untaggedSentence } from "../../untagged-note";
import { useBatchRunner, type BatchUnit } from "../use-batch-runner";
import { useUnsavedGuard } from "../use-unsaved-guard";
import { BatchChoice } from "./batch-choice";
import { BatchView } from "./batch-view";
import {
  MAX_WEBPAGE_ADDRESSES,
  readWebpageAddresses,
  type WebpageAddressList,
} from "./webpage-addresses";
import {
  workerBatchPause,
  workerOutcomeReporter,
  workerProcess,
  type WorkerBatchResult,
} from "./worker-batch";
import { PausedBanner } from "./worker-batch-runner";

const TOOL = "webpage-to-pdf";
const { zipName, pdfName } = ADDRESS_BATCH_TOOLS[TOOL];
const CONTROL = "min-h-11 sm:min-h-0";
/** Refused entries drawn before the rest become a count. */
const SHOWN_REFUSED = 20;

const addresses = (n: number) => `${n} ${n === 1 ? "address" : "addresses"}`;

interface Captured extends CapturedPage {
  name: string;
}
const outputsOf = (row: Captured) => [{ name: row.name, blob: row.blob }];

type Output = (typeof ADDRESS_OUTPUTS)[number]["value"];

export interface WebpageBatchProps {
  /** The list as typed: the panel keeps it, so closing the list loses nothing. */
  text: string;
  onText: (text: string) => void;
  /** The list's first address, for the single field, as the list closes. */
  onAddress: (address: string) => void;
  /** Back to the single field. Alone it is the failed download's own way out. */
  onClose: () => void;
  /** One address's job, with the panel's choices: today's single job. */
  run: (
    address: string,
    controls: PdfSecurityWorkerOptions,
  ) => Promise<WorkerBatchResult>;
  /** The panel's page layout and capture choices. */
  settings: ReactNode;
}

/**
 * Webpage to PDF's list of addresses (audit webpage-to-pdf#6): each address
 * is one of today's single jobs, strictly in turn, through the worker
 * batch's own adapter (`./worker-batch`). So the address checks, the hourly
 * limit and its pause, the waits, the retry and the stop are the ones a
 * single address and a batch of files already have, and our server is asked
 * for nothing it is not asked for today. The finished PDFs are joined, or
 * zipped, in the browser.
 *
 * The box is the list's one editor: the rows under it show what Run will
 * send, and take no Remove of their own.
 */
export function WebpageBatch({
  text,
  onText,
  onAddress,
  onClose,
  run,
  settings,
}: WebpageBatchProps) {
  const { available, phase: checkPhase } = useWorkerPanel();
  const list = useMemo(() => readWebpageAddresses(text), [text]);
  const key = list.accepted.map((a) => a.address).join("\n");
  // The adapter runs files, so each address has one to stand for it.
  const [addressOf] = useState(() => new WeakMap<File, string>());
  const units = useMemo<BatchUnit[]>(
    () =>
      (key === "" ? [] : key.split("\n")).map((address, i) => {
        const file = new File([], "address");
        addressOf.set(file, address);
        return { id: `${i} ${address}`, name: address, file };
      }),
    [key, addressOf],
  );

  const [jobPhase, setJobPhase] = useState<WorkerJobPhase | null>(null);
  const [finished] = useState(() => new WeakMap<File, string>());
  const process = useMemo(() => {
    const one = workerProcess(
      (_input, controls, file) => {
        // An address has no upload, so its job request is the next thing
        // sent: from here a stop waits for the job's id, then stops that job.
        controls.onPhase?.("uploaded");
        return run(addressOf.get(file)!, controls);
      },
      (jobId, controls) =>
        resumeSecurityJob(jobId, { ...controls, tool: TOOL }),
      {
        thing: "page",
        onPhase: setJobPhase,
        finished,
        report: workerOutcomeReporter(TOOL),
      },
    );
    return async (file: File, signal: AbortSignal) => {
      setJobPhase(null);
      const { artifact, output, job } = await one(file, signal);
      const row: Captured = {
        address: addressOf.get(file)!,
        name: artifact.filename,
        blob: new Blob([output as BlobPart], { type: artifact.contentType }),
      };
      // What the card of a single address would say beside the download.
      const note = untaggedSentence(job, true);
      return note ? withNote(row, note) : row;
    };
  }, [run, finished, addressOf]);

  const runner = useBatchRunner<Captured>(units, process, {
    // One outcome per address is reported by the adapter.
    reportsOutcome: false,
    pauseOn: workerBatchPause,
  });
  const { phase, items } = runner.state;
  const count = items.length;
  const idle = phase === "idle";
  const settled = phase === "done" || phase === "canceled";
  useUnsavedGuard(runner.running || phase === "paused", "your list of pages");

  // The box has the reader's place: when the list opens, and when a finished
  // run gives way to it again and takes its own buttons with it.
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!idle) return;
    const el = box.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
  }, [idle]);

  const [output, setOutput] = useState<Output>("one");
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const captured = items.flatMap((item) =>
    item.status === "done" && item.result ? [item.result] : [],
  );
  const leftOut: LeftOutEntry[] = [
    // Whatever is not here is named, the page a stop has only just reached
    // too: its row says "running" until the job lets go.
    ...items.flatMap((item) =>
      item.status === "done"
        ? []
        : [
            {
              name: item.name,
              reason:
                item.status === "error"
                  ? (item.error ?? "It could not be captured.")
                  : item.status === "running"
                    ? "The run was stopped during this page."
                    : "The run was stopped before this page.",
            },
          ],
    ),
    ...list.refused
      .filter((r) => !r.noPage)
      .map(({ text: name, reason }) => ({ name, reason })),
  ];
  const asked = captured.length + leftOut.length + list.unread;
  // What a new run still has to do, after a stop or past ten addresses, so
  // nothing is lost, and nothing is captured, or paid for, twice.
  const left =
    phase === "canceled" ||
    runner.progress.canceled > 0 ||
    list.waiting.length > 0
      ? [
          ...items.flatMap((item) =>
            item.status === "done" ? [] : [item.name],
          ),
          ...list.waiting,
        ]
      : [];
  const join = async () => {
    if (joining || captured.length === 0) return;
    setJoinError(null);
    const bytes = captured.reduce((sum, page) => sum + page.blob.size, 0);
    if (bytes > BATCH_LIMITS.clientMaxTotalBytes) {
      setJoinError(
        `These PDFs add up to ${formatBytes(bytes)}, more than is joined here (${formatBytes(BATCH_LIMITS.clientMaxTotalBytes)}). Save each one from its row.`,
      );
      return;
    }
    setJoining(true);
    try {
      const { joinWebpagePdfs } = await import("@/lib/batch/webpage-pdf");
      downloadBytes(
        await joinWebpagePdfs(captured, leftOut, list.unread),
        pdfName,
      );
    } catch {
      setJoinError(
        "These PDFs could not be joined here. Press the button to try again, or save each one from its row.",
      );
    } finally {
      setJoining(false);
    }
  };

  const outputHint = useId();
  const outputChoice = (
    <div className="flex flex-col gap-1.5">
      <span aria-hidden className="text-fg text-xs font-medium">
        {ADDRESS_OUTPUT_LABEL}
      </span>
      <BatchChoice<Output>
        label={ADDRESS_OUTPUT_LABEL}
        value={output}
        options={ADDRESS_OUTPUTS}
        onChange={(next) => {
          setOutput(next);
          setJoinError(null);
        }}
      />
      <p id={outputHint} className="text-muted text-xs leading-relaxed">
        {ADDRESS_OUTPUT_HINT[output]}
      </p>
    </div>
  );

  const blocked = available
    ? null
    : checkPhase === "loading"
      ? "Checking our secure server…"
      : "Our secure server is not available right now, so nothing can be sent.";

  return (
    <BatchView<Captured>
      words={{
        many: "pages",
        list: "Pages in this list",
        reset: ADDRESS_LIST_CLOSE,
        again:
          left.length > 0 ? `List the ${left.length} not captured` : "New list",
      }}
      removable={false}
      wrapNames
      runner={runner}
      arrivedCount={count}
      banner={
        idle ? (
          <AddressBox
            box={box}
            text={text}
            onText={onText}
            list={list}
            count={list.accepted.length}
          />
        ) : (
          <Account>{ADDRESS_LIST_ACCOUNT}</Account>
        )
      }
      settings={
        <>
          <fieldset className="flex flex-col gap-4">
            <legend className="text-muted mb-1 text-[11px] font-medium tracking-wide uppercase">
              {count > 1
                ? `Applied to all ${addresses(count)}`
                : "Applied to every address"}
            </legend>
            {settings}
          </fieldset>
          {outputChoice}
          {count > 0 && (
            <Account>
              {ADDRESS_LIST_ACCOUNT} {workerBatchJobsSentence(count)}{" "}
              {ADDRESS_RETRY_COST}
            </Account>
          )}
        </>
      }
      listNote={
        !idle && (
          <>
            <Refused list={list} />
            {settled && captured.length > 0 && outputChoice}
            {settled &&
              output === "one" &&
              captured.length > 0 &&
              asked > captured.length && (
                <p className="text-warn text-sm">
                  {joinedPdfMissing(captured.length, asked, list.unread)}
                </p>
              )}
          </>
        )
      }
      runBlocked={blocked}
      countLabel={addresses}
      runLabel={(n) => `Render ${n} ${n === 1 ? "page" : "pages"}`}
      runningLabel={jobBusyLabel(jobPhase, "Rendering PDF…")}
      errorFallback="This page could not be captured"
      progressLabel="Webpage to PDF list progress"
      footnote="The pages are captured one at a time."
      outputs={outputsOf}
      describe={(row) => `${row.name} · ${formatBytes(row.blob.size)}`}
      downloadLabel={(_item, row) => `Download ${row.name}`}
      doneSentence={(p) => `List complete. ${p.done} done, ${p.error} failed.`}
      zipName={zipName}
      zipFallback="If it keeps failing, save the PDFs one at a time above."
      paused={
        runner.resumeAt !== null && (
          <PausedBanner
            many="pages"
            resumeAt={runner.resumeAt}
            done={runner.progress.done}
            onContinue={runner.continueNow}
            onCancel={runner.cancel}
          />
        )
      }
      {...(output === "one"
        ? {
            mainDownload: (
              <button
                type="button"
                onClick={() => void join()}
                aria-disabled={joining || undefined}
                aria-busy={joining}
                className={buttonVariants({
                  variant: "primary",
                  size: "sm",
                  className: CONTROL,
                })}
              >
                {joining ? (
                  <Spinner />
                ) : (
                  <Download className="size-4" aria-hidden />
                )}
                {joining
                  ? "Joining the pages…"
                  : joinedPdfLabel(captured.length, asked)}
              </button>
            ),
          }
        : {})}
      afterRun={
        joinError && (
          <p role="alert" className="text-err text-sm">
            {joinError}
          </p>
        )
      }
      onReset={() => {
        if (idle) {
          const first = list.accepted[0];
          if (first) onAddress(first.address);
          onClose();
          return;
        }
        onText(left.join("\n"));
        // The same list again (nothing was captured) seeds no new batch.
        if (captured.length === 0 && left.length > 0) runner.reset();
      }}
    />
  );
}

function Account({ children }: { children: ReactNode }) {
  return (
    <p className="text-info flex items-start gap-1.5 text-xs leading-relaxed">
      <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

/** The box the list is typed in, and what it cannot send. */
function AddressBox({
  box,
  text,
  onText,
  list,
  count,
}: {
  box: React.RefObject<HTMLTextAreaElement | null>;
  text: string;
  onText: (text: string) => void;
  list: WebpageAddressList;
  count: number;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-fg text-xs font-medium">
        {ADDRESS_LIST_LABEL}
      </label>
      <textarea
        ref={box}
        id={id}
        value={text}
        rows={6}
        inputMode="url"
        autoCapitalize="none"
        autoComplete="off"
        spellCheck={false}
        aria-describedby={`${id}-hint`}
        onChange={(event) => onText(event.target.value)}
        placeholder={"https://example.com/terms\nhttps://example.com/privacy"}
        className="border-line text-fg placeholder:text-muted focus:border-accent/40 focus:ring-accent/50 bg-panel rounded-ctl w-full border px-3.5 py-2.5 text-sm transition outline-none focus:ring-2"
      />
      <p id={`${id}-hint`} className="text-muted text-xs leading-relaxed">
        {ADDRESS_LIST_HINT}
      </p>
      {/* Drawn from the start, so its changes are announced. */}
      <p role="status" className="text-muted text-xs">
        {count > 0 || list.refused.length > 0
          ? `${count} of up to ${MAX_WEBPAGE_ADDRESSES} addresses ready${
              list.refused.length > 0
                ? `, ${list.refused.length + list.unread} left out`
                : ""
            }.`
          : ""}
      </p>
      <Refused list={list} />
    </div>
  );
}

/** Every entry that will not be sent, by its line and with its reason. */
function Refused({ list }: { list: WebpageAddressList }) {
  if (list.refused.length === 0) return null;
  const more = list.refused.length - SHOWN_REFUSED + list.unread;
  return (
    <div className="border-warn/40 bg-warn/10 text-warn rounded-panel border px-4 py-3 text-sm">
      <p className="font-medium">Left out, and never sent</p>
      <ul className="mt-1 flex flex-col gap-1 text-xs">
        {list.refused.slice(0, SHOWN_REFUSED).map((r, i) => (
          <li key={i} className={cn(NAME_WRAP)}>
            Line {r.line}: <span className="font-medium">{r.text}</span>.{" "}
            {r.reason}
          </li>
        ))}
      </ul>
      {more > 0 && <p className="mt-1 text-xs">And {more} more.</p>}
    </div>
  );
}
