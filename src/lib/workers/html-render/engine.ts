import { looksLikePdf } from "../compression/engine";
import { isSafePublicHttpUrl } from "@/lib/jobs/validation";
import { describeByteCeiling } from "../engine-file-ceilings";
import {
  rethrowIfAttemptAbort,
  signalOption,
  type RunControl,
} from "../attempt-abort";
import {
  DEFAULT_HTML_RENDER_OPTIONS,
  type HtmlRenderOptions,
} from "@/lib/jobs/html-render-options";
import {
  DEFAULT_WEBPAGE_CAPTURE_OPTIONS,
  type WebpageCaptureOptions,
} from "@/lib/jobs/webpage-capture-options";
import {
  htmlZipRefusalMessage,
  looksLikeZip,
  openHtmlZip,
  type HtmlSite,
  type HtmlZipRefusal,
} from "./zip-site";
import { htmlDocumentContentType } from "./charset";
import { RenderMemoryError } from "./memory-watch";

export type { HtmlSite, HtmlZipRefusal };

export {
  HTML_RENDER_TOOLS,
  HTML_TO_PDF_TOOL,
  WEBPAGE_TO_PDF_TOOL,
  type HtmlRenderTool,
} from "./tools";

export const HTML_RENDER_ENGINE = "chromium" as const;

/**
 * Why a webpage could not be captured: what the SITE (or the way to it) did,
 * as opposed to what Chromium did. Every arm is a fact the renderer observed
 * about the main-frame document — never a sub-resource, which fails on its own
 * without failing the page.
 */
export type WebpageFetchFailure =
  /** The final main-frame response was an HTTP error (>= 400). */
  | { reason: "http"; status: number }
  /** The site answered with a bot-check interstitial (`cf-mitigated: challenge`). */
  | { reason: "challenge"; status: number }
  /** The address, or a redirect from it, is one the renderer never fetches. */
  | { reason: "blocked" }
  /** The host name did not resolve. */
  | { reason: "unresolved" }
  /** The connection failed or timed out. */
  | { reason: "unreachable" }
  /** The site answered, but its response could not be decoded. */
  | { reason: "unreadable" }
  /** Chromium refused the navigation itself (e.g. a download, not a page). */
  | { reason: "navigation"; errorText: string };

/**
 * Thrown by a {@link ChromiumPdfRunner} when the page it was asked for is not
 * the page it got. Typed so {@link runWebpageToPdf} can tell the user what the
 * site did, instead of the generic "could not render" every other error gets.
 */
export class WebpageFetchError extends Error {
  constructor(readonly failure: WebpageFetchFailure) {
    super(webpageFetchMessage(failure));
    this.name = "WebpageFetchError";
  }
}

/**
 * Thrown by a {@link ChromiumPdfRunner} when the render ran out of its TIME
 * budget (`timeoutMs`): the page was still loading or running script when the
 * deadline came, or, with `printing`, had loaded and was being printed. For an UPLOADED file that is the input's
 * doing and the same bytes do it again on every attempt — a `for(;;){}`, a
 * script writing 100,000 pages — so {@link runHtmlToPdf} makes it final
 * (`over_time`) instead of the retried `failed`. Until hostile review round
 * 3 (2026-11-14) it was retried: three attempts of the full timeout, about
 * 370 s of the worker for one job that could never finish.
 */
export class RenderTimeoutError extends Error {
  constructor(
    readonly timeoutMs: number,
    readonly printing = false,
  ) {
    super("Chromium HTML rendering timed out.");
    this.name = "RenderTimeoutError";
  }
}

/**
 * Thrown by a {@link ChromiumPdfRunner} when the PDF it printed is larger
 * than the worker's output limit (`maxOutputBytes`). For an uploaded file
 * the same bytes print the same PDF every time — a 20 MiB SVG of circles
 * printed past 100 MiB in about 25 s, and was then tried twice more (hostile
 * review round 3, 2026-11-14) — so {@link runHtmlToPdf} makes it final.
 */
export class RenderOutputTooLargeError extends Error {
  constructor(
    readonly maxBytes: number,
    /** Chromium's own bytes were over their bound: never packed, so its size for a visitor is not known. */
    readonly unpacked = false,
  ) {
    super("Chromium output exceeds the size limit.");
    this.name = "RenderOutputTooLargeError";
  }
}

