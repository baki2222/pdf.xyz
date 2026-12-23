/**
 * Presentational building blocks for the **worker operations dashboard** — the
 * operator counterpart to the user-facing capability summary on `/status`. Where
 * {@link SystemStatus} answers "can the worker do this for me?", these render the
 * `/api/worker/operations` snapshot's answer to "is the stack healthy, and what is
 * the one next action?".
 *
 * Two hard rules shape this module:
 *
 *  1. **RSC-safe.** No hooks, no client state — every component renders from props
 *     alone (like `status-ui.tsx`), so the client dashboard shell can drop them in
 *     and a server component or a test can render them from a fixture.
 *
 *  2. **Client-canonical copy, never server prose.** The snapshot is content-free
 *     by construction, but this UI still refuses to render any server-provided
 *     free-form string. It reads ONLY the bounded enums (`health`,
 *     `recommendedAction`, each subsystem `id`/`health`, the proof tri-states, the
 *     lifecycle verdict) and clamped integer counts, then maps them to copy authored
 *     *here*. A malformed or hostile response — an injected endpoint, object key,
 *     filename, or secret in any `detail` field — therefore has nowhere to surface:
 *     unrecognized enum values degrade to a safe fallback and every rendered word is
 *     ours. {@link normalizeSnapshot} is the single choke point that enforces this.
 */

import type { ReactNode } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Boxes,
  CheckCircle2,
  CircleSlash,
  Clock,
  Cpu,
  Database,
  Gauge,
  Layers,
  Minimize2,
  MinusCircle,
  RotateCw,
  ScanSearch,
  ScanText,
  ServerCog,
  ShieldCheck,
  Trash2,
  Workflow,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import type { WorkerMode } from "@/lib/workers/mode";
import type {
  HealthClass,
  ProofAvailability,
  RecommendedAction,
  SnapshotLoopOutcome,
  SnapshotSubsystemId,
  DaemonLivenessState,
  HeartbeatAgeBucket,
  HeartbeatMode,
  HeartbeatSource,
  WorkerOperationsSnapshot,
  CleanupEvidenceState,
  CleanupEvidenceProvider,
  CleanupEvidenceFreshness,
  CleanupEvidenceAge,
  CleanupEvidenceReportKind,
} from "@/lib/workers/observability";
import { CLEANUP_EVIDENCE_AGE_DAYS } from "@/lib/workers/cleanup-evidence/types";
import { cn } from "@/lib/utils";
import { StatusBadge, StatusCard, type StatusTone } from "./status-ui";
import { AlertPostureCallout, normalizeAlertPosture } from "./alert-posture";

/* ------------------------------------------------------------------ *
 *  Safe, normalized view model (the privacy choke point)
 * ------------------------------------------------------------------ */

type LoopMode = SnapshotLoopOutcome["mode"];
type LoopReason = SnapshotLoopOutcome["reason"];
/** The lifecycle verification verdict, widened to include the not-checked case. */
type Verdict = "verified" | "drift" | "unknown";

/** A subsystem reduced to exactly what we trust to render: an id + a health class. */
export interface SafeSubsystem {
  readonly id: SnapshotSubsystemId;
  readonly health: HealthClass;
}

/** A loop outcome reduced to a bounded mode/reason + clamped non-negative counts. */
export interface SafeLoop {
  readonly mode: LoopMode | null;
  readonly reason: LoopReason | null;
  readonly health: HealthClass;
  readonly ticks: number;
  readonly completed: number;
  readonly failed: number;
  readonly requeued: number;
  readonly canceled: number;
  readonly idle: number;
  readonly errors: number;
}

export interface SafeDaemonLiveness {
  readonly state: DaemonLivenessState;
  readonly source: HeartbeatSource;
  readonly lastSeen: HeartbeatAgeBucket | null;
  readonly mode: HeartbeatMode | null;
}

/** Cleanup evidence posture reduced to exactly the bounded enums the dashboard renders. */
export interface SafeCleanupEvidence {
  readonly state: CleanupEvidenceState;
  readonly provider: CleanupEvidenceProvider;
  readonly freshness: CleanupEvidenceFreshness;
  readonly age: CleanupEvidenceAge;
  readonly reportKind: CleanupEvidenceReportKind;
}

/**
 * The fully-sanitized projection the dashboard renders. Every field is a bounded
 * enum, a boolean, a clamped integer, or `null` — there is nowhere to put a string
 * the server chose, so nothing the server chose can reach the DOM.
 */
export interface SafeOperationsView {
  readonly vantage: "web" | "worker";
  /** The bounded snapshot schema version (a small integer; 0 when absent/garbage). */
  readonly schemaVersion: number;
  readonly mode: WorkerMode | null;
  readonly drainable: boolean;
  readonly daemonObserved: boolean;
  readonly daemon: SafeDaemonLiveness;
  readonly health: HealthClass;
  readonly recommendedAction: RecommendedAction | null;
  readonly subsystems: SafeSubsystem[];
  readonly proofs: {
    compressionDeep: ProofAvailability;
    ocr: ProofAvailability;
  };
  readonly lifecycleVerification: { verdict: Verdict; health: HealthClass };
  readonly cleanupEvidence: SafeCleanupEvidence;
  readonly lastLoop: SafeLoop | null;
}

/* ------------------------------------------------------------------ *
 *  Copy + presentation maps — the client-authored source of truth. Every
 *  `Record<Enum, …>` is exhaustive by type: adding an enum value to the schema
 *  fails the build here until copy is written, so the UI can never silently render
 *  an unlabeled state.
 * ------------------------------------------------------------------ */

const HEALTH_META: Record<
  HealthClass,
  { tone: StatusTone; label: string; caption: string; icon: LucideIcon }
