/**
 * The entry file of the process that reads one visitor's PDF
 * (`node … --import tsx … child-entry.ts`, started by `./runner` alone).
 *
 * It wires the PLAIN deps builders, the ones that run where they are called.
 * The daemon wires the isolated ones (`./deps`), which come here; using those
 * in this file would start a child from a child.
 */
import { countPdfPages } from "@/lib/pdf/page-count";
import { pdfOfficeExportDeps } from "../pdf-office-export/native";
import { runPdfOfficeExport } from "../pdf-office-export/engine";
import { loadNodeCanvas, loadNodePdfjs } from "../pdf-office-export/pdfjs-node";
import { opensWithoutPassword } from "../ocr-encryption-probe";
import { stripInvisibleText } from "../strip-invisible-text";
import { tableExtractDeps } from "../table-extract/native";
import { runTableExtract } from "../table-extract/engine";
import {
  serveIsolatedJob,
  type IsolatedTasks,
  type TaskResult,
} from "./child-main";

/** An engine's run, its bytes taken out to travel as a file. */
function apart(
  run: { ok: true; output: Uint8Array } | { ok: false },
): TaskResult {
  if (!run.ok) return { value: run };
  const { output, ...value } = run;
  return { value, output };
}

const TASKS: Required<IsolatedTasks> = {
  "office-export": async (input, { tool, sheetPerPage }) =>
    apart(
      await runPdfOfficeExport(
        tool,
        input(),
        pdfOfficeExportDeps(process.env),
        undefined,
        { sheetPerPage },
      ),
    ),
  "table-extract": async (input, { combine }) =>
    apart(
      await runTableExtract(input(), tableExtractDeps(process.env), undefined, {
        combine,
      }),
    ),
  "strip-invisible-text": async (input) => {
    const { bytes, ...value } = await stripInvisibleText(input());
    return { value, output: bytes };
  },
  "count-pages": async (input, { maxBytes }) => ({
    value: await countPdfPages(input(), maxBytes),
  }),
  "opens-without-password": async (input) => ({
    value: await opensWithoutPassword(input()),
  }),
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
 * themselves, and Excel and Extract Tables do not need it.
 */
async function preload(): Promise<void> {
  await loadNodePdfjs();
  // pdf.js reads pages in this file, on this thread, under Node.
  await import(
    // @ts-expect-error pdfjs-dist ships no types for its worker file.
    "pdfjs-dist/legacy/build/pdf.worker.mjs"
  );
  await import("pdf-lib");
  await import("@/lib/pdf/page-tree");
  loadNodeCanvas();
}

void serveIsolatedJob(TASKS, {
  preload: () => preload().catch(() => {}),
}).catch(() => process.exit(1));
