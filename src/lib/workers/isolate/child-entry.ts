/**
 * The entry file of the process that reads one visitor's PDF, started by
 * `./runner` alone: in the image as the plain JavaScript file made from it
 * (`./bundle`), anywhere else as it is, through tsx.
 *
 * It wires the PLAIN deps builders, the ones that run where they are called.
 * The daemon wires the isolated ones (`./deps`), which come here; using those
 * in this file would start a child from a child.
 */
import { PdfEngineError } from "@/lib/pdf/engine";
import { countPdfPages } from "@/lib/pdf/page-count";
import { opensWithoutPassword } from "../ocr-encryption-probe";
import { stripInvisibleText } from "../strip-invisible-text";
import {
  serveIsolatedJob,
  type IsolatedTasks,
  type TaskResult,
} from "./child-main";
import { encryptionToWire } from "./encryption-wire";
import type { Preload } from "./limits";
import type { Refused } from "./protocol";

/** An engine's run, its bytes taken out to travel as a file. */
function apart(
  run: { ok: true; output: Uint8Array } | { ok: false },
): TaskResult {
  if (!run.ok) return { value: run };
  const { output, ...value } = run;
  return { value, output };
}

/** An engine's refusal in words, as a value: a throw loses its message. */
async function orRefused(work: () => Promise<TaskResult>): Promise<TaskResult> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof PdfEngineError)
      return { value: { refused: error.message } satisfies Refused };
    throw error;
  }
}

/** JSON as the job's file: a page list can be longer than a result line. */
const asFile = (value: unknown): TaskResult => ({
  value: "json",
  output: new TextEncoder().encode(JSON.stringify(value)),
});

