/**
 * GET /api/worker/status — the honest, presence-only view of the worker layer.
 *
 * The browser can't read environment variables, so the Compress UI asks here
 * whether the secure-worker path is actually available before offering it. The
 * response reports the resolved mode and compression capability only — never a
 * secret, a path, or a variable value. In `local-dev` mode it performs a live
 * PATH probe (lazily importing the Node-only native layer, exactly like the
 * adapter) so a newly installed engine is reflected without a restart. In every
 * other environment it answers `disabled`/`remote-configured` with no capability.
 */

import { ok } from "@/lib/jobs";
import {
  buildWorkerStatus,
  resolveWorkerMode,
  type ToolAvailability,
} from "@/lib/workers";
import {
  liveWorkerRendersHtmlZip,
  liveWorkerSelectsChatPages,
  liveWorkerSummarizesPages,
  liveWorkerTranslatesPageRanges,
  liveWorkerReadsCsvImportOptions,
  liveWorkerOcrsWithOwnerPassword,
  liveWorkerWritesRequestSignatureLabels,
  liveWorkerProves,
  WORKER_PANEL_FLAGS,
  liveWorkerTranslatesScans,
  readWorkerHeartbeatLiveness,
} from "@/lib/workers/heartbeat";
import { enforceRateLimit } from "@/lib/ratelimit/guard";
import { respond, respondRateLimited } from "../../_lib/http";

