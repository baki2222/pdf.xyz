/**
 * The client-facing, presence-only view of the worker layer.
 *
 * The web app's UI can't read environment variables, so this is the honest seam
 * that tells the browser what the active worker can *actually* do right now —
 * without ever exposing a secret. It reports the resolved {@link WorkerMode} and,
 * for compression, whether the worker can run each profile in this environment.
 * `buildWorkerStatus` is pure and dependency-injected (it takes the probed native
 * tool availability), so every branch is unit-testable; the route
 * (`/api/worker/status`) is the only thing that performs the live PATH probe.
 */

import type { WorkerMode } from "./mode";
import type { WorkerPanelFlag } from "./heartbeat/factory";

/**
 * The capabilities a panel gates a control on (audit wave 2), each true
 * only when an OBSERVED heartbeat proves it (`liveWorkerProves`). An image
 * built before one publishes no key; absent reads as `false`.
 */
export type WorkerPanelFlags = { readonly [K in WorkerPanelFlag]?: boolean };
import {
  DEEP_COMPRESSION_TOOLS,
  type CompressionTool,
  type ToolAvailability,
} from "./compression/engine";
import {
  buildOcrCapability,
  type OcrCapability,
  type OcrEngineAvailability,
} from "./ocr";
import {
  buildSecurityCapability,
  type SecurityCapability,
} from "./pdf-security/capability";
import { buildScanCapability, type ScanCapability } from "./scan/capability";
import { getProviderReadiness, type WorkerProviders } from "./providers";
import {
  resolveDaemonReadiness,
  type DaemonReadiness,
} from "./daemon/readiness";
import { resolveAiReadiness, type AiReadiness } from "./ai/readiness";

/** What the worker can do for the Compress tool in this environment, right now. */
export interface CompressCapability {
  /** Worker can run a genuine lossless structural repack now. */
  lossless: boolean;
  /** Worker can run deep image compression now (a native engine is installed). */
  deep: boolean;
  /**
   * Native engines detected on the host, in preference order. Names only — this
   * reports the *presence* of a binary on PATH, never a path, version, or value.
   */
  engines: CompressionTool[];
}