/**
 * What the user reads when Chromium's own PDF is past the bound on what the
 * worker holds. It names no size: the packed file might have been under the
 * published limit.
 */
export function printTooLargeMessage(zip: boolean): string {
  return `This ${zip ? "ZIP's page" : "HTML file"} makes a larger PDF than our server can work on, so nothing was converted and it is not tried again. Split it into shorter pages, or use smaller pictures, convert each one, and join the PDFs with Merge PDF.`;
}

/** The same two for a webpage, which its visitor cannot change. */
export function webpageOutputTooLargeMessage(maxBytes?: number): string {
  return `${maxBytes === undefined ? "This webpage makes a larger PDF than our server can work on" : `The PDF of this webpage came out larger than ${describeByteCeiling(maxBytes)}, the most Webpage to PDF returns`}, so nothing was converted and it is not tried again. If the site has a shorter or a print version of the page, try that address.`;
}

/** What the user reads when an uploaded page prints past the output limit. */
export function renderOutputTooLargeMessage(
  maxBytes: number,
  zip: boolean,
): string {
  return `The PDF of this ${zip ? "ZIP's page" : "HTML file"} came out larger than ${describeByteCeiling(maxBytes)}, the most HTML to PDF returns, so nothing was converted and it is not tried again. Print fewer pages, or smaller pictures, and try again.`;
}

/** What the user reads when an uploaded page runs past the time budget. */
export function renderTimeoutMessage(
  { timeoutMs, printing }: RenderTimeoutError,
  zip: boolean,
): string {
  // Until 2026-12-28 a long page of tables was told it was still loading.
  if (printing)
    return `This ${zip ? "ZIP's page" : "HTML file"} had loaded, but was still being printed after ${Math.round(timeoutMs / 1000)} seconds, the most HTML to PDF gives one page, so nothing was converted and it is not tried again. Split it into shorter pages, convert each one, and join the PDFs with Merge PDF.`;
  return `This ${zip ? "ZIP's page" : "HTML file"} was still loading or running script after ${Math.round(timeoutMs / 1000)} seconds, the most HTML to PDF gives one page, so nothing was converted and it is not tried again. Remove scripts or content that never finish, and try again.`;
}

/** What the user reads when an uploaded page needs more memory than one job may have. */
export function renderMemoryMessage(zip: boolean): string {
  return `This ${zip ? "ZIP's page" : "HTML file"} needed more memory to print than HTML to PDF gives one page, so nothing was converted and it is not tried again. Split it into smaller pages, or take part of it out, and try again.`;
}

/** The same for a webpage, which its visitor cannot change. */
export const WEBPAGE_MEMORY_MESSAGE =
  "This webpage needed more memory to print than Webpage to PDF gives one page, so nothing was converted and it is not tried again. If the site has a shorter or a print version of the page, try that address.";

/** What the user reads when a webpage runs past the time budget. */
export function webpageTimeoutMessage({
  timeoutMs,
  printing,
}: RenderTimeoutError): string {
  const seconds = `${Math.round(timeoutMs / 1000)} seconds, the most Webpage to PDF gives one page`;
  return printing
    ? `This webpage had loaded, but was still being printed after ${seconds}, so nothing was converted and it is not tried again. If the site has a shorter or a print version of the page, or splits it into parts, try that address.`
    : `This webpage was still loading or running script after ${seconds}, so nothing was converted. The site may be slow at the moment; try again later.`;
}

/** The sentence the user reads for each failure. The one place it is written. */
export function webpageFetchMessage(failure: WebpageFetchFailure): string {
  switch (failure.reason) {
    case "http": {
      const s = failure.status;
      if (s === 401 || s === 403 || s === 407)
        return `The site answered HTTP ${s} (access refused) instead of the page, so nothing was converted. Pages behind a sign-in or a bot check cannot be captured.`;
      if (s === 404 || s === 410)
        return `The site answered HTTP ${s} (not found): there is no page at this address, so nothing was converted. Check the URL and try again.`;
      if (s === 429)
        return `The site answered HTTP 429 (too many requests) instead of the page, so nothing was converted. Try again later.`;
      if (s >= 500)
        return `The site answered HTTP ${s} (server error) instead of the page, so nothing was converted. It may be down; try again later.`;
      return `The site answered HTTP ${s} instead of the page, so nothing was converted.`;
    }
    case "challenge":
      return `The site answered with a bot check (HTTP ${failure.status}) instead of the page, so nothing was converted. Sites that challenge automated visitors cannot be captured.`;
    case "blocked":
      return "This address, or a redirect from it, leads somewhere that is never fetched (a private or internal network, or a link that is not http or https), so nothing was converted.";
    case "unresolved":
      return "This site's name could not be found, so nothing was converted. Check the address for typos.";
    case "unreachable":
      return "The site could not be reached (the connection failed or timed out), so nothing was converted. It may be down; try again later.";
    case "unreadable":
      return "The site answered, but its response could not be read (an encoding the renderer does not support), so nothing was converted.";
    case "navigation":
      return `The page could not be opened (${failure.errorText}), so nothing was converted. An address that downloads a file rather than showing a page cannot be captured.`;
  }
}