> = {
  ok: { tone: "ok", label: "Healthy", caption: "Healthy", icon: CheckCircle2 },
  warn: {
    tone: "warn",
    label: "Degraded",
    caption: "Needs attention",
    icon: AlertTriangle,
  },
  blocked: {
    tone: "danger",
    label: "Blocked",
    caption: "Blocked",
    icon: CircleSlash,
  },
  unknown: {
    tone: "muted",
    label: "Unknown",
    caption: "Not observable here",
    icon: MinusCircle,
  },
};

/** One-line overall summary per health class (client-authored, content-free). */
const HEALTH_SUMMARY: Record<HealthClass, string> = {
  ok: "Everything this app can observe is healthy.",
  warn: "Degraded — a recommended fix is outstanding.",
  blocked: "Blocked — a worker cannot run correctly here.",
  unknown: "Worker health is unknown from this vantage.",
};

const MODE_LABEL: Record<WorkerMode, string> = {
  disabled: "Disabled",
  "remote-configured": "Remote configured",
  "local-dev": "Local-dev",
};

const DAEMON_LIVENESS_META: Record<
  DaemonLivenessState,
  { tone: StatusTone; label: string; detail: string }
> = {
  observed: {
    tone: "ok",
    label: "Fresh heartbeat",
    detail:
      "A daemon published a fresh content-free heartbeat through the configured provider.",
  },
  stale: {
    tone: "warn",
    label: "Stale heartbeat",
    detail:
      "A heartbeat exists but is older than the freshness window. Confirm the worker process and broker connectivity.",
  },
  unknown: {
    tone: "warn",
    label: "No fresh heartbeat",
    detail:
      "Heartbeat observation is enabled, but no fresh daemon beat is visible from the web vantage.",
  },
  disabled: {
    tone: "muted",
    label: "Observation disabled",
    detail:
      "No heartbeat provider is enabled here, so the web app still cannot observe a separate worker daemon.",
  },
};

const HEARTBEAT_SOURCE_LABEL: Record<HeartbeatSource, string> = {
  "queue-broker": "Queue broker",
  self: "Worker process",
  none: "None",
};

const HEARTBEAT_AGE_LABEL: Record<HeartbeatAgeBucket, string> = {
  "under-30s": "Under 30s",
  "under-2m": "Under 2m",
  "under-10m": "Under 10m",
  "over-10m": "Over 10m",
};

const HEARTBEAT_MODE_LABEL: Record<HeartbeatMode, string> = {
  starting: "Starting",
  loop: "Looping",
  drain: "Draining",
  once: "Single tick",
  check: "Checking",
  "dry-run": "Dry run",
};

const SUBSYSTEM_META: Record<
  SnapshotSubsystemId,
  { label: string; description: string; icon: LucideIcon }
> = {
  drainability: {
    label: "Drainability",
    description:
      "Whether a worker can claim and complete jobs here (queue + storage configured).",
    icon: Workflow,
  },
  storage: {
    label: "Object storage",
    description: "Where a worker reads inputs and writes artifacts.",
    icon: Database,
  },
  queue: {
    label: "Job queue",
    description: "The broker a worker drains jobs from.",
    icon: Layers,
  },
  "compression-engine": {
    label: "Compression engine",
    description:
      "Lossless repack always works; deep compression needs a native engine on the worker.",
    icon: Minimize2,
  },
  ocr: {
    label: "OCR",
    description:
      "The OCR engine + runner on the secure worker — not observable from the web.",
    icon: ScanText,
  },
  "malware-scan": {
    label: "Malware scanning",
    description: "The optional scan gate applied to inputs before processing.",
    icon: ScanSearch,
  },
  "rate-limit": {
    label: "Rate limiting",
    description:
      "The optional abuse guard on the public API. Deliberately off is healthy; selected-but-not-enforcing (a bad store config, or a store failing open) is the warning.",
    icon: Gauge,
  },
  "worker-capability": {
    label: "Advertised capabilities",
    description:
      "Whether the worker image that is RUNNING carries what the product's copy promises. A worker can be alive, drainable and healthy on every other row and still be an older build — measured once at nine days, while the FAQ described a feature the running image did not contain. Unknown here means no worker answered, or one that has just started is still proving what it can do; neither is the same as fine.",
    icon: Boxes,
  },
  "ai-spend": {
    label: "AI spend ceiling",
    description:
      "The global daily cap on AI tokens — a cost control, not a per-visitor limit. Healthy means the tier that records spend and the tier that reads it have been shown to share one budget; a reached ceiling is the control working.",
    icon: Gauge,
  },
  lifecycle: {
    label: "Lifecycle backstop",
    description:
      "The bucket retention policy that auto-deletes objects at the privacy ceiling.",
    icon: Clock,
  },
  "lifecycle-verification": {
    label: "Lifecycle verification",
    description:
      "Checked evidence that the retention backstop is enforced as generated.",
    icon: ShieldCheck,
  },
  "cleanup-evidence": {
    label: "Cleanup evidence",
    description:
      "Whether a fresh content-free cleanup report shows storage-artifact cleanup is working — read from an operator's own report summary, never the cloud.",
    icon: Trash2,
  },
  guardrails: {
    label: "Deployment guardrails",
    description:
      "Production configuration checks the worker runs before it starts.",
    icon: ServerCog,
  },
  "daemon-loop": {
    label: "Daemon loop",
    description:
      "The most recent in-process worker loop outcome — not observable from the web.",
    icon: RotateCw,
  },
};

/** Canonical render order (pipeline order): entry → engine → retention → runtime. */
/**
 * The render order of the subsystem grid.
 *
 * IT MUST LIST EVERY SUBSYSTEM, and until this commit nothing made it. The
 * declared type was `SnapshotSubsystemId[]` — which checks that each entry is
 * VALID, never that the set is COMPLETE — and the renderer maps over this array,
 * so an id missing here is silently dropped from the UI entirely. A test one
 * layer up carried the comment "this pins SUBSYSTEM_ORDER, which no type
 * forces", pinning exactly one id; a comment naming a hole is not a guard, and
 * the next subsystem added (this file's own `ai-spend`) would have vanished
 * without a single failure.
 *
 * `satisfies` plus the exhaustiveness assertion below is the same brace the
 * ops-check ingest lists already use: adding a `SnapshotSubsystemId` now fails
 * to compile until it is placed here deliberately.
 */
