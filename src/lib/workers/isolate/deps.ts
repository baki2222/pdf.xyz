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
import { PdfEngineError } from "@/lib/pdf/engine";
import type { CompressionCheck, CompressionDeps } from "../compression/engine";
import { nativeCompressionDeps, type NativeSeams } from "../compression/native";
import type { EpubRenderDeps, JoinedBook } from "../epub/engine";
import { nativeEpubRenderDeps } from "../epub/native";
import { META_PDF_MAX_PARSE_BYTES, type NativeOcrSeams } from "../ocr-native";
import { OcrEngineRefusal } from "../ocr-engine-errors";
import type { OfficeConversionDeps } from "../office-conversion/engine";
import { nativeOfficeConversionDeps } from "../office-conversion/native";
import type { BothDocInfos } from "../pdf-archive/docinfo";
import type { PdfArchiveDeps } from "../pdf-archive/engine";
import {
  nativePdfArchiveDeps,
  type GhostscriptSeams,
} from "../pdf-archive/native";
import type { PdfAMarkerReport } from "../pdf-archive/pdfa-markers";
import {
  OFFICE_FAILED,
  OFFICE_OUT_OF_MEMORY,
  OFFICE_TIMEOUT,
  officeInputTooLarge,
  type PdfOfficeExportDeps,
  type PdfOfficeExportRun,
} from "../pdf-office-export/engine";
import {
  pdfOfficeExportDeps,
  type PdfOfficeExportSeams,
} from "../pdf-office-export/native";
import type {
  PdfGeometry,
  SignatureRequestDeps,
} from "../request-signatures/engine";
import {
  SIGNATURE_GEOMETRY_LIMITS,
  SIGNATURE_REQUEST_LIMITS,
} from "../request-signatures/limits";
import {
  TABLES_FAILED,
  TABLES_OUT_OF_MEMORY,
  TABLES_TIMEOUT,
  tablesInputTooLarge,
  type TableExtractDeps,
  type TableExtractRun,
} from "../table-extract/engine";
import type { PdfTextSeams } from "../pdf-text/native";
import { tableExtractDeps } from "../table-extract/native";
import {
  SVG_FAILED,
  SVG_OUT_OF_MEMORY,
  SVG_TIMEOUT,
  svgInputTooLarge,
  type PdfToSvgDeps,
  type PdfToSvgRun,
} from "../pdf-to-svg/engine";
import { SVG_LIMITS } from "../pdf-to-svg/limits";
import { pdfToSvgDeps, type PdfToSvgSeams } from "../pdf-to-svg/native";
import type { SvgToPdfDeps } from "../svg-to-pdf/engine";
import type { JoinedDrawings } from "../svg-to-pdf/join";
import { nativeSvgToPdfDeps } from "../svg-to-pdf/native";
import type { TranslateDeps } from "../translate/engine";
import { translateDeps } from "../translate/native";
import type { RenderTranslationArgs } from "../translate/pdf-render";
import { encryptionFromWire } from "./encryption-wire";
import { HELPER_WALL_MS } from "./limits";
import type { IsolatedRequest, Refused } from "./protocol";
import {
  isolationAvailable,
  runIsolated,
  type IsolatedOptions,
  type IsolatedOutcome,
} from "./runner";
import { ReaderCrashedError, ReadStoppedError } from "./stopped";

type Env = Record<string, string | undefined>;

/** Test seams: a child whose engine is slow or greedy on purpose, and limits. */
export type IsolationSeams = Pick<
  IsolatedOptions,
  "entry" | "wallMs" | "startMs" | "heapMb" | "rssMb"
>;

/**
 * The functions made here that read a file in a child. The guard asks a
 * built set of deps whether its readers are among them
 * (`./wiring.guard.test.ts`), which their names cannot tell it.
 */
const IN_CHILD = new WeakSet<object>();
const inChild = <F extends (...args: never[]) => unknown>(read: F): F => {
  IN_CHILD.add(read);
  return read;
};
export const readsInChild = (value: unknown): boolean =>
  typeof value === "function" && IN_CHILD.has(value);

/** OCR first's searchable copy may be larger than the upload, not endlessly. */
const STRIP_MAX_OUTPUT_BYTES = 512 * 1024 * 1024;

/** The same for a rewritten PDF; each engine has its own cap above this. */
const EDITED_MAX_OUTPUT_BYTES = 1024 * 1024 * 1024;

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

