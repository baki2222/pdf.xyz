import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { looksLikePdf } from "../compression/engine";
import { atOnce, inTurns } from "../breathe";
import { CdpConnection, type CdpEvent, type CdpPipe } from "./cdp";
import { HTML_DOCUMENT_URL } from "./document-url";
import { htmlDocumentContentType } from "./charset";
import {
  RenderOutputTooLargeError,
  RenderTimeoutError,
  WebpageFetchError,
  type ChromiumPackageRunner,
  type ChromiumPdfRunner,
  type DocumentPackage,
  type PackageDocument,
  type HtmlRenderDeps,
  type HtmlSite,
  type RenderRun,
  type WebpageFetchFailure,
} from "./engine";
import {
  createRenderNetwork,
  type PausedRequest,
  type RenderNetworkLimits,
  type RenderNetworkSeams,
  type RequestDecision,
} from "./network";
import {
  HTML_RENDER_DEFAULT_MAX_MEMORY_BYTES,
  HTML_RENDER_MAX_RAW_BYTES,
  resolveNativeHtmlRenderConfig,
  type NativeHtmlRenderConfig,
} from "./native-config";
import {
  planPrint,
  PRINT_TO_PDF_OPTIONS,
  type PrintExtras,
  type PrintPlan,
} from "./print-params";
import {
  DEFAULT_HTML_RENDER_OPTIONS,
  type HtmlRenderOptions,
} from "@/lib/jobs/html-render-options";
import {
  DEFAULT_WEBPAGE_CAPTURE_OPTIONS,
  type WebpageCaptureOptions,
} from "@/lib/jobs/webpage-capture-options";
import { HIDE_OVERLAYS_SCRIPT } from "./overlays";
import { HIDE_ADS_SCRIPT, isAdRequestUrl } from "./ads";
import {
  cssBytesHavePrintRules,
  inPageHasPrintRules,
  PRINT_CSS_IN_PAGE_SCRIPT,
} from "./print-css";
import { selfClosingTags } from "./self-closing";
import { answerArchiveRequest } from "./zip-site";
import { RenderMemoryError, watchMemory } from "./memory-watch";
import { packPrintedPdf } from "./pack";
import { stampFooterTemplate } from "./stamp";
import {
  LAZY_SCROLL_FRAME_WAIT_MS,
  LAZY_SCROLL_MEASURE,
  LAZY_SCROLL_NEXT_FRAMES,
  LAZY_SCROLL_SETTLE_MS,
  LAZY_SCROLL_STEP_MS,
  lazyScrollPositions,
  lazyScrollTo,
} from "./lazy-scroll";
import {
  AttemptAbortedError,
  signalOption,
  throwIfAttemptAborted,
  type RunControl,
} from "../attempt-abort";

/**
 * Chromium, driven over a CDP pipe, with every request it makes decided by
 * `./network`.
 *
 * History, kept because the previous shape was the defect: until 2026-09 this
 * module ran `chromium --print-to-pdf <file:///tmp/…/input.html>` with the
 * worker's full environment and Chromium's network wide open. An uploaded page
 * could `<iframe src="file:///…">` any file the worker could read, or any
 * internal address, and the answer came back printed in the PDF. Now:
 *   - the upload is served to Chromium as an https document it never reads
 *     from disk, so its origin is not `file:` and cannot load `file:` URLs;
 *   - every request, the top-level one included, is fulfilled by `./network`
 *     (public addresses only, connection pinned to the checked address);
 *   - Chromium's own network is dead (`--host-resolver-rules`, a dead proxy),
 *     so anything that escapes interception fails instead of connecting;
 *   - Chromium is spawned with a minimal environment, never the worker's.
 */

/** Virtual time a page gets for timers and late fetches — as the CLI's budget. */
export const VIRTUAL_TIME_BUDGET_MS = 10_000;

export { HTML_DOCUMENT_URL };
// Moved to `./charset` (2026-11-14) so the engine can decide a ZIP page's
// charset without importing the renderer; re-exported for its callers.
export { htmlDocumentContentType };

export interface ChromiumProcess {
  /** Its number; none when it did not start. */
  pid?: number;
  pipe: CdpPipe;
  kill(): void;
  /** Settles when the process has exited (or failed to start). */
  exited: Promise<void>;
}

export type ChromiumLaunch = (
  command: string,
  args: readonly string[],
  options: {
    env: Record<string, string>;
    windowsHide: boolean;
    /** The attempt's abort signal: Node kills the browser on abort. */
    signal?: AbortSignal;
  },
) => ChromiumProcess;

export interface ChromiumFs {
  mkdtemp: (prefix: string) => Promise<string>;
  rm: (
    dir: string,
    options: { recursive: boolean; force: boolean },
  ) => Promise<void>;
}

export interface ChromiumSeams {
  resolveOnPath?: (binary: string) => boolean;
  fileExists?: (filePath: string) => boolean;
  launch?: ChromiumLaunch;
  fs?: ChromiumFs;
  network?: RenderNetworkSeams;
  /** One render's request and byte budgets. Default `DEFAULT_RENDER_NETWORK_LIMITS`. */
  networkLimits?: RenderNetworkLimits;
  /**
   * Told of every request Chromium makes while rendering, BEFORE the policy
   * decides it — refused ones included — except the served upload itself.
   * Read-only: it cannot change a decision. `unbundled-assets.chromium.test.ts`
   * uses it to see what the renderer asks for at the upload's own address,
   * which the policy refuses before any fetch seam could see it.
   */
  onRequest?: (request: { url: string; resourceType?: string }) => void;
  /**
   * The memory a process and all under it hold. Default `treeMemory`, which
   * reads /proc; asked only when the config has `maxMemoryBytes`.
   */
  memoryOf?: (pid: number) => number | null;
  /** The clock the address-and-date stamp reads. Default `new Date()`. */
  now?: () => Date;
  /** The environment Chromium's must be CUT DOWN from. Default process.env. */
  parentEnv?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
}

