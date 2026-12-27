/**
 * The host-side `pdftotext` runner behind PDF text and layout extraction on the
 * worker, plus a presence-only binary probe.
 *
 * This is the ONLY module here that touches Node built-ins. It exists because the
 * pdfjs-backed extractor in `@/lib/pdf/text` is a browser module (see `./parse`):
 * it loads pdfjs's main build, which throws under Node, and points pdfjs at
 * same-origin asset URLs that resolve to nothing there. So the worker reads text
 * through a native path — the same shape `../office-conversion/native` uses for
 * LibreOffice. (pdfjs's LEGACY build does run under Node, with its assets on
 * disk; PDF to PowerPoint's page reader uses it, `../pdf-office-export/pdfjs-node`.)
 *
 * Honesty rules it preserves:
 *  - the deps builders inject an extractor ONLY when the binary is actually present,
 *    so `capability().ready` reflects what the host can really do rather than the
 *    fact that a function was wired;
 *  - the input is written to an isolated temp dir under a fixed name, the binary is
 *    invoked with a fixed argv array (no shell, no user-supplied path), bounded by a
 *    timeout and byte ceilings, and the temp dir is removed on every exit path;
 *  - failures throw so the engines classify them, and no fabricated text is returned.
 *    A file poppler cannot OPEN throws a typed {@link PdfTextOpenError} saying
 *    whether it needs a password or is unreadable (see `./errors`).
 */

import { execFile } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { collapseLayoutPadding, type ExtractedPdfText } from "@/lib/pdf/text";
import type {
  PdfLayout,
  PdfLayoutExtractor,
  TableExtractDeps,
} from "@/lib/workers/table-extract/engine";
import type {
  PdfFlowExtractor,
  PdfOfficeExportDeps,
  PdfSheetsExtractor,
  PdfTextExtractor,
} from "@/lib/workers/pdf-office-export/engine";
import {
  classifyOpenFailure,
  isPdfOpenRefusal,
  pdfTextExecErrorFrom,
  PdfTextOpenError,
} from "./errors";
import { flowTextSteps, type PdfFlowText } from "./flow";
import { flowInReadingOrder } from "./reading-flow";
import {
  AttemptAbortedError,
  isAttemptAbort,
  rethrowIfAttemptAbort,
  signalOption,
  throwIfAttemptAborted,
  type RunControl,
} from "../attempt-abort";
import { inTurns } from "../breathe";
import { bboxFlowSteps, layoutTextSteps, parseBboxLayout } from "./parse";
import { RIGHT_TO_LEFT, withoutHiddenMarks } from "./reading-letters";
import { sheetLines, turnedItems, turnedPages } from "./reading-tables";
import type { GlyphReader } from "./drawn-glyphs";
import { WHOLE_WORDS_MS, type WholeWords, wholeWords } from "./whole-words";
import { joinLayoutPages, mayBeCutInLayout } from "./whole-words-layout";
import {
  resolveNativePdfTextConfig,
  type NativePdfTextConfig,
} from "./native-config";

/**
 * Run a subprocess by argv (never a shell) and return its stdout. Injectable
 * for tests. A failure rejects with a {@link PdfTextExecError} carrying the exit
 * status, which is what tells "could not open the file" apart from a timeout.
 */
export type PdfTextExec = (
  command: string,
  args: readonly string[],
  options: {
    timeout: number;
    maxBuffer: number;
    windowsHide: boolean;
    /** The attempt's abort signal: Node kills the child on abort. */
    signal?: AbortSignal;
  },
) => Promise<string>;

export interface PdfTextFs {
  mkdtemp: (prefix: string) => Promise<string>;
  writeFile: (file: string, data: Uint8Array) => Promise<void>;
  rm: (
    dir: string,
    options: { recursive: boolean; force: boolean },
  ) => Promise<void>;
}

export interface PdfTextSeams {
  resolveOnPath?: (binary: string) => boolean;
  fileExists?: (filePath: string) => boolean;
  exec?: PdfTextExec;
  fs?: PdfTextFs;
  /**
   * Reads where a page draws its glyphs (defaults to pdf.js, here). The
   * daemon's stands for the one its child has (`../isolate/deps`).
   */
  readGlyphs?: GlyphReader;
}