const SUBSYSTEM_ORDER = [
  "drainability",
  "storage",
  "queue",
  "compression-engine",
  "ocr",
  "malware-scan",
  "rate-limit",
  "ai-spend",
  "lifecycle",
  "lifecycle-verification",
  "cleanup-evidence",
  "guardrails",
  "daemon-loop",
  "worker-capability",
] as const satisfies readonly SnapshotSubsystemId[];

/** `never` iff every subsystem id appears in the order above. */
type AssertNever<T extends never> = T;
type _SubsystemOrderIsExhaustive = AssertNever<
  Exclude<SnapshotSubsystemId, (typeof SUBSYSTEM_ORDER)[number]>
>;

const RECOMMENDED_ACTION_COPY: Record<
  RecommendedAction,
  { title: string; detail: string }
> = {
  none: {
    title: "No action required",
    detail: "Everything observable from this vantage is healthy.",
  },
  "configure-providers": {
    title: "Configure the queue and storage",
    detail:
      "Neither the job queue nor object storage is configured, so no worker can run here yet. Configure both to make the queue drainable.",
  },
  "configure-storage": {
    title: "Configure object storage",
    detail:
      "Object storage isn't configured, so a worker has nowhere to read inputs from or write artifacts to. Configure it to make the queue drainable.",
  },
  "configure-queue": {
    title: "Configure the job queue",
    detail:
      "The job queue isn't configured, so a worker has nothing to drain. Configure it to make the queue drainable.",
  },
  "fix-guardrail": {
    title: "Fix a deployment guardrail",
    detail:
      "A production guardrail reports an error, so the worker refuses to start. Inspect the guardrail codes (worker:daemon --check) and fix the flagged configuration.",
  },
  "install-deep-engine": {
    title: "Install a deep-compression engine",
    detail:
      "Deep compression is enabled but no native engine is installed on the worker, so deep jobs can't run (lossless still works). Install an engine or disable deep.",
  },
  "install-ocr-engine": {
    title: "Install the OCR engine",
    detail:
      "OCR is opted in but no engine is installed on the worker, so OCR jobs would fail as not-implemented. Install the OCR engine or turn OCR off.",
  },
  "fix-scanner": {
    title: "Fix the malware scanner",
    detail:
      "A malware scanner is selected but its configuration is missing or malformed, so inputs wouldn't be scanned. Fix the scanner configuration.",
  },
  "enable-per-client-identity": {
    title: "Enable per-client rate limiting",
    detail:
      "The limiter is enforcing, but counts every caller in one shared bucket, so the published budgets apply to all traffic combined rather than per visitor. It needs both trusted client identity and a key salt identical on every instance.",
  },
  "verify-ai-spend-ceiling": {
    title: "Verify the AI spend ceiling",
    detail:
      "Total AI spend is not demonstrably bounded here: either no limiter applies the global ceiling in this tier, or no counter written by the tier that records spend has been read back. The per-visitor AI allowance is a fairness device and does not cap total cost.",
  },
  "declare-lifecycle": {
    title: "Declare a retention backstop",
    detail:
      "No retention/lifecycle backstop is declared, so bucket auto-deletion is unknown here. Generate a policy, apply it out-of-band, and declare it.",
  },
  "verify-lifecycle": {
    title: "Verify the retention backstop",
    detail:
      "A retention/lifecycle backstop is declared but not yet asserted valid. Verify it against the bucket and mark it validated so the backstop is trusted.",
  },
  "reconcile-lifecycle-drift": {
    title: "Reconcile retention drift",
    detail:
      "A verified observed configuration shows the retention backstop does not hold as generated, so objects can outlive the privacy ceiling. Reconcile the drift.",
  },
  "investigate-loop-errors": {
    title: "Investigate worker loop errors",
    detail:
      "The last worker loop hit queue or transient errors. Check broker reachability and the executor logs; retryable failures are left for redelivery.",
  },
  "investigate-worker-liveness": {
    title: "Investigate worker liveness",
    detail:
      "Liveness observation is enabled, but no fresh daemon heartbeat is visible. Check the worker process, broker reachability, and heartbeat configuration before trusting remote processing.",
  },
  "confirm-worker-deployment": {
    title: "Confirm a worker is deployed",
    detail:
      "Everything this app can observe is healthy, but a worker daemon runs out-of-band and its liveness cannot be seen from here. Confirm a worker is deployed and draining.",
  },
};

/** Fallback shown if the server ever reports an action outside the known enum. */
const GENERIC_ACTION_COPY = {
  title: "Review the worker configuration",
  detail:
    "The worker reported a recommended action this dashboard doesn't recognize. Review the worker logs and deployment configuration.",
} as const;

const PROOF_META: Record<
  ProofAvailability,
  { tone: StatusTone; label: string; icon: LucideIcon }
> = {
  available: { tone: "ok", label: "Available", icon: CheckCircle2 },
  unavailable: { tone: "muted", label: "Unavailable", icon: MinusCircle },
  unknown: { tone: "muted", label: "Unknown from here", icon: MinusCircle },
};

const VERDICT_META: Record<
  Verdict,
  { tone: StatusTone; label: string; detail: string }
> = {
  verified: {
    tone: "ok",
    label: "Verified",
    detail:
      "A supplied observed configuration verifies: every generated backstop rule is enforced at least as strongly as generated.",
  },
  drift: {
    tone: "warn",
    label: "Drift detected",
    detail:
      "A supplied observed configuration shows drift: at least one generated backstop rule is missing, weaker, or disabled, so objects can outlive the privacy ceiling.",
  },
  unknown: {
    tone: "muted",
    label: "Not checked",
    detail:
      "No observed bucket configuration was supplied, so the retention backstop has not been checked against evidence here.",
  },
};