/**
 * Whether the same request could plausibly succeed on a retry: a server error,
 * a rate limit, or a connection that failed. A 404, a bot check, a blocked
 * address or a name that does not exist answer the same way every time.
 */
export function isRetryableWebpageFetch(failure: WebpageFetchFailure): boolean {
  if (failure.reason === "unreachable") return true;
  if (failure.reason === "http")
    return failure.status === 429 || failure.status >= 500;
  return false;
}

/** What a render is told besides its page. */
export interface RenderRun extends RunControl {
  /** Called when the page is printed without tags (`MAX_TAGGED_ELEMENTS`). */
  onUntagged?: () => void;
  /** Called when the PDF is not of the shape `./pack` knows, and stays large. */
  onUnpacked?: () => void;
}

export interface ChromiumPdfRunner {
  /** `options` absent = every default: the render as it always ran. */
  renderHtml(
    input: Uint8Array,
    options?: HtmlRenderOptions,
    run?: RenderRun,
  ): Promise<Uint8Array>;
  /** `capture` absent = every capture default (Webpage to PDF only). */
  renderUrl(
    url: string,
    options?: HtmlRenderOptions,
    run?: RenderRun,
    capture?: WebpageCaptureOptions,
  ): Promise<Uint8Array>;
  /**
   * A ZIP page (`./zip-site`): the entry printed exactly as an uploaded HTML
   * file is, with the archive's other files answered at the document origin.
   * Optional so a runner without it reads as UNSUPPORTED for a ZIP — never
   * as a render of the archive's bytes as if they were HTML, which is what
   * `renderHtml` would do with them (and what an image built before this
   * method did: a "successful" PDF of binary noise).
   */
  renderSite?(
    site: HtmlSite,
    options?: HtmlRenderOptions,
    run?: RenderRun,
  ): Promise<Uint8Array>;
}

/** One document of a {@link DocumentPackage}, printed on its own. */
export interface PackageDocument {
  /** Its address at the synthetic document origin (`HTML_DOCUMENT_URL`). */
  url: string;
  /** The window it is laid out in, when it names one (a fixed-layout page). */
  viewport: { width: number; height: number } | null;
  /** The `Page.printToPDF` arguments for this document. */
  printParams: Record<string, unknown>;
}

/**
 * A set of documents served from ONE file the user uploaded (an EPUB):
 * Chromium prints each in order with page scripts disabled, every request at
 * the synthetic document origin is answered by `serve` (null = 404), and
 * every request anywhere else is refused before it leaves the renderer.
 */
export interface DocumentPackage {
  documents: readonly PackageDocument[];
  serve(url: string): { body: Uint8Array; contentType: string } | null;
}

export interface ChromiumPackageRunner {
  /** One PDF per document, in order. */
  renderPackage(pkg: DocumentPackage, run?: RunControl): Promise<Uint8Array[]>;
}

export interface HtmlRenderDeps {
  chromium?: ChromiumPdfRunner;
  validate?: (bytes: Uint8Array) => boolean | Promise<boolean>;
  limits?: { maxInputBytes?: number; maxOutputBytes?: number };
}

export interface HtmlRenderResultMeta {
  engine: typeof HTML_RENDER_ENGINE;
  source: "html" | "zip" | "url";
  inputBytes?: number;
  outputBytes: number;
  /** Printed without the tags a screen reader uses: the page is too long. */
  untagged?: true;
  /** Not packed, because Chromium wrote a shape `./pack` does not know. */
  unpacked?: true;
}