/** The real launcher; exported so an abort test drives THIS function. */
export const defaultChromiumLaunch: ChromiumLaunch = (
  command,
  args,
  options,
) => {
  const child: ChildProcess = spawn(command, [...args], {
    // fd 3: we write commands; fd 4: Chromium writes replies.
    stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
    env: options.env as NodeJS.ProcessEnv,
    windowsHide: options.windowsHide,
    ...signalOption(options.signal),
  });
  const input = child.stdio[3] as Writable;
  const output = child.stdio[4] as Readable;
  input.on("error", () => {});
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });
  return {
    ...(child.pid === undefined ? {} : { pid: child.pid }),
    pipe: {
      write: (message) => {
        input.write(message);
      },
      onData: (listener) => {
        output.on("data", listener);
      },
      onClose: (listener) => {
        output.on("close", () => listener("pipe closed"));
        child.once("error", (error) => listener(String(error)));
      },
    },
    kill: () => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    },
    exited,
  };
};

const defaultFs: ChromiumFs = {
  mkdtemp: (prefix) => mkdtemp(prefix),
  rm: (dir, options) => rm(dir, options),
};

function isRegularFile(filePath: string): boolean {
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function resolveOnPath(binary: string): boolean {
  const pathVar = process.env.PATH ?? "";
  if (!pathVar) return false;
  const exts =
    process.platform === "win32"
      ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";")
      : [""];
  for (const dir of pathVar.split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts)
      if (isRegularFile(path.join(dir, binary + ext))) return true;
  }
  return false;
}

/**
 * Chromium's argv. Nothing here names the document: it arrives over the pipe.
 *
 * The network flags are a BACKSTOP, not the policy. Every request is fulfilled
 * by `./network` through CDP interception; these make sure that a request
 * which somehow escapes interception (a CORS preflight, a worker, a socket)
 * fails instead of connecting. Measured 2026-09 on chrome-headless-shell 151:
 * with either flag alone, `fetch()` to a hostname AND to a bare public IP both
 * fail; without them both succeed.
 */
export function chromiumArgs(profileDir: string): string[] {
  return [
    "--headless=new",
    "--disable-gpu",
    // Still required in the worker container, which has no seccomp profile or
    // user namespaces for Chromium's sandbox. Removing it is a separate change
    // that must be proven on the worker image first.
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--run-all-compositor-stages-before-draw",
    "--remote-debugging-pipe",
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-default-apps",
    "--disable-extensions",
    "--disable-sync",
    "--mute-audio",
    // Backstop 1: no name resolves, and IP literals are mapped too.
    "--host-resolver-rules=MAP * ~NOTFOUND",
    // Backstop 2: every connection goes to a proxy that is not there —
    // loopback included, which Chromium would otherwise bypass implicitly.
    "--proxy-server=http://127.0.0.1:1",
    "--proxy-bypass-list=<-loopback>",
    // WebRTC must not open UDP around the proxy.
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    "about:blank",
  ];
}

/** Environment variables Chromium may inherit. Everything else is dropped. */
export const CHROMIUM_ENV_PASSTHROUGH = ["PATH", "LANG", "LC_ALL", "TZ"];
const WINDOWS_ENV_PASSTHROUGH = ["SystemRoot", "windir"];

/**
 * The environment Chromium runs with: a PATH, locale, and a per-job home.
 * NEVER the worker's own — that holds storage, queue and AI credentials, and a
 * renderer has no use for any of them.
 */
export function chromiumEnv(
  jobDir: string,
  parent: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const env: Record<string, string> = {
    HOME: jobDir,
    TMPDIR: jobDir,
    XDG_CONFIG_HOME: jobDir,
    XDG_CACHE_HOME: jobDir,
  };
  const names =
    platform === "win32"
      ? [...CHROMIUM_ENV_PASSTHROUGH, ...WINDOWS_ENV_PASSTHROUGH]
      : CHROMIUM_ENV_PASSTHROUGH;
  for (const name of names) {
    const value =
      parent[name] ?? (platform === "win32" ? winGet(parent, name) : undefined);
    if (value) env[name] = value;
  }
  if (platform === "win32") {
    // Dev machines only (the worker is Linux). Not USERPROFILE/LOCALAPPDATA:
    // pointed at the job dir, branded Chrome 154 never answers the pipe.
    env.TEMP = jobDir;
    env.TMP = jobDir;
  }
  return env;
}

/** Windows env names are case-insensitive; a plain object is not. */
function winGet(
  env: Record<string, string | undefined>,
  name: string,
): string | undefined {
  const key = Object.keys(env).find(
    (k) => k.toLowerCase() === name.toLowerCase(),
  );
  return key ? env[key] : undefined;
}

export function probeChromiumFromConfig(
  config: NativeHtmlRenderConfig,
  seams: ChromiumSeams = {},
): string | null {
  if (!config.enabled) return null;
  const onPath = seams.resolveOnPath ?? resolveOnPath;
  const fileExists = seams.fileExists ?? isRegularFile;
  for (const candidate of config.candidates) {
    if (config.overridden ? fileExists(candidate) : onPath(candidate))
      return candidate;
  }
  return null;
}

type RenderTarget =
  | { kind: "html"; bytes: Uint8Array }
  /** A ZIP page (`./zip-site`): its entry, and its files at the origin. */
  | { kind: "site"; site: HtmlSite }
  | { kind: "url"; url: string; capture: WebpageCaptureOptions };

/**
 * What a main-frame document's answer says about the page a user asked for:
 * null when it IS a page (2xx, or a 3xx whose follow-up comes back through
 * here and replaces this verdict), otherwise why it is not.
 *
 * History: until 2026-09 the only success criteria were "Chromium exited 0"
 * and "the output starts %PDF-". A 404, a 500, a login wall or a Cloudflare
 * "Just a moment..." page is a successful navigation, so its page was printed
 * and handed back as "Your PDF is ready." The status is read here, from the
 * response this module itself fulfilled — never from a sub-resource, which
 * fails without failing the page.
 *
 * `cf-mitigated: challenge` is the one bot-check marker read, and only as a
 * header the site sent: it names the failure, while the 403 it arrives with
 * would fail the render anyway. A page title such as "Just a moment..." is
 * deliberately NOT read — a real page may carry those words — so a bot check
 * served with a 200 is still printed. That is a known gap, not a guarantee.
 */