/** The real subprocess runner; exported so an abort test drives THIS function. */
export const defaultPdfTextExec: PdfTextExec = (command, args, options) =>
  new Promise((resolve, reject) => {
    execFile(
      command,
      [...args],
      { ...options, encoding: "utf8" },
      (error, stdout) => {
        // Before the exit-status mapping: an abort has no status to read.
        if (error && isAttemptAbort(error))
          return reject(new AttemptAbortedError());
        // The exit status and kill flag travel on the error: they are what
        // separates "this document will not open" (the same on every retry)
        // from "this run did not finish". See `./errors`.
        if (error) return reject(pdfTextExecErrorFrom(error));
        resolve(typeof stdout === "string" ? stdout : String(stdout));
      },
    );
  });

const defaultFs: PdfTextFs = {
  mkdtemp: (prefix) => mkdtemp(prefix),
  writeFile: (file, data) => writeFile(file, data),
  rm: (dir, options) => rm(dir, options),
};

function isRegularFile(filePath: string): boolean {
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/** Presence-only PATH resolver; never executes the binary. */
export function resolveOnPath(binary: string): boolean {
  const pathVar = process.env.PATH ?? "";
  const exts =
    process.platform === "win32"
      ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";")
      : [""];
  for (const dir of pathVar.split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      if (isRegularFile(path.join(dir, binary + ext))) return true;
    }
  }
  return false;
}

/** The resolved binary when it is genuinely available under `config`, else null. */
export function probePdfTextFromConfig(
  config: NativePdfTextConfig,
  seams: PdfTextSeams = {},
): string | null {
  if (!config.enabled) return null;
  const onPath = seams.resolveOnPath ?? resolveOnPath;
  const fileExists = seams.fileExists ?? isRegularFile;
  const available = config.overridden
    ? fileExists(config.binary)
    : onPath(config.binary);
  return available ? config.binary : null;
}

/**
 * Build the fixed argv for an extraction mode. `-layout` preserves column spacing
 * (which the office-export engine relies on to recover spreadsheet rows) and
 * `-bbox-layout` emits per-word bounding boxes inside poppler's reading-order
 * flows and blocks — table detection reads the boxes, PDF to Word reads the
 * order. `--` ends option parsing, and the trailing `-` writes to stdout so no
 * output file is read.
 */
export function pdfTextArgs(
  mode: "layout" | "bbox" | "read",
  inputPath: string,
): string[] {
  // `read` (2026-11-15, Translate PDF's per-job conservation check): the
  // page's text in reading order with NO layout padding, and the encoding
  // NAMED rather than inherited. Poppler defaults to UTF-8, but a pdftotext
  // that defaults to Latin-1 (xpdf 4.00, as shipped with some Windows tool
  // chains) turns every non-Latin-1 character into U+FFFD — measured, on a
  // conservation probe that then refused all nine scripts it printed.
  if (mode === "read") return ["-enc", "UTF-8", "-q", "--", inputPath, "-"];
  return [
    mode === "bbox" ? "-bbox-layout" : "-layout",
    "-q",
    "--",
    inputPath,
    "-",
  ];
}

/**
 * Write the PDF to an isolated temp dir, run pdftotext, and always clean up.
 *
 * The answer is poppler's own, with the words of Indian scripts cut as poppler
 * cuts them. PDF to Word, PDF to Excel and Extract Tables ask through
 * {@link runWithWholeWords} instead. The others still take this one, each for
 * the reason beside its name in `./whole-words.callers.test.ts`.
 */
