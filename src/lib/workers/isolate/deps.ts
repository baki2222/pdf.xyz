/**
 * The deps the DAEMON gives its processors for the tools that read a
 * visitor's PDF in a process of its own (`./runner`): the plain builders'
 * deps, with the engine itself replaced by one that runs in a child.
 *
 * The plain builders are left alone on purpose. Tests and in-image proofs
 * spread them with fake readers, and a child would silently ignore a fake.
 *
 * WHERE NO CHILD CAN START, the readers are left out here. Each processor
 * then reports itself not ready, its jobs get the message every missing
 * engine gives, and the start-up proofs publish `false`. The file is never
 * read in the daemon instead: that would bring the fault back on the one
 * day nobody is looking.
 */
import { META_PDF_MAX_PARSE_BYTES, type NativeOcrSeams } from "../ocr-native";
import { OcrEngineRefusal } from "../ocr-engine-errors";
import {
  OFFICE_FAILED,
  OFFICE_OUT_OF_MEMORY,
  OFFICE_TIMEOUT,
  officeInputTooLarge,
  type PdfOfficeExportDeps,
  type PdfOfficeExportRun,
} from "../pdf-office-export/engine";
import { pdfOfficeExportDeps } from "../pdf-office-export/native";
import {
  TABLES_FAILED,
  TABLES_OUT_OF_MEMORY,
  TABLES_TIMEOUT,
  tablesInputTooLarge,
  type TableExtractDeps,
  type TableExtractRun,
} from "../table-extract/engine";
import { tableExtractDeps } from "../table-extract/native";
import { HELPER_WALL_MS } from "./limits";
import {
  isolationAvailable,
  runIsolated,
  type IsolatedOptions,
  type IsolatedOutcome,
} from "./runner";

type Env = Record<string, string | undefined>;

/** Test seams: a child whose engine is slow or greedy on purpose, and limits. */
export type IsolationSeams = Pick<
  IsolatedOptions,
  "entry" | "wallMs" | "startMs" | "heapMb" | "rssMb"
>;

/** OCR first's searchable copy may be larger than the upload, not endlessly. */
const STRIP_MAX_OUTPUT_BYTES = 512 * 1024 * 1024;

/**
 * The engine's own result out of the child's answer: its `ok`, the bytes put
 * back where the engine had them, and the fields its caller reads. Null when
 * the answer is not one the engine gives.
 */
function engineRun<Run extends { ok: boolean }>(
  outcome: Extract<IsolatedOutcome, { kind: "result" }>,
): Run | null {
  const { value, output } = outcome;
  if (typeof value !== "object" || value === null) return null;
  const run = value as {
    ok?: unknown;
    kind?: unknown;
    message?: unknown;
    meta?: { outputBytes?: unknown };
    contentType?: unknown;
    filenameExt?: unknown;
  };
  if (run.ok === false)
    return typeof run.kind === "string" &&
      typeof run.message === "string" &&
      output === undefined
      ? (value as Run)
      : null;
  return run.ok === true &&
    output !== undefined &&
    typeof run.contentType === "string" &&
    typeof run.filenameExt === "string" &&
    run.meta?.outputBytes === output.byteLength
    ? ({ ...value, output } as unknown as Run)
    : null;
}

export function isolatedPdfOfficeExportDeps(
  env: Env = process.env,
  seams: IsolationSeams = {},
): PdfOfficeExportDeps {
  const plain = pdfOfficeExportDeps(env);
  const { limits } = plain;
  if (!isolationAvailable()) return { ...(limits ? { limits } : {}) };
  return {
    ...plain,
    isolated: async (tool, input, _deps, signal, excel) => {
      const tooLarge = officeInputTooLarge(input, limits?.maxInputBytes);
      if (tooLarge) return tooLarge;
      const outcome = await runIsolated(
        {
          task: "office-export",
          args: { tool, sheetPerPage: excel?.sheetPerPage === true },
        },
        input,
        {
          ...seams,
          env,
          ...(signal ? { signal } : {}),
          ...(limits?.maxOutputBytes !== undefined
            ? { maxOutputBytes: limits.maxOutputBytes }
            : {}),
        },
      );
      if (outcome.kind === "timeout") return OFFICE_TIMEOUT;
      if (outcome.kind === "memory") return OFFICE_OUT_OF_MEMORY;
      if (outcome.kind === "crashed") return OFFICE_FAILED;
      return engineRun<PdfOfficeExportRun>(outcome) ?? OFFICE_FAILED;
    },
  };
}