export type HtmlRenderRun =
  | { ok: true; output: Uint8Array; meta: HtmlRenderResultMeta }
  | { ok: false; kind: "unsupported"; message: string }
  | { ok: false; kind: "invalid_url"; message: string }
  | { ok: false; kind: "too_large"; limitBytes: number; message: string }
  /** A ZIP that cannot be printed (`./zip-site`): final, never retried. */
  | {
      ok: false;
      kind: "refused";
      refusal: HtmlZipRefusal;
      message: string;
    }
  | { ok: false; kind: "failed"; message: string }
  /**
   * An uploaded page past the time budget, or any page past the output or the
   * memory limit or still being printed at the time limit: final,
   * never retried.
   */
  | { ok: false; kind: "over_budget"; message: string }
  | {
      ok: false;
      kind: "page_unavailable";
      failure: WebpageFetchFailure;
      retryable: boolean;
      message: string;
    };

const unsupported = (): HtmlRenderRun => ({
  ok: false,
  kind: "unsupported",
  message:
    "HTML/Webpage conversion requires the native Chromium renderer, which is not installed in this environment.",
});

/** The way for a render to say what became of its PDF, and what it said. */
function toldOf(signal: AbortSignal | undefined) {
  const meta: Pick<HtmlRenderResultMeta, "untagged" | "unpacked"> = {};
  const run: RenderRun = {
    ...signalOption(signal),
    onUntagged: () => (meta.untagged = true),
    onUnpacked: () => (meta.unpacked = true),
  };
  return { run, meta };
}

/**
 * Render an uploaded HTML file — or a ZIP holding a page and its files,
 * recognised by its BYTES (`looksLikeZip`), never by its name. `entry` is
 * the job's `entry` option: the page of the ZIP to print. Every ZIP refusal
 * is decided before Chromium starts — here, or for a ZIP the job did not
 * declare as one (an HTML name and type, no page named), by the processor
 * (`../processor/html-render.ts`), so the upload and job gates, which read
 * only that metadata, see every ZIP that reaches this path.
 */
export async function runHtmlToPdf(
  input: Uint8Array,
  deps: HtmlRenderDeps,
  options: HtmlRenderOptions = DEFAULT_HTML_RENDER_OPTIONS,
  /** The attempt's abort signal, passed to Chromium. */
  signal?: AbortSignal,
  entry?: string,
): Promise<HtmlRenderRun> {
  if (!deps.chromium) return unsupported();
  const limit = deps.limits?.maxInputBytes;
  const zip = looksLikeZip(input);
  if (limit !== undefined && input.byteLength > limit) {
    return {
      ok: false,
      kind: "too_large",
      limitBytes: limit,
      message: `This ${zip ? "ZIP" : "HTML file"} is larger than ${describeByteCeiling(limit)}, the most HTML to PDF renders per file.`,
    };
  }
  const refused = (refusal: HtmlZipRefusal): HtmlRenderRun => ({
    ok: false,
    kind: "refused",
    refusal,
    message: htmlZipRefusalMessage(refusal),
  });
  if (entry !== undefined && !zip) return refused({ kind: "not_zip" });
  let site: HtmlSite | undefined;
  if (zip) {
    if (!deps.chromium.renderSite) return unsupported();
    const opened = openHtmlZip(input, entry, htmlDocumentContentType);
    if (!opened.ok) return refused(opened.refusal);
    site = opened.site;
    // The page of a ZIP is an HTML file like an uploaded one, and may weigh
    // no more: the archive's per-file bound equals the DEFAULT ceiling, and
    // this holds whatever the deployment set it to.
    if (limit !== undefined && site.entryBytes > limit)
      return {
        ok: false,
        kind: "too_large",
        limitBytes: limit,
        message: `The page in this ZIP is larger than ${describeByteCeiling(limit)}, the most HTML to PDF renders per file.`,
      };
  }
  let output: Uint8Array;
  const told = toldOf(signal);
  try {
    output =
      site && deps.chromium.renderSite
        ? await deps.chromium.renderSite(site, options, told.run)
        : await deps.chromium.renderHtml(input, options, told.run);
  } catch (error) {
    rethrowIfAttemptAbort(error);
    if (error instanceof RenderTimeoutError)
      return {
        ok: false,
        kind: "over_budget",
        message: renderTimeoutMessage(error, site !== undefined),
      };
    if (error instanceof RenderOutputTooLargeError)
      return {
        ok: false,
        kind: "over_budget",
        message: error.unpacked
          ? printTooLargeMessage(site !== undefined)
          : renderOutputTooLargeMessage(error.maxBytes, site !== undefined),
      };
    if (error instanceof RenderMemoryError)
      return {
        ok: false,
        kind: "over_budget",
        message: renderMemoryMessage(site !== undefined),
      };
    return {
      ok: false,
      kind: "failed",
      message: `Chromium could not render this ${site ? "ZIP's page" : "HTML file"}.`,
    };
  }
  const maxOutput = deps.limits?.maxOutputBytes;
  if (maxOutput !== undefined && output.byteLength > maxOutput)
    return {
      ok: false,
      kind: "over_budget",
      message: renderOutputTooLargeMessage(maxOutput, site !== undefined),
    };
  const validate = deps.validate ?? looksLikePdf;
  if (!(await validate(output))) {
    return {
      ok: false,
      kind: "failed",
      message: "Chromium produced no usable PDF output.",
    };
  }
  return {
    ok: true,
    output,
    meta: {
      engine: HTML_RENDER_ENGINE,
      source: site ? "zip" : "html",
      inputBytes: input.byteLength,
      outputBytes: output.byteLength,
      ...told.meta,
    },
  };
}