async function runPdfText(
  binary: string,
  config: NativePdfTextConfig,
  seams: PdfTextSeams,
  mode: "layout" | "bbox" | "read",
  input: Uint8Array,
  run: RunControl = {},
): Promise<string> {
  if (input.byteLength > config.maxInputBytes) {
    throw new Error("Input exceeds the configured maximum size.");
  }
  throwIfAttemptAborted(run.signal);
  const exec = seams.exec ?? defaultPdfTextExec;
  const fs = seams.fs ?? defaultFs;
  const dir = await fs.mkdtemp(
    path.join(config.tmpDir ?? tmpdir(), "pdfxyz-pdftext-"),
  );
  const inputPath = path.join(dir, "input.pdf");
  try {
    await fs.writeFile(inputPath, input);
    throwIfAttemptAborted(run.signal);
    try {
      return await exec(binary, pdfTextArgs(mode, inputPath), {
        timeout: config.timeoutMs,
        maxBuffer: config.maxOutputBytes,
        windowsHide: true,
        ...signalOption(run.signal),
      });
    } catch (err) {
      // poppler could not OPEN the file. Say why, from the file's own bytes
      // (see ./errors for why not from poppler's words), so the engine can
      // tell the user instead of reporting a retryable internal error. A
      // timeout, an output ceiling or a non-document exit status is not a
      // refusal (`isPdfOpenRefusal`) and is rethrown as it came.
      if (isPdfOpenRefusal(err)) {
        throw new PdfTextOpenError(classifyOpenFailure(input));
      }
      throw err;
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** pdf.js is loaded by the first page that needs it. */
const readGlyphsHere: GlyphReader = async (...args) =>
  (await import("./drawn-glyphs")).readDrawnGlyphs(...args);

/**
 * `-bbox-layout` with the words of Indian scripts whole (`./whole-words`): the
 * one door through which a tool gets words with their boxes, before any code
 * that reads lines, sides, tables or paragraphs. It opens the PDF with pdf.js
 * when such a word may be cut, so only for tools whose job runs in a process
 * of its own (`../isolate/runner`). All of it is inside pdftotext's own time.
 */
async function runWithWholeWords(
  binary: string,
  config: NativePdfTextConfig,
  seams: PdfTextSeams,
  bytes: Uint8Array,
  run: RunControl = {},
): Promise<WholeWords> {
  const end = Date.now() + config.timeoutMs;
  const xhtml = await runPdfText(binary, config, seams, "bbox", bytes, run);
  return wholeWords(xhtml, bytes, {
    deadline: Math.min(end, Date.now() + WHOLE_WORDS_MS),
    ...signalOption(run.signal),
    read: seams.readGlyphs ?? readGlyphsHere,
  });
}

/**
 * What to do with `-layout`'s inter-column padding.
 *
 * REQUIRED, with no default, because the two consumers need opposite things and
 * the wrong one is silent either way. `keep` for anything that reads structure
 * out of the spacing — PDF to Excel places each cell in a column by where its
 * text sits on the padded line (`pdf-office-export/layout-grid`), so collapsing
 * would merge its columns and move empty cells. `collapse` for anything that feeds a
 * language model, where the gap width is noise that inflates the character count
 * the AI ceilings are compared against and is paid for again in output tokens.
 */
export type LayoutPadding = "keep" | "collapse";

export function createNativePdfTextExtractor(
  binary: string,
  config: NativePdfTextConfig,
  padding: LayoutPadding,
  seams: PdfTextSeams = {},
): PdfTextExtractor {
  return async (
    bytes: Uint8Array,
    run?: RunControl,
  ): Promise<ExtractedPdfText> => {
    const stdout = await runPdfText(
      binary,
      config,
      seams,
      "layout",
      bytes,
      run,
    );
    return inTurns(
      layoutTextSteps(
        stdout,
        padding === "collapse" ? collapseLayoutPadding : (page) => page,
      ),
    );
  };
}

/**
 * Poppler's reading order, as paragraphs: PDF to Word's and Translate's.
 *
 * NOT the `-layout` text the other office exports read. `-layout` is the page's
 * visual arrangement, so a two-column page comes out with each left-column line
 * glued to its right-column neighbour — which is exactly what PDF to Word
 * shipped until this existed. See `./flow` for the paragraph rules.
 */
export function createNativePdfFlowExtractor(
  binary: string,
  config: NativePdfTextConfig,
  seams: PdfTextSeams = {},
): PdfFlowExtractor {
  return async (bytes: Uint8Array, run?: RunControl): Promise<PdfFlowText> =>
    inTurns(
      flowTextSteps(
        await inTurns(
          bboxFlowSteps(
            await runPdfText(binary, config, seams, "bbox", bytes, run),
          ),
        ),
      ),
    );
}

/**
 * {@link createNativePdfFlowExtractor} for PDF to Word, whose answer can read
 * the tables the pages draw as well (`./ruled-flow`, 2026-12-27), and has
 * right-to-left pages in reading order (`./reading-flow`). Translate keeps the
 * one above: it never asks, and need not hold the whole reading.
 */
export function createNativePdfTablesExtractor(
  binary: string,
  config: NativePdfTextConfig,
  seams: PdfTextSeams = {},
): PdfFlowExtractor {
  return async (bytes, run) =>
    flowInReadingOrder(
      await inTurns(
        bboxFlowSteps(
          (await runWithWholeWords(binary, config, seams, bytes, run)).xhtml,
        ),
      ),
    );
}

/**
 * PDF to Excel's text: `-layout`, its padding kept, as before. Only a PDF with
 * a right-to-left letter, or one of an Indian script beside a space, is read a
 * second time, for the words with their boxes. Its pages that read from the
 * right are turned (`./reading-tables`), and no sign of direction is left on
 * the others; its words of Indian scripts are put together where the boxes say
 * so (`./whole-words-layout`).
 */
export function createNativePdfSheetsExtractor(
  binary: string,
  config: NativePdfTextConfig,
  seams: PdfTextSeams = {},
): PdfSheetsExtractor {
  /** Without them the text is good as it is, so a failure is no failure. */
  const wordsIfAny = async (
    bytes: Uint8Array,
    left: number,
    run?: RunControl,
  ): Promise<WholeWords | null> => {
    if (left <= 0) return null;
    try {
      const own = { ...config, timeoutMs: left };
      return await runWithWholeWords(binary, own, seams, bytes, run);
    } catch (error) {
      rethrowIfAttemptAbort(error);
      return null;
    }
  };
  return async (bytes, run) => {
    const end = Date.now() + config.timeoutMs;
    const stdout = await runPdfText(
      binary,
      config,
      seams,
      "layout",
      bytes,
      run,
    );
    const fromRight = RIGHT_TO_LEFT.test(stdout);
    const words = fromRight
      ? await runWithWholeWords(binary, config, seams, bytes, run)
      : mayBeCutInLayout(stdout)
        ? await wordsIfAny(bytes, end - Date.now(), run)
        : null;
    const text = words?.pages.size
      ? await inTurns(joinLayoutPages(stdout, words.pages))
      : stdout;
    const plain = await inTurns(layoutTextSteps(text, (page) => page));
    if (!fromRight || !words) return plain;
    const turned = await inTurns(
      turnedPages(await inTurns(bboxFlowSteps(words.xhtml))),
    );
    return {
      ...plain,
      pages: plain.pages.map((page) => {
        const own = turned.get(page.pageNumber);
        return own
          ? {
              ...page,
              turned: {
                lines: sheetLines(own.page),
                rightToLeft: own.rightToLeft,
              },
            }
          : { ...page, text: withoutHiddenMarks(page.text) };
      }),
    };
  };
}

export function createNativePdfLayoutExtractor(
  binary: string,
  config: NativePdfTextConfig,
  seams: PdfTextSeams = {},
): PdfLayoutExtractor {
  return async (bytes: Uint8Array, run?: RunControl): Promise<PdfLayout> => {
    const { xhtml } = await runWithWholeWords(
      binary,
      config,
      seams,
      bytes,
      run,
    );
    const drawn = parseBboxLayout(xhtml);
    if (!RIGHT_TO_LEFT.test(xhtml)) return drawn;
    const turned = await inTurns(
      turnedPages(await inTurns(bboxFlowSteps(xhtml))),
    );
    return {
      ...drawn,
      pages: drawn.pages.map((page) => {
        const own = turned.get(page.pageNumber);
        return own
          ? {
              ...page,
              items: turnedItems(own.page, page.height),
              rightToLeft: own.rightToLeft,
            }
          : {
              ...page,
              items: page.items.map((item) => ({
                ...item,
                text: withoutHiddenMarks(item.text),
              })),
            };
      }),
    };
  };
}

/**
 * A PDF's text as `pdftotext` reads it — reading order, UTF-8, unparsed — or
 * `undefined` when this host has no `pdftotext`. Translate PDF reads its own
 * printed PDF back with it (`../translate/pdf-render`); only the code points
 * matter there, so no layout is asked for and none is parsed.
 */
export function resolveNativePdfTextReader(
  env: Record<string, string | undefined> = process.env,
  seams: PdfTextSeams = {},
): ((bytes: Uint8Array, run?: RunControl) => Promise<string>) | undefined {
  const config = resolveNativePdfTextConfig(env);
  const binary = probePdfTextFromConfig(config, seams);
  return binary
    ? (bytes, run) => runPdfText(binary, config, seams, "read", bytes, run)
    : undefined;
}

/**
 * The plain-text extractor for this host, or `undefined` when `pdftotext` is not
 * available. Returning `undefined` rather than a throwing stub is what lets every
 * consumer's `extract?` stay honestly absent, so the engine reports "this worker
 * cannot do it" instead of accepting a job it will always fail.
 *
 * Shared by three AI engines (summarize, ai-extract, chat-with-pdf), which read
 * a PDF's selectable text before prompting a model, and by OCR's read-back
 * (`../ocr-native`). They must not use the pdfjs extractor in `@/lib/pdf/text`:
 * it is written for the browser (its main build throws on Node before reading a
 * byte).
 *
 * NOT by Translate (2026-11-16, reading order): Translate adds a second
 * `-bbox-layout` run that must reach it and nobody else, so it builds its own
 * composite (`../translate/native`, `nativeTranslateExtractor`) and leaves
 * this one untouched. `../translate/shared-extractor.test.ts` discovers every
 * call site of this function and fails if Translate's engine is among them.
 */
export function resolveNativePdfTextExtractor(
  env: Record<string, string | undefined> = process.env,
  seams: PdfTextSeams = {},
): PdfTextExtractor | undefined {
  const config = resolveNativePdfTextConfig(env);
  const binary = probePdfTextFromConfig(config, seams);
  return binary
    ? createNativePdfTextExtractor(binary, config, "collapse", seams)
    : undefined;
}

/**
 * PDF→Office export deps for this host. `extract` and `extractFlow` are present
 * only when pdftotext really is — otherwise the engine reports `unsupported` (an
 * honest "this worker cannot do it") instead of accepting jobs it will always
 * fail. They differ because the tools need opposite things: Excel
 * (`extractSheets`) and PowerPoint read the page's visual arrangement
 * (`-layout`, padding kept), Word reads its reading order (`-bbox-layout`
 * flows and blocks).
 */
export function nativePdfOfficeExportDeps(
  env: Record<string, string | undefined> = process.env,
  seams: PdfTextSeams = {},
): PdfOfficeExportDeps {
  const config = resolveNativePdfTextConfig(env);
  const binary = probePdfTextFromConfig(config, seams);
  return {
    ...(binary
      ? {
          extract: createNativePdfTextExtractor(binary, config, "keep", seams),
          extractSheets: createNativePdfSheetsExtractor(binary, config, seams),
          extractFlow: createNativePdfTablesExtractor(binary, config, seams),
        }
      : {}),
    limits: {
      maxInputBytes: config.maxInputBytes,
      maxOutputBytes: config.maxOutputBytes,
    },
  };
}

/** Table-extraction deps for this host, under the same presence-only rule. */
export function nativeTableExtractDeps(
  env: Record<string, string | undefined> = process.env,
  seams: PdfTextSeams = {},
): TableExtractDeps {
  const config = resolveNativePdfTextConfig(env);
  const binary = probePdfTextFromConfig(config, seams);
  return {
    ...(binary
      ? { extractLayout: createNativePdfLayoutExtractor(binary, config, seams) }
      : {}),
    limits: {
      maxInputBytes: config.maxInputBytes,
      maxOutputBytes: config.maxOutputBytes,
    },
  };
}