/** Client-authored copy for each cleanup evidence state — the single source of truth. */
const CLEANUP_EVIDENCE_META: Record<
  CleanupEvidenceState,
  { tone: StatusTone; label: string; detail: string }
> = {
  disabled: {
    tone: "muted",
    label: "Not monitored",
    detail:
      "Cleanup evidence monitoring isn't configured here. Point it at a content-free cleanup-check or artifact-cleanup report summary to watch cleanup posture.",
  },
  "not-configured": {
    tone: "muted",
    label: "No storage to clean",
    detail:
      "A cleanup report is configured, but it reports no object storage in this deployment, so there's nothing to clean up or monitor.",
  },
  healthy: {
    tone: "ok",
    label: "Verified",
    detail:
      "A fresh cleanup report shows storage-artifact cleanup is verified — every should-be-gone artifact is confirmed absent (or the dry-run sweep found nothing to reconcile).",
  },
  stale: {
    tone: "warn",
    label: "Stale / missing",
    detail:
      "The configured cleanup report is older than the freshness window, missing, or carries no usable timestamp, so there's no fresh proof of cleanup. Confirm the generating job runs on schedule.",
  },
  warning: {
    tone: "warn",
    label: "Drift",
    detail:
      "A fresh cleanup report shows drift: an artifact is still present past its retention window and reap grace, so the bucket lifecycle backstop hasn't removed it. Reconcile it out-of-band.",
  },
  critical: {
    tone: "danger",
    label: "Breach",
    detail:
      "A fresh cleanup report shows a breach: a positively should-be-gone artifact (a tombstoned-but-present object, or an invalid record) is present. Reconcile it out-of-band and confirm active deletion / the lifecycle backstop.",
  },
  unknown: {
    tone: "muted",
    label: "Inconclusive",
    detail:
      "A fresh cleanup report is inconclusive — cleanup couldn't be proven this run (present-but-denied awaiting reap, no evidence, or no storage backend).",
  },
  invalid: {
    tone: "danger",
    label: "Report invalid",
    detail:
      "The configured cleanup report is unreadable, malformed, or isn't a recognized content-free summary (or is a raw export pointed at by mistake). Point the monitor at a worker:cleanup-check or worker:artifact-cleanup JSON summary — never a raw export.",
  },
};

const CLEANUP_EVIDENCE_PROVIDER_LABEL: Record<CleanupEvidenceProvider, string> =
  {
    "local-dev": "Local-dev store",
    "remote-configured": "Object storage",
    "not-configured": "No storage",
    unknown: "Unknown",
  };

const CLEANUP_EVIDENCE_FRESHNESS_LABEL: Record<
  CleanupEvidenceFreshness,
  string
> = {
  fresh: "Fresh",
  stale: "Stale",
  unknown: "No timestamp",
};

const CLEANUP_EVIDENCE_AGE_LABEL: Record<CleanupEvidenceAge, string> = {
  "under-1h": "Under 1h",
  "1-24h": "Under 24h",
  "1-7d": `1–${CLEANUP_EVIDENCE_AGE_DAYS} days`,
  "over-7d": `Over ${CLEANUP_EVIDENCE_AGE_DAYS} days`,
  unknown: "Unknown",
};

const CLEANUP_EVIDENCE_REPORT_KIND_LABEL: Record<
  CleanupEvidenceReportKind,
  string
> = {
  "cleanup-check": "Absence verifier",
  "artifact-cleanup": "Dry-run sweeper",
  none: "None",
};

const LOOP_MODE_LABEL: Record<LoopMode, string> = {
  once: "Single tick",
  drain: "Drain",
  loop: "Continuous loop",
};

const LOOP_REASON_LABEL: Record<LoopReason, string> = {
  once: "Ran a single tick",
  drained: "Observed an idle queue and stopped",
  max_ticks: "Reached the tick cap",
  stopped: "Cooperative stop signal fired",
  queue_error: "Hit a queue error it will not retry",
};

/* ------------------------------------------------------------------ *
 *  Normalization — coerce an arbitrary response into the safe view.
 * ------------------------------------------------------------------ */

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Return `value` when it is a key of `allowed`, else `fallback`. */
function asEnum<T extends string>(
  value: unknown,
  allowed: Record<T, unknown>,
  fallback: T,
): T {
  return typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(allowed, value)
    ? (value as T)
    : fallback;
}

/** Return `value` when it is a key of `allowed`, else `null` (no invention). */
function asEnumOrNull<T extends string>(
  value: unknown,
  allowed: Record<T, unknown>,
): T | null {
  return typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(allowed, value)
    ? (value as T)
    : null;
}

/** Clamp to a finite, non-negative integer; anything else becomes 0. */
function asCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : 0;
}

/**
 * Reduce an arbitrary `/api/worker/operations` response to the {@link
 * SafeOperationsView} the dashboard renders. This is the *only* place a raw
 * response is read, and it reads exclusively bounded enums, booleans, and clamped
 * integers — every string a client sees afterwards is authored in this module. An
 * unrecognized enum degrades to a safe fallback (`unknown` health, a `null` action
 * that renders generic copy), never to a rendered server string.
 */