export async function runWebpageToPdf(
  url: string,
  deps: HtmlRenderDeps,
  options: HtmlRenderOptions = DEFAULT_HTML_RENDER_OPTIONS,
  /** The attempt's abort signal, passed to Chromium. */
  signal?: AbortSignal,
  capture: WebpageCaptureOptions = DEFAULT_WEBPAGE_CAPTURE_OPTIONS,
): Promise<HtmlRenderRun> {
  if (!isSafePublicHttpUrl(url)) {
    return {
      ok: false,
      kind: "invalid_url",
      message:
        "The URL must be a public http(s) URL (no localhost, private, or link-local hosts).",
    };
  }
  if (!deps.chromium) return unsupported();
  let output: Uint8Array;
  const told = toldOf(signal);
  try {
    output = await deps.chromium.renderUrl(url, options, told.run, capture);
  } catch (error) {
    rethrowIfAttemptAbort(error);
    // What the SITE did reaches the user; until 2026-09 every error here,
    // a 404 included, became the generic sentence below — and a 404 was not
    // even an error, so its page came back as "Your PDF is ready."
    if (error instanceof WebpageFetchError)
      return {
        ok: false,
        kind: "page_unavailable",
        failure: error.failure,
        retryable: isRetryableWebpageFetch(error.failure),
        message: webpageFetchMessage(error.failure),
      };
    // A site that was slow may answer sooner; a page that had loaded and was
    // being printed is as long the next time, so that one is final.
    if (error instanceof RenderTimeoutError)
      return {
        ok: false,
        kind: error.printing ? "over_budget" : "failed",
        message: webpageTimeoutMessage(error),
      };
    // As large the next time (until 2026-12-28 it was tried three times, and
    // its visitor read only that the page could not be rendered).
    if (error instanceof RenderOutputTooLargeError)
      return {
        ok: false,
        kind: "over_budget",
        message: webpageOutputTooLargeMessage(
          error.unpacked ? undefined : error.maxBytes,
        ),
      };
    // Final, unlike a page that was slow to load: a slow answer can be the site's
    // bad moment, but a page this large is this large again, and each attempt
    // would hold the most memory a job may have.
    if (error instanceof RenderMemoryError)
      return {
        ok: false,
        kind: "over_budget",
        message: WEBPAGE_MEMORY_MESSAGE,
      };
    return {
      ok: false,
      kind: "failed",
      message: "Chromium could not render this webpage.",
    };
  }
  const maxOutput = deps.limits?.maxOutputBytes;
  if (maxOutput !== undefined && output.byteLength > maxOutput)
    return {
      ok: false,
      kind: "over_budget",
      message: webpageOutputTooLargeMessage(maxOutput),
    };
  const validate = deps.validate ?? looksLikePdf;
  if (!(await validate(output))) {
    return {
      ok: false,
      kind: "failed",
      message: "Chromium produced no usable PDF output.",
    };
  }
  return {
    ok: true,
    output,
    meta: {
      engine: HTML_RENDER_ENGINE,
      source: "url",
      outputBytes: output.byteLength,
      ...told.meta,
    },
  };
}