/** Where a page draws its glyphs is read by the child, for three tools. */
export function isolatedPdfTextSeams(): Required<
  Pick<PdfTextSeams, "readGlyphs">
> {
  return {
    readGlyphs: inChild(() =>
      Promise.reject(new Error("the glyphs are read in the child")),
    ),
  };
}

/** The page reader is the child's; here it only says that there is one. */
export function isolatedPdfOfficeSeams(): Required<
  Pick<PdfOfficeExportSeams, "scanPages">
> {
  return {
    scanPages: inChild(() =>
      Promise.reject(new Error("the pages are read in the child")),
    ),
  };
}

export function isolatedPdfOfficeExportDeps(
  env: Env = process.env,
  seams: IsolationSeams = {},
): PdfOfficeExportDeps {
  const plain = pdfOfficeExportDeps(env, {
    ...isolatedPdfOfficeSeams(),
    ...isolatedPdfTextSeams(),
  });
  const { limits } = plain;
  if (!isolationAvailable()) return { ...(limits ? { limits } : {}) };
  return {
    ...plain,
    isolated: inChild(async (tool, input, _deps, signal, excel) => {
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
    }),
  };
}

export function isolatedTableExtractDeps(
  env: Env = process.env,
  seams: IsolationSeams = {},
): TableExtractDeps {
  const plain = tableExtractDeps(env, isolatedPdfTextSeams());
  const { limits } = plain;
  if (!isolationAvailable()) return { ...(limits ? { limits } : {}) };
  return {
    ...plain,
    isolated: inChild(async (input, _deps, signal, options) => {
      const tooLarge = tablesInputTooLarge(input, limits?.maxInputBytes);
      if (tooLarge) return tooLarge;
      const outcome = await runIsolated(
        {
          task: "table-extract",
          args: {
            combine: options?.combine === true,
            statement: options?.statement === true,
          },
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
    }),
  };
}

/** The steps around Ghostscript are the child's; here they only say there are some. */
export function isolatedPdfToSvgSeams(): Required<
  Pick<PdfToSvgSeams, "readLetters" | "repairPictures">
> {
  return {
    readLetters: inChild(() =>
      Promise.reject(new Error("the letters are read in the child")),
    ),
    repairPictures: inChild(() =>
      Promise.reject(new Error("the pictures are read in the child")),
    ),
  };
}

export function isolatedPdfToSvgDeps(
  env: Env = process.env,
  seams: IsolationSeams = {},
): PdfToSvgDeps {
  const plain = pdfToSvgDeps(env, isolatedPdfToSvgSeams());
  const { limits } = plain;
  if (!isolationAvailable()) return { ...(limits ? { limits } : {}) };
  return {
    ...plain,
    isolated: inChild(async (input, _deps, signal, request) => {
      const tooLarge = svgInputTooLarge(input, limits?.maxInputBytes);
      if (tooLarge) return tooLarge;
      const outcome = await runIsolated(
        { task: "pdf-to-svg", args: request },
        input,
        {
          ...seams,
          env,
          ...(signal ? { signal } : {}),
          // The engine stops at its own cap; a ZIP adds a name for each file.
          maxOutputBytes: SVG_LIMITS.jobBytes + 1024 * 1024,
        },
      );
      if (outcome.kind === "timeout") return SVG_TIMEOUT;
      if (outcome.kind === "memory") return SVG_OUT_OF_MEMORY;
      if (outcome.kind === "crashed") return SVG_FAILED;
      return engineRun<PdfToSvgRun>(outcome) ?? SVG_FAILED;
    }),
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
    | "stripInvisibleText"
    | "pictureUnderWords"
    | "countPages"
    | "opensWithoutPassword"
    | "readEncryption"
  >
> {
  return {
    stripInvisibleText: inChild(async (pdf, run) => {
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
    }),
    // Thrown when it stops: the caller then reads the picture as it came.
    pictureUnderWords: inChild(async (words, picture, control) => {
      const { output } = await answered(
        { task: "picture-under-words", args: {} },
        [words, picture],
        {
          wallMs: HELPER_WALL_MS.pictureUnderWords,
          ...run(env, seams, control?.signal),
        },
      );
      if (!output) throw new Error("picture-under-words: no file");
      return output;
    }),
    // Both have an "unknown" already, and unknown is what a read that was
    // stopped leaves: a page count is not shown, and an encrypted file gets
    // the message true of every encrypted file.
    countPages: inChild(async (pdf, run) => {
      const outcome = await runIsolated(
        { task: "count-pages", args: { maxBytes: META_PDF_MAX_PARSE_BYTES } },
        pdf,
        { wallMs: HELPER_WALL_MS.countPages, ...seams, env, ...run },
      );
      return outcome.kind === "result" && typeof outcome.value === "number"
        ? outcome.value
        : null;
    }),
    opensWithoutPassword: inChild(async (pdf, run) => {
      const outcome = await runIsolated(
        { task: "opens-without-password", args: {} },
        pdf,
        { wallMs: HELPER_WALL_MS.opensWithoutPassword, ...seams, env, ...run },
      );
      return outcome.kind === "result" && typeof outcome.value === "boolean"
        ? outcome.value
        : null;
    }),
    // Not an unknown: whether an owner password is the owner's decides a
    // decryption, so a read that was ended ends the job in OCR's words.
    readEncryption: inChild(async (pdf, run) => {
      const outcome = await runIsolated(
        { task: "read-encryption", args: {} },
        pdf,
        { wallMs: HELPER_WALL_MS.readEncryption, ...seams, env, ...run },
      );
      if (outcome.kind === "timeout")
        throw new OcrEngineRefusal("took-too-long");
      if (outcome.kind === "memory")
        throw new OcrEngineRefusal("too-much-memory");
      if (outcome.kind === "crashed") throw new ReaderCrashedError();
      return encryptionFromWire(outcome.value);
    }),
  };
}

/* ------------------------------------------------------------------ *
 *  The tools that read a PDF to change it
 * ------------------------------------------------------------------ */

/**
 * One read, its answer, or the throw the engine turns into its own words
 * (`./stopped`). An abort passes through as itself.
 */
async function answered(
  request: IsolatedRequest,
  bytes: Uint8Array | readonly Uint8Array[],
  options: IsolatedOptions,
): Promise<Extract<IsolatedOutcome, { kind: "result" }>> {
  const outcome = await runIsolated(request, bytes, {
    maxOutputBytes: EDITED_MAX_OUTPUT_BYTES,
    ...options,
  });
  if (outcome.kind === "timeout") throw new ReadStoppedError("timeout");
  if (outcome.kind === "memory") throw new ReadStoppedError("out_of_memory");
  if (outcome.kind === "crashed") throw new ReaderCrashedError();
  return outcome;
}

/** The answer's file; an answer without the one it must have is broken. */
function fileOf({ output }: { output?: Uint8Array }): Uint8Array {
  if (!output) throw new ReaderCrashedError();
  return output;
}

/** The answer's fields, once the ones named are of the type named. */
function fieldsOf<T extends object>(
  value: unknown,
  shape: { [K in keyof T]?: "boolean" | "number" | "object" },
): T {
  const fields = (value ?? {}) as Record<string, unknown>;
  for (const [key, type] of Object.entries(shape))
    if (typeof fields[key] !== type || fields[key] === null)
      throw new ReaderCrashedError();
  return fields as T;
}

const run = (env: Env, seams: IsolationSeams, signal?: AbortSignal) => ({
  ...seams,
  env,
  ...(signal ? { signal } : {}),
});

/**
 * The letters put back after Ghostscript, in one child, for both tools that
 * run it. Any answer but a file means Ghostscript's stays: a child that
 * stopped is thrown, and the caller keeps what it has.
 */
const isolatedLetters = (env: Env, seams: IsolationSeams) =>
  inChild<NonNullable<NativeSeams["readLetters"]>>(
    async (original, written, { timeoutMs, signal }) => {
      const { output } = await answered(
        { task: "restore-letters", args: {} },
        [original, written],
        {
          wallMs: HELPER_WALL_MS.restoreLetters,
          totalMs: timeoutMs,
          ...run(env, seams, signal),
        },
      );
      return output ?? null;
    },
  );

/** The same before Ghostscript, for a picture it would not see. */
const isolatedPictureRepair = (env: Env, seams: IsolationSeams) =>
  inChild<NonNullable<NativeSeams["repairPictures"]>>(
    async (pdf, { timeoutMs, signal }) => {
      const { output } = await answered(
        { task: "repair-pictures", args: {} },
        pdf,
        {
          wallMs: HELPER_WALL_MS.repairPictures,
          totalMs: timeoutMs,
          ...run(env, seams, signal),
        },
      );
      return output ?? null;
    },
  );

export function isolatedCompressionSeams(
  env: Env = process.env,
  seams: IsolationSeams = {},
): Required<Pick<NativeSeams, "readLetters" | "repairPictures">> {
  return {
    readLetters: isolatedLetters(env, seams),
    repairPictures: isolatedPictureRepair(env, seams),
  };
}

/** Compress PDF: one child for a Lossless job, one for a deep one's checks. */
export function isolatedCompressionDeps(
  env: Env = process.env,
  seams: IsolationSeams = {},
): CompressionDeps {
  const plain = nativeCompressionDeps(
    env,
    isolatedCompressionSeams(env, seams),
  );
  if (!isolationAvailable()) return { ...plain, cannotRead: true };
  return {
    ...plain,
    repack: inChild(async (bytes, signal) => {
      const outcome = await answered(
        { task: "lossless-repack", args: {} },
        bytes,
        run(env, seams, signal),
      );
      // As `losslessRepack` throws; the engine calls it an invalid PDF.
      if (outcome.value === "unreadable") throw new Error("not a readable PDF");
      return fileOf(outcome);
    }),
    check: inChild(
      async (delivered, original, { colour, maxBytes }, signal) => {
        const { value } = await answered(
          {
            task: "compress-check",
            args: { colour, maxBytes, original: original !== null },
          },
          original ? [delivered, original] : delivered,
          run(env, seams, signal),
        );
        return fieldsOf<CompressionCheck>(value, {
          colour: "boolean",
          pagesIn: "object",
          pagesOut: "object",
        });
      },
    ),
  };
}

/** Request Signatures: one child to read the pages, one to add the boxes. */
export function isolatedSignatureRequestDeps(
  env: Env = process.env,
  seams: IsolationSeams = {},
): SignatureRequestDeps {
  const limits = SIGNATURE_REQUEST_LIMITS;
  if (!isolationAvailable()) return { limits };
  /** The engine's refusal, thrown as the engine throws it. */
  const orRefusal = (outcome: { value: unknown; output?: Uint8Array }) => {
    const refused = (outcome.value as Partial<Refused> | null)?.refused;
    if (typeof refused === "string") throw new PdfEngineError(refused);
    return fileOf(outcome);
  };
  return {
    limits,
    inspect: inChild(async (bytes, signal) => {
      const file = orRefusal(
        await answered({ task: "signature-inspect", args: {} }, bytes, {
          ...run(env, seams, signal),
          // Parsed below on this thread. The child keeps under it.
          maxOutputBytes: SIGNATURE_GEOMETRY_LIMITS.maxBytes,
        }),
      );
      return fieldsOf<PdfGeometry>(JSON.parse(new TextDecoder().decode(file)), {
        pageCount: "number",
        pageSizes: "object",
      });
    }),
    place: inChild(async (bytes, fields, signal) =>
      orRefusal(
        await answered(
          { task: "signature-place", args: { fields } },
          bytes,
          run(env, seams, signal),
        ),
      ),
    ),
  };
}

/**
 * PDF to PDF/A, around Ghostscript: one child reads the upload's title and
 * the like, one the finished file, which writes them again where Ghostscript
 * dropped them and says what the result declares.
 */
export function isolatedGhostscriptSeams(
  env: Env = process.env,
  seams: IsolationSeams = {},
): Required<
  Pick<
    GhostscriptSeams,
    "readDocInfo" | "rewriteDocInfo" | "readLetters" | "repairPictures"
  >
> {
  return {
    repairPictures: isolatedPictureRepair(env, seams),
    readLetters: isolatedLetters(env, seams),
    readDocInfo: inChild(async (input, signal) => {
      const { value } = await answered(
        { task: "pdfa-read-info", args: {} },
        input,
        run(env, seams, signal),
      );
      return fieldsOf<BothDocInfos>(value, {
        carried: "object",
        widened: "object",
      });
    }),
    rewriteDocInfo: inChild(async (pdf, info, expected, signal) => {
      const outcome = await answered(
        {
          task: "pdfa-write-info",
          args: { info, expected: expected ?? null },
        },
        pdf,
        run(env, seams, signal),
      );
      // As `rewriteDocInfo` throws; the runner keeps Ghostscript's file.
      if (outcome.value === "unwritable")
        throw new Error("the document properties cannot be written");
      return {
        bytes: fileOf(outcome),
        ...(outcome.value === null
          ? {}
          : { markers: markersOf(outcome.value) }),
      };
    }),
  };
}

const markersOf = (value: unknown) =>
  fieldsOf<PdfAMarkerReport>(value, { ok: "boolean", problems: "object" });

/** The declaration of a finished PDF/A, for both tools that hand one over. */
export function isolatedPdfAInspector(
  env: Env = process.env,
  seams: IsolationSeams = {},
): NonNullable<PdfArchiveDeps["inspectOutput"]> {
  return inChild(async (bytes, expected, signal) =>
    markersOf(
      (
        await answered(
          { task: "pdfa-markers", args: { expected } },
          bytes,
          run(env, seams, signal),
        )
      ).value,
    ),
  );
}

export function isolatedPdfArchiveDeps(
  env: Env = process.env,
  seams: IsolationSeams = {},
): PdfArchiveDeps {
  const plain = nativePdfArchiveDeps(env, isolatedGhostscriptSeams(env, seams));
  const { limits } = plain;
  if (!isolationAvailable()) return { ...(limits ? { limits } : {}) };
  return { ...plain, inspectOutput: isolatedPdfAInspector(env, seams) };
}

/** Word to PDF's PDF/A type asks the same question of LibreOffice's file. */
export function isolatedOfficeConversionDeps(
  env: Env = process.env,
  seams: IsolationSeams = {},
): OfficeConversionDeps {
  return {
    ...nativeOfficeConversionDeps(env),
    inspectOutput: isolatedPdfAInspector(env, seams),
  };
}

/** EPUB to PDF: the printed chapters, joined in one child. */
export function isolatedEpubRenderDeps(
  env: Env = process.env,
  seams: IsolationSeams = {},
): EpubRenderDeps {
  const plain = nativeEpubRenderDeps(env);
  const { limits } = plain;
  if (!isolationAvailable()) return { ...(limits ? { limits } : {}) };
  return {
    ...plain,
    join: inChild(async (book, parts, signal) => {
      const outcome = await answered(
        { task: "epub-join", args: { book, chapters: parts.length } },
        parts,
        run(env, seams, signal),
      );
      return {
        ...fieldsOf<Omit<JoinedBook, "bytes">>(outcome.value, {
          pages: "number",
          bookmarks: "number",
        }),
        bytes: fileOf(outcome),
      };
    }),
  };
}

/** SVG to PDF: the printed drawings, cut to size and joined in one child. */
export function isolatedSvgToPdfDeps(
  env: Env = process.env,
  seams: IsolationSeams = {},
): SvgToPdfDeps {
  const plain = nativeSvgToPdfDeps(env);
  const { limits } = plain;
  if (!isolationAvailable()) return { ...(limits ? { limits } : {}) };
  return {
    ...plain,
    join: inChild(async (job, parts, signal) => {
      const outcome = await answered(
        { task: "svg-join", args: job },
        parts,
        run(env, seams, signal),
      );
      return {
        ...fieldsOf<Omit<JoinedDrawings, "bytes">>(outcome.value, {
          pages: "number",
          ink: "object",
        }),
        bytes: fileOf(outcome),
      };
    }),
  };
}

/**
 * Translate: the title and language on the PDF Chromium printed. Where no
 * child can start there is no PDF, and a job returns its ZIP alone, as it
 * does where the renderer is missing.
 */
export function isolatedTranslateDeps(
  env: Env = process.env,
  seams: IsolationSeams = {},
): TranslateDeps {
  const deps = translateDeps(
    env,
    {},
    {},
    {},
    isolatedTranslateSeams(env, seams),
  );
  if (!isolationAvailable()) delete deps.pdf;
  return deps;
}

export function isolatedTranslateSeams(
  env: Env = process.env,
  seams: IsolationSeams = {},
): Required<Pick<RenderTranslationArgs, "stamp">> {
  return {
    stamp: inChild(async (printed, stamp, signal) => {
      const outcome = await answered(
        { task: "translate-stamp", args: { stamp } },
        printed,
        run(env, seams, signal),
      );
      const { pages } = fieldsOf<{ pages: number }>(outcome.value, {
        pages: "number",
      });
      return { bytes: fileOf(outcome), pages };
    }),
  };
}
