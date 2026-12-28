/**
 * The tools the Chromium renderer serves live in the leaf `./tools` (the web
 * tier states and enforces this engine's ceiling through
 * `@/lib/workers/engine-file-ceilings`). They are re-exported here so the
 * engine's tool list and its input cap sit in one module: the guard that walks
 * every `*native-config.ts` links an engine to the ceiling it declares by the
 * identity of this list.
 */
export {
  HTML_RENDER_TOOLS,
  HTML_TO_PDF_TOOL,
  WEBPAGE_TO_PDF_TOOL,
} from "./tools";

const TRUE_VALUES = new Set(["1", "true", "yes", "on", "auto"]);
const FALSE_VALUES = new Set(["0", "false", "no", "off", "disabled"]);

const DEFAULT_CANDIDATES = [
  "chromium",
  "chromium-browser",
  "google-chrome",
  "google-chrome-stable",
];

/**
 * The largest HTML input Chromium is handed by default, in bytes — and the
 * figure the HTML to PDF page states, through
 * `@/lib/workers/engine-file-ceilings`. It used to state the upload gate's
 * 100 MB while this engine refused anything over 20 MB, after the upload.
 *
 * The web tier cannot read the worker's environment, so the published number
 * is this CODE default, and `PDFXYZ_HTML_RENDER_MAX_INPUT_BYTES` can only
 * RAISE the engine's limit, never lower it: an override below this figure
 * would make the page overstate what the renderer accepts, and a file between
 * the two would be uploaded in full and then refused. A raised limit is
 * harmless and unreachable — the upload API refuses above this figure anyway.
 * To publish a different figure, change this constant.
 */
export const HTML_RENDER_DEFAULT_MAX_INPUT_BYTES = 20 * 1024 * 1024;

/**
 * The most memory a browser and the processes under it may hold while it
 * prints one job, in bytes (`./memory-watch`). It bounds HTML, Webpage and
 * EPUB to PDF and the PDF Translate makes;
 * `PDFXYZ_HTML_RENDER_MAX_MEMORY_BYTES` sets another number, and nothing
 * turns it off.
 *
 * A worker runs one job at a time (`../daemon/daemon.ts`), so one such browser
 * is there at once, and beside it only a small one while a new worker proves
 * itself, the daemon, its waiting children and the malware scanner. A PDF's
 * reader (`ISOLATED_RSS_MB`) never runs together with it. A second worker on
 * the same host would need the room again.
 *
 * 5 GiB, so that no ordinary page is refused for memory: measured in the
 * worker image on 2026-12-28, reports, books, photos and plain text all
 * finished or met the time limit below 4.4 GiB.
 */
export const HTML_RENDER_DEFAULT_MAX_MEMORY_BYTES = 5120 * 1024 * 1024;

/**
 * The most Chromium's own PDF may weigh before it is packed (`./pack`), in
 * bytes. The limit a visitor meets is `maxOutputBytes`, on the packed file;
 * this one bounds what the worker holds: twice this for a moment, while the
 * pieces are put together, and this and the packed file after that. Tags make
 * the difference: the longest page printed with them
 * (`MAX_TAGGED_ELEMENTS`) came to about 100 MB of tables, and to 15 packed.
 */
export const HTML_RENDER_MAX_RAW_BYTES = 256 * 1024 * 1024;

export interface NativeHtmlRenderConfig {
  enabled: boolean;
  candidates: string[];
  overridden: boolean;
  timeoutMs: number;
  maxInputBytes: number;
  maxOutputBytes: number;
  /** Default {@link HTML_RENDER_MAX_RAW_BYTES}. */
  maxRawBytes?: number;
  /** The most memory the browser and its processes may hold (`./memory-watch`). */
  maxMemoryBytes?: number;
  tmpDir?: string;
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

function parseEnabled(value: string | undefined): boolean {
  if (value === undefined || value.trim() === "") return true;
  const normalized = value.trim().toLowerCase();
  if (FALSE_VALUES.has(normalized)) return false;
  if (TRUE_VALUES.has(normalized)) return true;
  return true;
}

function cleanCandidates(value: string | undefined): {
  candidates: string[];
  overridden: boolean;
} {
  const trimmed = value?.trim();
  if (!trimmed)
    return { candidates: [...DEFAULT_CANDIDATES], overridden: false };
  return { candidates: [trimmed], overridden: trimmed.startsWith("/") };
}

export function resolveNativeHtmlRenderConfig(
  env: Record<string, string | undefined> = process.env,
): NativeHtmlRenderConfig {
  const { candidates, overridden } = cleanCandidates(
    env.PDFXYZ_HTML_RENDER_CHROMIUM_BIN ?? env.PDFXYZ_CHROMIUM_BIN,
  );
  const tmpDir = env.PDFXYZ_HTML_RENDER_TMPDIR?.trim() || undefined;
  return {
    enabled: parseEnabled(
      env.PDFXYZ_HTML_RENDER ?? env.PDFXYZ_NATIVE_HTML_RENDER,
    ),
    candidates,
    overridden,
    timeoutMs: parsePositiveInt(env.PDFXYZ_HTML_RENDER_TIMEOUT_MS, 120_000),
    maxInputBytes: Math.max(
      parsePositiveInt(
        env.PDFXYZ_HTML_RENDER_MAX_INPUT_BYTES,
        HTML_RENDER_DEFAULT_MAX_INPUT_BYTES,
      ),
      HTML_RENDER_DEFAULT_MAX_INPUT_BYTES,
    ),
    maxOutputBytes: parsePositiveInt(
      env.PDFXYZ_HTML_RENDER_MAX_OUTPUT_BYTES,
      100 * 1024 * 1024,
    ),
    maxMemoryBytes: parsePositiveInt(
      env.PDFXYZ_HTML_RENDER_MAX_MEMORY_BYTES,
      HTML_RENDER_DEFAULT_MAX_MEMORY_BYTES,
    ),
    ...(tmpDir ? { tmpDir } : {}),
  };
}