export function normalizeSnapshot(raw: unknown): SafeOperationsView {
  const src = isObject(raw) ? raw : {};

  const subsystems: SafeSubsystem[] = [];
  const seen = new Set<SnapshotSubsystemId>();
  if (Array.isArray(src.subsystems)) {
    for (const entry of src.subsystems) {
      if (!isObject(entry)) continue;
      const id = asEnumOrNull(entry.id, SUBSYSTEM_META);
      if (id === null || seen.has(id)) continue;
      seen.add(id);
      subsystems.push({
        id,
        health: asEnum(entry.health, HEALTH_META, "unknown"),
      });
    }
  }

  const proofsSrc = isObject(src.proofs) ? src.proofs : {};
  const daemonSrc = isObject(src.daemon) ? src.daemon : {};
  const lifecycleSrc = isObject(src.lifecycleVerification)
    ? src.lifecycleVerification
    : {};
  const cleanupSrc = isObject(src.cleanupEvidence) ? src.cleanupEvidence : {};

  let lastLoop: SafeLoop | null = null;
  if (isObject(src.lastLoop)) {
    const l = src.lastLoop;
    lastLoop = {
      mode: asEnumOrNull(l.mode, LOOP_MODE_LABEL),
      reason: asEnumOrNull(l.reason, LOOP_REASON_LABEL),
      health: asEnum(l.health, HEALTH_META, "unknown"),
      ticks: asCount(l.ticks),
      completed: asCount(l.completed),
      failed: asCount(l.failed),
      requeued: asCount(l.requeued),
      canceled: asCount(l.canceled),
      idle: asCount(l.idle),
      errors: asCount(l.errors),
    };
  }

  return {
    vantage: src.vantage === "worker" ? "worker" : "web",
    schemaVersion: asCount(src.version),
    mode: asEnumOrNull(src.mode, MODE_LABEL),
    drainable: src.drainable === true,
    daemonObserved: src.daemonObserved === true,
    daemon: {
      state: asEnum(daemonSrc.state, DAEMON_LIVENESS_META, "disabled"),
      source: asEnum(daemonSrc.source, HEARTBEAT_SOURCE_LABEL, "none"),
      lastSeen: asEnumOrNull(daemonSrc.lastSeen, HEARTBEAT_AGE_LABEL),
      mode: asEnumOrNull(daemonSrc.mode, HEARTBEAT_MODE_LABEL),
    },
    health: asEnum(src.health, HEALTH_META, "unknown"),
    recommendedAction: asEnumOrNull(
      src.recommendedAction,
      RECOMMENDED_ACTION_COPY,
    ),
    subsystems,
    proofs: {
      compressionDeep: asEnum(proofsSrc.compressionDeep, PROOF_META, "unknown"),
      ocr: asEnum(proofsSrc.ocr, PROOF_META, "unknown"),
    },
    lifecycleVerification: {
      verdict: asEnum(lifecycleSrc.verdict, VERDICT_META, "unknown"),
      health: asEnum(lifecycleSrc.health, HEALTH_META, "unknown"),
    },
    cleanupEvidence: {
      state: asEnum(cleanupSrc.state, CLEANUP_EVIDENCE_META, "disabled"),
      provider: asEnum(
        cleanupSrc.provider,
        CLEANUP_EVIDENCE_PROVIDER_LABEL,
        "unknown",
      ),
      freshness: asEnum(
        cleanupSrc.freshness,
        CLEANUP_EVIDENCE_FRESHNESS_LABEL,
        "unknown",
      ),
      age: asEnum(cleanupSrc.age, CLEANUP_EVIDENCE_AGE_LABEL, "unknown"),
      reportKind: asEnum(
        cleanupSrc.reportKind,
        CLEANUP_EVIDENCE_REPORT_KIND_LABEL,
        "none",
      ),
    },
    lastLoop,
  };
}

/* ------------------------------------------------------------------ *
 *  Small shared presentational pieces
 * ------------------------------------------------------------------ */

/** A presence-only pill for an SLO {@link HealthClass}. */
export function HealthBadge({ health }: { health: HealthClass }) {
  const meta = HEALTH_META[health];
  return <StatusBadge tone={meta.tone} label={meta.label} />;
}

/** A compact fact pill (e.g. "Vantage · web"). Bounded label + value only. */
function FactPill({ label, value }: { label: string; value: string }) {
  return (
    <span className="border-line bg-wash text-fg rounded-tag inline-flex items-center gap-1.5 border px-2.5 py-0.5 text-[11px]">
      <span className="text-muted">{label}</span>
      {value}
    </span>
  );
}

/* ------------------------------------------------------------------ *
 *  Cards
 * ------------------------------------------------------------------ */

/**
 * The overall operations health card: the SLO health class a pager reads, a
 * content-free summary, and the load-bearing honesty facts (vantage, mode,
 * drainability). "Drainable" means a worker *could* run here — never that one is.
 */
export function OperationsHealthCard({ view }: { view: SafeOperationsView }) {
  const meta = HEALTH_META[view.health];
  const Icon = meta.icon;
  return (
    <div className="bg-panel border-line rounded-panel flex flex-col gap-4 border p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span
            className={cn(
              "rounded-ctl grid size-10 place-items-center border",
              TILE_TONE[meta.tone],
            )}
          >
            <Icon className="size-5" aria-hidden />
          </span>
          <div className="flex flex-col">
            <span className="text-faint font-mono text-[0.7rem] font-medium tracking-[0.18em] uppercase">
              Worker operations
            </span>
            <span className="text-fg text-lg font-semibold">{meta.label}</span>
          </div>
        </div>
        <HealthBadge health={view.health} />
      </div>

      <p className="text-muted text-sm leading-relaxed">
        {HEALTH_SUMMARY[view.health]}
      </p>

      <div className="flex flex-wrap gap-1.5">
        <FactPill
          label="Vantage"
          value={view.vantage === "worker" ? "worker" : "web"}
        />
        {view.mode && <FactPill label="Mode" value={MODE_LABEL[view.mode]} />}
        <FactPill label="Drainable" value={view.drainable ? "Yes" : "No"} />
        <FactPill
          label="Worker process"
          value={view.daemonObserved ? "Observed" : "Not observable"}
        />
      </div>
    </div>
  );
}

/** Tone → soft tile background (for the larger health/action tiles). */
const TILE_TONE: Record<StatusTone, string> = {
  ok: "border-ok/40 bg-ok/10 text-ok",
  warn: "border-warn/40 bg-warn/10 text-warn",
  danger: "border-err/40 bg-err/10 text-err",
  info: "border-info/40 bg-info/10 text-info",
  muted: "border-line bg-wash text-muted",
};

