/**
 * The worker executor: the pure orchestration loop that turns a queued job into a
 * completed (or honestly failed) one. It is the async counterpart of the
 * synchronous local-dev adapter, and the foundation a production worker process
 * will run.
 *
 * One tick claims the next job from a {@link ClaimableQueue}, reads its inputs via
 * an {@link ExecutorStorage}, dispatches the {@link Processor} the registry resolves
 * for its tool, writes the produced artifacts, and drives the job to a terminal
 * state — handling cancellation, retryable-vs-terminal failures, and artifact
 * cleanup along the way. It is dependency-injected and node-free, so it is unit
 * tested deterministically with a fake clock and in-memory queue/storage. Importing
 * it starts nothing: the only timers it ever creates are the lease-renewal interval
 * of a job it has claimed, started after the claim and cleared before `runOnce`
 * returns on every path (see {@link leaseRenewalIntervalMs}), and the short waits
 * before it asks again whether a finished job was recorded.
 *
 * Honesty and privacy guarantees:
 *  - a job is `completed` only after real artifact bytes were written;
 *  - every failure carries a typed {@link import("@/lib/jobs").JobError};
 *  - an infected (or unscannable) input is blocked BEFORE any processing, so no
 *    artifact is ever produced for it, and the scan gate never reports an input as
 *    scanned unless a real scanner inspected it (the shipped default scans nothing
 *    and blocks nothing);
 *  - a structurally-unsound or contract-mismatched input (empty, a size mismatch,
 *    an unsupported family, or a PDF-expected input with no `%PDF-` envelope) is
 *    blocked BEFORE the scanner and any processing when a soundness gate is wired —
 *    a cheap bounded preflight, never a claim that the document is valid or safe;
 *  - a produced output is validated by a bounded artifact-manifest/provenance gate
 *    (when wired) AFTER the transform succeeds and BEFORE any bytes are persisted or a
 *    download is minted, so a malformed or ambiguous output (empty, an unrecognized
 *    kind, a mistyped or unproducible content-type, a retention-less job) fails the
 *    job honestly with no client artifact — structural metadata validation only,
 *    never a content-security, OCR-correctness, or lifecycle-deletion claim;
 *  - inputs are wiped once a job reaches a terminal state (a retryable requeue is
 *    *not* terminal, so its inputs survive for the retry);
 *  - the log callback only ever receives opaque ids, the tool slug, an attempt
 *    number, and an error code — never bytes, filenames, keys, or paths.
 */

import type { JobArtifact, JobError, JobResults, JobStatus } from "@/lib/jobs";
import { sanitizeDisplayFilename } from "@/lib/jobs/filenames";
import type { ClaimableQueue, ClaimedJob } from "../queue/claim";
import type { ProcessorInputFile } from "../processor/types";
import type { ProcessorRegistry } from "../processor/registry";
import type { MalwareScanner } from "../scanner/types";
import type { SoundnessGate } from "../soundness/types";
import {
  buildSoundnessReceipt,
  type SoundnessReceipt,
} from "../soundness/receipt";
import type {
  ArtifactManifest,
  ArtifactManifestGate,
} from "../artifacts/types";
import {
  buildArtifactReceipt,
  type ArtifactReceipt,
} from "../artifacts/receipt";
import {
  artifactManifestMetric,
  deadLetterMetric,
  failureClassForCode,
  jobTerminalMetric,
  processorKindForId,
  processorLatencyMetric,
  processorMetric,
  redeliveryMetric,
  retryMetric,
  scanMetric,
  soundnessMetric,
  type ProcessorOutcome,
  type WorkerMetricSample,
} from "../observability/metrics";
import type { WorkerMetricSink } from "../observability/collector";
import type {
  ExecutorLogEvent,
  ExecutorOutcome,
  ExecutorStorage,
  ExecutorTick,
} from "./types";
import { aiSpendTokens } from "@/lib/jobs/ai-spend-ceiling";
import { recordAiSpend } from "@/lib/ratelimit/guard";
import { settleAttempt } from "../attempt-abort";