export function mainDocumentVerdict(
  decision: RequestDecision,
): WebpageFetchFailure | null {
  if (decision.action === "fail") {
    switch (decision.reason) {
      case "BlockedByClient":
      case "AccessDenied":
        return { reason: "blocked" };
      case "NameNotResolved":
        return { reason: "unresolved" };
      case "ConnectionFailed":
      case "TimedOut":
        return { reason: "unreachable" };
      case "Failed":
        return { reason: "unreadable" };
    }
  }
  const challenged = decision.headers.some(
    (h) =>
      h.name.toLowerCase() === "cf-mitigated" &&
      h.value.trim().toLowerCase() === "challenge",
  );
  if (challenged) return { reason: "challenge", status: decision.status };
  if (decision.status >= 400)
    return { reason: "http", status: decision.status };
  return null;
}

/** HTML's void elements: the only ones whose `<x/>` the HTML parser closes. */
const VOID_ELEMENTS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

/**
 * An XHTML document made ready for the HTML parser: every empty element
 * written `<x/>` that is not void becomes `<x></x>`. The HTML parser ignores
 * the slash, so `<title/>` OPENS a title and the rest of the chapter becomes
 * its text — lost silently, with no `<parsererror>` to see (review of
 * a5d422c3). Read as latin1, so every other byte is returned unchanged.
 * `./self-closing` finds them, in one pass.
 */
export function xhtmlEmptyElementsForHtml(bytes: Uint8Array): Uint8Array {
  return atOnce(emptyElementSteps(bytes));
}

/** {@link xhtmlEmptyElementsForHtml}, some tags at a time. */
function* emptyElementSteps(bytes: Uint8Array): Generator<void, Uint8Array> {
  const text = Buffer.from(bytes).toString("latin1");
  const out: string[] = [];
  let from = 0;
  for (const tag of selfClosingTags(text)) {
    if (tag === null) {
      yield;
      continue;
    }
    if (VOID_ELEMENTS.has(tag.name.toLowerCase())) continue;
    out.push(text.slice(from, tag.attrsEnd), `></${tag.name}>`);
    from = tag.end;
  }
  if (from === 0) return bytes;
  out.push(text.slice(from));
  return new Uint8Array(Buffer.from(out.join(""), "latin1"));
}

/**
 * Run in the uploaded page before it prints: removes the `href` of every
 * `<a>`/`<area>` that resolves to {@link HTML_DOCUMENT_URL}'s origin, unless
 * it is a jump within the document itself (`#id`), which Chromium prints as
 * an in-PDF destination. A link the author pointed anywhere else is kept.
 */
export const UNLINK_SYNTHETIC_ORIGIN = `(() => {
  const origin = ${JSON.stringify(new URL(HTML_DOCUMENT_URL).origin)};
  const self = document.URL.split("#")[0];
  for (const a of document.querySelectorAll("a[href], area[href]")) {
    let u;
    try { u = new URL(a.href); } catch { continue; }
    if (u.origin !== origin) continue;
    if (u.hash && u.href.slice(0, -u.hash.length) === self) continue;
    a.removeAttribute("href");
  }
})()`;

// The print arguments, and the layout options that change them, live in
// `./print-params`; re-exported here, where the tests and tool pages read it.
export { PRINT_TO_PDF_OPTIONS };

const INTERCEPT_ALL = { patterns: [{ urlPattern: "*" }] };

/** Intercept on a session and on every frame/worker target under it. */
export async function instrument(
  cdp: CdpConnection,
  sessionId: string,
  resume: boolean,
): Promise<void> {
  await cdp.send("Fetch.enable", INTERCEPT_ALL, sessionId).catch(() => {});
  await cdp
    .send(
      "Target.setAutoAttach",
      { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
      sessionId,
    )
    .catch(() => {});
  if (resume)
    await cdp
      .send("Runtime.runIfWaitingForDebugger", {}, sessionId)
      .catch(() => {});
}

/**
 * Page scripts off for a session. Awaited for a page, so a failure fails the
 * render (a package must never print with scripts running); best effort for
 * a target under it, such as a worker, which has no Emulation domain.
 */
export async function noScripts(
  cdp: CdpConnection,
  sessionId: string,
): Promise<void> {
  await cdp.send(
    "Emulation.setScriptExecutionDisabled",
    { value: true },
    sessionId,
  );
}

/**
 * The most elements a page may have and still be printed with the tags a
 * screen reader uses. Chromium writes one or more tags for each element, and
 * they take about half of a long page's time and memory. Measured in the
 * worker image on 2026-12-28 with reports of text and tables: 210,000 elements
 * took 52 s with tags and 28 without, and 417,000 took 77 s without, where
 * the time limit is 120 s. So past this number a page prints without them, and
 * its visitor is told, where it would otherwise not print at all.
 *
 * Memory sets the number: with tags, 213,000 elements took 3.5 GiB and 318,000
 * took 4.9, where a page is stopped at 5 (`HTML_RENDER_DEFAULT_MAX_MEMORY_BYTES`)
 * and other pages need more for each element. A test holds the two together.
 */
export const MAX_TAGGED_ELEMENTS = 250_000;

/** The page's own elements; one inside a frame is not counted. */
const COUNT_ELEMENTS = 'document.getElementsByTagName("*").length';

/** Real time between two turns of the clock while a chosen wait runs. */
const WAIT_TURN_MS = 50;

/** Virtual time given at once to a page still loading while it is printed. */
const LOAD_SLICE_MS = 50;
/** Real time between two slices: a load waits on other processes, not on the page's clock. */
const LOAD_SLICE_WAIT_MS = 20;

/** A page's clock, as a print needs it. */
export interface PageClock {
  /** Has the main frame started loading and not stopped? */
  isLoading: () => boolean;
  /** Give the page this much virtual time; resolves once it is spent. */
  spend: (ms: number) => Promise<void>;
}

/** The frames loading now, by id. Told only of sessions with `Page.enable`. */
function watchLoadingFrames(cdp: CdpConnection): ReadonlySet<string> {
  const loading = new Set<string>();
  cdp.on(({ method, params }) => {
    const { frameId } = params as { frameId?: string };
    if (!frameId) return;
    if (method === "Page.frameStartedLoading") loading.add(frameId);
    else if (method === "Page.frameStoppedLoading") loading.delete(frameId);
  });
  return loading;
}

/**
 * `Page.printToPDF` as a stream, read in full within `maxBytes`.
 *
 * THE CLOCK RUNS WHILE A LOADING PAGE IS PRINTED (2026-12-23). Chromium holds
 * a print until the page has loaded, and a spent budget leaves the page's
 * clock STOPPED, so a load that outlasts the budget never finished and the
 * print was never answered: the job ran into its deadline. A budget pauses
 * for a pending fetch, but not while a fetched frame is still being set up,
 * so a page with an `<iframe>` or `<object>` met it by chance.
 *
 * The print is asked for at once, never held until the load ends: a page
 * whose script writes into a frame and does not close it counts as loading
 * for ever, and Chromium prints it anyway.
 */
export async function printToPdf(
  cdp: CdpConnection,
  sessionId: string,
  params: Record<string, unknown>,
  maxBytes: number,
  clock: PageClock,
): Promise<Uint8Array> {
  let answered = false;
  const printing = cdp
    .send<{ stream: string }>(
      "Page.printToPDF",
      { ...params, transferMode: "ReturnAsStream" },
      sessionId,
    )
    .finally(() => (answered = true));
  const keepClockRunning = async () => {
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, LOAD_SLICE_WAIT_MS));
      if (answered) return;
      if (clock.isLoading()) await clock.spend(LOAD_SLICE_MS);
    }
  };
  // Rejects only when the connection closes, which rejects the print too.
  keepClockRunning().catch(() => {});
  const { stream } = await printing;
  const chunks: Buffer[] = [];
  let size = 0;
  for (;;) {
    const chunk = await cdp.send<{
      data: string;
      base64Encoded?: boolean;
      eof: boolean;
    }>("IO.read", { handle: stream, size: 1 << 20 }, sessionId);
    const bytes = Buffer.from(
      chunk.data,
      chunk.base64Encoded ? "base64" : "utf8",
    );
    size += bytes.byteLength;
    if (size > maxBytes) throw new RenderOutputTooLargeError(maxBytes);
    chunks.push(bytes);
    if (chunk.eof) break;
  }
  await cdp.send("IO.close", { handle: stream }, sessionId).catch(() => {});
  const { buffer, byteOffset, byteLength } = Buffer.concat(chunks);
  return new Uint8Array(buffer, byteOffset, byteLength);
}