// The engines below are loaded by the job that needs one: with them here,
// every spare would load Compress to read a table.
const TASKS: Required<IsolatedTasks> = {
  "office-export": async (input, { tool, sheetPerPage }) => {
    const [{ pdfOfficeExportDeps }, { runPdfOfficeExport }] = await Promise.all(
      [
        import("../pdf-office-export/native"),
        import("../pdf-office-export/engine"),
      ],
    );
    return apart(
      await runPdfOfficeExport(
        tool,
        input(),
        pdfOfficeExportDeps(process.env),
        undefined,
        { sheetPerPage },
      ),
    );
  },
  "table-extract": async (input, { combine, statement }) => {
    const [{ tableExtractDeps }, { runTableExtract }] = await Promise.all([
      import("../table-extract/native"),
      import("../table-extract/engine"),
    ]);
    return apart(
      await runTableExtract(input(), tableExtractDeps(process.env), undefined, {
        combine,
        statement,
      }),
    );
  },
  "pdf-to-svg": async (input, request) => {
    const [{ pdfToSvgDeps }, { runPdfToSvg }] = await Promise.all([
      import("../pdf-to-svg/native"),
      import("../pdf-to-svg/engine"),
    ]);
    return apart(
      await runPdfToSvg(input(), pdfToSvgDeps(process.env), undefined, request),
    );
  },
  "strip-invisible-text": async (input) => {
    const { bytes, ...value } = await stripInvisibleText(input());
    return { value, output: bytes };
  },
  "picture-under-words": async (input) => {
    const { pictureUnderWords } = await import("../ocr-light/picture");
    return { value: null, output: await pictureUnderWords(input(0), input(1)) };
  },
  "count-pages": async (input, { maxBytes }) => ({
    value: await countPdfPages(input(), maxBytes),
  }),
  "opens-without-password": async (input) => ({
    value: await opensWithoutPassword(input()),
  }),
  "read-encryption": async (input) => {
    const { readEncryption } = await import("../ocr-owner-password");
    const params = await readEncryption(input());
    return { value: params && encryptionToWire(params) };
  },
  "lossless-repack": async (input) => {
    const { losslessRepack } = await import("../compression/engine");
    try {
      return { value: "repacked", output: await losslessRepack(input()) };
    } catch {
      // The engine's own answer for a file that is no readable PDF; a throw
      // here would be a crash, and retried.
      return { value: "unreadable" };
    }
  },
  "compress-check": async (input, { colour, maxBytes, original }) => {
    const { checkCompressed } = await import("../compression/engine");
    return {
      value: await checkCompressed(input(), original ? input(1) : null, {
        colour,
        maxBytes,
      }),
    };
  },
  "signature-inspect": (input) =>
    orRefused(async () => {
      const [
        { signatureRequestDeps },
        { isOwnFieldName },
        { SIGNATURE_GEOMETRY_LIMITS, TOO_MANY_PAGES_TO_SIGN },
      ] = await Promise.all([
        import("../request-signatures/native"),
        import("../request-signatures/engine"),
        import("../request-signatures/limits"),
      ]);
      const geometry = await signatureRequestDeps().inspect!(input());
      // The daemon parses this answer itself, so it is small by what is in
      // it: a field's name is the document's own text and has no limit.
      const fieldNames = (geometry.fieldNames ?? []).filter(isOwnFieldName);
      if (
        geometry.pageSizes.length > SIGNATURE_GEOMETRY_LIMITS.maxPages ||
        fieldNames.length > SIGNATURE_GEOMETRY_LIMITS.maxFieldNames
      )
        throw new PdfEngineError(TOO_MANY_PAGES_TO_SIGN);
      return asFile({ ...geometry, fieldNames });
    }),
  "signature-place": (input, { fields }) =>
    orRefused(async () => {
      const { signatureRequestDeps } =
        await import("../request-signatures/native");
      return {
        value: "placed",
        output: await signatureRequestDeps().place!(input(), fields),
      };
    }),
  "pdfa-read-info": async (input) => {
    const { readBothDocInfos } = await import("../pdf-archive/docinfo");
    return { value: await readBothDocInfos(input()) };
  },
  "pdfa-write-info": async (input, { info, expected }) => {
    const [{ rewriteDocInfo }, { inspectPdfAMarkers }] = await Promise.all([
      import("../pdf-archive/docinfo-xmp"),
      import("../pdf-archive/pdfa-markers"),
    ]);
    const pdf = input();
    let output;
    try {
      output = await rewriteDocInfo(pdf, info);
    } catch {
      // Its answer for a file it cannot write into, which the caller then
      // keeps as it was. A throw here would read as this process's death.
      return { value: "unwritable" };
    }
    return {
      value: expected ? await inspectPdfAMarkers(output, expected) : null,
      output,
    };
  },
  "pdfa-markers": async (input, { expected }) => {
    const { inspectPdfAMarkers } = await import("../pdf-archive/pdfa-markers");
    return { value: await inspectPdfAMarkers(input(), expected) };
  },
  "restore-letters": async (input) => {
    const { restoreLetters } = await import("../text-layer/restore-letters");
    try {
      const { bytes, report } = await restoreLetters(input(0), input(1));
      return { value: report, ...(bytes ? { output: bytes } : {}) };
    } catch {
      // A file it cannot read stays as it is; no crash, so none is counted.
      return { value: "unreadable" };
    }
  },
  "repair-pictures": async (input) => {
    const { repairPictures } = await import("../page-pictures/repair-pictures");
    try {
      const output = await repairPictures(input());
      return { value: null, ...(output ? { output } : {}) };
    } catch {
      // As above: Ghostscript gets the file as it came.
      return { value: "unreadable" };
    }
  },
  "epub-join": async (input, { book, chapters }) => {
    const { joinChapters } = await import("../epub/engine");
    const { bytes, ...value } = await joinChapters(
      book,
      Array.from({ length: chapters }, (_, n) => input(n)),
    );
    return { value, output: bytes };
  },
  "svg-join": async (input, job) => {
    const { joinDrawings } = await import("../svg-to-pdf/join");
    const { bytes, ...value } = await joinDrawings(
      job,
      job.pages.map((_, n) => input(n)),
    );
    return { value, output: bytes };
  },
  "translate-stamp": async (input, { stamp }) => {
    const { stampTranslation } = await import("../translate/pdf-render");
    const { bytes, ...value } = await stampTranslation(input(), stamp);
    return { value, output: bytes };
  },
  "probe-spin": async () => {
    for (;;);
  },
  "probe-env": async () => ({
    value: { pid: process.pid, names: Object.keys(process.env).sort() },
  }),
};

/**
 * What a job loads anyway, loaded before the job arrives. Only a head start:
 * where pdf.js or its canvas is missing, the jobs that need it say so
 * themselves, and a child without them loads them when its job does.
 */
async function preload(what: Preload): Promise<void> {
  await import("pdf-lib");
  await import("@/lib/pdf/page-tree");
  if (what !== "pdfjs") return;
  const { loadNodeCanvas, loadNodePdfjs } =
    await import("../pdf-office-export/pdfjs-node");
  await loadNodePdfjs();
  // pdf.js reads pages in this file, on this thread, under Node.
  await import(
    // @ts-expect-error pdfjs-dist ships no types for its worker file.
    "pdfjs-dist/legacy/build/pdf.worker.mjs"
  );
  loadNodeCanvas();
  await import("../pdf-office-export/engine");
}

void serveIsolatedJob(TASKS, {
  preload: () => preload(process.argv[2] as Preload).catch(() => {}),
}).catch(() => process.exit(1));