/** Everything the executor needs, all injectable for deterministic tests. */
export interface ExecutorDeps {
  queue: ClaimableQueue;
  storage: ExecutorStorage;
  registry: ProcessorRegistry;
  /**
   * The malware-scan gate. Absent ⇒ no scan step runs and inputs are processed
   * unscanned (the honest default this build ships). When present, an `infected`
   * verdict blocks the job before processing and an `error` verdict is retried;
   * a `skipped` verdict proceeds without claiming the input was scanned.
   */
  scanner?: MalwareScanner;
  /**
   * The file-soundness gate (Phase 36). Absent ⇒ no soundness step runs and inputs
   * proceed unchecked (byte-for-byte unchanged, as every pre-Phase-36 caller). When
   * present it runs a bounded structural + metadata-consistency preflight on the
   * already-read inputs immediately after the storage read and BEFORE the scanner and
   * any processor; an `unsound` verdict blocks the job terminally (no artifact, and
   * the input never reaches ClamAV/OCR/compression), a `sound` verdict proceeds, and
   * a `skipped` verdict (the gate is disabled) proceeds without claiming the inputs
   * were checked. It is NOT malware scanning, sanitization, or a validity guarantee.
   */
  soundness?: SoundnessGate;
  /**
   * Optional content-free QUARANTINE RECEIPT sink (Phase 36). When present, a receipt
   * is emitted for each input the soundness gate terminally rejects — a bounded reason
   * enum, the stable policy id/version, a coarse size bucket + input count, the
   * processor family, and a timestamp. It retains NO bytes (the rejected input is
   * wiped by the same terminal disposition) and carries no filename, key, path, URL,
   * or content. Absent ⇒ no receipt is built and the clock is not read for one.
   */
  onSoundnessReceipt?: (receipt: SoundnessReceipt) => void;
  /**
   * The artifact-manifest / provenance gate (Phase 37). Absent ⇒ no manifest step
   * runs and every produced output is published as before (byte-for-byte unchanged,
   * as every pre-Phase-37 caller). When present it runs a bounded structural
   * validation on the outputs a processor produced, AFTER the transform succeeds and
   * BEFORE any bytes are persisted or a downloadable artifact is minted: an `invalid`
   * verdict fails the job terminally (no artifact is ever written or exposed), a
   * `valid` verdict proceeds to publication, and a `skipped` verdict (the gate is
   * disabled) proceeds without claiming the outputs were validated. It is structural
   * metadata validation only — NOT malware scanning, sanitization, OCR-correctness,
   * or a lifecycle-deletion guarantee.
   */
  artifactManifest?: ArtifactManifestGate;
  /**
   * Optional content-free ARTIFACT-REJECTION RECEIPT sink (Phase 37). When present, a
   * receipt is emitted for each job whose outputs the manifest gate rejects — a
   * bounded reason enum, the stable policy id/version, the processor family, a coarse
   * size bucket + output count, and a timestamp. It retains NO bytes (the rejected
   * outputs are never persisted) and carries no filename, key, path, URL, or content.
   * Absent ⇒ no receipt is built and the clock is not read for one.
   */
  onArtifactReceipt?: (receipt: ArtifactReceipt) => void;
  /** Lease each claimed job for this long (ms). */
  leaseMs?: number;
  /** Max delivery attempts before a retryable failure becomes terminal. */
  maxAttempts?: number;
  /** Content-free log sink; receives only ids, tool, attempt, and error code. */
  log?: (event: ExecutorLogEvent) => void;
  /**
   * Optional content-free metrics sink (Phase 28). When present, the executor emits
   * bounded {@link WorkerMetricSample}s at the scan gate, the processor boundary, and
   * every terminal disposition — never bytes, filenames, keys, or paths. Absent (the
   * default, and every pre-Phase-28 caller) ⇒ no metric is emitted and no clock is
   * read, so behavior is byte-for-byte unchanged.
   */
  metrics?: WorkerMetricSink;
  /**
   * Injected clock used ONLY to measure processor latency for metrics (read when
   * `metrics` is present) and to stamp a quarantine receipt (read when
   * `onSoundnessReceipt` is present and the gate rejects an input). Defaults to
   * `Date.now`; tests inject a fake to make the latency bucket and receipt timestamp
   * deterministic. It never influences orchestration logic (lease renewal reads
   * the wall clock — the clock its timers run on — not this one).
   */
  now?: () => number;
}

/** Map an executor tick outcome to the processor's own outcome label. */
function processorOutcomeFromTick(outcome: ExecutorOutcome): ProcessorOutcome {
  switch (outcome) {
    case "completed":
      return "completed";
    case "requeued":
      return "requeued";
    case "canceled":
      return "canceled";
    case "lease_lost":
      return "lease_lost";
    default:
      return "failed";
  }
}

/**
 * Terminal, non-retryable failure when the scanner flags an input as infected. The
 * message is fixed and content-free — it never carries a filename, signature name,
 * scanner endpoint, or byte content — and the job is blocked before any processing,
 * so no artifact is ever produced.
 */
export const MALWARE_DETECTED_ERROR: JobError = {
  code: "malware_detected",
  message:
    "This file was blocked by a security scan and was not processed. No output was produced.",
  retryable: false,
};

/**
 * Retryable failure when a malware scan could not be completed (e.g. the scanner
 * was unreachable). Retryable because a later attempt MAY reach the scanner; the
 * input is never downgraded to "scanned" or "clean" and is never processed unscanned
 * on this path.
 */
export const SCAN_UNAVAILABLE_ERROR: JobError = {
  code: "scan_unavailable",
  message:
    "The security scan could not be completed, so the file was not processed. The request may succeed on retry.",
  retryable: true,
};

/**
 * Terminal, non-retryable failure when an input can never be scanned by the wired
 * scanner (e.g. it exceeds a hard scanner size limit): retrying cannot help, so the
 * gate fails closed and blocks it BEFORE processing rather than letting it through
 * unscanned. Content-free, and never propagates the scanner's own detail.
 */
export const SCAN_INVALID_ERROR: JobError = {
  code: "scan_invalid",
  message:
    "This file could not be security-scanned and was not processed. No output was produced.",
  retryable: false,
};

/**
 * Terminal, non-retryable failure when the file-soundness gate rejects an input
 * (Phase 36): e.g. it is empty, or a PDF-expected input carries no `%PDF-` envelope.
 * Non-retryable because the same bytes fail the same bounded check every time, so
 * the gate fails closed and blocks BEFORE processing — no artifact is produced. The
 * message is fixed and content-free; the specific reason rides the metric only and
 * never names the file, its size, or its contents.
 */