/**
 * `work`, or a rejection once a page we opened has lost its process: it
 * answers nothing more. Until 2026-12-28 its visitor waited for the time
 * limit, and then read that the page was still loading or printing. A frame's
 * process is not the page's.
 */
function orCrash<T>(cdp: CdpConnection, work: Promise<T>): Promise<T> {
  const crashed = new Promise<never>((_, reject) => {
    const pages = new Set<string | undefined>();
    cdp.on(({ method, params, sessionId }) => {
      const { targetInfo } = params as { targetInfo?: { type?: string } };
      if (
        method === "Target.attachedToTarget" &&
        // Attached by us, not by a page that opened it.
        sessionId === undefined &&
        targetInfo?.type === "page"
      )
        pages.add(params.sessionId as string);
      else if (method === "Inspector.targetCrashed" && pages.has(sessionId))
        reject(new Error("the page crashed"));
    });
  });
  return Promise.race([work, crashed]);
}

/** How far a render is, for the time limit to say. */
export interface RenderStage {
  /** Has the page loaded, and is it being laid out and printed? */
  printing: () => boolean;
}

/**
 * One browser for a piece of work that drives its own pages, under the same
 * launch, time limit, abort and clean-up as every render here
 * (`../svg-to-pdf/render`). It decides nothing about the network: such work
 * intercepts every request itself, as `drivePackage` does.
 */
export interface ChromiumWorkRunner {
  withBrowser<T>(
    signal: AbortSignal | undefined,
    work: (cdp: CdpConnection, stage: RenderStage) => Promise<T>,
  ): Promise<T>;
}