/** The honest, client-safe status of the worker layer. */
export interface WorkerStatus {
  mode: WorkerMode;
  /** True only when the worker can process at least one profile right now. */
  enabled: boolean;
  /** True when the active worker is the developer-only in-process one. */
  localDevOnly: boolean;
  /** One-line, client-safe explanation of the current capability. */
  detail: string;
  compress: CompressCapability;
  /** What the worker can do for the OCR tool right now (its own honest detail). */
  ocr: OcrCapability;
  /**
   * Whether uploads are actually scanned for malware right now. Like OCR, the
   * scanner lives only on the out-of-band worker, so this is answerable only from a
   * live heartbeat — and it reads false unless one positively says otherwise. The
   * UI's pipeline copy is derived from this; it used to be a static string that
   * claimed scanning unconditionally.
   */
  scan: ScanCapability;
  /**
   * What the worker can do for the Protect / Unlock (qpdf) tools right now. Like
   * OCR, this is presence-only and honest: `available` only where the web process
   * can confirm the engine (local-dev with qpdf on PATH); elsewhere the UI decides
   * whether to offer the flow from provider/daemon readiness.
   */
  security: SecurityCapability;
  /**
   * Presence-only readiness of the three providers behind the adapter — object
   * storage, job queue, and the processor. Lets the UI distinguish which piece
   * of the production pipeline is waiting, without ever leaking a variable value.
   */
  providers: WorkerProviders;
  /**
   * Presence-only readiness of the out-of-band worker daemon (Phase 16). Kept
   * distinct from `providers`: the queue/storage can be ready while whether a
   * separate worker process is actually deployed to drain them is unknowable from
   * here — the daemon never runs inside this app.
   */
  daemon: DaemonReadiness;
  /**
   * Presence-only readiness of the AI provider the AI tools (summarize, translate,
   * chat, ai-extract) need. Kept distinct from `providers`/`daemon`: a deployment
   * can have a perfectly drainable pipeline and still have no model wired, in which
   * case those tools must be honestly off *before* a user uploads a document
   * rather than failing after the upload. Derived from the non-secret family
   * switch only — the API key lives on the worker and is never read here.
   */
  ai: AiReadiness;
  /**
   * The out-of-band pipeline's single observed verdict — see
   * {@link PipelineSummary}. The /status headline derives from this and only
   * this, so it can never contradict the facet rows again.
   */
  pipeline: PipelineSummary;
  /**
   * The observed worker started a moment ago and has still to prove some of
   * what it offers (`daemon/warm-start.ts`): a flag below that reads `false`
   * may be true in a minute. A page asks again while this is `true`; it never
   * offers on the strength of it. Absent when every proof has answered.
   */
  proving?: true;
  /**
   * Whether Translate PDF may offer to recognise a scan on the worker before
   * translating it (audit translate-pdf#3). True only when an OBSERVED
   * heartbeat proves both halves: `translateOcr` (this image's translate
   * processor chains OCR) and `ocr` (OCR runs here). The worker image is
   * published separately from this web tier (CLAUDE.md rule 5), so merged
   * code is not evidence; until both read true the panel refuses a scan
   * before upload, exactly as it did before. Optional so a status built by
   * anything older reads as absent, which every reader treats as `false`.
   */
  translateOcr?: boolean;
  /**
   * Whether HTML to PDF may offer a ZIP of a page and its files (competitor
   * audit #26). True only when an OBSERVED heartbeat proves `htmlZip`: an
   * image built before the feature renders a ZIP's bytes as HTML and calls
   * it a success, and the image ships separately from this web tier, so
   * merged code is not evidence. Until it reads true the page offers one
   * HTML file, exactly as before. Optional: absent reads as `false`.
   */
  htmlZip?: boolean;
  /**
   * The Translate PDF targets the observed worker PROVED it prints as a
   * reflowed PDF beside the ZIP (2026-11-15, competitor audit #29 slice 1),
   * from the heartbeat's `translatePdfLanguages`. Empty when no worker is
   * observed or an older image publishes no key: the panel then describes
   * the ZIP alone, as before. The worker image ships separately from this
   * web tier, so merged code is not evidence; only the beat is.
   */
  translatePdfLanguages?: readonly string[];
  /**
   * Whether Chat with PDF chooses a longer document's pages by the question
   * (2026-11-16, competitor audit wave 2 #30). True only when an OBSERVED
   * heartbeat proves `chatRetrieval` (`liveWorkerSelectsChatPages`): an image
   * built before the feature sends only the opening pages, and the image
   * ships separately from this web tier, so merged code is not evidence.
   * Until it reads true the chat panel says nothing about how pages are
   * chosen. Optional: absent reads as `false`.
   */
  chatRetrieval?: boolean;
  /**
   * Whether Summarize PDF may offer a choice of pages or a bookmarked section
   * (2026-11-16, competitor audit summarize-pdf#5). True only when an
   * OBSERVED heartbeat proves `summarizePages` (`liveWorkerSummarizesPages`,
   * the predicate `POST /api/jobs` admits a `pages` job on): an image built
   * before the feature drops `pages` silently and summarizes the opening
   * pages, and the image ships separately from this web tier, so merged code
   * is not evidence. Until it reads true the panel offers the whole document
   * only, exactly as before. Optional: absent reads as `false`.
   */
  summarizePages?: boolean;
  /**
   * Whether Translate PDF may offer a choice of pages (2026-11-16, competitor
   * audit #29 slice 6). True only when an OBSERVED heartbeat proves
   * `translatePageRange` (`liveWorkerTranslatesPageRanges`, the predicate
   * `POST /api/jobs` admits a translate `pages` job on): an image built
   * before the feature drops `pages` silently and translates the whole
   * document under a cap sized for the selection, and the image ships
   * separately from this web tier, so merged code is not evidence. Until it
   * reads true the panel offers the whole document only, exactly as before.
   * Optional: absent reads as `false`.
   */
  translatePageRange?: boolean;
  /**
   * Whether Excel to PDF may offer a .csv's Delimiter and Character set
   * (2026-11-17, competitor audit #18). True only when an OBSERVED heartbeat
   * proves `csvImportOptions` (`liveWorkerReadsCsvImportOptions`, the
   * predicate `POST /api/jobs` admits an Excel job carrying them on): an
   * image built before the feature drops both silently and reads every CSV
   * as comma separated, and the image ships separately from this web tier,
   * so merged code is not evidence. Until it reads true the panel shows no
   * CSV choice, exactly as before. Optional: absent reads as `false`.
   */
  csvImportOptions?: boolean;
  /**
   * Whether OCR PDF may offer the Owner password field for a restricted PDF
   * (2026-11-17, competitor-audit backlog #11). True only when an OBSERVED
   * heartbeat proves `ocrOwnerPassword` (`liveWorkerOcrsWithOwnerPassword`,
   * the predicate `POST /api/jobs` admits an OCR job carrying
   * `ownerPassword` on): an image built before the feature drops the field
   * and refuses the file, and the image ships separately from this web
   * tier. Until it reads true the panel shows no field, exactly as before.
   * Optional: absent reads as `false`.
   */
  ocrOwnerPassword?: boolean;
  /**
   * Whether the running worker writes each Request Signatures box's label
   * into prepared.pdf as the box's tooltip (2026-11-18). True only when an
   * OBSERVED heartbeat proves `requestSignatureLabels`
   * (`liveWorkerWritesRequestSignatureLabels`): an image built before PR
   * #364 writes the label to manifest.json only, and the image ships
   * separately from this web tier. Nothing is gated on it; it is the field
   * an operator reads to see the catalogue's tooltip sentence is true of
   * the running worker. Optional: absent reads as `false`.
   */
  requestSignatureLabels?: boolean;
  /**
   * Webpage to PDF's "Hide common ads" (audit wave 2 webpage-to-pdf#1): the
   * panel offers the box only while this is true.
   */
  htmlAdBlock?: boolean;
  /**
   * Protect PDF writes low quality printing (audit protect-pdf#4): the panel
   * and the batch offer the choice only while this is true.
   */
  protectLowPrint?: boolean;
  /**
   * HTML to PDF and Webpage to PDF take the large margin and "Wait before
   * printing" (audit html-to-pdf#6): the panel offers both only while this
   * is true.
   */
  htmlPrintWait?: boolean;
  /**
   * The worker reads a PDF's tables as one bank statement (audit
   * catalogue-missing-tools#11): Bank Statement to Excel runs only while this
   * is true.
   */
  bankStatement?: boolean;
  /**
   * The worker turns PDF pages into SVG (audit catalogue-missing-tools#4):
   * PDF to SVG runs only while this is true.
   */
  pdfToSvg?: boolean;
  /**
   * The worker turns SVG files into a PDF (audit catalogue-missing-tools#10):
   * SVG to PDF runs only while this is true.
   */
  svgToPdf?: boolean;
  /**
   * PDF to PDF/A carries fields with brackets or accents (audit wave 2
   * pdf-to-pdfa#3): the panel's notes state the wider rule only when true.
   */
  pdfaUnicodeDocInfo?: boolean;
  /**
   * Excel to PDF's page setup for .csv, .xls and .ods (audit wave 2
   * excel-to-pdf#1): the panel offers the controls for those files only
   * when true.
   */
  sheetPageSetupAnyFormat?: boolean;
  /**
   * PowerPoint to PDF's Include speaker notes and Include hidden slides
   * (audit wave 2 powerpoint-to-pdf#3): the panel offers the boxes only
   * when true.
   */
  pptExportOptions?: boolean;
  /**
   * PDF to Word, PDF to Excel, PDF to PowerPoint and Extract Tables may take
   * a locked PDF's password: true only while an OBSERVED heartbeat proves
   * `pdfOpenPassword`, the predicate `POST /api/jobs` admits the option on. Their
   * panels show the PDF password field only when true.
   */
  pdfOpenPassword?: boolean;
  /**
   * OCR PDF and the "OCR first" conversions can read a cleaned copy of a
   * noisy scan (audit wave 2 ocr-pdf#7): true only while an OBSERVED
   * heartbeat proves `ocrClean`, the predicate `POST /api/jobs` admits the
   * option on. The panels draw the box only when true.
   */
  ocrClean?: boolean;
  /**
   * Word to PDF's PDF type (audit wave 2 word-to-pdf#7): the panel offers
   * the list only when true.
   */
  wordExportOptions?: boolean;
}