export const UNSOUND_INPUT_ERROR: JobError = {
  code: "unsound_input",
  message:
    "This file did not pass a basic soundness check and was not processed. No output was produced.",
  retryable: false,
};

/**
 * Terminal, non-retryable failure when the artifact-manifest gate rejects a
 * processor's outputs (Phase 37): e.g. an output was empty, an unrecognized/mistyped
 * kind, over a ceiling, or the job resolved no retention class. Non-retryable because
 * the same processor produces the same outputs every time, so the gate fails closed
 * and blocks BEFORE any bytes are persisted or exposed — no client artifact is ever
 * written. The message is fixed and content-free; the specific reason rides the
 * metric only and never names the output, its size, or its contents.
 */
export const MALFORMED_ARTIFACT_ERROR: JobError = {
  code: "artifact_invalid",
  message:
    "The processed output did not pass a basic integrity check and was not published. No output was produced.",
  retryable: false,
};

/**
 * Sum the byte lengths of a produced output set for a coarse size BUCKET on a
 * content-free artifact receipt. A structural total only — bucketed by the receipt
 * builder and then discarded, never persisted or surfaced. Total; never throws.
 */
function totalArtifactBytes(
  artifacts: readonly { readonly bytes: { readonly length?: number } }[],
): number {
  let total = 0;
  for (const produced of artifacts) {
    const n = produced.bytes?.length;
    if (typeof n === "number" && Number.isFinite(n) && n > 0) total += n;
  }
  return total;
}

export interface WorkerExecutor {
  /** Claim and run at most one job; returns what happened this tick. */
  runOnce(): Promise<ExecutorTick>;
  /** Run ticks until the queue is idle (or a hard cap is hit). */
  drain(maxTicks?: number): Promise<ExecutorTick[]>;
}

const DEFAULT_LEASE_MS = 30_000;
const DEFAULT_MAX_ATTEMPTS = 3;

/**
 * How often a claimed job's lease is renewed while the job runs: a third of the
 * lease, so two consecutive renewals can fail transiently (a broker blip) and the
 * third still lands before the lease lapses.
 *
 * WHY THIS EXISTS. The executor used to claim with a 30 s lease and never renew
 * it, although `ClaimedJob.leaseExpiresAt` says the executor "must finish or
 * heartbeat before it". Deep compression (120 s timeout), OCR and office
 * conversion routinely outlive 30 s, so every such job became claimable again
 * while it was still running — duplicated work, and two attempts racing to
 * complete one job. `executor.lease.test.ts` holds the property (a job running 3x
 * its lease is never claimable by a second worker), through both queues.
 */
export function leaseRenewalIntervalMs(leaseMs: number): number {
  return Math.max(1, Math.floor(leaseMs / 3));
}

/** Statuses in which a job is still alive in the queue — owned by an attempt, or waiting for one. */
const LIVE_STATUSES: readonly JobStatus[] = [
  "queued",
  "scanning",
  "processing",
];

/** The lease-renewal loop of one claimed job. */
interface LeaseRenewal {
  /** Aborted the moment a renewal is REJECTED (the lease is no longer this attempt's). */
  readonly signal: AbortSignal;
  /** True once the queue refused a renewal on ownership/state grounds (never for a transient error). */
  rejected(): boolean;
  /** Stop renewing. Idempotent; a renewal still in flight is ignored when it lands. */
  stop(): void;
}

/**
 * How long a retryable requeue waits before the job is claimable again.
 *
 * Before this existed, "retry" meant three provider calls inside a few
 * milliseconds — functionally identical to not retrying at all, because the
 * failure kind that most needs a retry (`rate_limited`) is the one whose whole
 * nature is "wait". A provider's rate-limit window is seconds to minutes, so
 * every instant attempt failed for the same reason and the caller got a
 * terminal error a short wait would have avoided.
 *
 * The schedule: attempt 1 → 2s, attempt 2 → 8s (attempt 3 is terminal at the
 * default cap). Quadrupling, not doubling, because the second retry is the last
 * one — if 2s was not enough, the evidence says the window is longer, and a
 * final attempt at 4s spends the job's last life on nearly the same instant.
 * Capped at 60s so a raised attempt ceiling can never park a job for hours.
 *
 * THE NUMBERS ARE A JUDGEMENT, NOT A MEASUREMENT, and the direction of error is
 * chosen: too short wastes one retry; too long delays one already-failing job
 * (never the queue behind it — the delay is per-job, held at the store). Revise
 * from real `requeued` log events once there are some.
 */
export function retryRequeueDelayMs(attempt: number): number {
  const base = 2_000;
  const delay = base * 4 ** (Math.max(1, attempt) - 1);
  return Math.min(delay, 60_000);
}
/**
 * The waits before asking again whether a finished job was recorded. A lost
 * answer is the one failure whose retry is free: `complete` is a compare-and-set,
 * so asking twice cannot complete a job twice. Two more tries cover a gateway
 * restart; past that the lease decides (see `recordCompletion`).
 */
const COMPLETION_RETRY_MS: readonly number[] = [1_000, 3_000];

const DEFAULT_DRAIN_CAP = 1000;