/**
 * The single, safe recommended next action — the highest-priority thing to fix, so
 * an operator is pointed at *one* step rather than a wall of facets. Toned by the
 * overall health: a `blocked` stack shows red, a `warn` shows amber, and the healthy
 * "confirm a worker is deployed" residual shows as a calm informational note.
 *
 * `alertsOutstanding` is the same honesty rule the CLI report applies: the ranked
 * ladder deliberately does not rank the monitoring subsystems (cleanup evidence,
 * rate limiting), so its action can be `none` while the alert posture directly
 * above warns. When that happens this callout must not assert that everything is
 * healthy — it points at the alert posture instead.
 */
const NO_FIX_TO_OFFER_COPY = {
  title: "Start with the alert posture above",
  detail:
    "The ranked next action has no further fix to add here — the alert posture lists what needs attention.",
} as const;

export function RecommendedActionCallout({
  view,
  alertsOutstanding = false,
}: {
  view: SafeOperationsView;
  /** True when the attached alert report's severity is warn/critical. */
  alertsOutstanding?: boolean;
}) {
  const healthyClaim =
    view.recommendedAction === "none" ||
    view.recommendedAction === "confirm-worker-deployment";
  const overridden = alertsOutstanding && healthyClaim;

  const copy = overridden
    ? NO_FIX_TO_OFFER_COPY
    : view.recommendedAction
      ? RECOMMENDED_ACTION_COPY[view.recommendedAction]
      : GENERIC_ACTION_COPY;

  // The healthy web residual is informational, not a problem to fix — unless
  // alerts are outstanding, in which case reassurance would be a false claim.
  const tone: StatusTone = overridden
    ? "warn"
    : view.recommendedAction === "none"
      ? "ok"
      : view.recommendedAction === "confirm-worker-deployment"
        ? "info"
        : view.health === "blocked"
          ? "danger"
          : view.health === "unknown"
            ? "muted"
            : "warn";

  const Icon =
    tone === "ok" ? CheckCircle2 : tone === "info" ? ArrowRight : Wrench;

  return (
    <div
      className={cn(
        "rounded-panel flex items-start gap-3 border p-4",
        CALLOUT_TONE[tone],
      )}
    >
      <span
        className={cn(
          "rounded-ctl mt-0.5 grid size-8 shrink-0 place-items-center border",
          TILE_TONE[tone],
        )}
      >
        <Icon className="size-4" aria-hidden />
      </span>
      <div className="flex flex-col gap-1">
        <span className="text-faint font-mono text-[0.7rem] font-medium tracking-[0.18em] uppercase">
          Recommended next action
        </span>
        <p className="text-fg text-sm font-semibold">{copy.title}</p>
        <p className="text-muted text-sm leading-relaxed">{copy.detail}</p>
      </div>
    </div>
  );
}

const CALLOUT_TONE: Record<StatusTone, string> = {
  ok: "border-ok/30 bg-ok/5",
  warn: "border-warn/30 bg-warn/5",
  danger: "border-err/30 bg-err/5",
  info: "border-info/30 bg-info/5",
  muted: "border-line bg-wash",
};

/**
 * The load-bearing honesty caveat, now liveness-aware (Phase 30). It renders one of
 * four honest states, keyed off the classified `daemon.state`, and NEVER over-claims:
 *  - `observed` — a worker is genuinely visible (the worker vantage observes itself;
 *    from the web a fresh heartbeat proves a daemon is running out-of-band);
 *  - `stale`/`unknown` — observation is enabled but no fresh beat is visible: a real,
 *    actionable warning that still does not assert the worker is down;
 *  - `disabled` — the honest web residual: liveness observation is off, so an absent
 *    heartbeat says nothing (it does NOT mean the worker is down).
 * Every word is authored here; no server string reaches the DOM.
 */
export function DaemonObservabilityCaveat({
  daemon,
}: {
  daemon: SafeDaemonLiveness;
}) {
  // Observed: a worker is genuinely visible.
  if (daemon.state === "observed") {
    return (
      <div className="border-ok/40 bg-ok/10 text-ok rounded-panel flex items-start gap-3 border p-4 text-sm">
        <Cpu className="mt-0.5 size-4 shrink-0" aria-hidden />
        <p className="leading-relaxed">
          {daemon.source === "self"
            ? "A worker process is observable from this vantage — these figures include its real host probes and last-loop counters."
            : "A worker process is observable: a daemon published a fresh, content-free liveness heartbeat, so this app can see a live worker draining out-of-band. A recent beat proves the daemon is running — it does not by itself prove every job succeeds."}
        </p>
      </div>
    );
  }
  // Stale / no fresh beat, but observation IS enabled — a real, actionable warning.
  if (daemon.state === "stale" || daemon.state === "unknown") {
    return (
      <div
        className="border-warn/40 bg-warn/10 text-warn rounded-panel flex items-start gap-3 border p-4 text-sm"
        role="note"
      >
        <Cpu className="mt-0.5 size-4 shrink-0" aria-hidden />
        <div className="flex flex-col gap-1">
          <p className="font-semibold">
            {daemon.state === "stale"
              ? "A worker heartbeat has gone stale"
              : "No recent worker heartbeat"}
          </p>
          <p className="leading-relaxed">
            Worker liveness observation is enabled, but{" "}
            {daemon.state === "stale"
              ? "the last heartbeat is older than the freshness window"
              : "no recent heartbeat is visible"}
            , so the worker may have stopped or isn&apos;t beating. This does{" "}
            <span className="font-medium">not</span> by itself confirm the
            worker is down — check the daemon&apos;s own logs and your process
            supervisor.
          </p>
        </div>
      </div>
    );
  }
  // Disabled: the honest web residual (proven copy — the app never becomes the daemon).
  return (
    <div
      className="border-info/40 bg-info/10 text-info rounded-panel flex items-start gap-3 border p-4 text-sm"
      role="note"
    >
      <Cpu className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="flex flex-col gap-1">
        <p className="font-semibold">
          This dashboard can&apos;t see a running worker
        </p>
        <p className="leading-relaxed">
          <span className="font-medium">daemonObserved is false</span> because
          liveness observation is not enabled here (this is the web vantage; the
          app never becomes the worker daemon).{" "}
          <span className="font-medium">
            False here means &ldquo;this app cannot observe a separate worker
            process&rdquo;
          </span>{" "}
          — it does <span className="font-medium">not</span> mean the worker is
          down. To confirm a worker is actually deployed and draining, check the
          daemon&apos;s own logs and your process supervisor.
        </p>
      </div>
    </div>
  );
}