export function isolatedTableExtractDeps(
  env: Env = process.env,
  seams: IsolationSeams = {},
): TableExtractDeps {
  const plain = tableExtractDeps(env);
  const { limits } = plain;
  if (!isolationAvailable()) return { ...(limits ? { limits } : {}) };
  return {
    ...plain,
    isolated: async (input, _deps, signal, options) => {
      const tooLarge = tablesInputTooLarge(input, limits?.maxInputBytes);
      if (tooLarge) return tooLarge;
      const outcome = await runIsolated(
        {
          task: "table-extract",
          args: { combine: options?.combine === true },
        },
        input,
        {
          ...seams,
          env,
          ...(signal ? { signal } : {}),
          ...(limits?.maxOutputBytes !== undefined
            ? { maxOutputBytes: limits.maxOutputBytes }
            : {}),
        },
      );
      if (outcome.kind === "timeout") return TABLES_TIMEOUT;
      if (outcome.kind === "memory") return TABLES_OUT_OF_MEMORY;
      if (outcome.kind === "crashed") return TABLES_FAILED;
      return engineRun<TableExtractRun>(outcome) ?? TABLES_FAILED;
    },
  };
}

/**
 * OCR's own reads of a visitor's PDF, for `nativeOcrDeps`. The four tools
 * above run OCR first when the visitor asks, so without these the same
 * upload would still be parsed in the daemon on its way to the child.
 */
export function isolatedOcrSeams(
  env: Env = process.env,
  seams: IsolationSeams = {},
): Required<
  Pick<
    NativeOcrSeams,
    "stripInvisibleText" | "countPages" | "opensWithoutPassword"
  >
> {
  return {
    stripInvisibleText: async (pdf, run) => {
      const outcome = await runIsolated(
        { task: "strip-invisible-text", args: {} },
        pdf,
        {
          wallMs: HELPER_WALL_MS.stripInvisibleText,
          ...seams,
          env,
          maxOutputBytes: STRIP_MAX_OUTPUT_BYTES,
          ...run,
        },
      );
      if (outcome.kind === "timeout")
        throw new OcrEngineRefusal("took-too-long");
      if (outcome.kind === "memory")
        throw new OcrEngineRefusal("too-much-memory");
      if (outcome.kind === "crashed" || !outcome.output)
        throw new Error("strip-invisible-text: the reader stopped");
      return { bytes: outcome.output };
    },
    // Both have an "unknown" already, and unknown is what a read that was
    // stopped leaves: a page count is not shown, and an encrypted file gets
    // the message true of every encrypted file.
    countPages: async (pdf, run) => {
      const outcome = await runIsolated(
        { task: "count-pages", args: { maxBytes: META_PDF_MAX_PARSE_BYTES } },
        pdf,
        { wallMs: HELPER_WALL_MS.countPages, ...seams, env, ...run },
      );
      return outcome.kind === "result" && typeof outcome.value === "number"
        ? outcome.value
        : null;
    },
    opensWithoutPassword: async (pdf, run) => {
      const outcome = await runIsolated(
        { task: "opens-without-password", args: {} },
        pdf,
        { wallMs: HELPER_WALL_MS.opensWithoutPassword, ...seams, env, ...run },
      );
      return outcome.kind === "result" && typeof outcome.value === "boolean"
        ? outcome.value
        : null;
    },
  };
}