export function createWorkerExecutor(deps: ExecutorDeps): WorkerExecutor {
  const {
    queue,
    storage,
    registry,
    scanner,
    soundness,
    onSoundnessReceipt,
    artifactManifest,
    onArtifactReceipt,
  } = deps;
  const leaseMs = deps.leaseMs ?? DEFAULT_LEASE_MS;
  const maxAttempts = deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const log = deps.log ?? (() => {});
  const metrics = deps.metrics;
  const now = deps.now ?? (() => Date.now());
  /** Emit a content-free metric sample when a sink is wired; a no-op otherwise. */
  const emit = (sample: WorkerMetricSample): void => {
    if (metrics) metrics(sample);
  };

  const wipeInputs = async (inputs: string[]): Promise<void> => {
    for (const fileId of inputs) await storage.deleteInput(fileId);
  };

  const isCanceled = async (jobId: string): Promise<boolean> => {
    const current = await queue.status(jobId);
    return current.ok && current.value.status === "canceled";
  };

  /**
   * Renew a claimed job's lease on an interval until stopped, passing the claim's
   * attempt fingerprint so a lease another attempt has taken is REJECTED by the
   * queue's compare-and-set rather than resurrected.
   *
   * Only the queue can say the lease is gone, so only a non-transient refusal
   * (`conflict` — stolen, superseded or canceled; `not_found` — the record is
   * gone) stops renewal and aborts the processor. A transient one (`unavailable`,
   * or a throw) is logged and retried on the next tick: if the lease really does
   * lapse meanwhile, the reclaim bumps the attempt and the NEXT renewal is
   * rejected, which is the signal this loop acts on.
   */
  function startLeaseRenewal(claimed: ClaimedJob): LeaseRenewal {
    const { job, attempt, leaseExpiresAt } = claimed;
    const base = { jobId: job.jobId, tool: job.tool, attempt };
    // A queue may grant less lease than was asked (Redis caps it at its own
    // configured ceiling); pace renewal to the grant, never to the request. Read
    // on the wall clock the interval runs on; a queue on a different clock (a
    // test's fixed fake) yields a nonsensical grant and falls back to leaseMs.
    const granted = leaseExpiresAt - Date.now();
    const effectiveLeaseMs =
      Number.isFinite(granted) && granted > 0
        ? Math.min(leaseMs, granted)
        : leaseMs;
    const controller = new AbortController();
    let rejected = false;
    let stopped = false;
    let inFlight = false;

    const renew = async (): Promise<void> => {
      if (inFlight || stopped || rejected) return;
      inFlight = true;
      try {
        const beat = await queue.heartbeat(job.jobId, leaseMs, attempt);
        if (stopped || beat.ok) return;
        if (beat.error.reason === "unavailable") {
          log({
            event: "lease_renew_failed",
            ...base,
            errorCode: beat.error.reason,
          });
          return;
        }
        rejected = true;
        clearInterval(timer);
        controller.abort();
      } catch {
        if (!stopped) {
          log({ event: "lease_renew_failed", ...base, errorCode: "threw" });
        }
      } finally {
        inFlight = false;
      }
    };

    const timer = setInterval(() => {
      void renew();
    }, leaseRenewalIntervalMs(effectiveLeaseMs));

    return {
      signal: controller.signal,
      rejected: () => rejected,
      stop() {
        stopped = true;
        clearInterval(timer);
      },
    };
  }

  async function runOnce(): Promise<ExecutorTick> {
    const claim = await queue.claim({ leaseMs });
    if (!claim.ok) return { outcome: "error" };
    if (claim.value === null) return { outcome: "idle" };

    const lease = startLeaseRenewal(claim.value);
    try {
      return await runClaimed(claim.value, lease);
    } finally {
      lease.stop();
    }
  }

  async function runClaimed(
    claimed: ClaimedJob,
    lease: LeaseRenewal,
  ): Promise<ExecutorTick> {
    const { job, inputs, inputNames, options, delivery, attempt } = claimed;
    const base = { jobId: job.jobId, tool: job.tool, attempt };
    log({ event: "claimed", ...base });

    /**
     * Why did the queue refuse a write (or a renewal) from this attempt? A
     * refusal used to be read as "canceled" unconditionally, which, for a stolen
     * lease, WIPED THE INPUTS the new owner was about to read. `lost` means the
     * job is alive under another attempt (or back in the queue for one): write
     * nothing, keep the inputs. A queue that does not answer has not said that the
     * job is over, so that is `lost` too: the lease lapses, the job is delivered
     * again, and it will need its inputs. Only an answer that the job is finished
     * or gone keeps the pre-existing reading.
     */
    const refusalCause = async (): Promise<"canceled" | "lost"> => {
      const current = await queue.status(job.jobId);
      if (!current.ok)
        return !lease.rejected() && current.error.reason === "not_found"
          ? "canceled"
          : "lost";
      if (current.value.status === "canceled") return "canceled";
      return lease.rejected() || LIVE_STATUSES.includes(current.value.status)
        ? "lost"
        : "canceled";
    };

    /**
     * Record the finished job, and find out whether it was recorded.
     *
     * `unavailable` is not a refusal: the broker may have written the record and
     * only its answer went missing. Reading it as a refusal deleted the files a
     * `completed` record was linking to. So ask again, and read a refusal of the
     * second try against the record itself: a completed job that lists THIS
     * attempt's files was completed by the try whose answer was lost.
     *   `recorded`  the job is complete, with these files;
     *   `refused`   the queue said no (canceled, or another attempt owns it);
     *   `unknown`   it never answered.
     */
    const recordCompletion = async (
      artifacts: JobArtifact[],
      results: JobResults | undefined,
    ): Promise<"recorded" | "refused" | "unknown"> => {
      for (let tries = 0; ; tries++) {
        const done = await queue.complete(
          job.jobId,
          artifacts,
          attempt,
          results,
        );
        if (done.ok) return "recorded";
        if (done.error.reason !== "unavailable") {
          if (tries === 0) return "refused";
          const current = await queue.status(job.jobId);
          if (!current.ok && current.error.reason === "unavailable")
            return "unknown";
          const listed = current.ok ? (current.value.artifacts ?? []) : [];
          return artifacts.length > 0 &&
            artifacts.every(({ artifactId }) =>
              listed.some((one) => one.artifactId === artifactId),
            )
            ? "recorded"
            : "refused";
        }
        const waitMs = COMPLETION_RETRY_MS[tries];
        if (waitMs === undefined) return "unknown";
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
    };

    /** Let go of a job this attempt no longer owns: no terminal write, inputs kept. */
    const abandon = (): ExecutorTick => {
      log({ event: "lease_lost", ...base });
      return { outcome: "lease_lost", jobId: job.jobId, attempt };
    };
    // A claim past the first attempt is a redelivery (a prior lease expired or a
    // retryable requeue returned the job to the queue). Content-free — no id leaves.
    if (attempt > 1) emit(redeliveryMetric());

    // Dispatch a running-state failure identically for the scan gate and the
    // processor: requeue a retryable error while attempts remain, else fail
    // terminally (wiping inputs). A conflict from fail() means the job was canceled
    // mid-flight, so it is reported as canceled. `terminalEvent` lets the infected
    // case log a distinct `scan_blocked` while everything else logs `failed`.
    const dispatchFailure = async (
      error: JobError,
      terminalEvent: ExecutorLogEvent["event"],
    ): Promise<ExecutorTick> => {
      const requeue = error.retryable && attempt < maxAttempts;
      const disposition = await queue.fail(
        job.jobId,
        error,
        requeue
          ? { requeue, delayMs: retryRequeueDelayMs(attempt) }
          : { requeue },
        attempt,
      );
      if (!disposition.ok) {
        if ((await refusalCause()) === "lost") return abandon();
        await wipeInputs(inputs);
        log({ event: "canceled", ...base });
        emit(jobTerminalMetric("canceled"));
        return { outcome: "canceled", jobId: job.jobId, attempt };
      }
      if (requeue) {
        // A retryable failure is NOT terminal — keep the inputs for the retry.
        log({ event: "requeued", ...base, errorCode: error.code });
        emit(retryMetric());
        return { outcome: "requeued", jobId: job.jobId, attempt, error };
      }
      await wipeInputs(inputs);
      log({ event: terminalEvent, ...base, errorCode: error.code });
      emit(jobTerminalMetric("failed", failureClassForCode(error.code)));
      // requeue is false here, so a still-`retryable` error means its attempts were
      // exhausted — a dead letter, distinct from a non-retryable terminal failure.
      if (error.retryable) emit(deadLetterMetric());
      return { outcome: "failed", jobId: job.jobId, attempt, error };
    };

    // Resolve the processor for this tool. An unroutable job fails terminally —
    // retrying can't invent a processor.
    const processor = registry.resolve(job.tool);
    if (!processor) {
      log({ event: "no_processor", ...base });
      await queue.fail(
        job.jobId,
        {
          code: "not_implemented",
          message: "No processor is registered for this tool.",
          retryable: false,
        },
        { requeue: false },
        attempt,
      );
      await wipeInputs(inputs);
      emit(jobTerminalMetric("failed", "unsupported"));
      return { outcome: "failed", jobId: job.jobId, attempt };
    }

    // Scanning phase: read the inputs. A missing input is a terminal failure
    // (the object is gone; re-reading won't bring it back).
    log({ event: "scanning", ...base });
    const files: ProcessorInputFile[] = [];
    for (let i = 0; i < inputs.length; i++) {
      const fileId = inputs[i]!;
      const file = await storage.readInput(fileId);
      if (!file) {
        log({ event: "input_missing", ...base });
        await queue.fail(
          job.jobId,
          {
            code: "not_found",
            message: "An input file was not found (it may have expired).",
            retryable: false,
          },
          { requeue: false },
          attempt,
        );
        await wipeInputs(inputs);
        emit(jobTerminalMetric("failed", "input_missing"));
        return { outcome: "failed", jobId: job.jobId, attempt };
      }
      // The job spec's sanitized display name (when present) is the authoritative
      // source of truth for the input's name and overrides whatever the storage
      // layer recovered (object metadata / a content-type fallback). Re-sanitize
      // defensively; a spec name can never influence a key, path, or log line.
      const specName = inputNames?.[i];
      const filename = specName
        ? sanitizeDisplayFilename(specName)
        : file.filename;
      files.push(filename === file.filename ? file : { ...file, filename });
    }

    // Cancellation can arrive while the job is queued or being claimed; stop
    // before doing any real work (including the soundness gate and the scan) and
    // wipe the inputs.
    if (await isCanceled(job.jobId)) {
      await wipeInputs(inputs);
      log({ event: "canceled", ...base });
      emit(jobTerminalMetric("canceled"));
      return { outcome: "canceled", jobId: job.jobId, attempt };
    }

    // File-soundness gate. Runs only when a gate is wired, immediately after the
    // storage read and BEFORE the scanner and any processor, over the SAME
    // already-read inputs (no re-read, at most a bounded byte window per file). A
    // cheap deterministic structural + metadata-consistency preflight: an `unsound`
    // verdict fails the job terminally here, so a mismatched/unsafe input never
    // reaches ClamAV, OCR, or compression and no artifact is produced. It is a
    // preflight only, never malware scanning, sanitization, or a validity guarantee.
    if (soundness) {
      const result = soundness.check({ tool: job.tool, inputs: files });
      // Record the bounded verdict + reason (never the file, size, or contents).
      emit(soundnessMetric(result.verdict, result.reason));
      if (result.verdict === "unsound") {
        // Emit a content-free quarantine receipt (opt-in sink) before failing. It
        // retains NO bytes — the input is wiped by the terminal disposition below —
        // and carries only bounded enums, a coarse size bucket, and a count. The
        // clock is read only here, only when a sink is wired.
        if (onSoundnessReceipt) {
          const totalBytes = files.reduce(
            (sum, file) => sum + file.bytes.length,
            0,
          );
          onSoundnessReceipt(
            buildSoundnessReceipt({
              verdict: result.verdict,
              reason: result.reason,
              processor: processorKindForId(processor.id),
              totalBytes,
              inputCount: files.length,
              at: new Date(now()).toISOString(),
            }),
          );
        }
        // Blocked: terminal and non-retryable (the same bytes fail identically),
        // inputs wiped, no artifact. `result.detail` is deliberately NOT propagated —
        // the client error is a fixed, content-free message.
        return dispatchFailure(UNSOUND_INPUT_ERROR, "soundness_blocked");
      }
      if (result.verdict === "sound") {
        // The bounded preflight passed. Its ABSENCE before `processing` honestly
        // signals a `skipped` (unchecked, gate-disabled) path.
        log({ event: "soundness_ok", ...base });
      }
      // "skipped": the gate is disabled; proceed WITHOUT claiming the input was checked.
    }

    // Malware-scan gate. It runs only when a scanner is wired; with none, the
    // inputs are NOT scanned and the job proceeds unchanged (the honest default
    // this build ships). A real scanner blocks an infected input here, before any
    // processing, so no artifact is ever produced for it.
    if (scanner) {
      const scan = await scanner.scan({ tool: job.tool, inputs: files });
      // Record the verdict category (and the honesty bit) before acting on it. The
      // detail is deliberately never read — only the bounded verdict/scanned enum.
      emit(scanMetric(scan.verdict, scan.scanned));
      if (scan.verdict === "infected") {
        // Blocked: terminal and non-retryable (the same bytes scan the same way),
        // inputs wiped, no artifact. `scan.detail` is deliberately NOT propagated —
        // the client error is a fixed, content-free message.
        return dispatchFailure(MALWARE_DETECTED_ERROR, "scan_blocked");
      }
      if (scan.verdict === "invalid") {
        // The scanner cannot scan this input and retrying won't help (e.g. it
        // exceeds a hard size limit). Fail CLOSED — block it before processing
        // rather than let an unscanned input through. Terminal, no artifact.
        return dispatchFailure(SCAN_INVALID_ERROR, "scan_blocked");
      }
      if (scan.verdict === "error") {
        // The scan could not complete: requeue (retryable) or fail terminally. We
        // never fall through to processing an input a wired scanner failed to clear.
        return dispatchFailure(SCAN_UNAVAILABLE_ERROR, "failed");
      }
      if (scan.verdict === "clean") {
        // A real scan ran and passed — record it so an audit can prove the input
        // was scanned. Its ABSENCE before `processing` honestly signals a
        // `skipped` (unscanned) path.
        log({ event: "scan_clean", ...base });
      }
      // "skipped": no scanner ran; proceed WITHOUT claiming the input was scanned.
    }

    // Advance scanning → processing. A conflict here means the job was canceled
    // in the race window, so we stop honestly.
    const advanced = await queue.advance(
      job.jobId,
      { status: "processing", progress: 0 },
      attempt,
    );
    if (!advanced.ok) {
      if ((await refusalCause()) === "lost") return abandon();
      await wipeInputs(inputs);
      log({ event: "canceled", ...base });
      emit(jobTerminalMetric("canceled"));
      return { outcome: "canceled", jobId: job.jobId, attempt };
    }
    log({ event: "processing", ...base });

    // The bounded processor family (compress/ocr/other) and a metrics-only clock read
    // — used solely to bucket processor latency; neither influences orchestration.
    const kind = processorKindForId(processor.id);
    const startedAt = metrics ? now() : 0;

    // `settleAttempt`: an attempt whose lease was lost mid-run comes back as
    // `attempt_aborted` (its engine's child was killed, not a file at fault) and
    // keeps whatever AI usage it spent, for the spend hook below.
    const result = await settleAttempt(lease.signal, () =>
      processor.process({
        tool: job.tool,
        options,
        inputs: files,
        // Threaded rather than re-derived: the executor has no idea what the
        // caller declared, and a cap recomputed here would be a second opinion
        // about a number that was already charged for.
        ...(delivery ? { delivery } : {}),
        // Aborted if this attempt stops owning the job mid-run (see
        // LeaseRenewal). Engines pass it down to every child process they start.
        signal: lease.signal,
      }),
    );

    // Record the processor's wall-clock latency (bucketed at construction) for both a
    // successful and a failed run, before the disposition branches below.
    if (metrics) emit(processorLatencyMetric(kind, now() - startedAt));

    // THE GLOBAL SPEND CEILING'S ADD PHASE. Placed here — immediately after the
    // processor returns, BEFORE the success/failure branches — for two reasons.
    //
    // 1. EVERY TERMINAL OUTCOME THAT SPENT TOKENS. Hooking the success branch
    //    would miss `incomplete_output`, which is non-retryable precisely
    //    because the model hit its output ceiling and therefore burned the
    //    maximum budget: the most expensive call in the system, recorded as
    //    free. One site above the fork means no branch can forget it.
    // 2. LIMITER FIRST, JOB RECORD SECOND. The increment and the record write
    //    cannot be atomic, and the ORDER picks the failure mode. Record-first
    //    loses the increment on a crash and UNDER-counts — blind toward free,
    //    the pattern this whole feature exists to remove. Limiter-first
    //    double-counts on a requeue and OVER-counts, which errs toward
    //    refusing. For a cost control that is the safe direction, and it
    //    composes with the honest-unavailable path. It looks arbitrary; it is
    //    not. Do not "fix" it into the other order.
    //
    // A requeued job that calls the provider again SHOULD count again: that is
    // real money spent twice. Charging the user is a separate ledger, keyed
    // `(jobId, chunkIndex)`; this counter is not that ledger.
    const spentUsage = result.results?.ai?.usage;
    if (spentUsage) {
      const tokens = aiSpendTokens(spentUsage);
      if (tokens > 0) {
        // THE RETURN IS NOT DISCARDED, and that is deliberate. A permanently
        // `false` return looks identical to success at a call site that ignores
        // it — which is exactly the state this worker was in before it carried
        // the limiter's configuration: every spend silently recorded nothing
        // while twenty-six tests stayed green. `unrecorded` is a real outcome
        // and has to be visible, the same absent-over-wrong rule the usage
        // fields follow.
        const recorded = await recordAiSpend(tokens);
        if (!recorded) {
          log({ event: "ai_spend_unrecorded", ...base });
        }
      }
    }

    if (result.ok && result.meta?.unpacked)
      log({ event: "print_not_packed", ...base });

    // The renewal was refused while the processor ran: this attempt no longer
    // owns the job. Checked AFTER the spend hook above (the tokens were spent
    // whoever owns the job) and BEFORE anything is persisted, so a stolen attempt
    // never writes an artifact or a terminal state.
    if (lease.rejected()) {
      if ((await refusalCause()) === "canceled") {
        await wipeInputs(inputs);
        log({ event: "canceled", ...base });
        emit(processorMetric(kind, "canceled"));
        emit(jobTerminalMetric("canceled"));
        return { outcome: "canceled", jobId: job.jobId, attempt };
      }
      emit(processorMetric(kind, "lease_lost"));
      return abandon();
    }

    if (!result.ok) {
      // A conflict from fail() means the job was canceled mid-flight; the helper
      // reports that as canceled. Otherwise it requeues (retryable, attempts left)
      // or fails terminally, wiping inputs on any terminal disposition.
      const tick = await dispatchFailure(result.error, "failed");
      emit(processorMetric(kind, processorOutcomeFromTick(tick.outcome)));
      return tick;
    }

    // Artifact-manifest / provenance gate (Phase 37). Runs only when a gate is wired,
    // AFTER the transform succeeded and BEFORE any bytes are persisted or a
    // downloadable artifact is minted, over the outputs the processor produced. A
    // bounded structural validation: an `invalid` verdict fails the job terminally
    // here, so a malformed/ambiguous output is never written to storage or exposed to
    // the client. It is structural metadata validation only — not scanning,
    // sanitization, OCR-correctness, or a lifecycle guarantee.
    // Tracks whether a manifest was actually GENERATED for a published set, so a
    // late cancellation (below) can honestly emit a `cleaned` receipt only when there
    // is a manifest to drop — never for a disabled/absent gate.
    let manifestGenerated = false;
    // The per-output content-free manifests to record ALONGSIDE the published bytes, so
    // the retrieval boundary can re-validate provenance. Populated only for a `valid`
    // set (aligned with `result.artifacts` order); left undefined when the gate is
    // absent/disabled, in which case the outputs are stored without a manifest.
    let publishManifests: readonly ArtifactManifest[] | undefined;
    if (artifactManifest) {
      const validation = artifactManifest.validate({
        tool: job.tool,
        processor: kind,
        retention: job.retention,
        artifacts: result.artifacts,
      });
      // Record the per-output verdict/reason/kind (never the filename or contents).
      for (const check of validation.checks) {
        emit(
          artifactManifestMetric(
            check.verdict,
            check.reason,
            check.manifest.outputKind,
            kind,
          ),
        );
      }
      if (validation.verdict === "invalid") {
        // A set-level reject (no_artifacts / too_many_artifacts) carries no per-output
        // check, so emit one bounded metric for it too, with an `unknown` kind.
        if (validation.checks.length === 0) {
          emit(
            artifactManifestMetric(
              "invalid",
              validation.reason,
              "unknown",
              kind,
            ),
          );
        }
        // Emit a content-free REJECTED receipt (opt-in sink) before failing. It
        // retains NO bytes — the outputs are never persisted — and carries only
        // bounded enums, a coarse size bucket, and a count. The clock is read only
        // here, only when a sink is wired.
        if (onArtifactReceipt) {
          onArtifactReceipt(
            buildArtifactReceipt({
              category: "rejected",
              reason: validation.reason,
              processor: kind,
              totalBytes: totalArtifactBytes(result.artifacts),
              artifactCount: result.artifacts.length,
              at: new Date(now()).toISOString(),
            }),
          );
        }
        // Blocked: terminal and non-retryable (the same output is produced every
        // time), inputs wiped, NO artifact written. `validation.detail` is
        // deliberately NOT propagated — the client error is fixed and content-free.
        // The single `artifact_rejected` log line is emitted by dispatchFailure's
        // terminal branch (with the error code), exactly as the soundness/scanner
        // gates log their block — so it is never double-logged here.
        const tick = await dispatchFailure(
          MALFORMED_ARTIFACT_ERROR,
          "artifact_rejected",
        );
        emit(processorMetric(kind, processorOutcomeFromTick(tick.outcome)));
        return tick;
      }
      if (validation.verdict === "valid") {
        // Every output passed the bounded provenance check. Emit a content-free
        // GENERATED receipt (opt-in sink): the honest provenance record of what was
        // about to be published. It retains no bytes — the artifacts live only as the
        // downloadable outputs written just below. The clock is read only when a sink
        // is wired.
        log({ event: "artifact_ok", ...base });
        manifestGenerated = true;
        // Carry each output's content-free manifest to the write loop below.
        publishManifests = validation.checks.map((check) => check.manifest);
        if (onArtifactReceipt) {
          onArtifactReceipt(
            buildArtifactReceipt({
              category: "generated",
              reason: "ok",
              processor: kind,
              totalBytes: totalArtifactBytes(result.artifacts),
              artifactCount: result.artifacts.length,
              at: new Date(now()).toISOString(),
            }),
          );
        }
      }
      // "skipped": the gate is disabled; publish WITHOUT claiming the outputs were validated.
    }

    // Success: persist the real artifacts, then mark the job completed. Any safe,
    // structured result metadata the processor observed (e.g. OCR page/character
    // counts, engine family, languages) is threaded onto the completion so it lands
    // on the job record and the status API. It is re-bounded at the queue's
    // persistence boundary; a processor that reports none simply completes without.
    const artifacts: JobArtifact[] = [];
    for (const [index, artifact] of result.artifacts.entries()) {
      const manifest = publishManifests?.[index];
      artifacts.push(
        await storage.writeArtifact({
          jobId: job.jobId,
          filename: artifact.filename,
          contentType: artifact.contentType,
          bytes: artifact.bytes,
          ...(manifest ? { manifest } : {}),
        }),
      );
    }

    const completion = await recordCompletion(artifacts, result.results);
    if (completion === "unknown") {
      // Nobody knows whether the job is complete, so nothing it may need is
      // deleted. If it is, its files are there; if it is not, its lease lapses and
      // it runs again from its inputs. Whichever set turns out to be spare is
      // removed by the storage retention sweep.
      log({ event: "completion_unconfirmed", ...base });
      emit(processorMetric(kind, "lease_lost"));
      return abandon();
    }
    if (completion === "refused") {
      // The job was canceled — or its lease taken by another attempt — between
      // processing and completion. Either way clean up the artifacts we just
      // wrote so nothing outlives the refusal.
      for (const artifact of artifacts) {
        await storage.deleteArtifact(artifact.artifactId);
      }
      // If a manifest was generated for this now-deleted set, emit a content-free
      // CLEANED receipt (opt-in sink): the manifest state is dropped WITH the outputs,
      // so no provenance record outlives the artifacts it described. Gated on
      // `manifestGenerated` so a disabled/absent gate never claims a phantom cleanup.
      if (manifestGenerated && onArtifactReceipt) {
        onArtifactReceipt(
          buildArtifactReceipt({
            category: "cleaned",
            reason: "ok",
            processor: kind,
            totalBytes: totalArtifactBytes(result.artifacts),
            artifactCount: result.artifacts.length,
            at: new Date(now()).toISOString(),
          }),
        );
      }
      if ((await refusalCause()) === "lost") {
        // Not a cancellation: the job lives on under another attempt, which
        // still needs its inputs.
        emit(processorMetric(kind, "lease_lost"));
        return abandon();
      }
      await wipeInputs(inputs);
      log({ event: "canceled", ...base });
      emit(processorMetric(kind, "canceled"));
      emit(jobTerminalMetric("canceled"));
      return { outcome: "canceled", jobId: job.jobId, attempt };
    }

    await wipeInputs(inputs);
    log({ event: "completed", ...base });
    emit(processorMetric(kind, "completed"));
    emit(jobTerminalMetric("completed"));
    return { outcome: "completed", jobId: job.jobId, attempt };
  }

  async function drain(maxTicks = DEFAULT_DRAIN_CAP): Promise<ExecutorTick[]> {
    const ticks: ExecutorTick[] = [];
    for (let i = 0; i < maxTicks; i++) {
      const tick = await runOnce();
      ticks.push(tick);
      if (tick.outcome === "idle" || tick.outcome === "error") break;
    }
    return ticks;
  }

  return { runOnce, drain };
}