export function DaemonLivenessCard({ daemon }: { daemon: SafeDaemonLiveness }) {
  const meta = DAEMON_LIVENESS_META[daemon.state];
  return (
    <StatusCard
      title="Worker liveness heartbeat"
      icon={Cpu}
      badge={<StatusBadge tone={meta.tone} label={meta.label} />}
    >
      <div className="flex flex-col gap-3">
        <p className="text-muted text-sm leading-relaxed">{meta.detail}</p>
        <div className="flex flex-wrap gap-1.5 pt-1">
          <FactPill
            label="Source"
            value={HEARTBEAT_SOURCE_LABEL[daemon.source]}
          />
          <FactPill
            label="Last seen"
            value={
              daemon.lastSeen ? HEARTBEAT_AGE_LABEL[daemon.lastSeen] : "No beat"
            }
          />
          <FactPill
            label="Mode"
            value={daemon.mode ? HEARTBEAT_MODE_LABEL[daemon.mode] : "Unknown"}
          />
        </div>
      </div>
    </StatusCard>
  );
}

/** One subsystem tile: icon + label, an SLO health badge, and a static caption. */
function SubsystemTile({ sub }: { sub: SafeSubsystem }) {
  const meta = SUBSYSTEM_META[sub.id];
  const health = HEALTH_META[sub.health];
  const Icon = meta.icon;
  return (
    <div className="border-line bg-wash rounded-ctl flex flex-col gap-2 border p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-fg inline-flex items-center gap-1.5 text-xs font-medium">
          <Icon className="text-faint size-3.5" aria-hidden />
          {meta.label}
        </span>
        <StatusBadge tone={health.tone} label={health.label} />
      </div>
      <p className="text-muted text-xs leading-relaxed">{meta.description}</p>
    </div>
  );
}

/** The per-subsystem SLO breakdown, in canonical pipeline order. */
export function SubsystemGrid({ subsystems }: { subsystems: SafeSubsystem[] }) {
  const byId = new Map(subsystems.map((s) => [s.id, s] as const));
  const ordered = SUBSYSTEM_ORDER.map((id) => byId.get(id)).filter(
    (s): s is SafeSubsystem => s !== undefined,
  );
  if (ordered.length === 0) return null;
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-faint font-mono text-[0.7rem] font-medium tracking-[0.18em] uppercase">
        Subsystem health
      </h3>
      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {ordered.map((sub) => (
          <SubsystemTile key={sub.id} sub={sub} />
        ))}
      </div>
    </section>
  );
}

/**
 * The lifecycle verification rung — checked evidence (when an operator supplied an
 * observed bucket configuration) that the retention backstop is enforced as
 * generated. Usually `Not checked` from the web, which is honest, not a failure.
 */
export function LifecycleVerificationCard({ verdict }: { verdict: Verdict }) {
  const meta = VERDICT_META[verdict];
  return (
    <StatusCard
      title="Lifecycle verification"
      icon={ShieldCheck}
      badge={<StatusBadge tone={meta.tone} label={meta.label} />}
    >
      <p className="text-muted text-sm leading-relaxed">{meta.detail}</p>
    </StatusCard>
  );
}

/**
 * The cleanup evidence posture card (Phase 44) — whether a fresh, content-free cleanup report
 * summary shows storage-artifact cleanup is working. Reads ONLY bounded enums mapped to copy
 * authored here; the monitor never contacts the cloud, and this never renders a path, object key,
 * or provider string beyond the bounded provider enum. `Not monitored` (the default) is honest,
 * not a failure. Distinct from the lifecycle backstop verifier and retrieval-time expiry: this
 * monitors the OUTPUT of the Phase 42/43 cleanup tools.
 */
export function CleanupEvidenceCard({
  cleanup,
}: {
  cleanup: SafeCleanupEvidence;
}) {
  const meta = CLEANUP_EVIDENCE_META[cleanup.state];
  const monitored = cleanup.state !== "disabled";
  return (
    <StatusCard
      title="Cleanup evidence"
      icon={Trash2}
      badge={<StatusBadge tone={meta.tone} label={meta.label} />}
    >
      <div className="flex flex-col gap-3">
        <p className="text-muted text-sm leading-relaxed">{meta.detail}</p>
        {monitored && (
          <div className="flex flex-wrap gap-1.5 pt-1">
            <FactPill
              label="Report"
              value={CLEANUP_EVIDENCE_REPORT_KIND_LABEL[cleanup.reportKind]}
            />
            <FactPill
              label="Provider"
              value={CLEANUP_EVIDENCE_PROVIDER_LABEL[cleanup.provider]}
            />
            <FactPill
              label="Freshness"
              value={CLEANUP_EVIDENCE_FRESHNESS_LABEL[cleanup.freshness]}
            />
            <FactPill
              label="Age"
              value={CLEANUP_EVIDENCE_AGE_LABEL[cleanup.age]}
            />
          </div>
        )}
      </div>
    </StatusCard>
  );
}

/** A proof tri-state row (available / unavailable / unknown). */
function ProofRow({
  icon: Icon,
  label,
  proof,
}: {
  icon: LucideIcon;
  label: string;
  proof: ProofAvailability;
}) {
  const meta = PROOF_META[proof];
  return (
    <div className="border-line bg-wash rounded-ctl flex items-center justify-between gap-2 border p-3">
      <span className="text-fg inline-flex items-center gap-1.5 text-xs font-medium">
        <Icon className="text-faint size-3.5" aria-hidden />
        {label}
      </span>
      <StatusBadge tone={meta.tone} label={meta.label} />
    </div>
  );
}