// Reflects live host state (an engine can be installed at any time). Node runtime
// — the PATH probe uses Node built-ins, lazily imported only in local-dev mode.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  // Guard the presence probe first. The decision is content-free and, with no
  // limiter configured (the default), the check short-circuits before reading any
  // header — so this stays lightweight and never exposes request identity.
  const limit = await enforceRateLimit("worker.status", request);
  if (!limit.allowed) return respondRateLimited(limit);

  const mode = resolveWorkerMode();

  let tools: ToolAvailability | undefined;
  let securityQpdf: boolean | undefined;
  if (mode === "local-dev") {
    // Config-aware probe: honors the native-compression enable flag, engine pin,
    // and binary-path overrides, so the client status matches what the worker will
    // actually run. Reports engine *names* only — never a path or variable value.
    const { probeNativeTools } =
      await import("@/lib/workers/compression/native");
    tools = probeNativeTools(process.env);
    // Dedicated qpdf-security probe (honors the PDF-security enable flag / binary
    // override), so protect/unlock availability is decoupled from compression's
    // engine pin. Presence-only — reports a boolean, never a path.
    const { probeQpdf } = await import("@/lib/workers/pdf-security/native");
    securityQpdf = probeQpdf(process.env);
  }

  // OCR is not probed LOCALLY, and cannot be: the OCR engine is deliberately
  // installed on the out-of-band worker only — this tier "needs no worker
  // secrets" and ships none of those binaries — so a PATH probe here can only
  // ever answer "no". Answering on that basis is what took a working tool dark:
  // `/tools/ocr-pdf` rendered "Not enabled" and offered no uploader while real
  // OCR jobs were completing through the queue. The honest signal is the same one
  // `processor.ready` already uses — the worker's own liveness heartbeat, which
  // carries what that worker can actually do.
  //
  // Whether a worker is actually out there. `processor.ready` is the one field
  // that must not be inferred from configuration — a bucket and a broker say
  // nothing about whether anyone deployed a daemon — so it is answered from an
  // observed liveness heartbeat. Never throws: a disabled seam reads `disabled`
  // and an unreachable broker reads `unknown`, both of which are not observed.
  const liveness = await readWorkerHeartbeatLiveness();
  const { observed, capabilities } = liveness;
  // Only trust the capability when the heartbeat was genuinely observed — a stale
  // or absent beat must not be read as "OCR is available".
  const workerOcr = observed && capabilities?.ocr === true;
  // Same rule, and it matters more here: the pipeline copy shown on every
  // worker-backed tool page claims files are scanned for malware. That claim is
  // only made when a live heartbeat positively reports an active scanner — an
  // unobserved worker reads as NOT scanning, never as scanning.
  const workerScan = observed && capabilities?.malwareScan === true;
  // The packs that worker actually has. Only trusted from an observed beat, and only
  // when non-empty: an older worker publishing no field decodes to `[]`, which must
  // read as "did not say" and fall back to the catalogue — not as "has no languages",
  // which would empty the picker on a perfectly healthy deployment.
  const workerOcrLanguages =
    observed && capabilities?.ocrLanguages?.length
      ? capabilities.ocrLanguages
      : undefined;

  // OCR inside Translate (audit translate-pdf#3): offered only on a fresh
  // beat that proves the chain — an older image publishes no such key, and
  // its absence is `false`. The SAME predicate `POST /api/jobs` admits the
  // job on, so the offer and the gate cannot drift apart
  // (`translate-ocr.route.test.ts` runs each beat through both routes).
  const workerTranslateOcr = liveWorkerTranslatesScans(liveness);
  // ZIP pages in HTML to PDF (competitor audit #26): the same rule, and the
  // same predicate both admission gates use (`POST /api/uploads` and
  // `POST /api/jobs`). An older image publishes no `htmlZip`; absent is false.
  const workerHtmlZip = liveWorkerRendersHtmlZip(liveness);
  // Translate PDF's reflowed PDF (competitor audit #29 slice 1): the targets
  // the observed worker proved it prints. Trusted only from a fresh beat;
  // an older image publishes no key, which decodes to [] — no PDF offered.
  // Chat pages chosen by the question (competitor audit wave 2 #30): the
  // panel's sentence about how pages are chosen, only from a fresh beat that
  // proves it. An older image publishes no key; absent is false.
  const workerChatRetrieval = liveWorkerSelectsChatPages(liveness);
  const workerTranslatePdfLanguages = observed
    ? capabilities?.translatePdfLanguages
    : undefined;
  // Summarize's chosen pages (competitor audit summarize-pdf#5): the panel's
  // "Part to summarize" control, offered only on a fresh beat that proves it.
  // The SAME predicate `POST /api/jobs` admits a `pages` job on, so the offer
  // and the gate cannot drift (`summarize-pages.route.test.ts` runs each beat
  // through both routes). An older image publishes no key; absent is false.
  const workerSummarizePages = liveWorkerSummarizesPages(liveness);
  // Translate's chosen pages (competitor audit #29, slice 6): the panel's
  // Pages field, offered only on a fresh beat that proves it. The SAME
  // predicate `POST /api/jobs` admits a translate `pages` job on
  // (`translate-page-range.route.test.ts` runs each beat through both
  // routes). An older image publishes no key; absent is false.
  const workerTranslatePageRange = liveWorkerTranslatesPageRanges(liveness);
  // Excel to PDF's CSV Delimiter and Character set (competitor audit #18):
  // offered only on a fresh beat that proves them. The SAME predicate
  // `POST /api/jobs` admits an Excel job carrying them on
  // (`csv-import.route.test.ts` runs each beat through both routes). An
  // older image publishes no key; absent is false.
  const workerCsvImportOptions = liveWorkerReadsCsvImportOptions(liveness);
  // OCR PDF's Owner password field for a restricted PDF (competitor-audit
  // backlog #11): offered only on a fresh beat that proves it. The SAME
  // predicate `POST /api/jobs` admits an OCR job carrying `ownerPassword`
  // on. An older image publishes no key; absent is false.
  const workerOcrOwnerPassword = liveWorkerOcrsWithOwnerPassword(liveness);
  // Request Signatures' box labels as tooltips in prepared.pdf (PR #364):
  // reported from a fresh beat that proves it. Nothing is gated on it; the
  // catalogue states the tooltip because the worker reports this. An older
  // image publishes no key; absent is false.
  const workerRequestSignatureLabels =
    liveWorkerWritesRequestSignatureLabels(liveness);

  return respond(
    ok({
      ...buildWorkerStatus(
        mode,
        tools,
        undefined,
        process.env,
        securityQpdf,
        observed,
        workerOcr,
        workerScan,
        workerOcrLanguages,
        workerTranslateOcr,
        workerHtmlZip,
        workerTranslatePdfLanguages,
        workerChatRetrieval,
        workerSummarizePages,
        workerTranslatePageRange,
        workerCsvImportOptions,
        workerOcrOwnerPassword,
        workerRequestSignatureLabels,
        // Audit wave 2: the controls a panel offers only on a fresh beat
        // that proves them (Webpage to PDF's Hide common ads, …).
        Object.fromEntries(
          WORKER_PANEL_FLAGS.map((key) => [
            key,
            liveWorkerProves(liveness, key),
          ]),
        ),
      ),
      ...(observed && liveness.pending ? { proving: true } : {}),
    }),
  );
}