const NO_COMPRESS: CompressCapability = {
  lossless: false,
  deep: false,
  engines: [],
};

/**
 * The out-of-band pipeline, summarized from OBSERVED state only — the
 * worker's liveness heartbeat and whether the queue + storage could drain
 * one — never from a configuration flag. Config flags are what produced the
 * /status contradiction this field exists to end: `mode`/`enabled` describe
 * the WEB PROCESS's in-process facet, are named as if global, and were
 * rendered as a headline over rows carrying observed heartbeat state. The
 * status page derives its single verdict from THIS field, so the headline
 * and the rows can never be computed independently again.
 *
 * Local-dev's in-process worker is deliberately outside this summary: it is
 * not the out-of-band pipeline, and its card keeps the explicit dev badge.
 */
export interface PipelineSummary {
  /**
   * `live` — a worker heartbeat is observed right now; `configured` — the
   * queue and storage could drain a worker but none is observed; `off` —
   * neither.
   */
  verdict: "live" | "configured" | "off";
  /** A worker liveness heartbeat is currently observed. */
  observed: boolean;
  /** Queue + storage are both configured, so a deployed worker could drain them. */
  drainable: boolean;
  /** One-line, client-safe summary that names its own vantage. */
  detail: string;
}

/** Derive the pipeline summary from the two observed facts, nothing else. */
export function buildPipelineSummary(
  observed: boolean,
  drainable: boolean,
): PipelineSummary {
  if (observed) {
    return {
      verdict: "live",
      observed,
      drainable,
      detail:
        "A secure worker is live — its liveness heartbeat is observed, along with the capabilities it reports.",
    };
  }
  if (drainable) {
    return {
      verdict: "configured",
      observed,
      drainable,
      detail:
        "The job queue and object storage are configured, so a deployed worker could drain them — but no worker heartbeat is observed right now.",
    };
  }
  return {
    verdict: "off",
    observed,
    drainable,
    detail:
      "This deployment's pipeline cannot drain a worker — the job queue and object storage are not both configured — and no worker is observed.",
  };
}