export function createNativeChromiumPdfRunner(
  config: NativeHtmlRenderConfig,
  seams: ChromiumSeams = {},
): ChromiumPdfRunner & ChromiumPackageRunner & ChromiumWorkRunner {
  const launch = seams.launch ?? defaultChromiumLaunch;
  const fs = seams.fs ?? defaultFs;
  const baseTmp = config.tmpDir ?? tmpdir();
  // Here and not only in the resolver: no caller can print without a limit on
  // memory by leaving the field out (`../chromium-memory.guard.test.ts`).
  config = {
    ...config,
    maxMemoryBytes:
      config.maxMemoryBytes ?? HTML_RENDER_DEFAULT_MAX_MEMORY_BYTES,
  };
  const binary =
    probeChromiumFromConfig(config, seams) ??
    config.candidates[0] ??
    "chromium";

  async function drive(
    cdp: CdpConnection,
    stage: RenderStage,
    run: RenderRun,
    target: RenderTarget,
    options: HtmlRenderOptions,
    screenPlan: PrintPlan,
    paperPlan: PrintPlan = screenPlan,
  ): Promise<Uint8Array> {
    let plan = screenPlan;
    const network = createRenderNetwork(seams.network, seams.networkLimits);
    /** A stylesheet the worker fetched for the page holds print rules. */
    let fetchedPrintCss = false;
    let documentServed = false;
    let mainFrameId = "";
    /** The latest main-frame document's verdict (url renders only). */
    let pageVerdict: WebpageFetchFailure | null = null;

    const answer = async (event: CdpEvent): Promise<void> => {
      const p = event.params as {
        requestId: string;
        request: PausedRequest;
        frameId?: string;
        resourceType?: string;
      };
      const sessionId = event.sessionId;
      if (
        target.kind === "html" &&
        !documentServed &&
        p.request.url === HTML_DOCUMENT_URL &&
        p.resourceType === "Document" &&
        p.frameId === mainFrameId
      ) {
        documentServed = true;
        await cdp.send(
          "Fetch.fulfillRequest",
          {
            requestId: p.requestId,
            responseCode: 200,
            responseHeaders: [
              {
                name: "Content-Type",
                value: htmlDocumentContentType(target.bytes),
              },
            ],
            body: Buffer.from(target.bytes).toString("base64"),
          },
          sessionId,
        );
        return;
      }
      seams.onRequest?.({ url: p.request.url, resourceType: p.resourceType });
      // A ZIP page: every request at the document origin is answered from
      // the archive (404 when it names no servable entry, and for anything
      // but GET) and never reaches the network. Everything else is decided
      // by `./network` below, exactly as for an uploaded HTML file.
      if (
        target.kind === "site" &&
        p.request.url.startsWith(HTML_DOCUMENT_URL)
      ) {
        // The render network's own limits, spent by the archive too: a
        // page may not ask for its own files past them. The same function
        // the start-up proof runs (`answerArchiveRequest`).
        const reply = answerArchiveRequest(target.site, network, p.request);
        if (reply.action === "fail") {
          await cdp.send(
            "Fetch.failRequest",
            { requestId: p.requestId, errorReason: "BlockedByClient" },
            sessionId,
          );
          return;
        }
        if (
          reply.body !== null &&
          p.request.url === target.site.entryUrl &&
          p.resourceType === "Document" &&
          p.frameId === mainFrameId
        )
          documentServed = true;
        await cdp.send(
          "Fetch.fulfillRequest",
          {
            requestId: p.requestId,
            responseCode: reply.status,
            responseHeaders: reply.headers,
            body: reply.body ? Buffer.from(reply.body).toString("base64") : "",
          },
          sessionId,
        );
        return;
      }
      // "Hide common ads" (audit wave 2 webpage-to-pdf#1): a request to a
      // listed ad host is refused here, before the policy or the network
      // sees it. `./ads` says exactly which hosts.
      if (
        target.kind === "url" &&
        target.capture.hideAds &&
        isAdRequestUrl(p.request.url)
      ) {
        await cdp.send(
          "Fetch.failRequest",
          { requestId: p.requestId, errorReason: "BlockedByClient" },
          sessionId,
        );
        return;
      }
      const decision = await network.handle(p.request);
      // Recorded BEFORE Chromium is answered: Page.navigate settles on that
      // answer, and the verdict must already be here when it does.
      if (
        target.kind === "url" &&
        p.resourceType === "Document" &&
        p.frameId === mainFrameId
      )
        pageVerdict = mainDocumentVerdict(decision);
      if (decision.action === "fail") {
        await cdp.send(
          "Fetch.failRequest",
          { requestId: p.requestId, errorReason: decision.reason },
          sessionId,
        );
        return;
      }
      if (
        p.resourceType === "Stylesheet" &&
        !fetchedPrintCss &&
        cssBytesHavePrintRules(decision.body)
      )
        fetchedPrintCss = true;
      await cdp.send(
        "Fetch.fulfillRequest",
        {
          requestId: p.requestId,
          responseCode: decision.status,
          responseHeaders: decision.headers,
          body: Buffer.from(decision.body).toString("base64"),
        },
        sessionId,
      );
    };

    let budgetExpired: () => void = () => {};
    let pageSession = "";
    const loading = watchLoadingFrames(cdp);
    /**
     * Give the page `ms` of virtual time — paused while its fetches are
     * pending — and wait until Chromium says it is spent.
     */
    const spendVirtualTime = async (ms: number) => {
      const expired = new Promise<void>((resolve) => (budgetExpired = resolve));
      await cdp.send(
        "Emulation.setVirtualTimePolicy",
        { policy: "pauseIfNetworkFetchesPending", budget: ms },
        pageSession,
      );
      await expired;
    };

    /**
     * "Wait before printing" (audit html-to-pdf#6): leave the page running
     * for `seconds` of REAL time, its own clock kept level with ours. The
     * budget above is spent in a moment, so it brings forward everything a
     * page scheduled but gives no time to work that takes some: frames that
     * must be drawn one after another, a worker's computation. The render's
     * deadline runs on as before; a fetch that hangs cannot stretch the wait.
     */
    const waitBeforePrinting = async (seconds: number) => {
      const total = seconds * 1000;
      const start = performance.now();
      let given = 0;
      for (;;) {
        const passed = performance.now() - start;
        if (passed >= total) return;
        const left = new Promise<void>((resolve) =>
          setTimeout(resolve, total - passed),
        );
        const owed = Math.max(1, Math.round(passed - given));
        given += owed;
        await Promise.race([spendVirtualTime(owed), left]);
        await Promise.race([
          new Promise((resolve) => setTimeout(resolve, WAIT_TURN_MS)),
          left,
        ]);
      }
    };

    cdp.on((event) => {
      if (event.method === "Fetch.requestPaused") {
        answer(event).catch(() => {
          const requestId = (event.params as { requestId?: string }).requestId;
          cdp
            .send(
              "Fetch.failRequest",
              { requestId, errorReason: "Failed" },
              event.sessionId,
            )
            .catch(() => {});
        });
      } else if (event.method === "Target.attachedToTarget") {
        const child = (event.params as { sessionId?: string }).sessionId;
        if (child) instrument(cdp, child, true).catch(() => {});
      } else if (
        event.method === "Emulation.virtualTimeBudgetExpired" &&
        event.sessionId === pageSession
      ) {
        budgetExpired();
      }
    });

    const { targetId } = await cdp.send<{ targetId: string }>(
      "Target.createTarget",
      { url: "about:blank" },
    );
    ({ sessionId: pageSession } = await cdp.send<{ sessionId: string }>(
      "Target.attachToTarget",
      { targetId, flatten: true },
    ));
    // Interception is on BEFORE the first request exists.
    await instrument(cdp, pageSession, false);
    await cdp.send("Page.enable", {}, pageSession);
    const tree = await cdp.send<{ frameTree: { frame: { id: string } } }>(
      "Page.getFrameTree",
      {},
      pageSession,
    );
    mainFrameId = tree.frameTree.frame.id;
    // The screen the page loads into, when one was chosen: before the first
    // request, so scripts and media queries see it from the start.
    if (plan.viewport)
      await cdp.send(
        "Emulation.setDeviceMetricsOverride",
        { ...plan.viewport, deviceScaleFactor: 1, mobile: false },
        pageSession,
      );

    const url =
      target.kind === "html"
        ? HTML_DOCUMENT_URL
        : target.kind === "site"
          ? target.site.entryUrl
          : target.url;
    const nav = await cdp.send<{ errorText?: string }>(
      "Page.navigate",
      { url },
      pageSession,
    );
    if (target.kind === "url") {
      // The site's answer outranks Chromium's summary of it: a blocked
      // redirect and a refused download both arrive as `errorText`.
      if (pageVerdict) throw new WebpageFetchError(pageVerdict);
      if (nav.errorText)
        throw new WebpageFetchError({
          reason: "navigation",
          errorText: nav.errorText,
        });
    }
    if (nav.errorText) throw new Error(`navigation failed: ${nav.errorText}`);
    if (target.kind !== "url" && !documentServed)
      throw new Error("the uploaded document was never served");

    await spendVirtualTime(VIRTUAL_TIME_BUDGET_MS);
    if (options.waitSeconds > 0) await waitBeforePrinting(options.waitSeconds);
    // Again after the page has run: a script or a meta refresh may have taken
    // the main frame somewhere that answered with an error.
    if (target.kind === "url" && pageVerdict)
      throw new WebpageFetchError(pageVerdict);

    /** A fresh isolated world: page script cannot redefine what runs in it. */
    const world = async (worldName: string) =>
      (
        await cdp.send<{ executionContextId: number }>(
          "Page.createIsolatedWorld",
          { frameId: mainFrameId, worldName },
          pageSession,
        )
      ).executionContextId;
    const evaluate = async (contextId: number, expression: string) =>
      (
        await cdp.send<{ result?: { value?: unknown } }>(
          "Runtime.evaluate",
          { expression, contextId, returnByValue: true },
          pageSession,
        )
      ).result?.value;
    const isolated = async (worldName: string, expression: string) =>
      evaluate(await world(worldName), expression);
    /**
     * Wait for two rendered frames, at most LAZY_SCROLL_FRAME_WAIT_MS of
     * real time: a scroll event and an IntersectionObserver callback are
     * delivered while a frame is rendered, not by virtual time — without
     * this wait neither fired (capture.chromium.test.ts).
     */
    const nextFrames = async (contextId: number) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        cdp
          .send(
            "Runtime.evaluate",
            {
              expression: LAZY_SCROLL_NEXT_FRAMES,
              contextId,
              awaitPromise: true,
            },
            pageSession,
          )
          .catch(() => {}),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, LAZY_SCROLL_FRAME_WAIT_MS);
        }),
      ]);
      clearTimeout(timer);
    };

    // The scroll pass (audit webpage-to-pdf#4): images a site loads only
    // when scrolled to are requested, and fetched within each step's time.
    // `./lazy-scroll` holds the bounds. Webpages only: an upload's page is
    // the user's own file.
    if (target.kind === "url") {
      const scroller = await world("pdfxyz-scroll");
      const size = (await evaluate(scroller, LAZY_SCROLL_MEASURE)) as {
        height?: unknown;
        viewport?: unknown;
      } | null;
      const steps = lazyScrollPositions(size?.height, size?.viewport);
      if (steps.length > 0) {
        for (const y of steps) {
          await evaluate(scroller, lazyScrollTo(y));
          await nextFrames(scroller);
          await spendVirtualTime(LAZY_SCROLL_STEP_MS);
        }
        await evaluate(scroller, lazyScrollTo(0));
        await nextFrames(scroller);
        await spendVirtualTime(LAZY_SCROLL_SETTLE_MS);
        // Scrolling runs page script too: judged again, as after the budget.
        if (pageVerdict) throw new WebpageFetchError(pageVerdict);
      }
    }

    // An upload's relative links resolve against the synthetic origin, and
    // Chromium would print them as clickable links to it (audit #48). They
    // are unlinked — their text stays — in an isolated world, so a page
    // script that redefined the DOM cannot skip it. In-page jumps stay.
    if (target.kind !== "url")
      await isolated("pdfxyz-unlink", UNLINK_SYNTHETIC_ORIGIN);

    // "Hide cookie notices and pop-ups" (audit webpage-to-pdf#1): after the
    // page has run, before anything is measured or printed. `./overlays`
    // says exactly what it hides.
    if (target.kind === "url" && target.capture.hideOverlays)
      await isolated("pdfxyz-overlays", HIDE_OVERLAYS_SCRIPT);
    // "Hide common ads": the slots, and the frames the blocked hosts left.
    if (target.kind === "url" && target.capture.hideAds)
      await isolated("pdfxyz-ads", HIDE_ADS_SCRIPT);

    // "Use the site's print styles" unticked (audit webpage-to-pdf#3): the
    // page is measured and printed with its SCREEN styles. Sent before the
    // measure and again before the print, so neither can see print media.
    const screenMedia = target.kind === "url" && !target.capture.printStyles;
    // A site whose print styles size the type, a box or the paper, printed
    // with them, is laid out at the paper's width, not shrunk from the chosen
    // screen's; rules that only hide things do not count (`./print-css`).
    if (
      target.kind === "url" &&
      !screenMedia &&
      paperPlan !== screenPlan &&
      (fetchedPrintCss ||
        inPageHasPrintRules(
          await isolated("pdfxyz-print-css", PRINT_CSS_IN_PAGE_SCRIPT),
        ))
    )
      plan = paperPlan;
    if (screenMedia)
      await cdp.send(
        "Emulation.setEmulatedMedia",
        { media: "screen" },
        pageSession,
      );

    stage.printing = () => !loading.has(mainFrameId);
    const elements = await isolated("pdfxyz-count", COUNT_ELEMENTS);
    const untagged =
      typeof elements === "number" && elements > MAX_TAGGED_ELEMENTS;
    if (untagged) run.onUntagged?.();

    // One long page: lay the chosen styles (print, unless screen was asked
    // for) out at the printed width, and read the content's height from the
    // layout — not from page script, which could report anything.
    let contentHeight: number | undefined;
    if (plan.measure) {
      await cdp.send(
        "Emulation.setEmulatedMedia",
        { media: screenMedia ? "screen" : "print" },
        pageSession,
      );
      await cdp.send(
        "Emulation.setDeviceMetricsOverride",
        {
          width: plan.measure.widthPx,
          height: plan.viewport?.height ?? 800,
          deviceScaleFactor: 1,
          mobile: false,
        },
        pageSession,
      );
      const metrics = await cdp.send<{
        cssContentSize?: { height?: number };
        contentSize?: { height?: number };
      }>("Page.getLayoutMetrics", {}, pageSession);
      contentHeight =
        metrics.cssContentSize?.height ?? metrics.contentSize?.height;
      if (typeof contentHeight !== "number" || !Number.isFinite(contentHeight))
        throw new Error("the page's content height could not be measured");
    }

    return printToPdf(
      cdp,
      pageSession,
      {
        ...plan.printParams(contentHeight),
        ...(untagged ? { generateTaggedPDF: false } : {}),
      },
      config.maxRawBytes ?? HTML_RENDER_MAX_RAW_BYTES,
      { isLoading: () => loading.has(mainFrameId), spend: spendVirtualTime },
    ).catch((error: unknown) => {
      if (error instanceof RenderOutputTooLargeError)
        throw new RenderOutputTooLargeError(error.maxBytes, true);
      throw error;
    });
  }

  /**
   * A {@link DocumentPackage} (an EPUB's chapters), one tab per document in
   * the same browser, in order. Unlike `drive`:
   *   - page scripts are DISABLED (`Emulation.setScriptExecutionDisabled`)
   *     before the first request, in the page and in every target under it;
   *   - `./network` is never consulted: a request at the synthetic document
   *     origin is answered from the package (404 when `serve` has nothing),
   *     and every other request is FAILED before any fetch — a package is
   *     self-contained, so nothing is fetched from the web;
   *   - the output cap holds for the documents together;
   *   - a document Chromium's XML parser rejects (its `<parsererror>` is in
   *     the DOM) is loaded again as `text/html`, with its non-void empty
   *     elements (`<title/>`, `<a id="p5"/>`) written as open-close pairs so
   *     the HTML parser does not read them as open tags. What that parser
   *     was proven to recover is in the tests (an undefined `&nbsp;`, an
   *     unclosed `<br>`, an empty `<title/>`), not every malformed book; one
   *     that still shows the error fails the render — Chromium's error
   *     banner is never printed (audit #6). `native.test.ts` pins both
   *     branches against a fake Chromium.
   */
  async function drivePackage(
    cdp: CdpConnection,
    pkg: DocumentPackage,
  ): Promise<Uint8Array[]> {
    const budgets = new Map<string, () => void>();
    const loading = watchLoadingFrames(cdp);
    /** Documents to serve as HTML: their XML parse failed. By `URL.href`. */
    const servedAsHtml = new Set<string>();
    const hrefOf = (url: string) => {
      try {
        return new URL(url).href;
      } catch {
        return url;
      }
    };
    const answer = async (event: CdpEvent): Promise<void> => {
      const p = event.params as {
        requestId: string;
        request: PausedRequest;
        resourceType?: string;
      };
      seams.onRequest?.({ url: p.request.url, resourceType: p.resourceType });
      if (p.request.url.startsWith(HTML_DOCUMENT_URL)) {
        const hit =
          p.request.method === "GET" ? pkg.serve(p.request.url) : null;
        const asHtml = hit !== null && servedAsHtml.has(hrefOf(p.request.url));
        const contentType = !hit
          ? "text/plain"
          : asHtml
            ? htmlDocumentContentType(hit.body)
            : hit.contentType;
        const body = !hit
          ? ""
          : Buffer.from(
              asHtml ? await inTurns(emptyElementSteps(hit.body)) : hit.body,
            ).toString("base64");
        await cdp.send(
          "Fetch.fulfillRequest",
          {
            requestId: p.requestId,
            responseCode: hit ? 200 : 404,
            responseHeaders: [{ name: "Content-Type", value: contentType }],
            body,
          },
          event.sessionId,
        );
        return;
      }
      await cdp.send(
        "Fetch.failRequest",
        { requestId: p.requestId, errorReason: "BlockedByClient" },
        event.sessionId,
      );
    };
    cdp.on((event) => {
      if (event.method === "Fetch.requestPaused") {
        answer(event).catch(() => {
          const requestId = (event.params as { requestId?: string }).requestId;
          cdp
            .send(
              "Fetch.failRequest",
              { requestId, errorReason: "Failed" },
              event.sessionId,
            )
            .catch(() => {});
        });
      } else if (event.method === "Target.attachedToTarget") {
        const child = (event.params as { sessionId?: string }).sessionId;
        if (child)
          noScripts(cdp, child)
            .catch(() => {})
            .then(() => instrument(cdp, child, true))
            .catch(() => {});
      } else if (event.method === "Emulation.virtualTimeBudgetExpired") {
        if (event.sessionId) budgets.get(event.sessionId)?.();
      }
    });

    /** A tab with `doc` loaded and its virtual time spent. */
    const load = async (doc: PackageDocument) => {
      const { targetId } = await cdp.send<{ targetId: string }>(
        "Target.createTarget",
        { url: "about:blank" },
      );
      const { sessionId } = await cdp.send<{ sessionId: string }>(
        "Target.attachToTarget",
        { targetId, flatten: true },
      );
      // Scripts off and interception on BEFORE the first request exists.
      await noScripts(cdp, sessionId);
      await instrument(cdp, sessionId, false);
      await cdp.send("Page.enable", {}, sessionId);
      if (doc.viewport)
        await cdp.send(
          "Emulation.setDeviceMetricsOverride",
          { ...doc.viewport, deviceScaleFactor: 1, mobile: false },
          sessionId,
        );
      const nav = await cdp.send<{ frameId: string; errorText?: string }>(
        "Page.navigate",
        { url: doc.url },
        sessionId,
      );
      if (nav.errorText) throw new Error(`navigation failed: ${nav.errorText}`);
      const clock: PageClock = {
        isLoading: () => loading.has(nav.frameId),
        spend: async (ms) => {
          const spent = new Promise<void>((resolve) =>
            budgets.set(sessionId, resolve),
          );
          await cdp.send(
            "Emulation.setVirtualTimePolicy",
            { policy: "pauseIfNetworkFetchesPending", budget: ms },
            sessionId,
          );
          await spent;
          budgets.delete(sessionId);
        },
      };
      await clock.spend(VIRTUAL_TIME_BUDGET_MS);
      return { targetId, sessionId, clock };
    };
    /** True when Chromium's XML parser rejected the loaded document. */
    const xmlParseFailed = async (sessionId: string) => {
      const { root } = await cdp.send<{ root: { nodeId: number } }>(
        "DOM.getDocument",
        { depth: 0 },
        sessionId,
      );
      const { nodeId } = await cdp.send<{ nodeId: number }>(
        "DOM.querySelector",
        { nodeId: root.nodeId, selector: "parsererror" },
        sessionId,
      );
      return nodeId > 0;
    };

    const out: Uint8Array[] = [];
    let total = 0;
    for (const doc of pkg.documents) {
      // A document the package cannot serve would print as an empty 404.
      if (!pkg.serve(doc.url))
        throw new Error("a document of the package could not be served");
      let { targetId, sessionId, clock } = await load(doc);
      if (await xmlParseFailed(sessionId)) {
        await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
        servedAsHtml.add(hrefOf(doc.url));
        ({ targetId, sessionId, clock } = await load(doc));
        if (await xmlParseFailed(sessionId))
          throw new Error(
            "a document of the package could not be parsed as XML or HTML",
          );
      }
      const bytes = await printToPdf(
        cdp,
        sessionId,
        doc.printParams,
        config.maxOutputBytes - total,
        clock,
      );
      if (bytes.byteLength === 0 || !looksLikePdf(bytes))
        throw new Error("Chromium produced no usable PDF output.");
      total += bytes.byteLength;
      out.push(bytes);
      await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
    }
    return out;
  }

  async function render(
    target: RenderTarget,
    options: HtmlRenderOptions,
    run: RenderRun,
  ): Promise<Uint8Array> {
    // Webpages get bookmarks from their headings, and the address-and-date
    // line when it was asked for (audit webpage-to-pdf#7, `./stamp`).
    const extras: PrintExtras =
      target.kind === "url"
        ? {
            outline: true,
            ...(target.capture.stamp
              ? {
                  footerTemplate: stampFooterTemplate(
                    target.url,
                    (seams.now ?? (() => new Date()))(),
                  ),
                }
              : {}),
          }
        : {};
    const plan = planPrint(options, extras);
    // Webpages loaded into a chosen screen: the plan for a site whose print
    // styles are used (`./print-css`) — the same job at the paper's width.
    const paperPlan =
      target.kind === "url" && options.viewport !== "auto"
        ? planPrint({ ...options, viewport: "auto" }, extras)
        : plan;
    const printed = await withBrowser(run.signal, (cdp, stage) =>
      orCrash(cdp, drive(cdp, stage, run, target, options, plan, paperPlan)),
    );
    if (printed.byteLength === 0 || !looksLikePdf(printed))
      throw new Error("Chromium produced no usable PDF output.");
    // The browser and its memory are gone by now.
    const bytes = await packPrintedPdf(printed, run.signal, run.onUnpacked);
    if (bytes.byteLength > config.maxOutputBytes)
      throw new RenderOutputTooLargeError(config.maxOutputBytes);
    return bytes;
  }

  /**
   * One browser for `work`: launched with a minimal environment and a
   * per-job profile, raced against the timeout, its own exit and the
   * attempt's abort, and always killed and its profile removed afterwards.
   */
  async function withBrowser<T>(
    signal: AbortSignal | undefined,
    work: (cdp: CdpConnection, stage: RenderStage) => Promise<T>,
  ): Promise<T> {
    throwIfAttemptAborted(signal);
    const dir = await fs.mkdtemp(path.join(baseTmp, "pdfxyz-html-"));
    const proc = launch(binary, chromiumArgs(path.join(dir, "profile")), {
      env: chromiumEnv(dir, seams.parentEnv, seams.platform),
      windowsHide: true,
      ...signalOption(signal),
    });
    const cdp = new CdpConnection(proc.pipe);
    const stage: RenderStage = { printing: () => false };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(new RenderTimeoutError(config.timeoutMs, stage.printing())),
        config.timeoutMs,
      );
    });
    const memory =
      config.maxMemoryBytes !== undefined && proc.pid !== undefined
        ? watchMemory(proc.pid, config.maxMemoryBytes, seams.memoryOf)
        : undefined;
    const died = proc.exited.then(() => {
      throw new Error("Chromium exited before the render finished.");
    });
    // The attempt lost its lease: stop waiting on Chromium at once. The
    // finally below kills it (SIGKILL) and removes the profile, as on a timeout.
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(new AttemptAbortedError());
      // Aborted during mkdtemp: a listener added now would never fire.
      if (signal?.aborted) onAbort();
      else signal?.addEventListener("abort", onAbort, { once: true });
    });
    deadline.catch(() => {});
    died.catch(() => {});
    aborted.catch(() => {});
    try {
      try {
        return await Promise.race([
          aborted,
          work(cdp, stage),
          deadline,
          died,
          ...(memory ? [memory.exceeded] : []),
        ]);
      } catch (error) {
        // Before any other reading: a browser killed by the abort reports
        // "exited before the render finished", which is not what happened.
        if (signal?.aborted) throw new AttemptAbortedError();
        // What the site did travels to the user intact, and so does the
        // deadline: for an uploaded page it is final (`runHtmlToPdf`).
        if (error instanceof WebpageFetchError) throw error;
        if (error instanceof RenderTimeoutError) throw error;
        if (error instanceof RenderOutputTooLargeError) throw error;
        if (error instanceof RenderMemoryError) throw error;
        throw new Error(
          `Chromium HTML rendering failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    } finally {
      clearTimeout(timer);
      memory?.stop();
      if (onAbort) signal?.removeEventListener("abort", onAbort);
      cdp.close("render finished");
      proc.kill();
      await Promise.race([
        proc.exited,
        new Promise((resolve) => setTimeout(resolve, 5_000)),
      ]);
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  return {
    withBrowser,
    renderPackage(pkg, run: RunControl = {}) {
      return withBrowser(run.signal, (cdp) =>
        orCrash(cdp, drivePackage(cdp, pkg)),
      );
    },
    renderHtml(input, options = DEFAULT_HTML_RENDER_OPTIONS, run = {}) {
      if (input.byteLength > config.maxInputBytes)
        throw new Error("Input exceeds size limit.");
      return render({ kind: "html", bytes: input }, options, run);
    },
    renderUrl(
      url,
      options = DEFAULT_HTML_RENDER_OPTIONS,
      run: RenderRun = {},
      capture = DEFAULT_WEBPAGE_CAPTURE_OPTIONS,
    ) {
      return render({ kind: "url", url, capture }, options, run);
    },
    renderSite(site, options = DEFAULT_HTML_RENDER_OPTIONS, run = {}) {
      return render({ kind: "site", site }, options, run);
    },
  };
}

export function nativeHtmlRenderDeps(
  env: Record<string, string | undefined> = process.env,
  seams: ChromiumSeams = {},
): HtmlRenderDeps {
  const config = resolveNativeHtmlRenderConfig(env);
  const available = probeChromiumFromConfig(config, seams);
  return {
    ...(available
      ? { chromium: createNativeChromiumPdfRunner(config, seams) }
      : {}),
    limits: {
      maxInputBytes: config.maxInputBytes,
      maxOutputBytes: config.maxOutputBytes,
    },
  };
}