/**
 * Engine / OCR proof tri-states. From the web these are honestly `Unknown from
 * here` — a separate worker image's installed engines and OCR runner cannot be
 * probed from this process; only a worker-vantage snapshot fills them in.
 */
export function ProofsCard({
  proofs,
  vantage,
}: {
  proofs: SafeOperationsView["proofs"];
  vantage: "web" | "worker";
}) {
  return (
    <StatusCard title="Engine proofs" icon={Boxes}>
      <div className="flex flex-col gap-2">
        <ProofRow
          icon={Minimize2}
          label="Deep compression"
          proof={proofs.compressionDeep}
        />
        <ProofRow icon={ScanText} label="OCR" proof={proofs.ocr} />
      </div>
      {vantage === "web" && (
        <p className="text-muted text-xs leading-relaxed">
          A separate worker image&apos;s installed engines can&apos;t be probed
          from the web, so these stay{" "}
          <span className="text-muted">unknown</span> here — a worker-vantage
          snapshot confirms them.
        </p>
      )}
    </StatusCard>
  );
}

/** A single labeled loop counter. */
function LoopStat({ label, value }: { label: string; value: number }) {
  return (
    <div className="border-line bg-wash rounded-ctl flex flex-col border px-2.5 py-2">
      <span className="text-fg tnum text-sm font-semibold">{value}</span>
      <span className="text-faint text-[0.65rem] tracking-wide uppercase">
        {label}
      </span>
    </div>
  );
}

/**
 * The last in-process worker loop outcome, classified into the same health
 * vocabulary. Only present on a worker-vantage snapshot after a run; from the web it
 * is absent (this app never runs the loop), so the dashboard renders nothing.
 */
export function LoopOutcomeCard({ loop }: { loop: SafeLoop }) {
  const meta = HEALTH_META[loop.health];
  return (
    <StatusCard
      title="Last worker loop"
      icon={RotateCw}
      badge={<StatusBadge tone={meta.tone} label={meta.caption} />}
    >
      <div className="flex flex-col gap-3">
        {(loop.mode || loop.reason) && (
          <p className="text-muted text-sm leading-relaxed">
            {loop.mode && (
              <span className="text-fg">{LOOP_MODE_LABEL[loop.mode]}</span>
            )}
            {loop.mode && loop.reason && " — "}
            {loop.reason && LOOP_REASON_LABEL[loop.reason]}
            {(loop.mode || loop.reason) && "."}
          </p>
        )}
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
          <LoopStat label="Ticks" value={loop.ticks} />
          <LoopStat label="Done" value={loop.completed} />
          <LoopStat label="Failed" value={loop.failed} />
          <LoopStat label="Requeued" value={loop.requeued} />
          <LoopStat label="Idle" value={loop.idle} />
          <LoopStat label="Errors" value={loop.errors} />
        </div>
      </div>
    </StatusCard>
  );
}

/**
 * A content-free **source / freshness** label: where this snapshot was collected
 * (`vantage`) and the bounded schema version. Like everything else on the dashboard it
 * reads ONLY bounded values (the `vantage` enum + the clamped `schemaVersion` integer),
 * so it can never carry a server-chosen string. It deliberately shows no wall-clock
 * timestamp — the data is read live on mount and on every Refresh, and a fabricated
 * "updated 3s ago" from an unsynced client clock would be less honest than stating
 * plainly that this is a live, point-in-time read.
 */
function SourceFooter({ view }: { view: SafeOperationsView }) {
  return (
    <p className="text-muted flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px]">
      <ServerCog className="text-faint size-3" aria-hidden />
      <span>
        Source: live, point-in-time{" "}
        <span className="text-muted">{view.vantage}-vantage</span> worker
        operations snapshot
      </span>
      {view.schemaVersion > 0 && (
        <span className="text-muted">· schema v{view.schemaVersion}</span>
      )}
    </p>
  );
}

/* ------------------------------------------------------------------ *
 *  Composed view
 * ------------------------------------------------------------------ */

/**
 * The full operations dashboard body, composed from a single snapshot. Takes the
 * raw response (typed as {@link WorkerOperationsSnapshot} on the happy path) and
 * normalizes it defensively before rendering, so this same component renders a
 * fixture, a live response, or a hostile/malformed one identically and safely.
 */
export function OperationsSnapshotView({
  snapshot,
  header,
}: {
  snapshot: WorkerOperationsSnapshot;
  /** Optional trailing node in the health-card row (e.g. a refresh control). */
  header?: ReactNode;
}) {
  const view = normalizeSnapshot(snapshot);
  // The same normalized posture the callout below renders — so the action callout
  // can refuse a healthy claim exactly when the posture beside it warns.
  const posture = normalizeAlertPosture(snapshot);
  const alertsOutstanding =
    posture !== null &&
    (posture.severity === "warn" || posture.severity === "critical");
  return (
    <div className="flex flex-col gap-5">
      {header}
      <OperationsHealthCard view={view} />
      <RecommendedActionCallout
        view={view}
        alertsOutstanding={alertsOutstanding}
      />
      <AlertPostureCallout snapshot={snapshot} />
      <DaemonObservabilityCaveat daemon={view.daemon} />
      <SubsystemGrid subsystems={view.subsystems} />
      <div className="grid gap-4 sm:grid-cols-2">
        <DaemonLivenessCard daemon={view.daemon} />
        <LifecycleVerificationCard
          verdict={view.lifecycleVerification.verdict}
        />
        <CleanupEvidenceCard cleanup={view.cleanupEvidence} />
        <ProofsCard proofs={view.proofs} vantage={view.vantage} />
      </div>
      {view.lastLoop && <LoopOutcomeCard loop={view.lastLoop} />}
      <SourceFooter view={view} />
    </div>
  );
}