/**
 * Derive the client-facing status from the resolved mode and (for local-dev)
 * the probed native tool availability. Never reads the environment or a secret;
 * callers pass in exactly what was detected. `ocrEngines` is threaded through to
 * {@link buildOcrCapability}; the status route passes none, so OCR reports as
 * unavailable in every environment this build runs in (see `./ocr.ts`).
 */
export function buildWorkerStatus(
  mode: WorkerMode,
  tools?: ToolAvailability,
  ocrEngines?: OcrEngineAvailability,
  env: Record<string, string | undefined> = process.env,
  securityQpdf?: boolean,
  /**
   * Whether a worker daemon is *observed* alive against the queue. The route
   * reads a liveness heartbeat and passes the result; a caller that cannot
   * observe leaves it out and gets the cautious "no worker deployed" answer.
   */
  workerObserved?: boolean,
  /**
   * Whether the observed worker's heartbeat reports OCR enabled. The engine is
   * deliberately absent from the web tier, so a local probe can only answer "no";
   * without this the OCR page went dark while real jobs succeeded.
   */
  workerOcr?: boolean,
  /**
   * Whether the observed worker's heartbeat reports an ACTIVE malware scanner.
   * Omitted by any caller that cannot observe one, which resolves to "not scanned" —
   * a security control must never be reported as present on the strength of silence.
   */
  workerScan?: boolean,
  /**
   * The recognition language packs the observed worker reports actually having.
   * Absent when no worker is observed, or when an older worker publishes a heartbeat
   * without the field — in which case OCR falls back to the advertised catalogue and
   * says so, rather than silently narrowing the menu to nothing.
   */
  workerOcrLanguages?: readonly string[],
  /**
   * Whether the observed worker's heartbeat proves `translateOcr`. Read only
   * together with OCR's own availability below: chaining OCR is worth nothing
   * on a worker that cannot run it.
   */
  workerTranslateOcr?: boolean,
  /**
   * Whether the observed worker's heartbeat proves `htmlZip`
   * (`liveWorkerRendersHtmlZip`, the predicate both admission gates use).
   */
  workerHtmlZip?: boolean,
  /**
   * The observed worker's heartbeat `translatePdfLanguages`, or absent.
   */
  workerTranslatePdfLanguages?: readonly string[],
  /**
   * Whether the observed worker's heartbeat proves `chatRetrieval`
   * (`liveWorkerSelectsChatPages`).
   */
  workerChatRetrieval?: boolean,
  /**
   * Whether the observed worker's heartbeat proves `summarizePages`
   * (`liveWorkerSummarizesPages`, the predicate the admission gate uses).
   */
  workerSummarizePages?: boolean,
  /**
   * Whether the observed worker's heartbeat proves `translatePageRange`
   * (`liveWorkerTranslatesPageRanges`, the predicate the admission gate uses).
   */
  workerTranslatePageRange?: boolean,
  /**
   * Whether the observed worker's heartbeat proves `csvImportOptions`
   * (`liveWorkerReadsCsvImportOptions`, the predicate the admission gate uses).
   */
  workerCsvImportOptions?: boolean,
  /**
   * Whether the observed worker's heartbeat proves `ocrOwnerPassword`
   * (`liveWorkerOcrsWithOwnerPassword`, the predicate the admission gate uses).
   */
  workerOcrOwnerPassword?: boolean,
  /**
   * Whether the observed worker's heartbeat proves `requestSignatureLabels`
   * (`liveWorkerWritesRequestSignatureLabels`).
   */
  workerRequestSignatureLabels?: boolean,
  /** The panel flags the observed heartbeat proves (`liveWorkerProves`). */
  workerPanelFlags: WorkerPanelFlags = {},
): WorkerStatus {
  const ocr = buildOcrCapability(
    mode,
    ocrEngines,
    workerOcrLanguages,
    workerOcr,
  );
  const scan = buildScanCapability(workerScan);
  // Protect/unlock run on qpdf. The route can pass a dedicated qpdf-security probe;
  // absent that, fall back to the qpdf presence the compression probe already found,
  // so local-dev status reflects it without any extra wiring.
  const security = buildSecurityCapability(mode, securityQpdf ?? tools?.qpdf);
  const providers = getProviderReadiness(mode, env, workerObserved);
  // `workerObserved` is the same heartbeat verdict `ocr` and `scan` above are
  // derived from. It sat on the line before this one while `daemon` told readers
  // its liveness was "not observable here" — a sentence that was true before
  // heartbeats existed and false after, inside a payload that disproved it.
  const daemon = resolveDaemonReadiness(env, workerObserved === true);
  // Mode-independent, like `daemon`: the AI tools always run on the out-of-band
  // worker, so what matters is whether this deployment declares a provider at all.
  const ai = resolveAiReadiness(env);
  const pipeline = buildPipelineSummary(
    workerObserved === true,
    daemon.drainable,
  );
  const translateOcr =
    workerObserved === true && workerTranslateOcr === true && ocr.available;
  const htmlZip = workerObserved === true && workerHtmlZip === true;
  const translatePdfLanguages =
    workerObserved === true ? [...(workerTranslatePdfLanguages ?? [])] : [];
  const chatRetrieval = workerObserved === true && workerChatRetrieval === true;
  const summarizePages =
    workerObserved === true && workerSummarizePages === true;
  const translatePageRange =
    workerObserved === true && workerTranslatePageRange === true;
  const csvImportOptions =
    workerObserved === true && workerCsvImportOptions === true;
  const ocrOwnerPassword =
    workerObserved === true && workerOcrOwnerPassword === true;
  const requestSignatureLabels =
    workerObserved === true && workerRequestSignatureLabels === true;
  const htmlAdBlock =
    workerObserved === true && workerPanelFlags.htmlAdBlock === true;
  const protectLowPrint =
    workerObserved === true && workerPanelFlags.protectLowPrint === true;
  const htmlPrintWait =
    workerObserved === true && workerPanelFlags.htmlPrintWait === true;
  const bankStatement =
    workerObserved === true && workerPanelFlags.bankStatement === true;
  const pdfToSvg =
    workerObserved === true && workerPanelFlags.pdfToSvg === true;
  const svgToPdf =
    workerObserved === true && workerPanelFlags.svgToPdf === true;
  const pdfaUnicodeDocInfo =
    workerObserved === true && workerPanelFlags.pdfaUnicodeDocInfo === true;
  const sheetPageSetupAnyFormat =
    workerObserved === true &&
    workerPanelFlags.sheetPageSetupAnyFormat === true;
  const pptExportOptions =
    workerObserved === true && workerPanelFlags.pptExportOptions === true;
  const pdfOpenPassword =
    workerObserved === true && workerPanelFlags.pdfOpenPassword === true;
  const ocrClean =
    workerObserved === true && workerPanelFlags.ocrClean === true;
  const wordExportOptions =
    workerObserved === true && workerPanelFlags.wordExportOptions === true;

  if (mode === "local-dev") {
    const engines = DEEP_COMPRESSION_TOOLS.filter((tool) => tools?.[tool]);
    const deep = engines.length > 0;
    return {
      mode,
      enabled: true,
      localDevOnly: true,
      detail: deep
        ? `Local-dev worker enabled. Deep image compression runs on ${engines[0]}, on this machine — files are not sent to any third party.`
        : "Local-dev worker enabled, but no native engine (Ghostscript, qpdf, or mutool) is installed, so deep image compression can't run here. Install one to enable it.",
      compress: { lossless: true, deep, engines },
      ocr,
      scan,
      security,
      providers,
      daemon,
      ai,
      pipeline,
      translateOcr,
      htmlZip,
      translatePdfLanguages,
      chatRetrieval,
      summarizePages,
      translatePageRange,
      csvImportOptions,
      ocrOwnerPassword,
      requestSignatureLabels,
      htmlAdBlock,
      protectLowPrint,
      htmlPrintWait,
      bankStatement,
      pdfToSvg,
      svgToPdf,
      pdfaUnicodeDocInfo,
      sheetPageSetupAnyFormat,
      pptExportOptions,
      pdfOpenPassword,
      ocrClean,
      wordExportOptions,
    };
  }

  if (mode === "remote-configured") {
    return {
      mode,
      enabled: false,
      localDevOnly: false,
      // Read alone, out of the context of its field, so it names its vantage.
      detail:
        "A worker backend is configured, but this web process ships no in-process pipeline; processing runs on the out-of-band secure worker when one is observed.",
      compress: { ...NO_COMPRESS },
      ocr,
      scan,
      security,
      providers,
      daemon,
      ai,
      pipeline,
      translateOcr,
      htmlZip,
      translatePdfLanguages,
      chatRetrieval,
      summarizePages,
      translatePageRange,
      csvImportOptions,
      ocrOwnerPassword,
      requestSignatureLabels,
      htmlAdBlock,
      protectLowPrint,
      htmlPrintWait,
      bankStatement,
      pdfToSvg,
      svgToPdf,
      pdfaUnicodeDocInfo,
      sheetPageSetupAnyFormat,
      pptExportOptions,
      pdfOpenPassword,
      ocrClean,
      wordExportOptions,
    };
  }

  return {
    mode: "disabled",
    enabled: false,
    localDevOnly: false,
    // This string once read "No secure worker is configured in this
    // environment" and was rendered as the /status headline while OCR jobs ran
    // on the out-of-band worker — a `detail` is read alone, so it has to name
    // its own vantage (this web process), never the deployment's.
    detail:
      "This web process runs no in-process worker. File processing, including deep image compression, runs on the out-of-band secure worker when one is observed.",
    compress: { ...NO_COMPRESS },
    ocr,
    scan,
    security,
    providers,
    daemon,
    ai,
    pipeline,
    translateOcr,
    htmlZip,
    translatePdfLanguages,
    chatRetrieval,
    summarizePages,
    translatePageRange,
    csvImportOptions,
    ocrOwnerPassword,
    requestSignatureLabels,
    htmlAdBlock,
    protectLowPrint,
    htmlPrintWait,
    bankStatement,
    pdfToSvg,
    svgToPdf,
    pdfaUnicodeDocInfo,
    sheetPageSetupAnyFormat,
    pptExportOptions,
    pdfOpenPassword,
    ocrClean,
    wordExportOptions,
  };
}
